'use strict';
// Generates a self-contained HTML grounding report: the side-by-side, with
// every reference in both models annotated with what DataHub actually says.
//
// No external assets, no network requests — it opens from disk and can be
// dropped into a submission as-is.

const { VERDICT } = require('./verify');

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/**
 * Rebuilds the SQL as HTML with a <mark> around every checked reference.
 * Findings carry offsets into the same string, so this is a simple merge —
 * overlapping spans are dropped rather than nested.
 */
function annotateSql(sql, findings) {
  const spans = findings
    .filter((f) => f.verdict !== VERDICT.LOCAL && Number.isFinite(f.offset) && f.length > 0)
    .sort((a, b) => a.offset - b.offset || b.length - a.length);

  let html = '';
  let cursor = 0;
  for (const f of spans) {
    if (f.offset < cursor) continue; // overlaps a span already emitted
    html += esc(sql.slice(cursor, f.offset));
    const tip = [f.note, f.suggestions?.length ? `did you mean: ${f.suggestions.join(', ')}` : '']
      .filter(Boolean)
      .join(' — ');
    html += `<mark class="v-${f.verdict}" data-tip="${esc(tip)}">${esc(
      sql.slice(f.offset, f.offset + f.length)
    )}</mark>`;
    cursor = f.offset + f.length;
  }
  html += esc(sql.slice(cursor));

  // Line numbers as a gutter, computed after annotation so markup is preserved.
  return html
    .split('\n')
    .map((line, i) => `<span class="ln" data-n="${i + 1}">${line || ' '}</span>`)
    .join('\n');
}

function scoreBlock(result, runStats) {
  if (!result) {
    return `<div class="score empty">not run</div>`;
  }
  const s = result.summary;
  const pct = s.score === null ? 0 : Math.round(s.score * 100);
  const cls = s.grounded ? 'good' : 'bad';
  const unresolvable = s.columns.hallucinated + s.orphanedRefs;
  return `
    <div class="score ${cls}">
      <div class="score-top">
        <span class="badge ${cls}">${s.grounded ? 'GROUNDED' : 'HALLUCINATED'}</span>
        <span class="pct">${pct}<small>%</small></span>
      </div>
      <div class="bar"><i style="width:${pct}%"></i></div>
      <dl class="stats">
        <div><dt>references verified</dt><dd>${s.verifiedRefs} / ${s.gradedRefs}</dd></div>
        <div><dt>invented tables</dt><dd class="${s.tables.hallucinated ? 'bad-num' : ''}">${s.tables.hallucinated}</dd></div>
        <div><dt>unresolvable columns</dt><dd class="${unresolvable ? 'bad-num' : ''}">${unresolvable}</dd></div>
        <div><dt>DataHub queries made</dt><dd class="${runStats?.datahubCalls ? 'good-num' : ''}">${runStats?.datahubCalls ?? 0}</dd></div>
      </dl>
      ${provenanceNote(runStats)}
    </div>`;
}

/**
 * The score says the references are real. Provenance says whether they were
 * looked up. Those are different claims and the report should never let a
 * reader collapse them.
 */
function provenanceNote(runStats) {
  const calls = runStats?.datahubCalls ?? 0;
  if (calls > 0) {
    return `<p class="prov good"><b>Provenance:</b> ${calls} live DataHub ${
      calls === 1 ? 'query' : 'queries'
    } returned ${fmtBytes(runStats.metadataBytes || 0)} of real metadata before a line of SQL was written.</p>`;
  }
  return `<p class="prov bad"><b>Provenance:</b> no DataHub queries were made. Nothing here was looked up.</p>`;
}

function findingsTable(result) {
  if (!result) return '';
  const rows = result.findings.filter((f) => f.verdict !== VERDICT.LOCAL);
  if (!rows.length) return `<p class="muted">No external references to check.</p>`;
  return `
    <table class="findings">
      <thead><tr><th>line</th><th>reference</th><th>verdict</th><th>what DataHub says</th></tr></thead>
      <tbody>
        ${rows
          .map(
            (f) => `<tr class="v-${f.verdict}">
              <td class="num">${f.line}</td>
              <td><code>${esc(f.display)}</code></td>
              <td><span class="pill v-${f.verdict}">${f.verdict}</span></td>
              <td>${esc(f.note || '')}${
                f.suggestions?.length
                  ? ` <span class="hint">did you mean ${f.suggestions
                      .slice(0, 3)
                      .map((s) => `<code>${esc(s)}</code>`)
                      .join(' / ')}?</span>`
                  : ''
              }</td>
            </tr>`
          )
          .join('\n')}
      </tbody>
    </table>`;
}

