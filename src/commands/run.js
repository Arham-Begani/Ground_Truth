'use strict';
// The generation loop, both paths.
//
//   grounded   — agent gets the DataHub MCP server and is told to look first
//   ungrounded — same prompt, no tools, no MCP, run from a neutral directory so
//                it cannot read this repo (whose README and generated model both
//                leak the real schema) and accidentally look grounded

const fs = require('fs');
const os = require('os');
const path = require('path');
const ui = require('../ui');
const { style, GLYPH } = ui;
const { PATHS, loadEnv, resolveClaudeBin, resolveMcpConfig, readPrompt, ensureDir } = require('../config');
const { runAgent, collectText, describeInput } = require('../runner');
const catalogMod = require('../catalog');
const { verifyModel } = require('../verify');
const scorecard = require('../scorecard');

// Every read tool the DataHub MCP server exposes. Listing all of them keeps the
// agent from stalling on a permission prompt mid-run for one it happens to try.
const DATAHUB_TOOLS = [
  'mcp__datahub__search',
  'mcp__datahub__get_entities',
  'mcp__datahub__list_schema_fields',
  'mcp__datahub__get_lineage',
  'mcp__datahub__get_lineage_paths_between',
  'mcp__datahub__get_dataset_queries',
  'mcp__datahub__search_documents',
  'mcp__datahub__grep_documents',
];

const GROUNDING_INSTRUCTION = `
Before writing any SQL, query DataHub via the datahub MCP tools to establish the
real schema: find the relevant datasets, list their actual schema fields, and
confirm the join keys. Reference only tables and columns you have confirmed
exist. If the shape you were asked for does not exist in the warehouse, model
what IS there and say so in a comment at the top of the file.`.trim();

const UNGROUNDED_INSTRUCTION = `
You have no access to any real schema, filesystem, or tools of any kind - do not
attempt to look anything up. Just assume reasonable e-commerce table/column names
from general knowledge and output the SQL directly in your answer now.`.trim();

async function run({ args = [], flags = {} }) {
  const mode = (args[0] || 'grounded').toLowerCase();
  if (!['grounded', 'ungrounded', 'both'].includes(mode)) {
    ui.out(style.red(`Unknown mode "${mode}". Expected: grounded | ungrounded | both`));
    return 1;
  }

  const promptPath = flags.prompt ? path.resolve(String(flags.prompt)) : PATHS.demoPrompt;
  const prompt = readPrompt(promptPath);

  if (mode === 'both') {
    const u = await runUngrounded(prompt, flags);
    const g = await runGrounded(prompt, flags);
    return u === 0 && g === 0 ? 0 : 1;
  }
  return mode === 'grounded' ? runGrounded(prompt, flags) : runUngrounded(prompt, flags);
}

/** Shared: the resolved Claude binary, or a clear failure. */
function claudeOrThrow() {
  const claude = resolveClaudeBin();
  if (!claude.path) {
    throw new Error(
      'Could not find the Claude Code CLI. Install it, or set CLAUDE_BIN to its absolute path. ' +
        'Run `groundtruth check` for details.'
    );
  }
  return claude.path;
}

