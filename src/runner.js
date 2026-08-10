'use strict';
// Spawns the Claude Code CLI in headless mode and turns its stream-json output
// into a readable live view.
//
// The previous version of this was `claude ... | tee log.jsonl`, which scrolls
// several thousand lines of raw JSON past the viewer. The interesting signal —
// which DataHub tools were called, with what arguments, and how much real
// metadata came back — was buried in it. This surfaces exactly that.

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const ui = require('./ui');
const { style, GLYPH } = ui;

const DATAHUB_TOOL_RE = /^mcp__datahub__(.+)$/;

/** Parses one stream-json line into a normalized event, or null to ignore. */
function classifyEvent(obj) {
  if (!obj || typeof obj !== 'object') return null;

  if (obj.type === 'system' && obj.subtype === 'init') {
    return {
      kind: 'init',
      model: obj.model,
      cwd: obj.cwd,
      sessionId: obj.session_id,
      mcpServers: obj.mcp_servers || [],
      tools: obj.tools || [],
    };
  }

  if (obj.type === 'assistant') {
    const events = [];
    for (const c of obj.message?.content || []) {
      if (c.type === 'tool_use') {
        events.push({ kind: 'tool_use', id: c.id, name: c.name, input: c.input || {} });
      } else if (c.type === 'text' && c.text?.trim()) {
        events.push({ kind: 'text', text: c.text.trim() });
      }
    }
    return events.length ? events : null;
  }

  if (obj.type === 'user') {
    const content = obj.message?.content;
    if (!Array.isArray(content)) return null;
    const events = [];
    for (const c of content) {
      if (c.type === 'tool_result') {
        const text =
          typeof c.content === 'string'
            ? c.content
            : Array.isArray(c.content)
              ? c.content.map((p) => p.text || '').join('')
              : JSON.stringify(c.content ?? '');
        events.push({
          kind: 'tool_result',
          id: c.tool_use_id,
          isError: Boolean(c.is_error) || /^Error:/.test(text),
          bytes: text.length,
          preview: text.slice(0, 400),
        });
      }
    }
    return events.length ? events : null;
  }

  if (obj.type === 'result') {
    return {
      kind: 'result',
      isError: Boolean(obj.is_error),
      subtype: obj.subtype,
      durationMs: obj.duration_ms,
      turns: obj.num_turns,
      costUsd: obj.total_cost_usd,
      usage: obj.usage || null,
    };
  }

  return null;
}

/** Short, human-readable summary of a tool call's arguments. */
function describeInput(name, input) {
  if (input.query) return String(input.query);
  if (input.urn) return shortUrn(input.urn);
  if (Array.isArray(input.urns)) {
    return input.urns.length === 1 ? shortUrn(input.urns[0]) : `${input.urns.length} entities`;
  }
  if (input.file_path) return path.basename(input.file_path);
  if (input.pattern) return String(input.pattern);
  const keys = Object.keys(input);
  return keys.length ? `${keys[0]}=${JSON.stringify(input[keys[0]]).slice(0, 40)}` : '';
}

function shortUrn(urn) {
  const m = /urn:li:dataset:\(urn:li:dataPlatform:([^,]+),(.+),([^,)]+)\)/.exec(urn || '');
  if (!m) return String(urn).slice(0, 60);
  const parts = m[2].split('.');
  return `${m[1]}:${parts.slice(-2).join('.')}`;
}

/**
 * Runs the agent, rendering progress as it goes.
 *
 * @returns {Promise<{exitCode, events, stats, logPath}>}
 */