function timeline(runStats) {
  if (!runStats || !runStats.calls?.length) return '';
  return `
    <ol class="timeline">
      ${runStats.calls
        .map(
          (c) => `<li class="${c.isDataHub ? 'dh' : 'other'}">
            <code>${esc(c.name)}</code>
            <span class="arg">${esc(c.arg || '')}</span>
            ${c.bytes ? `<span class="bytes">${fmtBytes(c.bytes)}</span>` : ''}
          </li>`
        )
        .join('\n')}
    </ol>`;
}

function fmtBytes(n) {
  if (!Number.isFinite(n)) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * @param {object} opts
 * @param {object|null} opts.grounded    verify result for the grounded model
 * @param {object|null} opts.ungrounded  verify result for the ungrounded model
 * @param {object} opts.meta             prompt, catalog stats, run stats
 */
function buildHtml({ grounded, ungrounded, meta = {} }) {
  const cat = grounded?.catalog || ungrounded?.catalog || {};
  const invented = ungrounded
    ? dedupeByDisplay(
        ungrounded.findings.filter(
          (f) => f.verdict === VERDICT.HALLUCINATED || (f.verdict === VERDICT.ORPHANED && f.existsAnywhere === false)
        )
      )
    : [];

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Groundtruth — grounding report</title>
<style>
/* Neutrals carry a slight cool bias toward the steel-teal accent, so the greys
   read as chosen rather than inherited. Semantic colours (verified / invented /
   orphaned) are deliberately separate from the accent — they carry the meaning
   here, and the accent stays quiet. */
:root{
  --bg:#f6f7f9; --panel:#ffffff; --ink:#171a21; --muted:#646d7c; --line:#e2e6ec;
  --code-bg:#f0f2f6; --accent:#1f6f8b; --accent-soft:#e2eef3;
  --ok:#0f7b3f; --ok-bg:#ddf3e5; --bad:#b4231f; --bad-bg:#fce4e2;
  --warn:#8a5a00; --warn-bg:#fbeed2;
  --mono:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,"Liberation Mono",monospace;
  --sans:system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
}
@media (prefers-color-scheme: dark){
  :root:not([data-theme="light"]){
    --bg:#101319; --panel:#171b23; --ink:#e6e9ef; --muted:#949daf; --line:#262d39;
    --code-bg:#0c0f14; --accent:#5fb3d4; --accent-soft:#16303c;
    --ok:#5fd699; --ok-bg:#0f3222; --bad:#ff8f85; --bad-bg:#3d1815;
    --warn:#efc46b; --warn-bg:#352a0f;
  }
}
:root[data-theme="dark"]{
  --bg:#101319; --panel:#171b23; --ink:#e6e9ef; --muted:#949daf; --line:#262d39;
  --code-bg:#0c0f14; --accent:#5fb3d4; --accent-soft:#16303c;
  --ok:#5fd699; --ok-bg:#0f3222; --bad:#ff8f85; --bad-bg:#3d1815;
  --warn:#efc46b; --warn-bg:#352a0f;
}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font-family:var(--sans);line-height:1.5;
     -webkit-font-smoothing:antialiased}
.wrap{max-width:1280px;margin:0 auto;padding:40px 20px 72px;display:flex;flex-direction:column;gap:8px}
header{display:flex;flex-direction:column;gap:10px;margin-bottom:18px}
.eyebrow{font-family:var(--mono);font-size:.7rem;letter-spacing:.16em;text-transform:uppercase;
         color:var(--accent);margin:0}
h1{font-size:1.75rem;margin:0;letter-spacing:-.025em;text-wrap:balance;font-weight:640}
h2{font-size:1.05rem;margin:38px 0 14px;letter-spacing:-.01em;text-wrap:balance}
h3{font-family:var(--mono);font-size:.72rem;margin:0;text-transform:uppercase;letter-spacing:.12em;
   color:var(--muted);font-weight:600}
.sub{color:var(--muted);font-size:.93rem;margin:0;max-width:68ch}
.sub strong{color:var(--ink);font-variant-numeric:tabular-nums}
.prompt{margin:6px 0 0;padding:13px 15px;background:var(--panel);border:1px solid var(--line);
        border-left:3px solid var(--accent);border-radius:0 7px 7px 0;font-size:.9rem;max-width:78ch}
.prompt b{display:block;font-family:var(--mono);font-size:.68rem;text-transform:uppercase;
          letter-spacing:.14em;color:var(--muted);margin-bottom:5px;font-weight:600}

/* The verdict is the summary-before-detail: it must resolve at a glance. */
.verdict{margin:12px 0 8px;padding:20px 22px;border-radius:10px;border:1px solid var(--line);
         background:var(--panel);display:flex;flex-direction:column;gap:8px;
         box-shadow:0 1px 2px rgba(0,0,0,.04)}
.verdict p{margin:0;font-size:.95rem}
.verdict .big{font-size:1.22rem;font-weight:640;letter-spacing:-.015em;text-wrap:balance}
.verdict .big em{font-style:normal;color:var(--bad);font-variant-numeric:tabular-nums}
.verdict .big em.ok{color:var(--ok)}
.verdict ul{margin:6px 0 0;padding:0;list-style:none;display:grid;gap:5px;
            grid-template-columns:repeat(auto-fill,minmax(290px,1fr))}
.verdict li{color:var(--muted);font-size:.85rem;display:flex;gap:8px;align-items:baseline}
.verdict li::before{content:"✗";color:var(--bad);font-weight:700;font-size:.8rem}
.verdict code{color:var(--bad);font-weight:600;font-family:var(--mono);font-size:.82rem}

.cols{display:grid;grid-template-columns:1fr 1fr;gap:20px;align-items:start}
@media (max-width:900px){.cols{grid-template-columns:1fr}}
.col{background:var(--panel);border:1px solid var(--line);border-radius:10px;overflow:hidden;
     box-shadow:0 1px 2px rgba(0,0,0,.04)}
/* A severity stripe encodes the column's state in form, not just in number. */
.col.is-bad{border-top:3px solid var(--bad)}
.col.is-good{border-top:3px solid var(--ok)}
.col > header{padding:14px 16px;border-bottom:1px solid var(--line);margin:0;display:block}
.col > header h3{margin:0}
.col .body{padding:16px}

.score{padding:16px}
.score-top{display:flex;align-items:center;justify-content:space-between;gap:12px}
.badge{font-family:var(--mono);font-size:.66rem;font-weight:700;letter-spacing:.12em;
       padding:4px 9px;border-radius:4px}
.badge.good{background:var(--ok-bg);color:var(--ok)}
.badge.bad{background:var(--bad-bg);color:var(--bad)}
.pct{font-size:2.1rem;font-weight:650;letter-spacing:-.035em;font-variant-numeric:tabular-nums;
     line-height:1}
.pct small{font-size:.85rem;color:var(--muted);margin-left:1px;font-weight:500}
.score.good .pct{color:var(--ok)} .score.bad .pct{color:var(--bad)}
.bar{height:6px;border-radius:999px;background:var(--code-bg);margin:13px 0 16px;overflow:hidden}
.bar i{display:block;height:100%;border-radius:999px;background:var(--bad)}
.score.good .bar i{background:var(--ok)}
.stats{margin:0;display:grid;gap:7px}
.stats > div{display:flex;justify-content:space-between;gap:12px;font-size:.86rem;
             align-items:baseline}
.stats dt{color:var(--muted);margin:0}
.stats dd{margin:0;font-variant-numeric:tabular-nums;font-weight:650;font-family:var(--mono);
          font-size:.88rem}
.stats dd.bad-num{color:var(--bad)} .stats dd.good-num{color:var(--ok)}
.prov{margin:14px 0 0;padding:9px 11px;border-radius:6px;font-size:.82rem;line-height:1.45}
.prov b{font-weight:650}
.prov.good{background:var(--ok-bg);color:var(--ok)}
.prov.bad{background:var(--warn-bg);color:var(--warn)}

pre.sql{margin:0;padding:14px 0;background:var(--code-bg);border-top:1px solid var(--line);
        font-family:var(--mono);font-size:.78rem;line-height:1.7;overflow-x:auto;
        max-height:620px;overflow-y:auto;tab-size:2}
pre.sql .ln{display:block;padding:0 16px 0 52px;position:relative;white-space:pre}
pre.sql .ln::before{content:attr(data-n);position:absolute;left:0;width:38px;text-align:right;
                    color:var(--muted);opacity:.5;font-size:.71rem;user-select:none;
                    font-variant-numeric:tabular-nums}
mark{background:none;padding:1px 3px;border-radius:3px;font-weight:600;cursor:help}
mark.v-verified{background:var(--ok-bg);color:var(--ok);box-shadow:inset 0 -1.5px 0 var(--ok)}
mark.v-hallucinated{background:var(--bad-bg);color:var(--bad);box-shadow:inset 0 -1.5px 0 var(--bad)}
mark.v-orphaned{background:var(--warn-bg);color:var(--warn);box-shadow:inset 0 -1.5px 0 var(--warn)}

.legend{display:flex;gap:18px;flex-wrap:wrap;font-size:.79rem;color:var(--muted);margin:0}
.legend span{display:inline-flex;align-items:center;gap:7px}
.swatch{width:11px;height:11px;border-radius:3px;display:inline-block;flex:none}
.swatch.v{background:var(--ok)} .swatch.h{background:var(--bad)} .swatch.o{background:var(--warn)}

table.findings{width:100%;border-collapse:collapse;font-size:.83rem;margin-top:4px}
table.findings th{text-align:left;font-family:var(--mono);font-weight:600;color:var(--muted);
                  font-size:.68rem;text-transform:uppercase;letter-spacing:.1em;padding:6px 8px;
                  border-bottom:1px solid var(--line)}
table.findings td{padding:7px 8px;border-bottom:1px solid var(--line);vertical-align:top}
table.findings tr:last-child td{border-bottom:0}
table.findings td.num{color:var(--muted);font-variant-numeric:tabular-nums;width:42px;
                      font-family:var(--mono);font-size:.78rem}
table.findings code{font-family:var(--mono);font-size:.79rem;background:var(--code-bg);
                    padding:1px 5px;border-radius:4px}
.pill{font-family:var(--mono);font-size:.64rem;font-weight:700;letter-spacing:.08em;padding:2px 7px;
      border-radius:4px;text-transform:uppercase;white-space:nowrap}
.pill.v-verified{background:var(--ok-bg);color:var(--ok)}
.pill.v-hallucinated{background:var(--bad-bg);color:var(--bad)}
.pill.v-orphaned{background:var(--warn-bg);color:var(--warn)}
.hint{color:var(--warn)}
.muted{color:var(--muted);font-size:.88rem}

ol.timeline{list-style:none;margin:0;padding:0;font-size:.82rem}
ol.timeline li{display:flex;gap:12px;align-items:baseline;padding:6px 0;border-bottom:1px solid var(--line)}
ol.timeline li:last-child{border-bottom:0}
ol.timeline code{font-family:var(--mono);font-weight:600;min-width:172px;flex:none}
ol.timeline li.dh code{color:var(--accent)}
ol.timeline li.other code{color:var(--muted);font-weight:400}
ol.timeline .arg{color:var(--muted);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
                 font-family:var(--mono);font-size:.78rem}
ol.timeline .bytes{color:var(--muted);font-variant-numeric:tabular-nums;font-size:.75rem;flex:none}

footer{margin-top:48px;padding-top:20px;border-top:1px solid var(--line);color:var(--muted);
       font-size:.79rem;max-width:80ch;line-height:1.6}
footer code{font-family:var(--mono);font-size:.76rem}
.scroll{overflow-x:auto}

:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:3px}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
@media print{body{background:#fff}.col{break-inside:avoid}}
</style>
</head>
<body>
<div class="wrap">

<header>
  <p class="eyebrow">Groundtruth · verification report</p>
  <h1>The same prompt, generated twice — then checked against the real warehouse</h1>
  <p class="sub">Every table and column in both models was graded against the live DataHub metadata graph:
     <strong>${cat.datasets ?? '—'}</strong> datasets, <strong>${cat.columns ?? '—'}</strong> columns,
     captured ${esc(formatWhen(cat.capturedAt))}.</p>
  ${meta.prompt ? `<div class="prompt"><b>the prompt, given to both</b>${esc(meta.prompt)}</div>` : ''}
</header>

${verdictBlock(grounded, ungrounded, invented)}

<h2>The two models, annotated</h2>
<div class="legend">
  <span><i class="swatch v"></i> verified against DataHub</span>
  <span><i class="swatch h"></i> does not exist</span>
  <span><i class="swatch o"></i> read from a table that does not exist</span>
</div>

<div class="cols" style="margin-top:12px">
  <section class="col ${stateClass(ungrounded)}">
    <header><h3>Ungrounded — no DataHub access</h3></header>
    ${scoreBlock(ungrounded, meta.ungroundedStats)}
    ${ungrounded ? `<pre class="sql">${annotateSql(ungrounded.sql, ungrounded.findings)}</pre>` : '<div class="body"><p class="muted">Not run.</p></div>'}
  </section>
  <section class="col ${stateClass(grounded)}">
    <header><h3>Grounded — queried DataHub first</h3></header>
    ${scoreBlock(grounded, meta.groundedStats)}
    ${grounded ? `<pre class="sql">${annotateSql(grounded.sql, grounded.findings)}</pre>` : '<div class="body"><p class="muted">Not run.</p></div>'}
  </section>
</div>

<h2>Every reference, checked</h2>
<div class="cols">
  <section class="col">
    <header><h3>Ungrounded</h3></header>
    <div class="body scroll">${findingsTable(ungrounded)}</div>
  </section>
  <section class="col">
    <header><h3>Grounded</h3></header>
    <div class="body scroll">${findingsTable(grounded)}</div>
  </section>
</div>

${
  meta.groundedStats?.calls?.length
    ? `<h2>What the grounded run actually asked DataHub</h2>
       <section class="col"><div class="body scroll">${timeline(meta.groundedStats)}</div></section>`
    : ''
}

<footer>
  Generated by <code>groundtruth report</code> ·
  metadata source: DataHub GMS at ${esc(meta.gmsUrl || 'localhost')} ·
  verification runs directly against the GMS GraphQL API, independently of the MCP server the agent used.
</footer>

</div>
</body>
</html>`;
}

function verdictBlock(grounded, ungrounded, invented) {
  if (!ungrounded || !grounded) {
    return `<div class="verdict"><p class="muted">Run both paths to see the comparison.</p></div>`;
  }
  const g = grounded.summary;
  const u = ungrounded.summary;
  const groundedInvented = g.hallucinatedRefs + g.orphanedRefs;
  const list = invented
    .slice(0, 8)
    .map(
      (f) =>
        `<li><code>${esc(f.display)}</code> ${esc(
          f.kind === 'table' ? 'no such table in DataHub' : 'no such column anywhere in DataHub'
        )}</li>`
    )
    .join('');
  return `
  <div class="verdict">
    <p class="big">The ungrounded run invented <em>${invented.length}</em>
       ${invented.length === 1 ? 'thing' : 'things'} that do not exist.
       The grounded run invented <em class="${groundedInvented === 0 ? 'ok' : ''}">${groundedInvented}</em>.</p>
    <p class="sub">
      Ungrounded scored ${u.score === null ? '—' : Math.round(u.score * 100)}% grounded;
      the grounded run scored ${g.score === null ? '—' : Math.round(g.score * 100)}%
      across ${g.gradedRefs} checked references.
    </p>
    ${list ? `<ul>${list}</ul>` : ''}
  </div>`;
}

/** Severity stripe class for a comparison column. */
function stateClass(result) {
  if (!result) return '';
  return result.summary.grounded ? 'is-good' : 'is-bad';
}

/** Human-readable capture time; the raw ISO string is noise in a headline. */
function formatWhen(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return 'unknown';
  return new Date(t).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

function dedupeByDisplay(findings) {
  const seen = new Set();
  return findings.filter((f) => {
    const k = f.kind + ':' + f.display.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

module.exports = { buildHtml, annotateSql };
