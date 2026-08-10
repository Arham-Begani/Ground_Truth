'use strict';
// Snapshots the real DataHub metadata graph, and lets you browse it.
//
// The snapshot is what the verifier grades against. It is captured straight
// from the GMS GraphQL API rather than through the MCP server, so a clean
// verification result is independent evidence, not the agent marking its own
// homework.

const fs = require('fs');
const path = require('path');
const ui = require('../ui');
const { style, GLYPH } = ui;
const { loadEnv, PATHS } = require('../config');
const { DataHubClient } = require('../datahub');
const catalogMod = require('../catalog');

async function catalog({ flags = {} }) {
  const cfg = loadEnv({ required: true });

  // Browsing an existing snapshot never needs the network.
  if (flags.search && fs.existsSync(PATHS.catalog) && !flags.refresh) {
    return search(String(flags.search));
  }

  const exists = fs.existsSync(PATHS.catalog);
  if (exists && !flags.refresh && !flags.search) {
    const snap = catalogMod.load();
    printSummary(snap);
    ui.out('  ' + style.gray('Re-capture with: groundtruth catalog --refresh'));
    ui.out();
    return 0;
  }

  ui.banner('capturing the real metadata graph');
  const client = new DataHubClient(cfg);
  const spinner = new ui.Spinner(`querying ${cfg.gmsUrl}…`).start();

  let snap;
  try {
    const { datasets, total } = await client.fetchAllDatasets({
      onPage: ({ fetched, total: t }) => spinner.update(`fetched ${fetched}/${t} datasets…`),
    });
    snap = catalogMod.build(datasets, { gmsUrl: cfg.gmsUrl, total });
  } finally {
    spinner.stop();
  }

  const file = catalogMod.save(snap);
  ui.out(
    '  ' +
      style.green(GLYPH.pass) +
      ' captured ' +
      style.bold(ui.fmtCount(snap.datasetCount)) +
      ' datasets / ' +
      style.bold(ui.fmtCount(snap.columnCount)) +
      ' columns ' +
      style.gray(`-> ${path.relative(PATHS.root, file)} (${ui.fmtBytes(fs.statSync(file).size)})`)
  );
  ui.out();
  printSummary(snap);

  if (flags.search) return search(String(flags.search));
  return 0;
}

function printSummary(snap) {
  const idx = new catalogMod.CatalogIndex(snap);
  const byPlatform = new Map();
  for (const d of snap.datasets) {
    byPlatform.set(d.platform, (byPlatform.get(d.platform) || 0) + 1);
  }
  ui.table(
    ['platform', 'datasets', 'columns'],
    [...byPlatform.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([p, n]) => [
        p,
        String(n),
        String(snap.datasets.filter((d) => d.platform === p).reduce((s, d) => s + d.fields.length, 0)),
      ]),
    { align: ['left', 'right', 'right'] }
  );
  ui.out();
  ui.out(
    '  ' +
      style.gray(
        `captured ${snap.capturedAt} from ${snap.gmsUrl} · ` +
          `${idx.allColumnNames.size} distinct column names`
      )
  );
  ui.out();
}

/** Prints datasets matching a term, with their real columns. */
function search(term) {
  const snap = catalogMod.load();
  const idx = new catalogMod.CatalogIndex(snap);
  const q = term.toLowerCase();

  const hits = snap.datasets.filter(
    (d) =>
      d.qualifiedName.toLowerCase().includes(q) ||
      d.name.toLowerCase().includes(q) ||
      d.fields.some((f) => f.name.toLowerCase().includes(q))
  );

  ui.out();
  if (hits.length === 0) {
    // Worth stating plainly: an empty result here is a fact about the
    // warehouse, and it is exactly the fact the demo turns on.
    ui.out(
      '  ' +
        style.yellow(style.bold(`No table or column matching "${term}" exists`)) +
        style.gray(` — searched all ${ui.fmtCount(snap.datasetCount)} datasets / ${ui.fmtCount(snap.columnCount)} columns.`)
    );
    const nearTables = idx.suggestTables(term, 4, 0.35);
    const nearCols = idx.suggestColumns(term, null, 4, 0.35);
    if (nearTables.length) ui.out('  ' + style.gray('closest tables:  ') + nearTables.map((s) => s.name).join(', '));
    if (nearCols.length) ui.out('  ' + style.gray('closest columns: ') + nearCols.map((s) => s.name).join(', '));
    ui.out();
    return 0;
  }

  ui.out('  ' + style.bold(`${hits.length} dataset${hits.length === 1 ? '' : 's'} matching "${term}"`));
  ui.out();
  for (const d of hits.slice(0, 12)) {
    ui.out(
      '  ' +
        style.cyan(style.bold(d.qualifiedName)) +
        style.gray(`  [${d.platform}${d.subTypes.length ? ' ' + d.subTypes.join('/') : ''}]`)
    );
    const cols = d.fields.map((f) => {
      const hit = f.name.toLowerCase().includes(q);
      return (hit ? style.yellow(f.name) : f.name) + style.gray(`:${(f.type || '?').toLowerCase()}`);
    });
    // Wrap the column list to the terminal width.
    let line = '    ';
    for (const c of cols) {
      if (ui.visibleLength(line) + ui.visibleLength(c) + 2 > ui.termWidth()) {
        ui.out(line);
        line = '    ';
      }
      line += c + '  ';
    }
    if (line.trim()) ui.out(line);
    ui.out();
  }
  if (hits.length > 12) ui.out('  ' + style.gray(`… and ${hits.length - 12} more`));
  ui.out();
  return 0;
}

module.exports = catalog;
