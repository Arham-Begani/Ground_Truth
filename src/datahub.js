'use strict';
// Direct DataHub GMS GraphQL client.
//
// Deliberately does NOT go through the MCP server: the verifier must be able to
// state what is actually in the metadata graph *independently* of the agent it
// is grading. If the verifier trusted the same channel the agent used, a
// clean bill of health would prove nothing.

const http = require('http');
const https = require('https');
const { URL } = require('url');

const DEFAULT_TIMEOUT_MS = 20000;

class DataHubError extends Error {
  constructor(message, { status, body, code } = {}) {
    super(message);
    this.name = 'DataHubError';
    this.status = status;
    this.body = body;
    this.code = code;
  }
}

// Node does not always populate `err.message` on socket errors — in some
// sandboxed environments ECONNREFUSED arrives with an empty message — so the
// error code has to carry the explanation or the cause is lost entirely.
const CONNECTION_HINTS = {
  ECONNREFUSED: 'nothing is listening on that address',
  ENOTFOUND: 'host not found — check DATAHUB_GMS_URL in .env',
  ETIMEDOUT: 'connection timed out — check DATAHUB_GMS_URL and any proxy/firewall',
  ECONNRESET: 'the connection was reset by the server',
  EHOSTUNREACH: 'host unreachable — check DATAHUB_GMS_URL in .env',
  EACCES: 'permission denied opening the connection',
};

function describeConnectionError(err, gmsUrl) {
  const code = err.code || 'UNKNOWN';
  const hint = CONNECTION_HINTS[code];
  const base = err.message && err.message.trim() ? err.message.trim() : `${code} connecting to ${gmsUrl}`;
  return hint ? `${base} — ${hint}` : base;
}

class DataHubClient {
  constructor({ gmsUrl, gmsToken, timeoutMs = DEFAULT_TIMEOUT_MS }) {
    this.gmsUrl = String(gmsUrl || '').replace(/\/+$/, '');
    this.gmsToken = gmsToken || '';
    this.timeoutMs = timeoutMs;
  }

  request(pathname, { method = 'GET', body = null, headers = {} } = {}) {
    const url = new URL(this.gmsUrl + pathname);
    const transport = url.protocol === 'https:' ? https : http;
    const payload = body == null ? null : Buffer.from(JSON.stringify(body));

    return new Promise((resolve, reject) => {
      const req = transport.request(
        url,
        {
          method,
          timeout: this.timeoutMs,
          headers: {
            Accept: 'application/json',
            ...(this.gmsToken ? { Authorization: `Bearer ${this.gmsToken}` } : {}),
            ...(payload
              ? { 'Content-Type': 'application/json', 'Content-Length': payload.length }
              : {}),
            ...headers,
          },
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            resolve({ status: res.statusCode, text });
          });
        }
      );
      req.on('timeout', () => {
        req.destroy(new DataHubError(`Timed out after ${this.timeoutMs}ms contacting ${this.gmsUrl}`));
      });
      req.on('error', (err) => {
        if (err instanceof DataHubError) return reject(err);
        reject(new DataHubError(describeConnectionError(err, this.gmsUrl), { status: 0, code: err.code }));
      });
      if (payload) req.write(payload);
      req.end();
    });
  }

  async health() {
    const { status, text } = await this.request('/health');
    return { ok: status === 200, status, text: text.slice(0, 200) };
  }

  async graphql(query, variables = {}) {
    const { status, text } = await this.request('/api/graphql', {
      method: 'POST',
      body: { query, variables },
    });
    if (status === 401 || status === 403) {
      throw new DataHubError(
        'DataHub rejected the token (HTTP ' +
          status +
          '). Generate a fresh Personal Access Token at ' +
          'http://localhost:9002 -> Settings -> Access Tokens and update .env.',
        { status, body: text.slice(0, 400) }
      );
    }
    if (status !== 200) {
      throw new DataHubError(`DataHub GraphQL returned HTTP ${status}`, { status, body: text.slice(0, 400) });
    }
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new DataHubError('DataHub returned a non-JSON response', { status, body: text.slice(0, 400) });
    }
    if (json.errors && json.errors.length) {
      throw new DataHubError(`DataHub GraphQL error: ${json.errors[0].message}`, { status, body: json.errors });
    }
    return json.data;
  }

  async whoami() {
    const data = await this.graphql('{ me { corpUser { username } } }');
    return data?.me?.corpUser?.username || null;
  }

  async countDatasets() {
    const data = await this.graphql(
      '{ search(input: {type: DATASET, query: "*", start: 0, count: 1}) { total } }'
    );
    return data?.search?.total ?? 0;
  }

  // Pages through every dataset, pulling schema fields. `onPage` reports progress.
  async fetchAllDatasets({ pageSize = 20, maxDatasets = 2000, onPage } = {}) {
    const query = `
      query CatalogPage($start: Int!, $count: Int!) {
        search(input: {type: DATASET, query: "*", start: $start, count: $count}) {
          total
          searchResults {
            entity {
              urn
              ... on Dataset {
                name
                platform { name }
                subTypes { typeNames }
                properties { description externalUrl }
                schemaMetadata {
                  fields { fieldPath nativeDataType description }
                }
              }
            }
          }
        }
      }`;

    const datasets = [];
    let start = 0;
    let total = Infinity;
    while (start < Math.min(total, maxDatasets)) {
      const data = await this.graphql(query, { start, count: pageSize });
      const search = data?.search;
      if (!search) break;
      total = search.total ?? 0;
      const results = search.searchResults || [];
      if (results.length === 0) break;
      for (const r of results) {
        const e = r.entity;
        if (!e) continue;
        datasets.push(normalizeDataset(e));
      }
      start += results.length;
      if (onPage) onPage({ fetched: datasets.length, total });
    }
    return { datasets, total };
  }
}

