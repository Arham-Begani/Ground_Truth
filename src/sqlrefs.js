'use strict';
// Extracts every table and column reference from a dbt model.
//
// This is not a full SQL parser and does not try to be one. It is a scope-aware
// scanner tuned for the shape of generated dbt models: a `with` chain of CTEs
// feeding a final select. That is enough to answer the only question that
// matters here — "does this identifier correspond to something real?" — while
// correctly ignoring names the query defines for itself.
//
// Masking blanks text to spaces rather than deleting it, so every offset still
// maps to the original source and the HTML report can underline exact characters.

const KEYWORDS = new Set(
  `select from where join inner left right full outer cross on as and or not in is null
   group by order having limit offset union all distinct case when then else end with
   asc desc between like ilike exists any some cast try_cast over partition rows range
   preceding following unbounded current row using natural lateral qualify window
   insert update delete into values set create table view if replace materialized
   true false unknown interval date time timestamp timestamptz datetime year month day
   hour minute second int integer bigint smallint decimal numeric float double real
   varchar char text string boolean bool array struct map json variant object
   count sum avg min max coalesce nullif greatest least abs round floor ceil
   trim ltrim rtrim upper lower length substr substring concat split_part
   to_date to_char to_timestamp dateadd datediff current_date current_timestamp
   row_number rank dense_rank lag lead first_value last_value nvl ifnull iff
   nulls first last`
    .split(/\s+/)
    .filter(Boolean)
);