async function runGrounded(prompt, flags) {
  ui.banner('grounded run — querying DataHub before generating');

  const cfg = loadEnv({ required: true });
  const claudeBin = claudeOrThrow();
  const mcp = resolveMcpConfig();
  if (!fs.existsSync(mcp.path)) {
    throw new Error(`MCP config not found at ${mcp.path}`);
  }

  // Run in a sandbox containing nothing but an empty dbt scaffold.
  //
  // This repo holds a catalog snapshot, a previously generated model, and a
  // README that spells out the real schema. An agent with filesystem access
  // could read any of those and produce a correct-looking model without ever
  // querying DataHub — which is exactly the failure this project exists to
  // disprove. Restricting tools is not enough (--allowedTools governs approval,
  // not availability), so the fix is to leave nothing on disk to find.
  const sandbox = makeSandbox();

  ui.out('  ' + ui.kv('prompt', style.italic(ui.truncate(prompt.replace(/\s+/g, ' '), ui.termWidth() - 30))));
  ui.out('  ' + ui.kv('mcp config', path.basename(mcp.path) + (mcp.isLocalOverride ? style.gray('  (local override)') : '')));
  ui.out('  ' + ui.kv('metadata source', cfg.gmsUrl));
  ui.out('  ' + ui.kv('workspace', style.gray(sandbox + '  (empty dbt scaffold)')));
  ui.out();

  ensureDir(PATHS.logs);
  const logPath = path.join(PATHS.logs, 'grounded_run.jsonl');

  let result;
  try {
    result = await runAgent({
      claudeBin,
      args: [
        '-p',
        `${prompt}\n\n${GROUNDING_INSTRUCTION}`,
        '--mcp-config',
        mcp.path,
        '--strict-mcp-config',
        '--allowedTools',
        [...DATAHUB_TOOLS, 'Write', 'Edit', 'Read', 'Glob'].join(','),
        '--permission-mode',
        'acceptEdits',
        '--output-format',
        'stream-json',
        '--verbose',
      ],
      cwd: sandbox,
      env: {
        ...process.env,
        // The MCP server reads its DataHub credentials from the environment.
        DATAHUB_GMS_URL: cfg.gmsUrl,
        DATAHUB_GMS_TOKEN: cfg.gmsToken,
        // The server unpacks ~120 packages and imports the DataHub SDK before it
        // speaks stdio — 13-30s cold. The default MCP startup budget is shorter
        // than that, which surfaces as a silent status:"failed" and a run that
        // never queries anything at all.
        MCP_TIMEOUT: process.env.MCP_TIMEOUT || '60000',
      },
      logPath,
      label: 'grounded',
    });
  } catch (err) {
    fs.rmSync(sandbox, { recursive: true, force: true });
    throw err;
  }

  ui.out();
  printRunSummary(result, { logPath, mode: 'grounded' });

  // Provenance is a separate claim from correctness. A model can reference only
  // real tables and still not be grounded — it could have guessed well, or read
  // the answer from somewhere. Saying "GROUNDED" on a run that never queried
  // DataHub would be the exact failure this project is about.
  if (result.stats.datahubCalls === 0) {
    ui.out();
    ui.out(
      '  ' +
        style.chip(style.BG.red, ' NOT GROUNDED ') +
        '  ' +
        style.red('the agent made zero DataHub queries.')
    );
    if (result.stats.mcpStatus !== 'connected') {
      ui.out(
        '    ' +
          style.gray(`The datahub MCP server reported status "${result.stats.mcpStatus}" — it never came up.`)
      );
      ui.out('    ' + style.yellow('Run `groundtruth check` — it now probes the MCP server directly.'));
    } else {
      ui.out('    ' + style.gray('The MCP server connected but the agent did not use it.'));
    }
    ui.out(
      '    ' +
        style.gray('Whatever was generated is NOT evidence of grounding, however well it verifies.')
    );
    ui.out();
    // Discard the output rather than harvesting it: writing an unattributable
    // model into the repo is how a broken run quietly becomes a green demo.
    fs.rmSync(sandbox, { recursive: true, force: true });
    saveRunStats('grounded', result, null);
    return 1;
  }

  // Move whatever the agent produced in the sandbox back into the repo.
  const harvested = harvestSandbox(sandbox);
  fs.rmSync(sandbox, { recursive: true, force: true });

  const modelPath = harvested.find((f) => f.endsWith('.sql')) || null;
  if (!modelPath) {
    ui.out('  ' + style.yellow(GLYPH.warn) + ' ' + style.yellow('No .sql file was written by this run.'));
    saveRunStats('grounded', result, null);
    return 1;
  }

  for (const f of harvested) {
    ui.out('  ' + style.green(GLYPH.pass) + ' wrote ' + style.gray(path.relative(PATHS.root, f)));
  }
  ensureDir(PATHS.examples);
  const snapshotPath = path.join(PATHS.examples, 'grounded_model.sql');
  fs.copyFileSync(modelPath, snapshotPath);
  saveRunStats('grounded', result, modelPath);

  if (!flags['no-verify']) {
    return verifyWritten(snapshotPath, 'grounded', flags, {
      datahubCalls: result.stats.datahubCalls,
      metadataBytes: result.stats.metadataBytes,
    });
  }
  return result.exitCode === 0 ? 0 : 1;
}