// A dataset URN looks like:
//   urn:li:dataset:(urn:li:dataPlatform:snowflake,b2fd91.order_entry_db.order_entry.orders,PROD)
// The middle segment is the platform-qualified name; its trailing components are
// what SQL actually references (schema.table).
function parseDatasetUrn(urn) {
  const m = /^urn:li:dataset:\(urn:li:dataPlatform:([^,]+),(.+),([^,)]+)\)$/.exec(urn || '');
  if (!m) return { platform: null, qualifiedName: null, env: null };
  return { platform: m[1], qualifiedName: m[2], env: m[3] };
}

function normalizeDataset(entity) {
  const parsed = parseDatasetUrn(entity.urn);
  const qualifiedName = parsed.qualifiedName || entity.name || '';
  const parts = qualifiedName.split('.').filter(Boolean);
  const fields = (entity.schemaMetadata?.fields || []).map((f) => ({
    // Nested/struct fields arrive as `a.b.c`; the leaf is what SQL selects.
    path: f.fieldPath,
    name: String(f.fieldPath || '').split('.').pop(),
    type: f.nativeDataType || null,
    description: truncateText(f.description, 240),
  }));
  return {
    urn: entity.urn,
    name: entity.name || parts[parts.length - 1] || '',
    platform: entity.platform?.name || parsed.platform || 'unknown',
    env: parsed.env || 'PROD',
    subTypes: entity.subTypes?.typeNames || [],
    qualifiedName,
    // `schema` is the second-to-last segment: order_entry_db.[order_entry].orders
    schema: parts.length >= 2 ? parts[parts.length - 2] : null,
    database: parts.length >= 3 ? parts[parts.length - 3] : null,
    description: truncateText(entity.properties?.description, 400),
    externalUrl: entity.properties?.externalUrl || null,
    fields,
  };
}

function truncateText(s, max) {
  if (!s) return null;
  const clean = String(s).replace(/\s+/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean;
}

module.exports = { DataHubClient, DataHubError, parseDatasetUrn, normalizeDataset };
