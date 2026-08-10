'use strict';
// Terminal rendering of a verification result.

const ui = require('./ui');
const { style, GLYPH } = ui;
const { VERDICT } = require('./verify');

const VERDICT_STYLE = {
  [VERDICT.VERIFIED]: { color: style.green, glyph: GLYPH.pass, label: 'verified' },
  [VERDICT.HALLUCINATED]: { color: style.red, glyph: GLYPH.fail, label: 'HALLUCINATED' },
  [VERDICT.ORPHANED]: { color: style.yellow, glyph: GLYPH.warn, label: 'orphaned' },
  [VERDICT.LOCAL]: { color: style.gray, glyph: GLYPH.dot, label: 'local' },
};

/** The headline: score meter + pass/fail badge. */
function renderHeadline(result) {
  const s = result.summary;
  const pct = s.score === null ? 0 : s.score;
  const badge = s.grounded
    ? style.chip(style.BG.green, ' GROUNDED ')
    : style.chip(style.BG.red, ' HALLUCINATED ');

  ui.out();
  ui.out(
    '  ' +
      badge +
      '  ' +
      style.bold(`${(pct * 100).toFixed(0)}%`) +
      style.gray(' grounded  ') +
      ui.meter(pct, 24) +
      style.gray(`  ${s.verifiedRefs}/${s.gradedRefs} verified`) +
      (s.orphanedRefs ? style.yellow(`  +${s.orphanedRefs} orphaned`) : '')
  );
  ui.out();
}

/** Counts by bucket, so the shape of the failure is visible at a glance. */
function renderCounts(result) {
  const s = result.summary;
  const cell = (n, colorFn) => (n > 0 ? colorFn(String(n)) : style.gray('0'));
  ui.table(
    ['', 'verified', 'hallucinated', 'orphaned', 'local'],
    [
      [
        style.gray('tables'),
        cell(s.tables.verified, style.green),
        cell(s.tables.hallucinated, style.red),
        style.gray('—'),
        style.gray(String(s.tables.local)),
      ],
      [
        style.gray('columns'),
        cell(s.columns.verified, style.green),
        cell(s.columns.hallucinated, style.red),
        cell(s.columns.orphaned, style.yellow),
        style.gray(String(s.columns.local)),
      ],
    ],
    { align: ['left', 'right', 'right', 'right', 'right'] }
  );
  ui.out();
}

/** The findings that actually matter — everything that is not `local`. */
function renderFindings(result, { showVerified = true, limit = 60 } = {}) {
  const interesting = result.findings.filter((f) => f.verdict !== VERDICT.LOCAL);
  const shown = interesting.filter((f) => showVerified || f.verdict !== VERDICT.VERIFIED);

  if (shown.length === 0) {
    ui.out('  ' + style.gray('No external references to check.'));
    return;
  }

  const rows = shown.slice(0, limit).map((f) => {
    const v = VERDICT_STYLE[f.verdict] || VERDICT_STYLE[VERDICT.LOCAL];
    const detail =
      f.suggestions && f.suggestions.length
        ? style.yellow(`did you mean ${f.suggestions.slice(0, 2).map((s) => `'${s}'`).join(' / ')}?`)
        : style.gray(f.note || '');
    return [
      v.color(v.glyph),
      style.gray(`L${f.line}`),
      (f.kind === 'table' ? style.gray('▸ ') : '  ') +
        (f.verdict === VERDICT.VERIFIED ? f.display : v.color(f.display)),
      detail,
    ];
  });

  ui.table(['', 'line', 'reference', 'in the real graph'], rows, {
    maxWidths: [2, 5, 40, Math.max(24, ui.termWidth() - 55)],
  });
  if (shown.length > limit) {
    ui.out('  ' + style.gray(`… and ${shown.length - limit} more`));
  }
  ui.out();
}

/** One-line verdict suitable for the end of a run. */
function verdictLine(result) {
  const s = result.summary;
  if (s.grounded) {
    return (
      style.green(`${GLYPH.pass} every table and column in this model exists in DataHub`) +
      style.gray(` (${s.gradedRefs} references checked)`)
    );
  }
  const bits = [];
  if (s.tables.hallucinated) bits.push(`${s.tables.hallucinated} invented table${s.tables.hallucinated === 1 ? '' : 's'}`);
  if (s.columns.hallucinated) bits.push(`${s.columns.hallucinated} invented column${s.columns.hallucinated === 1 ? '' : 's'}`);
  if (s.orphanedRefs) bits.push(`${s.orphanedRefs} column${s.orphanedRefs === 1 ? '' : 's'} read off tables that do not exist`);
  return style.red(`${GLYPH.fail} ${bits.join(', ')}`);
}