/**
 * A throwaway workspace holding only an empty dbt project, so the agent has
 * somewhere valid to write but nothing to read.
 */
function makeSandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'groundtruth-sandbox-'));
  fs.mkdirSync(path.join(dir, 'dbt_project', 'models', 'marts'), { recursive: true });
  // Copy the project definition only — it declares no schema, so it leaks nothing.
  const projectYml = path.join(PATHS.root, 'dbt_project', 'dbt_project.yml');
  if (fs.existsSync(projectYml)) {
    fs.copyFileSync(projectYml, path.join(dir, 'dbt_project', 'dbt_project.yml'));
  }
  return dir;
}

/** Copies files the agent created under the sandbox's marts dir into the repo. */
function harvestSandbox(sandbox) {
  const from = path.join(sandbox, 'dbt_project', 'models', 'marts');
  if (!fs.existsSync(from)) return [];
  ensureDir(PATHS.marts);
  const copied = [];
  for (const entry of fs.readdirSync(from)) {
    const src = path.join(from, entry);
    if (!fs.statSync(src).isFile()) continue;
    const dest = path.join(PATHS.marts, entry);
    fs.copyFileSync(src, dest);
    copied.push(dest);
  }
  // .sql first, so callers can take [0] as "the model".
  return copied.sort((a, b) => (a.endsWith('.sql') ? -1 : 1) - (b.endsWith('.sql') ? -1 : 1));
}

async function runUngrounded(prompt, flags) {
  ui.banner('ungrounded run — same prompt, no metadata at all');

  const claudeBin = claudeOrThrow();
  // A neutral cwd matters: this repo's README spells out the real schema, so an
  // agent allowed to read it would look grounded for the wrong reason.
  const neutralDir = fs.mkdtempSync(path.join(os.tmpdir(), 'groundtruth-neutral-'));
  const emptyMcp = path.join(neutralDir, 'empty-mcp.json');
  fs.writeFileSync(emptyMcp, JSON.stringify({ mcpServers: {} }));

  ui.out('  ' + ui.kv('prompt', style.italic(ui.truncate(prompt.replace(/\s+/g, ' '), ui.termWidth() - 30))));
  ui.out('  ' + ui.kv('tools', style.red('none')));
  ui.out('  ' + ui.kv('working dir', style.gray(neutralDir + '  (isolated)')));
  ui.out();

  ensureDir(PATHS.logs);
  const logPath = path.join(PATHS.logs, 'ungrounded_run.jsonl');

  let result;
  try {
    result = await runAgent({
      claudeBin,
      args: [
        '-p',
        `${prompt}\n\n${UNGROUNDED_INSTRUCTION}`,
        '--tools',
        '',
        '--mcp-config',
        emptyMcp,
        '--strict-mcp-config',
        '--output-format',
        'stream-json',
        '--verbose',
      ],
      cwd: neutralDir,
      env: process.env,
      logPath,
      label: 'ungrounded',
    });
  } finally {
    fs.rmSync(neutralDir, { recursive: true, force: true });
  }

  const text = collectText(result.events);
  ensureDir(PATHS.examples);
  const outPath = path.join(PATHS.examples, 'ungrounded_model.sql');
  fs.writeFileSync(outPath, text + '\n');

  ui.out();
  printRunSummary(result, { logPath, mode: 'ungrounded' });
  ui.out(
    '  ' + style.green(GLYPH.pass) + ' output captured ' + style.gray(path.relative(PATHS.root, outPath))
  );
  saveRunStats('ungrounded', result, outPath);

  if (!flags['no-verify']) {
    // Exit code is intentionally ignored here: a hallucinating ungrounded run is
    // the expected result, not a failure of this command.
    await verifyWritten(outPath, 'ungrounded', flags, { datahubCalls: 0, metadataBytes: 0 });
    return 0;
  }
  return 0;
}

