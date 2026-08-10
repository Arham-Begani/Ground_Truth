'use strict';
// Grades a generated model against the real DataHub catalog.
//
// Every table and column reference lands in exactly one bucket:
//
//   verified     — resolves to a real dataset / real column in the graph
//   hallucinated — does not exist, and nothing in the graph is close enough
//   local        — the query defines it itself (CTE name, column alias); not a
//                  claim about the warehouse, so it is neither right nor wrong
//   orphaned     — a column read from a table that does not exist; real only in
//                  the sense that it is downstream of an already-counted lie
//
// The grounding score is verified / (verified + hallucinated). Local references
// are excluded deliberately: counting them would let a model inflate its score
// by adding CTEs.

const { parse, extractSql } = require('./sqlrefs');

const VERDICT = {
  VERIFIED: 'verified',
  HALLUCINATED: 'hallucinated',
  LOCAL: 'local',
  ORPHANED: 'orphaned',
};

function verifyModel(rawText, index, { name = 'model' } = {}) {
  const { sql, fromFence, prose } = extractSql(rawText);
  const parsed = parse(sql);
  const lineOf = (offset) => parsed.lineColOf(offset).line;

  const tableFindings = [];
  const columnFindings = [];
  // Table ref (by offset) -> resolution, so columns can consult their parent.
  const tableResolution = new Map();

  for (const block of parsed.blocks) {
    for (const t of block.tables) {
      const isCte = block.cteScope.some((c) => c.toLowerCase() === t.parts[0]?.toLowerCase()) &&
        t.parts.length === 1 &&
        t.kind === 'bare';

      if (isCte) {
        const finding = {
          verdict: VERDICT.LOCAL,
          kind: 'table',
          display: t.display,
          block: block.name,
          line: lineOf(t.offset),
          offset: t.offset,
          length: t.length,
          note: 'CTE defined in this model',
          datasets: [],
        };
        tableResolution.set(t.offset, finding);
        tableFindings.push(finding);
        continue;
      }

      const resolved = index.resolveTable(t.parts);
      if (resolved.matches.length > 0) {
        const finding = {
          verdict: VERDICT.VERIFIED,
          kind: 'table',
          display: t.display,
          block: block.name,
          line: lineOf(t.offset),
          offset: t.offset,
          length: t.length,
          note: describeMatches(resolved.matches),
          datasets: resolved.matches.map((d) => ({
            urn: d.urn,
            platform: d.platform,
            qualifiedName: d.qualifiedName,
            fieldCount: d.fields.length,
          })),
          exact: Boolean(resolved.exact),
        };
        tableResolution.set(t.offset, finding);
        tableFindings.push(finding);
      } else {
        const suggestions = index.suggestTables(t.parts[t.parts.length - 1]);
        const finding = {
          verdict: VERDICT.HALLUCINATED,
          kind: 'table',
          display: t.display,
          block: block.name,
          line: lineOf(t.offset),
          offset: t.offset,
          length: t.length,
          note: 'no such dataset in DataHub',
          suggestions: suggestions.map((s) => s.name),
          datasets: [],
        };
        tableResolution.set(t.offset, finding);
        tableFindings.push(finding);
      }
    }

    // Datasets this block actually reads from — the scope for bare columns.
    const realTablesInBlock = block.tables
      .map((t) => tableResolution.get(t.offset))
      .filter((f) => f && f.verdict === VERDICT.VERIFIED);
    const scopeUrns = realTablesInBlock.flatMap((f) => f.datasets.map((d) => d.urn));
    const blockHasHallucinatedTable = block.tables
      .map((t) => tableResolution.get(t.offset))
      .some((f) => f && f.verdict === VERDICT.HALLUCINATED);

    for (const c of block.columns) {
      const base = {
        kind: 'column',
        display: c.qualified ? `${c.qualifier}.${c.name}` : c.name,
        name: c.name,
        block: block.name,
        line: lineOf(c.nameOffset),
        offset: c.nameOffset,
        length: c.nameLength,
      };

      // Resolve the qualifier to the table it names, when there is one.
      let parentFinding = null;
      if (c.qualified) {
        const t = block.aliasMap.get(c.qualifier.toLowerCase());
        if (t) parentFinding = tableResolution.get(t.offset) || null;
      }

      // A column read off a table that does not exist is downstream of a lie
      // already counted; flag it, but do not double-count it in the score.
      if (parentFinding && parentFinding.verdict === VERDICT.HALLUCINATED) {
        columnFindings.push({
          ...base,
          verdict: VERDICT.ORPHANED,
          existsAnywhere: index.columnExistsAnywhere(c.name),
          note: `read from ${parentFinding.display}, which does not exist`,
        });
        continue;
      }

      // Qualified by a CTE, or defined by this query — internal, not a claim.
      if (parentFinding && parentFinding.verdict === VERDICT.LOCAL) {
        columnFindings.push({ ...base, verdict: VERDICT.LOCAL, note: `column of CTE ${parentFinding.display}` });
        continue;
      }
      if (!c.qualified && block.localNames.has(c.name.toLowerCase())) {
        columnFindings.push({ ...base, verdict: VERDICT.LOCAL, note: 'alias or CTE column defined in this model' });
        continue;
      }

      const urns =
        parentFinding && parentFinding.verdict === VERDICT.VERIFIED
          ? parentFinding.datasets.map((d) => d.urn)
          : scopeUrns;

      // Nothing real in scope to check against — e.g. a block reading only CTEs.
      if (urns.length === 0) {
        if (!blockHasHallucinatedTable) {
          columnFindings.push({ ...base, verdict: VERDICT.LOCAL, note: 'resolved against CTE output' });
          continue;
        }
        // The block's only table is fabricated. Whether the column name exists
        // anywhere else in the graph is the sharper fact: a name that appears on
        // zero of N real datasets was invented outright.
        const existsAnywhere = index.columnExistsAnywhere(c.name);
        columnFindings.push({
          ...base,
          verdict: VERDICT.ORPHANED,
          existsAnywhere,
          suggestions: existsAnywhere ? [] : index.suggestColumns(c.name, null).map((s) => s.name),
          note: existsAnywhere
            ? 'exists elsewhere, but not on any table read here'
            : `invented — on 0 of ${index.datasets.length} datasets`,
        });
        continue;
      }

      if (index.hasColumn(urns, c.name)) {
        const owners = index.ownersOf(c.name).filter((d) => urns.includes(d.urn));
        columnFindings.push({
          ...base,
          verdict: VERDICT.VERIFIED,
          note: owners.length ? `on ${describeMatches(owners)}` : 'on the referenced dataset',
          datasets: owners.map((d) => ({ urn: d.urn, qualifiedName: d.qualifiedName })),
        });
      } else {
        const suggestions = index.suggestColumns(c.name, urns);
        columnFindings.push({
          ...base,
          verdict: VERDICT.HALLUCINATED,
          note: 'no such column on any table this query reads',
          suggestions: suggestions.map((s) => s.name),
        });
      }
    }
  }

  const findings = [...tableFindings, ...columnFindings].sort((a, b) => a.offset - b.offset);
  const summary = summarize(tableFindings, columnFindings);

  return {
    name,
    sql,
    fromFence,
    prose,
    blocks: parsed.blocks.map((b) => ({ name: b.name, kind: b.kind })),
    tables: tableFindings,
    columns: columnFindings,
    findings,
    summary,
    catalog: index.stats(),
  };
}

