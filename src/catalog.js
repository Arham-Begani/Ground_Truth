'use strict';
// The catalog snapshot: an on-disk, queryable projection of the real DataHub
// metadata graph, plus the lookup logic the verifier grades SQL against.

const fs = require('fs');
const path = require('path');
const { PATHS, ensureDir } = require('./config');

const SNAPSHOT_VERSION = 1;

function save(snapshot, file = PATHS.catalog) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(snapshot, null, 2));
  return file;
}

function load(file = PATHS.catalog) {
  if (!fs.existsSync(file)) {
    const err = new Error(
      `No catalog snapshot at ${path.relative(PATHS.root, file)}. Run: groundtruth catalog`
    );
    err.code = 'ENOCATALOG';
    throw err;
  }
  const snapshot = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (snapshot.version !== SNAPSHOT_VERSION) {
    const err = new Error(
      `Catalog snapshot is version ${snapshot.version}, expected ${SNAPSHOT_VERSION}. Re-run: groundtruth catalog`
    );
    err.code = 'ESTALECATALOG';
    throw err;
  }
  return snapshot;
}

function build(datasets, { gmsUrl, total }) {
  return {
    version: SNAPSHOT_VERSION,
    capturedAt: new Date().toISOString(),
    gmsUrl,
    datasetCount: datasets.length,
    reportedTotal: total,
    columnCount: datasets.reduce((n, d) => n + d.fields.length, 0),
    platforms: [...new Set(datasets.map((d) => d.platform))].sort(),
    datasets,
  };
}

const norm = (s) => String(s ?? '').toLowerCase().replace(/["`\[\]]/g, '').trim();

// Levenshtein with an early-exit band. Used only for "did you mean" hints, so
// the cap keeps it cheap across a few thousand candidate names.
function editDistance(a, b, max = 8) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const prev = new Array(b.length + 1);
  const curr = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      if (curr[j] < rowMin) rowMin = curr[j];
    }
    if (rowMin > max) return max + 1;
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

// Similarity in [0,1]. Whole-string edit distance alone is too strict for
// snake_case identifiers: `refunded_at` vs `return_date` is a near-miss a human
// would spot instantly but scores badly character-wise. So the score is the max
// of three views — whole-string distance, substring containment, and the best
// fuzzy pairing between the two names' tokens.
function similarity(a, b) {
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const d = editDistance(x, y, Math.max(x.length, y.length));
  const base = 1 - d / Math.max(x.length, y.length);
  const contains = x.includes(y) || y.includes(x) ? 0.8 : 0;
  return Math.max(base, contains, tokenSimilarity(x, y));
}

const tokens = (s) => s.split(/[^a-z0-9]+/).filter(Boolean);

// Average of each token's best match in the other name, so a shared concept in
// one position still counts even when the rest of the identifier differs.
function tokenSimilarity(a, b) {
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.length === 0 || tb.length === 0) return 0;
  const best = (t, pool) =>
    Math.max(
      ...pool.map((p) => {
        if (t === p) return 1;
        const len = Math.max(t.length, p.length);
        return 1 - editDistance(t, p, len) / len;
      })
    );
  const scores = ta.map((t) => best(t, tb));
  const mean = scores.reduce((s, v) => s + v, 0) / scores.length;
  // Discount slightly so an exact whole-string match always outranks a token match.
  return mean * 0.95;
}

class CatalogIndex {
  constructor(snapshot) {
    this.snapshot = snapshot;
    this.datasets = snapshot.datasets || [];

    // Table lookup keys, most specific first. A single dataset registers under
    // every suffix of its qualified name so `orders`, `order_entry.orders`, and
    // `order_entry_db.order_entry.orders` all resolve.
    this.byKey = new Map();
    // Column name -> Set of dataset urns that have it.
    this.columnOwners = new Map();
    this.allColumnNames = new Set();
    this.allTableNames = new Set();

    for (const ds of this.datasets) {
      for (const key of tableKeys(ds)) {
        if (!this.byKey.has(key)) this.byKey.set(key, []);
        this.byKey.get(key).push(ds);
      }
      this.allTableNames.add(norm(ds.name));
      for (const f of ds.fields) {
        const n = norm(f.name);
        if (!n) continue;
        this.allColumnNames.add(n);
        if (!this.columnOwners.has(n)) this.columnOwners.set(n, new Set());
        this.columnOwners.get(n).add(ds.urn);
      }
    }
  }

