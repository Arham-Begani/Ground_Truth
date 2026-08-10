'use strict';
// Builds the self-contained HTML side-by-side report from whatever the last
// runs produced.

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const ui = require('../ui');
const { style, GLYPH } = ui;
const { PATHS, ensureDir, loadEnv, readPrompt } = require('../config');
const catalogMod = require('../catalog');
const { verifyModel } = require('../verify');
const { buildHtml } = require('../report');

async function report({ flags = {} }) {
  const index = new catalogMod.CatalogIndex(catalogMod.load());

  const groundedPath = path.join(PATHS.examples, 'grounded_model.sql');
  const ungroundedPath = path.join(PATHS.examples, 'ungrounded_model.sql');

  const grounded = fs.existsSync(groundedPath)
    ? verifyModel(fs.readFileSync(groundedPath, 'utf8'), index, { name: 'grounded_model.sql' })
    : null;
  const ungrounded = fs.existsSync(ungroundedPath)
    ? verifyModel(fs.readFileSync(ungroundedPath, 'utf8'), index, { name: 'ungrounded_model.sql' })
    : null;

  if (!grounded && !ungrounded) {
    ui.out(style.red('No generated models found in examples/.'));
    ui.out(style.gray('Run `groundtruth demo` (or `groundtruth run both`) first.'));
    return 1;
  }

  let prompt = '';
  try {
    prompt = readPrompt();
  } catch {
    /* prompt file is optional for the report */
  }
  let gmsUrl = '';
  try {
    gmsUrl = loadEnv().gmsUrl;
  } catch {
    /* the report does not need credentials */
  }

  const html = buildHtml({
    grounded,
    ungrounded,
    meta: {
      prompt,
      gmsUrl,
      groundedStats: readRunStats('grounded'),
      ungroundedStats: readRunStats('ungrounded'),
    },
  });

  ensureDir(PATHS.examples);
  fs.writeFileSync(PATHS.report, html);
  const rel = path.relative(PATHS.root, PATHS.report);
  ui.out();
  ui.out(
    '  ' +
      style.green(GLYPH.pass) +
      ' report written ' +
      style.bold(rel) +
      style.gray(`  (${ui.fmtBytes(Buffer.byteLength(html))}, self-contained)`)
  );
  ui.out('  ' + style.gray(pathToFileUrl(PATHS.report)));
  ui.out();

  if (flags.open) openInBrowser(PATHS.report);
  return 0;
}

/**
 * Run stats, preferring what `groundtruth run` recorded. Falls back to
 * re-parsing the raw stream-json log, so a report can still be built from a run
 * performed before this command existed (or by the shell scripts directly).
 */
function readRunStats(mode) {
  const p = path.join(PATHS.state, `run-${mode}.json`);
  if (fs.existsSync(p)) {
    try {
      return JSON.parse(fs.readFileSync(p, 'utf8'));
    } catch {
      /* fall through to the log */
    }
  }
  return statsFromLog(path.join(PATHS.logs, `${mode}_run.jsonl`), mode);
}

function statsFromLog(logPath, mode) {
  if (!fs.existsSync(logPath)) return null;
  const { classifyEvent, describeInput } = require('../runner');
  const calls = [];
  const byId = new Map();
  let datahubCalls = 0;
  let metadataBytes = 0;
  let durationMs = null;
  let costUsd = null;
  let turns = null;

  for (const line of fs.readFileSync(logPath, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    const classified = classifyEvent(obj);
    if (!classified) continue;
    for (const ev of Array.isArray(classified) ? classified : [classified]) {
      if (ev.kind === 'tool_use') {
        const isDataHub = ev.name.startsWith('mcp__datahub__');
        if (isDataHub) datahubCalls++;
        const entry = {
          name: ev.name.replace(/^mcp__datahub__/, ''),
          isDataHub,
          arg: describeInput(ev.name, ev.input),
          bytes: 0,
        };
        byId.set(ev.id, entry);
        calls.push(entry);
      } else if (ev.kind === 'tool_result') {
        const entry = byId.get(ev.id);
        if (entry) {
          entry.bytes = ev.bytes;
          if (entry.isDataHub && !ev.isError) metadataBytes += ev.bytes;
        }
      } else if (ev.kind === 'result') {
        durationMs = ev.durationMs;
        costUsd = ev.costUsd;
        turns = ev.turns;
      }
    }
  }
  if (calls.length === 0) return null;
  return { mode, datahubCalls, metadataBytes, durationMs, costUsd, turns, calls, fromLog: true };
}

function pathToFileUrl(p) {
  return 'file:///' + path.resolve(p).replace(/\\/g, '/');
}

function openInBrowser(file) {
  const cmd =
    process.platform === 'win32' ? 'cmd' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', file] : [file];
  try {
    spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } catch {
    /* opening a browser is a convenience, never a failure */
  }
}

module.exports = report;
module.exports.readRunStats = readRunStats;