/**
 * The same logical table is usually ingested from several platforms
 * (snowflake + dbt + postgres all publish `order_entry.orders`). Listing the
 * name three times is noise; listing it once with its platforms is evidence.
 */
function describeMatches(datasets) {
  const byName = new Map();
  for (const d of datasets) {
    const key = String(d.qualifiedName || d.name).split('.').slice(-2).join('.').toLowerCase();
    if (!byName.has(key)) byName.set(key, new Set());
    byName.get(key).add(d.platform);
  }
  return [...byName.entries()]
    .map(([name, platforms]) => `${name} (${[...platforms].join(', ')})`)
    .join('; ');
}

function summarize(tables, columns) {
  const count = (list, v) => list.filter((f) => f.verdict === v).length;
  const t = {
    verified: count(tables, VERDICT.VERIFIED),
    hallucinated: count(tables, VERDICT.HALLUCINATED),
    local: count(tables, VERDICT.LOCAL),
  };
  const c = {
    verified: count(columns, VERDICT.VERIFIED),
    hallucinated: count(columns, VERDICT.HALLUCINATED),
    local: count(columns, VERDICT.LOCAL),
    orphaned: count(columns, VERDICT.ORPHANED),
  };
  const graded = t.verified + t.hallucinated + c.verified + c.hallucinated;
  const verified = t.verified + c.verified;
  const score = graded === 0 ? null : verified / graded;
  return {
    tables: t,
    columns: c,
    gradedRefs: graded,
    verifiedRefs: verified,
    hallucinatedRefs: t.hallucinated + c.hallucinated,
    orphanedRefs: c.orphaned,
    score,
    grounded: t.hallucinated + c.hallucinated === 0 && graded > 0,
  };
}

/** Unique hallucinated names, for a compact headline. */
function hallucinationHighlights(result, limit = 6) {
  const seen = new Set();
  const out = [];
  for (const f of result.findings) {
    if (f.verdict !== VERDICT.HALLUCINATED) continue;
    const key = f.kind + ':' + f.display.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(f);
    if (out.length >= limit) break;
  }
  return out;
}

module.exports = { verifyModel, VERDICT, hallucinationHighlights };
