'use strict';
// Terminal UI primitives. Zero dependencies, ANSI-based, degrades cleanly when
// stdout is not a TTY (piping to a file strips colors and animation).

const ESC = String.fromCharCode(27); // literal escape, kept out of source bytes

const COLOR_ENABLED =
  process.env.NO_COLOR === undefined &&
  process.env.TERM !== 'dumb' &&
  (Boolean(process.stdout.isTTY) || process.env.FORCE_COLOR === '1');

const TTY = Boolean(process.stdout.isTTY);

const CODES = {
  bold: 1,
  dim: 2,
  italic: 3,
  underline: 4,
  red: 31,
  green: 32,
  yellow: 33,
  blue: 34,
  magenta: 35,
  cyan: 36,
  white: 37,
  gray: 90,
  brightRed: 91,
  brightGreen: 92,
  brightYellow: 93,
  brightCyan: 96,
};

const style = {};
for (const [name, code] of Object.entries(CODES)) {
  style[name] = (s) => (COLOR_ENABLED ? `${ESC}[${code}m${s}${ESC}[0m` : String(s));
}
// Background chips (e.g. the PASS/FAIL badge on the scorecard).
style.chip = (bgCode, s) =>
  COLOR_ENABLED ? `${ESC}[${bgCode}m${ESC}[30m${ESC}[1m${s}${ESC}[0m` : String(s);
style.BG = { red: 41, green: 42, yellow: 43, cyan: 46, gray: 100 };

// Box-drawing set. ASCII fallback keeps legacy Windows code pages readable.
const UNICODE_OK =
  process.platform !== 'win32' ||
  Boolean(process.env.WT_SESSION) ||
  Boolean(process.env.TERM_PROGRAM) ||
  process.env.GROUNDTRUTH_UNICODE === '1';

const B = UNICODE_OK
  ? { h: '─', v: '│', tl: '╭', tr: '╮', bl: '╰', br: '╯', lt: '├', rt: '┤', dot: '·' }
  : { h: '-', v: '|', tl: '+', tr: '+', bl: '+', br: '+', lt: '+', rt: '+', dot: '.' };

const GLYPH = UNICODE_OK
  ? {
      pass: '✓',
      fail: '✗',
      warn: '!',
      info: 'i',
      arrow: '→',
      bullet: '•',
      spinner: ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'],
      full: '█',
      empty: '░',
    }
  : {
      pass: 'OK',
      fail: 'X',
      warn: '!',
      info: 'i',
      arrow: '->',
      bullet: '*',
      spinner: ['|', '/', '-', '\\'],
      full: '#',
      empty: '.',
    };

const ANSI_RE = new RegExp(`${ESC}\\[[0-9;]*m`, 'g');
const stripAnsi = (s) => String(s).replace(ANSI_RE, '');
const visibleLength = (s) => stripAnsi(s).length;

function termWidth() {
  const w = process.stdout.columns || 100;
  return Math.max(64, Math.min(w, 120));
}

function pad(s, width, align = 'left') {
  const len = visibleLength(s);
  if (len >= width) return s;
  const fill = ' '.repeat(width - len);
  if (align === 'right') return fill + s;
  if (align === 'center') {
    const left = Math.floor((width - len) / 2);
    return ' '.repeat(left) + s + ' '.repeat(width - len - left);
  }
  return s + fill;
}

function truncate(s, max) {
  if (max <= 0) return '';
  if (visibleLength(s) <= max) return s;
  // Truncating styled text mid-escape is not worth the complexity; strip first.
  const plain = stripAnsi(s);
  return plain.slice(0, Math.max(0, max - 1)) + (UNICODE_OK ? '…' : '~');
}

const out = (s = '') => process.stdout.write(s + '\n');

function rule(label = '', color = style.gray) {
  const w = termWidth();
  if (!label) return out(color(B.h.repeat(w)));
  const text = ` ${label} `;
  const right = Math.max(0, w - 3 - visibleLength(text));
  out(color(B.h.repeat(3)) + style.bold(text) + color(B.h.repeat(right)));
}