/**
 * Provenance is a claim about how the model was produced; the score is a claim
 * about what it references. Keeping them visibly separate matters — a model can
 * reference only real tables and still not have been grounded in anything.
 */
function renderProvenance(provenance) {
  if (!provenance) return;
  const { datahubCalls = 0, metadataBytes = 0 } = provenance;
  if (datahubCalls > 0) {
    ui.out(
      '  ' +
        style.green(GLYPH.pass) +
        ' ' +
        style.gray('provenance: ') +
        style.bold(`${datahubCalls} live DataHub queries`) +
        style.gray(` returned ${ui.fmtBytes(metadataBytes)} of real metadata before this was written`)
    );
  } else {
    ui.out(
      '  ' +
        style.yellow(GLYPH.warn) +
        ' ' +
        style.gray('provenance: ') +
        style.yellow('no DataHub queries were made') +
        style.gray(' — the score below says the references are real, not that they were looked up')
    );
  }
}

/** Full scorecard for `groundtruth verify`. */
function render(result, opts = {}) {
  ui.rule(`GROUNDING SCORECARD  ${result.name}`, style.gray);
  renderHeadline(result);
  renderCounts(result);
  renderFindings(result, opts);
  ui.out('  ' + verdictLine(result));
  renderProvenance(opts.provenance);
  ui.out(
    '  ' +
      style.gray(
        `checked against ${ui.fmtCount(result.catalog.datasets)} datasets / ` +
          `${ui.fmtCount(result.catalog.columns)} columns captured ${relativeTime(result.catalog.capturedAt)}`
      )
  );
  ui.out();
}

/** Compact two-column comparison used by `groundtruth demo`. */
function renderComparison(grounded, ungrounded) {
  ui.rule('SIDE BY SIDE', style.gray);
  ui.out();
  const row = (label, a, b) =>
    '  ' + style.gray(ui.pad(label, 26)) + ui.pad(a, 26) + b;
  const pct = (r) => (r.summary.score === null ? '—' : `${(r.summary.score * 100).toFixed(0)}%`);

  ui.out('  ' + ui.pad('', 26) + style.bold(ui.pad('UNGROUNDED', 26)) + style.bold('GROUNDED'));
  ui.out('  ' + style.gray(ui.B.h.repeat(Math.min(ui.termWidth() - 4, 76))));
  ui.out(
    row(
      'grounding score',
      ungrounded ? style.red(pct(ungrounded)) : style.gray('—'),
      grounded ? style.green(pct(grounded)) : style.gray('—')
    )
  );
  ui.out(
    row(
      'invented tables',
      ungrounded ? style.red(String(ungrounded.summary.tables.hallucinated)) : style.gray('—'),
      grounded ? style.green(String(grounded.summary.tables.hallucinated)) : style.gray('—')
    )
  );
  ui.out(
    row(
      'unresolvable columns',
      ungrounded
        ? style.red(String(ungrounded.summary.columns.hallucinated + ungrounded.summary.orphanedRefs))
        : style.gray('—'),
      grounded
        ? style.green(String(grounded.summary.columns.hallucinated + grounded.summary.orphanedRefs))
        : style.gray('—')
    )
  );
  ui.out(
    row(
      'DataHub queries made',
      ungrounded ? style.gray(String(ungrounded.datahubCalls ?? 0)) : style.gray('—'),
      grounded ? style.cyan(String(grounded.datahubCalls ?? 0)) : style.gray('—')
    )
  );
  ui.out();

  if (ungrounded) {
    const invented = ungrounded.findings.filter(
      (f) => f.verdict === VERDICT.HALLUCINATED || (f.verdict === VERDICT.ORPHANED && f.existsAnywhere === false)
    );
    if (invented.length) {
      ui.out('  ' + style.red(style.bold('Invented by the ungrounded run:')));
      const seen = new Set();
      for (const f of invented) {
        const key = f.display.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        ui.out(
          '    ' +
            style.red(GLYPH.fail) +
            ' ' +
            ui.pad(f.display, 30) +
            style.gray(f.kind === 'table' ? 'no such table in DataHub' : 'no such column anywhere in DataHub')
        );
      }
      ui.out();
    }
  }
}

function relativeTime(iso) {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return 'recently';
  const secs = Math.max(0, (Date.now() - then) / 1000);
  if (secs < 90) return 'just now';
  if (secs < 3600) return `${Math.round(secs / 60)}m ago`;
  if (secs < 86400) return `${Math.round(secs / 3600)}h ago`;
  return `${Math.round(secs / 86400)}d ago`;
}

module.exports = { render, renderHeadline, renderCounts, renderFindings, renderComparison, verdictLine };