function runAgent({ claudeBin, args, cwd, env, logPath, label, quiet = false }) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const stats = {
      datahubCalls: 0,
      otherCalls: 0,
      writes: [],
      metadataBytes: 0,
      errors: 0,
      model: null,
      mcpStatus: null,
      turns: null,
      costUsd: null,
      durationMs: null,
      toolBreakdown: new Map(),
    };
    const events = [];
    const pending = new Map();
    let logStream = null;
    if (logPath) {
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      logStream = fs.createWriteStream(logPath);
    }

    const child = spawn(claudeBin, args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const spinner = quiet ? null : new ui.Spinner(`${label}: starting agent…`).start();
    const emit = (line) => {
      if (quiet) return;
      if (spinner) spinner.clear();
      ui.out(line);
      if (spinner) spinner.start();
    };

    let buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (logStream) logStream.write(chunk);
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let obj;
        try {
          obj = JSON.parse(line);
        } catch {
          continue; // non-JSON noise on stdout; the raw log keeps it anyway
        }
        const classified = classifyEvent(obj);
        if (!classified) continue;
        for (const ev of Array.isArray(classified) ? classified : [classified]) {
          events.push(ev);
          handleEvent(ev);
        }
      }
    });

    function handleEvent(ev) {
      if (ev.kind === 'init') {
        stats.model = ev.model;
        const dh = (ev.mcpServers || []).find((s) => s.name === 'datahub');
        stats.mcpStatus = dh ? dh.status : 'absent';
        const ok = stats.mcpStatus === 'connected';
        emit(
          '  ' +
            (ok ? style.green(GLYPH.pass) : style.red(GLYPH.fail)) +
            ' ' +
            style.gray('mcp/datahub ') +
            (ok ? style.green(stats.mcpStatus) : style.red(String(stats.mcpStatus))) +
            style.gray(`   model ${ev.model || '?'}`)
        );
        if (spinner) spinner.update(`${label}: agent thinking…`);
        return;
      }

      if (ev.kind === 'tool_use') {
        const m = DATAHUB_TOOL_RE.exec(ev.name);
        const short = m ? m[1] : ev.name;
        stats.toolBreakdown.set(short, (stats.toolBreakdown.get(short) || 0) + 1);
        pending.set(ev.id, { name: short, isDataHub: Boolean(m), at: Date.now() });
        if (m) {
          stats.datahubCalls++;
          emit(
            '  ' +
              style.cyan(GLYPH.arrow) +
              ' ' +
              style.bold(style.cyan(ui.pad(short, 22))) +
              style.gray(ui.truncate(describeInput(ev.name, ev.input), ui.termWidth() - 32))
          );
        } else {
          stats.otherCalls++;
          if (ev.name === 'Write' && ev.input.file_path) {
            stats.writes.push(ev.input.file_path);
          }
          emit(
            '  ' +
              style.gray(GLYPH.dot || '-') +
              ' ' +
              style.gray(ui.pad(short, 22) + ui.truncate(describeInput(ev.name, ev.input), ui.termWidth() - 32))
          );
        }
        if (spinner) spinner.update(`${label}: ${stats.datahubCalls} DataHub queries…`);
        return;
      }

      if (ev.kind === 'tool_result') {
        const p = pending.get(ev.id);
        pending.delete(ev.id);
        if (ev.isError) stats.errors++;
        if (p?.isDataHub && !ev.isError) stats.metadataBytes += ev.bytes;
        if (p && (ev.isError || p.isDataHub)) {
          const took = ui.fmtMs(Date.now() - p.at);
          emit(
            '    ' +
              (ev.isError ? style.red(GLYPH.fail + ' error') : style.green(GLYPH.pass)) +
              ' ' +
              style.gray(`${ui.fmtBytes(ev.bytes)} of metadata in ${took}`) +
              (ev.isError ? style.gray('  ' + ui.truncate(ev.preview.replace(/\s+/g, ' '), 60)) : '')
          );
        }
        return;
      }

      if (ev.kind === 'text') {
        const first = ev.text.split('\n')[0];
        emit('  ' + style.gray(GLYPH.bullet + ' ' + ui.truncate(first, ui.termWidth() - 6)));
        return;
      }

      if (ev.kind === 'result') {
        stats.turns = ev.turns;
        stats.costUsd = ev.costUsd;
        stats.durationMs = ev.durationMs;
        if (ev.isError) stats.errors++;
      }
    }

    let stderrBuf = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (c) => {
      stderrBuf += c;
      if (stderrBuf.length > 8000) stderrBuf = stderrBuf.slice(-8000);
    });

    child.on('error', (err) => {
      if (spinner) spinner.stop();
      if (logStream) logStream.end();
      reject(new Error(`Failed to launch the Claude Code CLI (${claudeBin}): ${err.message}`));
    });

    child.on('close', (code) => {
      if (spinner) spinner.stop();
      if (logStream) logStream.end();
      stats.durationMs = stats.durationMs ?? Date.now() - started;
      resolve({ exitCode: code, events, stats, stderr: stderrBuf, logPath });
    });
  });
}

/** Collects the assistant's plain-text answer — used by the ungrounded path. */
function collectText(events) {
  return events
    .filter((e) => e.kind === 'text')
    .map((e) => e.text)
    .join('\n\n')
    .trim();
}

module.exports = { runAgent, classifyEvent, collectText, describeInput, shortUrn };