// Titled panel. `lines` may contain ANSI; widths use visible length.
function panel(title, lines, opts = {}) {
  const color = opts.color || style.gray;
  const w = opts.width || termWidth();
  const inner = w - 4;
  const head = title ? ` ${title} ` : '';
  const headLen = visibleLength(head);
  out(color(B.tl + B.h) + (title ? style.bold(head) : '') + color(B.h.repeat(Math.max(0, w - 3 - headLen))) + color(B.tr));
  for (const line of lines) {
    out(color(B.v) + ' ' + pad(truncate(line, inner), inner) + ' ' + color(B.v));
  }
  out(color(B.bl) + color(B.h.repeat(w - 2)) + color(B.br));
}

function kv(key, value, keyWidth = 24) {
  return style.gray(pad(key, keyWidth)) + value;
}

const MARKS = () => ({
  pass: style.green(GLYPH.pass),
  fail: style.red(GLYPH.fail),
  warn: style.yellow(GLYPH.warn),
  info: style.blue(GLYPH.info),
  skip: style.gray(B.dot),
});

function statusLine(state, label, detail = '') {
  const mark = MARKS()[state] || MARKS().info;
  return `${mark} ${pad(label, 32)}${detail ? style.gray(detail) : ''}`;
}

// Horizontal meter used for the grounding score.
function meter(fraction, width = 28, colorFn) {
  const f = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0));
  const filled = Math.round(f * width);
  const c = colorFn || (f >= 0.999 ? style.green : f >= 0.7 ? style.yellow : style.red);
  return c(GLYPH.full.repeat(filled)) + style.gray(GLYPH.empty.repeat(width - filled));
}

class Spinner {
  constructor(text) {
    this.text = text;
    this.frame = 0;
    this.timer = null;
  }
  start() {
    if (!TTY) {
      out(style.gray(`${GLYPH.bullet} ${this.text}`));
      return this;
    }
    this.timer = setInterval(() => {
      const f = GLYPH.spinner[this.frame++ % GLYPH.spinner.length];
      const line = `${style.cyan(f)} ${this.text}`;
      process.stdout.write('\r' + pad(truncate(line, termWidth() - 2), termWidth() - 2));
    }, 80);
    if (this.timer.unref) this.timer.unref();
    return this;
  }
  update(text) {
    this.text = text;
    return this;
  }
  clear() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      process.stdout.write('\r' + ' '.repeat(termWidth() - 1) + '\r');
    }
    return this;
  }
  stop(finalLine) {
    this.clear();
    if (finalLine) out(finalLine);
    return this;
  }
}

function banner(subtitle) {
  out();
  out('  ' + style.bold(style.cyan('GROUNDTRUTH')) + (subtitle ? '  ' + style.gray(subtitle) : ''));
  out('  ' + style.gray(B.h.repeat(Math.min(termWidth() - 2, 64))));
  out();
}

// Table with automatic column widths.
function table(headers, rows, opts = {}) {
  if (!rows || rows.length === 0) return;
  const aligns = opts.align || headers.map(() => 'left');
  const maxes = opts.maxWidths || [];
  const widths = headers.map((h, i) => {
    const natural = Math.max(visibleLength(h), ...rows.map((r) => visibleLength(String(r[i] ?? ''))));
    return Math.min(natural, maxes[i] || Infinity);
  });
  const line = (cells) =>
    '  ' +
    cells
      .map((c, i) => pad(truncate(String(c ?? ''), widths[i]), widths[i], aligns[i]))
      .join('  ')
      .replace(/\s+$/, '');
  out(style.gray(line(headers.map((h) => h.toUpperCase()))));
  out(style.gray('  ' + widths.map((w) => B.h.repeat(w)).join('  ')));
  for (const r of rows) out(line(r));
}

function fmtMs(ms) {
  if (!Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60000)}m${Math.round((ms % 60000) / 1000)}s`;
}

const fmtCount = (n) => (typeof n === 'number' ? n.toLocaleString('en-US') : String(n));

function fmtBytes(n) {
  if (!Number.isFinite(n)) return '—';
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}KB`;
  return `${(n / 1024 / 1024).toFixed(1)}MB`;
}

module.exports = {
  style,
  B,
  GLYPH,
  COLOR_ENABLED,
  TTY,
  UNICODE_OK,
  out,
  rule,
  panel,
  kv,
  statusLine,
  meter,
  Spinner,
  banner,
  table,
  pad,
  truncate,
  stripAnsi,
  visibleLength,
  termWidth,
  fmtMs,
  fmtCount,
  fmtBytes,
};