  // Resolve a table reference. `parts` is e.g. ['order_entry','orders'] from
  // source('order_entry','orders'), or ['stg_orders'] from ref('stg_orders').
  resolveTable(parts) {
    const key = parts.map(norm).filter(Boolean).join('.');
    if (!key) return { matches: [], key };
    const exact = this.byKey.get(key);
    if (exact && exact.length) return { matches: dedupe(exact), key, exact: true };

    // A ref() to a dbt model may match a dataset whose name equals the last part.
    const last = norm(parts[parts.length - 1]);
    const byLast = this.byKey.get(last);
    if (byLast && byLast.length) return { matches: dedupe(byLast), key, exact: false };
    return { matches: [], key };
  }

  hasColumn(datasetUrns, columnName) {
    const n = norm(columnName);
    const owners = this.columnOwners.get(n);
    if (!owners) return false;
    if (!datasetUrns || datasetUrns.length === 0) return owners.size > 0;
    return datasetUrns.some((u) => owners.has(u));
  }

  columnExistsAnywhere(columnName) {
    return this.columnOwners.has(norm(columnName));
  }

  ownersOf(columnName) {
    const owners = this.columnOwners.get(norm(columnName));
    if (!owners) return [];
    return [...owners].map((u) => this.datasets.find((d) => d.urn === u)).filter(Boolean);
  }

  // Nearest real table names to a bogus one, for "did you mean" hints.
  suggestTables(name, limit = 3, minScore) {
    return rank(name, [...this.allTableNames], limit, minScore);
  }

  // Nearest real column names, optionally restricted to the tables the query
  // actually reads — a scoped suggestion is far more useful than a global one.
  suggestColumns(name, datasetUrns, limit = 3, minScore) {
    let pool;
    if (datasetUrns && datasetUrns.length) {
      pool = new Set();
      for (const ds of this.datasets) {
        if (!datasetUrns.includes(ds.urn)) continue;
        for (const f of ds.fields) pool.add(norm(f.name));
      }
      pool = [...pool];
      if (pool.length === 0) pool = [...this.allColumnNames];
    } else {
      pool = [...this.allColumnNames];
    }
    return rank(name, pool, limit, minScore);
  }

  stats() {
    return {
      datasets: this.datasets.length,
      columns: this.snapshot.columnCount,
      platforms: this.snapshot.platforms || [],
      capturedAt: this.snapshot.capturedAt,
    };
  }
}

// 0.5 is the bar for an unprompted "did you mean" — below it the suggestion is
// noise. Interactive search passes a lower bar, where a weak hint still beats
// an empty result.
function rank(name, pool, limit, minScore = 0.5) {
  const scored = [];
  for (const candidate of pool) {
    const s = similarity(name, candidate);
    if (s >= minScore) scored.push({ name: candidate, score: s });
  }
  scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return scored.slice(0, limit);
}

function dedupe(list) {
  const seen = new Set();
  return list.filter((d) => (seen.has(d.urn) ? false : (seen.add(d.urn), true)));
}

// Every suffix of the qualified name, so partial references still resolve.
function tableKeys(ds) {
  const keys = new Set();
  const parts = String(ds.qualifiedName || ds.name || '').split('.').filter(Boolean).map(norm);
  for (let i = 0; i < parts.length; i++) {
    keys.add(parts.slice(i).join('.'));
  }
  if (ds.name) keys.add(norm(ds.name));
  // dbt source() addresses tables as source_schema.table; register that shape too.
  if (ds.schema && ds.name) keys.add(`${norm(ds.schema)}.${norm(ds.name)}`);
  keys.delete('');
  return keys;
}

module.exports = { save, load, build, CatalogIndex, similarity, editDistance, SNAPSHOT_VERSION, norm };
