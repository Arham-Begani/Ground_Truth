'use strict';
// Launches the configured MCP server and completes a real JSON-RPC handshake.
//
// The spec calls the MCP connection the go/no-go checkpoint, so checking that
// `uvx` exists on PATH is not enough — the server can be perfectly installed and
// still fail to come up inside the agent's startup window. This performs the
// same initialize/tools-list exchange the agent would, and reports how long it
// took, because startup latency is the actual failure mode here.

const { spawn } = require('child_process');

const DEFAULT_TIMEOUT_MS = 60000;

/**
 * @returns {Promise<{ok, tools, elapsedMs, serverInfo, error, stderr}>}
 */
function probeMcpServer(serverConfig, { timeoutMs = DEFAULT_TIMEOUT_MS, env = process.env } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    let settled = false;
    let stderr = '';
    let buffer = '';
    let child;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child?.kill();
      } catch {
        /* already gone */
      }
      resolve({ elapsedMs: Date.now() - started, stderr: stderr.slice(-2000), ...result });
    };

    const timer = setTimeout(
      () =>
        finish({
          ok: false,
          error: `server did not complete a handshake within ${timeoutMs}ms`,
          tools: [],
        }),
      timeoutMs
    );

    try {
      child = spawn(serverConfig.command, serverConfig.args || [], {
        env: { ...env, ...(serverConfig.env || {}) },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (err) {
      return finish({ ok: false, error: err.message, tools: [] });
    }

    child.on('error', (err) => finish({ ok: false, error: err.message, tools: [] }));
    child.on('close', () =>
      finish({ ok: false, error: 'server exited before completing the handshake', tools: [] })
    );

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => {
      stderr += d;
      if (stderr.length > 20000) stderr = stderr.slice(-20000);
    });

    const send = (msg) => {
      try {
        child.stdin.write(JSON.stringify(msg) + '\n');
      } catch {
        /* the close handler reports this */
      }
    };

    let serverInfo = null;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id === 1 && msg.result) {
          serverInfo = msg.result.serverInfo || null;
          send({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
          send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
        } else if (msg.id === 2) {
          if (msg.error) {
            finish({ ok: false, error: msg.error.message || 'tools/list failed', tools: [], serverInfo });
          } else {
            finish({
              ok: true,
              tools: (msg.result?.tools || []).map((t) => t.name),
              serverInfo,
            });
          }
        }
      }
    });

    // The server only reads stdin once its imports finish; writing early is
    // fine because the pipe buffers until then.
    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'groundtruth-check', version: '1' },
      },
    });
  });
}

/** Expands ${VAR} placeholders in an MCP server's env block. */
function resolveServerEnv(serverConfig, vars) {
  const resolved = {};
  for (const [k, v] of Object.entries(serverConfig.env || {})) {
    resolved[k] = String(v).replace(/\$\{(\w+)\}/g, (_, name) => vars[name] ?? '');
  }
  return { ...serverConfig, env: resolved };
}

module.exports = { probeMcpServer, resolveServerEnv, DEFAULT_TIMEOUT_MS };