/** Verifies a freshly written model and prints the scorecard. */
async function verifyWritten(file, label, flags, provenance) {
  let index;
  try {
    index = new catalogMod.CatalogIndex(catalogMod.load());
  } catch (e) {
    ui.out();
    ui.out('  ' + style.yellow(GLYPH.warn) + ' ' + style.yellow(`Skipping verification: ${e.message}`));
    return 0;
  }
  const result = verifyModel(fs.readFileSync(file, 'utf8'), index, { name: path.basename(file) });
  ui.out();
  scorecard.render(result, { showVerified: label === 'grounded', provenance });
  return result.summary.grounded ? 0 : 2;
}

function printRunSummary(result, { logPath, mode }) {
  const s = result.stats;
  const bits = [
    ui.kv('DataHub queries', s.datahubCalls > 0 ? style.cyan(style.bold(String(s.datahubCalls))) : style.gray('0')),
    ui.kv('metadata retrieved', s.metadataBytes ? style.bold(ui.fmtBytes(s.metadataBytes)) : style.gray('none')),
    ui.kv('turns', String(s.turns ?? '—')),
    ui.kv('duration', ui.fmtMs(s.durationMs)),
    ui.kv('cost', s.costUsd != null ? `$${s.costUsd.toFixed(4)}` : '—'),
    ui.kv('raw log', style.gray(path.relative(PATHS.root, logPath))),
  ];
  if (s.toolBreakdown.size) {
    const breakdown = [...s.toolBreakdown.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([n, c]) => `${n}×${c}`)
      .join('  ');
    bits.push(ui.kv('tools used', style.gray(breakdown)));
  }
  ui.panel(`${mode} run`, bits, { color: style.gray });
}

/** Persisted so `report` can describe runs it did not itself perform. */
function saveRunStats(mode, result, modelPath) {
  ensureDir(PATHS.state);
  const s = result.stats;
  const calls = [];
  const byId = new Map();
  for (const ev of result.events) {
    if (ev.kind === 'tool_use') {
      const entry = {
        name: ev.name.replace(/^mcp__datahub__/, ''),
        isDataHub: ev.name.startsWith('mcp__datahub__'),
        arg: describeInput(ev.name, ev.input),
        bytes: 0,
      };
      byId.set(ev.id, entry);
      calls.push(entry);
    } else if (ev.kind === 'tool_result' && byId.has(ev.id)) {
      byId.get(ev.id).bytes = ev.bytes;
    }
  }
  const payload = {
    mode,
    at: new Date().toISOString(),
    datahubCalls: s.datahubCalls,
    otherCalls: s.otherCalls,
    metadataBytes: s.metadataBytes,
    turns: s.turns,
    costUsd: s.costUsd,
    durationMs: s.durationMs,
    errors: s.errors,
    model: s.model,
    mcpStatus: s.mcpStatus,
    modelPath: modelPath ? path.relative(PATHS.root, modelPath) : null,
    calls,
  };
  fs.writeFileSync(path.join(PATHS.state, `run-${mode}.json`), JSON.stringify(payload, null, 2));
}

module.exports = run;
module.exports.runGrounded = runGrounded;
module.exports.runUngrounded = runUngrounded;
