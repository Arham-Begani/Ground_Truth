'use strict';
// Preflight. Every check reports what it found AND how to fix it, because the
// spec's own go/no-go checkpoint is "can we reach DataHub" — this is that
// checkpoint, automated.

const fs = require('fs');
const path = require('path');
const ui = require('../ui');
const { style } = ui;
const cfgMod = require('../config');
const { PATHS, loadEnv, resolveClaudeBin, resolveMcpConfig, whichSync, gitInfo } = cfgMod;
const { DataHubClient } = require('../datahub');
const catalogMod = require('../catalog');
const { probeMcpServer, resolveServerEnv } = require('../mcpprobe');

async function check({ flags = {} } = {}) {
  ui.banner('preflight');
  const flagsSkipProbe = () => Boolean(flags['skip-probe']);

  const results = [];
  const add = (state, label, detail, fix) => {
    results.push({ state, label, detail, fix });
    ui.out('  ' + ui.statusLine(state, label, detail));
    if (fix && state !== 'pass') ui.out('      ' + style.yellow(fix));
  };

  // --- Environment -------------------------------------------------------
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  add(
    nodeMajor >= 18 ? 'pass' : 'fail',
    'node >= 18',
    `v${process.versions.node}`,
    nodeMajor >= 18 ? null : 'Install Node 18 or newer.'
  );

  let cfg;
  try {
    cfg = loadEnv();
  } catch (e) {
    cfg = { envFileFound: false, gmsUrl: 'http://localhost:8080', gmsToken: '' };
  }
  add(
    cfg.envFileFound ? 'pass' : 'warn',
    '.env present',
    cfg.envFileFound ? path.relative(PATHS.root, PATHS.env) : 'not found',
    cfg.envFileFound ? null : 'cp .env.example .env'
  );
  add(
    cfg.gmsToken ? 'pass' : 'fail',
    'DATAHUB_GMS_TOKEN set',
    cfg.gmsToken ? `${cfg.gmsToken.slice(0, 6)}… (${cfg.gmsToken.length} chars)` : 'empty',
    cfg.gmsToken ? null : 'Get a token at http://localhost:9002 -> Settings -> Access Tokens, put it in .env'
  );

  // --- DataHub -----------------------------------------------------------
  const client = new DataHubClient(cfg);
  let gmsUp = false;
  try {
    const h = await client.health();
    gmsUp = h.ok;
    add(
      h.ok ? 'pass' : 'fail',
      'DataHub GMS reachable',
      `${cfg.gmsUrl} -> HTTP ${h.status}`,
      h.ok ? null : 'Start it with: datahub docker quickstart'
    );
  } catch (e) {
    add('fail', 'DataHub GMS reachable', e.message, 'Start it with: datahub docker quickstart');
  }

  let datasetTotal = 0;
  if (gmsUp && cfg.gmsToken) {
    try {
      const who = await client.whoami();
      add('pass', 'token accepted', `authenticated as ${who || 'unknown'}`);
      datasetTotal = await client.countDatasets();
      add(
        datasetTotal > 0 ? 'pass' : 'warn',
        'datasets ingested',
        `${ui.fmtCount(datasetTotal)} datasets in the graph`,
        datasetTotal > 0 ? null : 'Load the sample data: datahub datapack load showcase-ecommerce'
      );
    } catch (e) {
      add('fail', 'token accepted', e.message, 'Generate a fresh Personal Access Token and update .env');
    }
  } else {
    add('skip', 'token accepted', 'skipped — GMS unreachable or token missing');
    add('skip', 'datasets ingested', 'skipped');
  }

  // --- Local catalog snapshot -------------------------------------------
  if (fs.existsSync(PATHS.catalog)) {
    try {
      const snap = catalogMod.load();
      const drift =
        datasetTotal > 0 && Math.abs(datasetTotal - snap.datasetCount) > 0
          ? ` — live graph now reports ${ui.fmtCount(datasetTotal)}, snapshot may be stale`
          : '';
      add(
        drift ? 'warn' : 'pass',
        'catalog snapshot',
        `${ui.fmtCount(snap.datasetCount)} datasets, ${ui.fmtCount(snap.columnCount)} columns${drift}`,
        drift ? 'groundtruth catalog --refresh' : null
      );
    } catch (e) {
      add('warn', 'catalog snapshot', e.message, 'groundtruth catalog --refresh');
    }
  } else {
    add('warn', 'catalog snapshot', 'not captured yet', 'groundtruth catalog');
  }

  // --- Agent toolchain ---------------------------------------------------
  const claude = resolveClaudeBin();
  add(
    claude.path ? 'pass' : 'fail',
    'Claude Code CLI',
    claude.path ? `${claude.path} (${claude.source})` : 'not found',
    claude.path ? null : 'Install the Claude Code CLI, or set CLAUDE_BIN to its absolute path.'
  );

  const mcp = resolveMcpConfig();
  let serverConfig = null;
  let mcpOk = fs.existsSync(mcp.path);
  let uvxNote = '';
  if (mcpOk) {
    try {
      const parsed = JSON.parse(fs.readFileSync(mcp.path, 'utf8'));
      const server = parsed.mcpServers?.datahub;
      if (!server) {
        mcpOk = false;
        uvxNote = 'no "datahub" server defined';
      } else {
        const cmd = server.command;
        const resolved = path.isAbsolute(cmd) ? (cfgMod.isExecutable(cmd) ? cmd : null) : whichSync(cmd);
        uvxNote = resolved
          ? `${path.basename(mcp.path)} -> ${cmd}`
          : `${path.basename(mcp.path)} -> "${cmd}" NOT resolvable`;
        if (!resolved) mcpOk = false;
        else serverConfig = resolveServerEnv(server, { DATAHUB_GMS_URL: cfg.gmsUrl, DATAHUB_GMS_TOKEN: cfg.gmsToken });
      }
    } catch (e) {
      mcpOk = false;
      uvxNote = `unparseable: ${e.message}`;
    }
  }
  add(
    mcpOk ? 'pass' : 'fail',
    'DataHub MCP config',
    uvxNote || 'missing',
    mcpOk
      ? null
      : 'Copy mcp-config.json to mcp-config.local.json (gitignored) and set "command" to the absolute path of uvx.'
  );

  // The real go/no-go: can the server actually complete a handshake, and how
  // long does it take? A server that works but starts slowly still fails inside
  // the agent, silently, so the latency is part of the check.
  if (serverConfig && !flagsSkipProbe()) {
    const spinner = new ui.Spinner('starting the DataHub MCP server (cold start can take ~15s)…').start();
    let probe;
    try {
      probe = await probeMcpServer(serverConfig, { timeoutMs: Number(process.env.MCP_TIMEOUT) || 60000 });
    } finally {
      spinner.stop();
    }
    const secs = (probe.elapsedMs / 1000).toFixed(1);
    if (probe.ok) {
      const dhTools = probe.tools.filter((t) => !t.startsWith('_'));
      const slow = probe.elapsedMs > 25000;
      add(
        slow ? 'warn' : 'pass',
        'MCP server handshake',
        `${dhTools.length} tools in ${secs}s` +
          (probe.serverInfo ? ` (${probe.serverInfo.name} v${probe.serverInfo.version})` : ''),
        slow
          ? 'Slow cold start — Groundtruth sets MCP_TIMEOUT=60000 for its own runs, but raise it further if runs still show status "failed".'
          : null
      );
    } else {
      const hint = /timeout|within/.test(probe.error || '')
        ? 'Raise the startup budget: set MCP_TIMEOUT=120000 in your environment, then retry.'
        : 'Run the server by hand to see the error: uvx mcp-server-datahub@latest';
      add('fail', 'MCP server handshake', `${probe.error} (after ${secs}s)`, hint);
      const errLine = (probe.stderr || '')
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => /error|traceback|refused|unauthor/i.test(l))
        .slice(-1)[0];
      if (errLine) ui.out('      ' + style.gray(ui.truncate(errLine, ui.termWidth() - 10)));
    }
  } else if (serverConfig) {
    add('skip', 'MCP server handshake', 'skipped (--skip-probe)');
  }

  // --- Git / PR path -----------------------------------------------------
  const git = gitInfo();
  add(
    git.isRepo ? 'pass' : 'warn',
    'git repository',
    git.isRepo ? `branch ${git.branch}${git.remote ? ` -> ${git.remote}` : ' (no origin remote)'}` : 'not a git repo',
    git.isRepo ? null : 'The PR step needs a git repo with an origin remote.'
  );
  const gh = whichSync('gh');
  add(
    gh ? 'pass' : 'warn',
    'GitHub CLI (gh)',
    gh || 'not found',
    gh ? null : 'Optional — without it, `groundtruth pr` pushes the branch and you open the PR by hand.'
  );

  // --- Verdict -----------------------------------------------------------
  const failed = results.filter((r) => r.state === 'fail');
  const warned = results.filter((r) => r.state === 'warn');
  ui.out();
  if (failed.length === 0 && warned.length === 0) {
    ui.out('  ' + style.chip(style.BG.green, ' READY ') + '  ' + style.gray('everything checks out.'));
  } else if (failed.length === 0) {
    ui.out(
      '  ' +
        style.chip(style.BG.yellow, ' READY* ') +
        '  ' +
        style.gray(`${warned.length} warning${warned.length === 1 ? '' : 's'} — the core loop will still run.`)
    );
  } else {
    ui.out(
      '  ' +
        style.chip(style.BG.red, ' BLOCKED ') +
        '  ' +
        style.gray(`${failed.length} blocking issue${failed.length === 1 ? '' : 's'} above.`)
    );
  }
  ui.out();
  return failed.length ? 1 : 0;
}

module.exports = check;
