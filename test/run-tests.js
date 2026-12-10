#!/usr/bin/env node
'use strict';
// Tests for the parts that must not silently break: the SQL scanner and the
// verifier's verdicts. Runs against a fixed synthetic catalog, so it needs
// neither a DataHub instance nor a network.

const assert = require('assert');
const { parse, extractSql, maskLiterals } = require('../src/sqlrefs');
const { CatalogIndex, similarity } = require('../src/catalog');
const { verifyModel, VERDICT } = require('../src/verify');

let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed++;
    process.stdout.write(`  ok  ${name}\n`);
  } catch (err) {
    failed++;
    failures.push({ name, err });
    process.stdout.write(`  FAIL ${name}\n       ${err.message}\n`);
  }
}

// --- fixture ---------------------------------------------------------------

const FIXTURE = {
  version: 1,
  capturedAt: new Date().toISOString(),
  gmsUrl: 'http://localhost:8080',
  datasetCount: 2,
  columnCount: 5,
  platforms: ['snowflake'],
  datasets: [
    {
      urn: 'urn:li:dataset:(urn:li:dataPlatform:snowflake,db.order_entry.orders,PROD)',
      name: 'orders',
      platform: 'snowflake',
      env: 'PROD',
      subTypes: ['Table'],
      qualifiedName: 'db.order_entry.orders',
      schema: 'order_entry',
      database: 'db',
      fields: [
        { path: 'order_id', name: 'order_id', type: 'NUMBER' },
        { path: 'order_total', name: 'order_total', type: 'FLOAT' },
      ],
    },
    {
      urn: 'urn:li:dataset:(urn:li:dataPlatform:snowflake,db.order_entry.order_items,PROD)',
      name: 'order_items',
      platform: 'snowflake',
      env: 'PROD',
      subTypes: ['Table'],
      qualifiedName: 'db.order_entry.order_items',
      schema: 'order_entry',
      database: 'db',
      fields: [
        { path: 'order_id', name: 'order_id', type: 'NUMBER' },
        { path: 'return_date', name: 'return_date', type: 'TEXT' },
        { path: 'unit_price', name: 'unit_price', type: 'FLOAT' },
      ],
    },
  ],
};

const index = new CatalogIndex(FIXTURE);
const verdictsFor = (sql) => verifyModel(sql, index, { name: 'test' });
const displays = (result, verdict) =>
  result.findings.filter((f) => f.verdict === verdict).map((f) => f.display);

// --- masking ---------------------------------------------------------------

test('maskLiterals blanks comments but preserves offsets', () => {
  const sql = "-- secret\nselect 1";
  const masked = maskLiterals(sql);
  assert.strictEqual(masked.length, sql.length);
  assert.ok(!masked.includes('secret'));
  assert.ok(masked.includes('select 1'));
});

test('maskLiterals keeps jinja arguments intact', () => {
  const masked = maskLiterals("select * from {{ source('a', 'b') }}");
  assert.ok(masked.includes("source('a', 'b')"), 'jinja args must survive masking');
});

test('maskLiterals blanks string literals', () => {
  const masked = maskLiterals("where status = 'refunded'");
  assert.ok(!masked.includes('refunded'));
});

// --- markdown extraction ---------------------------------------------------

test('extractSql pulls the fenced block out of a markdown answer', () => {
  const { sql, fromFence } = extractSql("Here you go:\n\n```sql\nselect 1\n```\n\nHope that helps.");
  assert.strictEqual(fromFence, true);
  assert.strictEqual(sql.trim(), 'select 1');
  assert.ok(!sql.includes('Hope that helps'), 'prose must not leak into the SQL');
});

test('extractSql leaves a plain .sql file alone', () => {
  const { sql, fromFence } = extractSql('select 1\n');
  assert.strictEqual(fromFence, false);
  assert.strictEqual(sql.trim(), 'select 1');
});

// --- parsing ---------------------------------------------------------------

test('parse finds CTE names', () => {
  const p = parse('with a as (select 1), b as (select 2) select * from b');
  assert.deepStrictEqual(p.cteNames, ['a', 'b']);
});

test('parse resolves source() and ref()', () => {
  const p = parse("select * from {{ source('order_entry', 'orders') }}");
  const t = p.blocks[0].tables[0];
  assert.strictEqual(t.kind, 'source');
  assert.deepStrictEqual(t.parts, ['order_entry', 'orders']);
});

test('a FROM table name is not also counted as a column', () => {
  const p = parse('with a as (select 1) select x from a');
  const finalBlock = p.blocks[p.blocks.length - 1];
  assert.ok(!finalBlock.columns.some((c) => c.name === 'a'), '`a` is a table, not a column');
});

test('function names are not counted as columns', () => {
  const p = parse('select max(order_id) from t');
  assert.ok(!p.blocks[0].columns.some((c) => c.name === 'max'));
});

// --- verification ----------------------------------------------------------

test('a fully grounded model scores 100%', () => {
  const sql = `
    with o as (select order_id, order_total from {{ source('order_entry', 'orders') }})
    select order_id, order_total from o`;
  const r = verdictsFor(sql);
  assert.strictEqual(r.summary.grounded, true);
  assert.strictEqual(r.summary.score, 1);
  assert.strictEqual(r.summary.hallucinatedRefs, 0);
});

test('an invented table is flagged', () => {
  const r = verdictsFor("select order_id from {{ ref('stg_refunds') }}");
  assert.ok(displays(r, VERDICT.HALLUCINATED).includes("ref('stg_refunds')"));
  assert.strictEqual(r.summary.grounded, false);
});

