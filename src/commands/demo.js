'use strict';
// The whole pitch in one command: ungrounded first (so the hallucination lands
// before the fix), then grounded, then the comparison and the report.

const fs = require('fs');
const path = require('path');
const ui = require('../ui');
const { style } = ui;
const { PATHS } = require('../config');
const catalogMod = require('../catalog');
const { verifyModel } = require('../verify');
const scorecard = require('../scorecard');
const runCmd = require('./run');
const reportCmd = require('./report');
const { readPrompt } = require('../config');

async function demo({ flags = {} }) {
  const prompt = readPrompt(flags.prompt ? path.resolve(String(flags.prompt)) : PATHS.demoPrompt);

  // Ordering is deliberate — the demo argument is "watch it guess, then watch it
  // check". Reversing it gives away the answer first.
  await runCmd.runUngrounded(prompt, { ...flags, 'no-verify': true });
  await runCmd.runGrounded(prompt, { ...flags, 'no-verify': true });

  const index = new catalogMod.CatalogIndex(catalogMod.load());
  const load = (file, name) =>
    fs.existsSync(file) ? verifyModel(fs.readFileSync(file, 'utf8'), index, { name }) : null;

  const grounded = load(path.join(PATHS.examples, 'grounded_model.sql'), 'grounded_model.sql');
  const ungrounded = load(path.join(PATHS.examples, 'ungrounded_model.sql'), 'ungrounded_model.sql');

  const stats = (mode) => reportCmd.readRunStats(mode) || {};
  if (grounded) grounded.datahubCalls = stats('grounded').datahubCalls ?? 0;
  if (ungrounded) ungrounded.datahubCalls = stats('ungrounded').datahubCalls ?? 0;

  ui.out();
  scorecard.renderComparison(grounded, ungrounded);

  await reportCmd({ flags });

  if (grounded && !grounded.summary.grounded) {
    ui.out('  ' + style.yellow('Note: the grounded run still has unverified references — see the scorecard above.'));
    ui.out();
    return 2;
  }
  return 0;
}

module.exports = demo;