const SOURCE_RE = /\{\{\s*source\s*\(\s*(['"])(.*?)\1\s*,\s*(['"])(.*?)\3\s*\)\s*\}\}/gi;
const REF_RE = /\{\{\s*ref\s*\(\s*(['"])(.*?)\1\s*\)\s*\}\}/gi;

/**
 * Pulls SQL out of raw model text. A bare LLM answer is usually markdown with a
 * fenced code block and prose around it; a real dbt file is just SQL. Parsing
 * the prose as SQL would manufacture nonsense "hallucinated columns", so the
 * fence wins whenever one is present.
 */
function extractSql(text) {
  const fence = /```(?:sql|jinja|dbt)?\s*\n([\s\S]*?)```/gi;
  const blocks = [];
  for (let m; (m = fence.exec(text)); ) blocks.push(m[1]);
  if (blocks.length === 0) {
    return { sql: text, fromFence: false, prose: '' };
  }
  // Multiple fences: keep the longest — that is the model, not a snippet.
  const sql = blocks.sort((a, b) => b.length - a.length)[0];
  const prose = text.split('```').filter((_, i) => i % 2 === 0).join('\n').trim();
  return { sql, fromFence: true, prose };
}

// Spans of `{{ ... }}` in the source.
function jinjaSpans(text) {
  const spans = [];
  const re = /\{\{[\s\S]*?\}\}/g;
  for (let m; (m = re.exec(text)); ) spans.push([m.index, m.index + m[0].length]);
  return spans;
}

const inSpans = (spans, i) => spans.some(([a, b]) => i >= a && i < b);

/**
 * Blanks comments and single-quoted string literals to spaces, preserving
 * length and newlines. Jinja expressions are left intact — their quoted
 * arguments ARE the table names we need to read.
 */
function maskLiterals(sql) {
  const jinja = jinjaSpans(sql);
  const chars = sql.split('');
  const n = chars.length;
  const blank = (from, to) => {
    for (let k = from; k < to && k < n; k++) {
      if (chars[k] !== '\n' && chars[k] !== '\r') chars[k] = ' ';
    }
  };
  let i = 0;
  while (i < n) {
    if (inSpans(jinja, i)) {
      i++;
      continue;
    }
    const c = sql[i];
    const next = sql[i + 1];
    if (c === '-' && next === '-') {
      let j = i;
      while (j < n && sql[j] !== '\n') j++;
      blank(i, j);
      i = j;
    } else if (c === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      const j = end === -1 ? n : end + 2;
      blank(i, j);
      i = j;
    } else if (c === "'") {
      let j = i + 1;
      while (j < n) {
        if (sql[j] === "'" && sql[j + 1] === "'") j += 2;
        else if (sql[j] === "'") break;
        else j++;
      }
      blank(i, Math.min(j + 1, n));
      i = Math.min(j + 1, n);
    } else {
      i++;
    }
  }
  return chars.join('');
}

// Second masking pass: blank Jinja too, so its internals are never mistaken for
// column identifiers during the bare-identifier sweep.
function maskJinja(masked) {
  const chars = masked.split('');
  for (const [a, b] of jinjaSpans(masked)) {
    for (let k = a; k < b; k++) if (chars[k] !== '\n' && chars[k] !== '\r') chars[k] = ' ';
  }
  return chars.join('');
}

function lineColOf(text, offset) {
  let line = 1;
  let lastNl = -1;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text[i] === '\n') {
      line++;
      lastNl = i;
    }
  }
  return { line, column: offset - lastNl };
}

function matchParen(text, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

const skipWs = (text, i) => {
  while (i < text.length && /[\s,]/.test(text[i])) i++;
  return i;
};

/** Splits `with a as (...), b as (...) select ...` into named blocks. */
function splitBlocks(masked) {
  const blocks = [];
  const withMatch = /(^|[^\w.])with\s+/i.exec(masked);
  let cursor = 0;

  if (withMatch) {
    cursor = withMatch.index + withMatch[0].length;
    for (;;) {
      const at = skipWs(masked, cursor);
      const nameRe = /([A-Za-z_][\w$]*)\s*(?:\([^)]*\)\s*)?as\s*\(/iy;
      nameRe.lastIndex = at;
      const m = nameRe.exec(masked);
      if (!m) break;
      const open = nameRe.lastIndex - 1;
      const close = matchParen(masked, open);
      if (close === -1) break;
      blocks.push({ name: m[1], start: open + 1, end: close, kind: 'cte' });
      // Another CTE follows only if the next non-space character is a comma.
      const afterClose = close + 1;
      let k = afterClose;
      while (k < masked.length && /\s/.test(masked[k])) k++;
      if (masked[k] === ',') {
        cursor = k + 1;
        continue;
      }
      cursor = afterClose;
      break;
    }
  }

  if (cursor < masked.length && masked.slice(cursor).trim()) {
    blocks.push({ name: '(final select)', start: cursor, end: masked.length, kind: 'final' });
  }
  if (blocks.length === 0) {
    blocks.push({ name: '(query)', start: 0, end: masked.length, kind: 'final' });
  }
  return blocks;
}

/** Table references inside one block: dbt source()/ref() plus bare FROM/JOIN names. */
function extractTableRefs(masked, block) {
  const body = masked.slice(block.start, block.end);
  const refs = [];
  const claimed = [];
  const overlaps = (a, len) => claimed.some(([s, e]) => a < e && s < a + len);

  const push = (ref, localIdx, localLen) => {
    if (overlaps(localIdx, localLen)) return;
    claimed.push([localIdx, localIdx + localLen]);
    refs.push(ref);
  };

  for (const [re, kind] of [
    [SOURCE_RE, 'source'],
    [REF_RE, 'ref'],
  ]) {
    re.lastIndex = 0;
    for (let m; (m = re.exec(body)); ) {
      const parts = kind === 'source' ? [m[2], m[4]] : [m[2]];
      const display = kind === 'source' ? `source('${m[2]}', '${m[4]}')` : `ref('${m[2]}')`;
      push(
        {
          kind,
          raw: m[0],
          parts,
          display,
          offset: block.start + m.index,
          length: m[0].length,
          alias: aliasAfter(body, m.index + m[0].length),
        },
        m.index,
        m[0].length
      );
    }
  }

  const bareRe = /\b(from|join)\s+((?:[A-Za-z_][\w$]*\.){0,3}[A-Za-z_][\w$]*)/gi;
  for (let m; (m = bareRe.exec(body)); ) {
    const name = m[2];
    if (KEYWORDS.has(name.toLowerCase())) continue;
    const localIdx = m.index + m[0].length - name.length;
    push(
      {
        kind: 'bare',
        raw: name,
        parts: name.split('.'),
        display: name,
        offset: block.start + localIdx,
        length: name.length,
        alias: aliasAfter(body, m.index + m[0].length),
      },
      localIdx,
      name.length
    );
  }

  refs.sort((a, b) => a.offset - b.offset);
  return refs;
}

/** Reads an optional `[as] alias` immediately following a table reference. */
function aliasAfter(body, idx) {
  const m = /^\s*(?:as\s+)?([A-Za-z_][\w$]*)/i.exec(body.slice(idx, idx + 80));
  if (!m) return null;
  return KEYWORDS.has(m[1].toLowerCase()) ? null : m[1];
}

/** Names the query defines for itself: in-scope CTEs plus column aliases. */
function localNamesIn(masked, block, cteScope) {
  const body = masked.slice(block.start, block.end);
  const names = new Set(cteScope.map((n) => n.toLowerCase()));
  const aliasRe = /\bas\s+([A-Za-z_][\w$]*)/gi;
  for (let m; (m = aliasRe.exec(body)); ) {
    const name = m[1].toLowerCase();
    if (!KEYWORDS.has(name)) names.add(name);
  }
  return names;
}

/**
 * Column references within a block. Offsets already claimed by table references
 * are skipped, so `from returned_items` never registers as a column read.
 */
function extractColumnRefs(maskedNoJinja, block, tableRefs, aliasMap) {
  const body = maskedNoJinja.slice(block.start, block.end);
  const cols = [];
  const consumed = new Set();

  // Block out every span a table reference already owns.
  for (const t of tableRefs) {
    const local = t.offset - block.start;
    for (let k = local; k < local + t.length; k++) consumed.add(k);
  }

  const qualRe = /\b([A-Za-z_][\w$]*)\.([A-Za-z_][\w$]*)\b/g;
  for (let m; (m = qualRe.exec(body)); ) {
    if (consumed.has(m.index)) continue;
    for (let k = m.index; k < m.index + m[0].length; k++) consumed.add(k);
    if (KEYWORDS.has(m[2].toLowerCase())) continue;
    cols.push({
      qualifier: m[1],
      name: m[2],
      raw: m[0],
      offset: block.start + m.index,
      length: m[0].length,
      nameOffset: block.start + m.index + m[1].length + 1,
      nameLength: m[2].length,
      qualified: true,
    });
  }

  const bareRe = /\b([A-Za-z_][\w$]*)\b/g;
  for (let m; (m = bareRe.exec(body)); ) {
    if (consumed.has(m.index)) continue;
    const name = m[1];
    if (KEYWORDS.has(name.toLowerCase())) continue;
    // A name directly followed by `(` is a function call, not a column.
    if (/^\s*\(/.test(body.slice(m.index + name.length, m.index + name.length + 8))) continue;
    // Table aliases in scope are not column reads.
    if (aliasMap.has(name.toLowerCase())) continue;
    cols.push({
      qualifier: null,
      name,
      raw: name,
      offset: block.start + m.index,
      length: name.length,
      nameOffset: block.start + m.index,
      nameLength: name.length,
      qualified: false,
    });
  }

  cols.sort((a, b) => a.offset - b.offset);
  return cols;
}

/**
 * Parse a dbt model into blocks with their table and column references.
 * All offsets are into the original `sql` string.
 */
function parse(sql) {
  const masked = maskLiterals(sql);
  const maskedNoJinja = maskJinja(masked);
  const blocks = splitBlocks(masked);
  const cteNames = blocks.filter((b) => b.kind === 'cte').map((b) => b.name);

  const parsed = blocks.map((block, i) => {
    // Only CTEs declared before this one are in scope for it; the final select
    // can see all of them.
    const cteScope = blocks
      .slice(0, block.kind === 'cte' ? i : blocks.length)
      .filter((b) => b.kind === 'cte')
      .map((b) => b.name);

    const tables = extractTableRefs(masked, block);
    const aliasMap = new Map();
    for (const t of tables) {
      if (t.alias) aliasMap.set(t.alias.toLowerCase(), t);
      const last = t.parts[t.parts.length - 1];
      if (last && !aliasMap.has(last.toLowerCase())) aliasMap.set(last.toLowerCase(), t);
    }

    return {
      name: block.name,
      kind: block.kind,
      start: block.start,
      end: block.end,
      cteScope,
      tables,
      aliasMap,
      localNames: localNamesIn(masked, block, cteScope),
      columns: extractColumnRefs(maskedNoJinja, block, tables, aliasMap),
    };
  });

  return { sql, masked, blocks: parsed, cteNames, lineColOf: (o) => lineColOf(sql, o) };
}

module.exports = { parse, extractSql, maskLiterals, lineColOf, KEYWORDS, splitBlocks };
