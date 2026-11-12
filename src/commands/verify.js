'use strict';
// Grades one or more model files against the catalog snapshot.
//
// Exits 2 when anything is hallucinated, so this works as a CI gate on a dbt
// repo: "no model may reference a column that isn't in the metadata graph".

const fs = require('fs');
const path = require('path');
const ui = require('../ui');
const { style } = ui;
const { PATHS } = require('../config');
const catalogMod = require('../catalog');
const { verifyModel } = require('../verify');
const scorecard = require('../scorecard');

async function verify({ args = [], flags = {} }) {
  let targets = args.map((a) => path.resolve(a));
  if (targets.length === 0) {
    targets = defaultTargets();
    if (targets.length === 0) {
      ui.out(style.red('Nothing to verify.'));
      ui.out(style.gray('Pass a file, or run `groundtruth run` first.'));
      return 1;
    }
  }

  const missing = targets.filter((t) => !fs.existsSync(t));
  if (missing.length) {
    ui.out(style.red(`File not found: ${missing.map((m) => path.relative(PATHS.root, m)).join(', ')}`));
    return 1;
  }

  const index = new catalogMod.CatalogIndex(catalogMod.load());
  const results = targets.map((t) =>
    verifyModel(fs.readFileSync(t, 'utf8'), index, { name: path.relative(PATHS.root, t) })
  );

  if (flags.json) {
    process.stdout.write(JSON.stringify(results.length === 1 ? results[0] : results, null, 2) + '\n');
  } else if (flags.quiet) {
    for (const r of results) {
      ui.out(`${r.name}: ${scorecard.verdictLine(r)}`);
    }
  } else {
    ui.banner(`verifying against ${ui.fmtCount(index.datasets.length)} real datasets`);
    for (const r of results) scorecard.render(r);
  }

  const bad = results.some((r) =>
    flags.strict ? !r.summary.grounded || r.summary.orphanedRefs > 0 : !r.summary.grounded
  );
  return bad ? 2 : 0;
}

/** With no arguments, verify whatever the last run produced. */
function defaultTargets() {
  const candidates = [
    path.join(PATHS.examples, 'ungrounded_model.sql'),
    path.join(PATHS.examples, 'grounded_model.sql'),
  ];
  const marts = fs.existsSync(PATHS.marts)
    ? fs.readdirSync(PATHS.marts).filter((f) => f.endsWith('.sql')).map((f) => path.join(PATHS.marts, f))
    : [];
  return [...marts, ...candidates].filter((f) => fs.existsSync(f));
}

module.exports = verify;