test('an invented column on a real table is flagged', () => {
  const r = verdictsFor("select refund_amount from {{ source('order_entry', 'orders') }}");
  assert.ok(displays(r, VERDICT.HALLUCINATED).includes('refund_amount'));
});

test('a real column on a real table is verified', () => {
  const r = verdictsFor("select return_date from {{ source('order_entry', 'order_items') }}");
  assert.ok(displays(r, VERDICT.VERIFIED).includes('return_date'));
});

test('columns read off an invented table are orphaned, not double-counted', () => {
  const r = verdictsFor("select refund_amount, refund_reason from {{ ref('stg_refunds') }}");
  assert.strictEqual(r.summary.tables.hallucinated, 1);
  assert.strictEqual(r.summary.columns.hallucinated, 0, 'orphans must not inflate the hallucination count');
  assert.ok(r.summary.orphanedRefs >= 2);
});

test('CTE names and column aliases are local, never hallucinations', () => {
  const sql = `
    with recent as (select order_id, order_total as revenue from {{ source('order_entry', 'orders') }})
    select order_id, revenue from recent`;
  const r = verdictsFor(sql);
  assert.strictEqual(r.summary.hallucinatedRefs, 0, JSON.stringify(displays(r, VERDICT.HALLUCINATED)));
  assert.strictEqual(r.summary.grounded, true);
});

test('a qualified column resolves through its table alias', () => {
  const sql = "select o.order_total from {{ source('order_entry', 'orders') }} as o";
  const r = verdictsFor(sql);
  assert.ok(displays(r, VERDICT.VERIFIED).includes('o.order_total'));
});

test('a qualified column that does not exist on its table is flagged', () => {
  const sql = "select o.refund_amount from {{ source('order_entry', 'orders') }} as o";
  const r = verdictsFor(sql);
  assert.ok(displays(r, VERDICT.HALLUCINATED).includes('o.refund_amount'));
});

test('comments cannot smuggle in fake references', () => {
  const r = verdictsFor(
    "-- joins to {{ ref('stg_refunds') }} on refund_id\nselect order_id from {{ source('order_entry', 'orders') }}"
  );
  assert.strictEqual(r.summary.grounded, true, 'a commented-out reference is not a real reference');
});

test('scoring ignores local names so CTEs cannot inflate the score', () => {
  const bare = verdictsFor("select order_id from {{ source('order_entry', 'orders') }}");
  const padded = verdictsFor(`
    with a as (select 1 as x), b as (select x as y from a)
    select order_id from {{ source('order_entry', 'orders') }}`);
  assert.strictEqual(bare.summary.gradedRefs, padded.summary.gradedRefs);
});

// --- suggestions -----------------------------------------------------------

test('typos suggest the real column', () => {
  const s = index.suggestColumns('order_totl', null);
  assert.strictEqual(s[0]?.name, 'order_total');
});

test('similarity spots snake_case near-misses', () => {
  assert.ok(similarity('returned_at', 'return_date') > 0.6);
  assert.ok(similarity('order_id', 'unit_price') < 0.5);
});

test('a genuinely absent concept suggests nothing', () => {
  assert.deepStrictEqual(index.suggestTables('stg_refunds'), []);
});

// --- merged demo-model contract --------------------------------------------

test('demo model retains the analytics returns-only contract', () => {
  const fs = require('fs');
  const path = require('path');
  const sql = fs.readFileSync(path.join(__dirname, '../dbt_project/models/marts/orders_returns.sql'), 'utf8');
  const parsed = parse(sql);
  const tables = parsed.blocks.flatMap((block) => block.tables);
  assert.ok(tables.some((table) => table.kind === 'source' && table.parts.join('.') === 'analytics.order_details'));
  const executable = maskLiterals(sql);
  for (const column of ['first_return_date', 'last_return_date', 'returned_line_items', 'total_line_items', 'returned_item_value']) {
    assert.ok(executable.includes(column), `missing returns contract column: ${column}`);
  }
  assert.ok(!executable.includes('returned_or_refunded_date'), 'returns must not be relabeled as refunds');
  assert.ok(!/^(<{7}|={7}|>{7})/m.test(sql), 'merge markers must not remain');
});

test('dbt source names are declared only once across model YAML files', () => {
  const fs = require('fs');
  const path = require('path');
  const names = new Map();
  function visit(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) { visit(file); continue; }
      if (!/\.ya?ml$/.test(entry.name)) continue;
      // These project files use two-space indentation for source declarations.
      const text = fs.readFileSync(file, 'utf8');
      const afterSourcesHeader = text.split(/^sources:[ \t]*\r?$/m, 2)[1] ?? '';
      const sources = afterSourcesHeader.split(/^[^\s#]/m, 1)[0];
      for (const match of sources.matchAll(/^  - name: ([\w]+)\s*$/gm)) {
        assert.ok(!names.has(match[1]), `duplicate source ${match[1]} in ${file} and ${names.get(match[1])}`);
        names.set(match[1], file);
      }
    }
  }
  visit(path.join(__dirname, '../dbt_project/models'));
  assert.ok(names.has('analytics'));
  assert.ok(names.has('order_entry'));
});

// --- summary ---------------------------------------------------------------

process.stdout.write(`\n${passed} passed, ${failed} failed\n`);
if (failed) {
  process.stdout.write('\nFailures:\n');
  for (const f of failures) process.stdout.write(`  ${f.name}\n    ${f.err.stack?.split('\n')[0]}\n`);
}
process.exit(failed ? 1 : 0);
