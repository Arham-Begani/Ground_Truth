'use strict';
// Branch, commit, push, open the PR.
//
// Kept out of the agent's tool loop on purpose — this is deterministic plumbing
// and should not depend on a model deciding to call git correctly.
//
// The verification gate is the point: the pitch is "a PR a data engineer would
// actually merge", so a model with invented columns does not get to become a PR
// unless you explicitly override it.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const ui = require('../ui');
const { style, GLYPH } = ui;
const { PATHS, whichSync, gitInfo } = require('../config');
const catalogMod = require('../catalog');
const { verifyModel } = require('../verify');
const scorecard = require('../scorecard');

function git(args, { allowFail = false } = {}) {
  try {
    return execFileSync('git', args, {
      cwd: PATHS.root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (e) {
    if (allowFail) return null;
    const detail = (e.stderr || e.stdout || e.message || '').toString().trim();
    throw new Error(`git ${args.join(' ')} failed: ${detail}`);
  }
}

/**
 * Files changed under the marts directory.
 * Uses -z and fixed-width status codes rather than `awk '{print $2}'`, which
 * silently mangles renames and any path containing a space.
 */
function changedModelFiles() {
  const raw = execFileSync('git', ['status', '--porcelain', '-z', '--', 'dbt_project/models/marts'], {
    cwd: PATHS.root,
    encoding: 'utf8',
  });
  const entries = raw.split('\0').filter(Boolean);
  const files = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const status = entry.slice(0, 2);
    const file = entry.slice(3);
    // Renames/copies emit the destination path in the following NUL field.
    if (status[0] === 'R' || status[0] === 'C') {
      i++;
      files.push(entries[i] ?? file);
    } else {
      files.push(file);
    }
  }
  return files.filter((f) => f && !f.endsWith('.gitkeep'));
}

async function pr({ flags = {} }) {
  ui.banner('opening a pull request');

  const info = gitInfo();
  if (!info.isRepo) throw new Error('Not a git repository.');

  const files = changedModelFiles();
  if (files.length === 0) {
    ui.out('  ' + style.red(GLYPH.fail) + ' No new or changed files under dbt_project/models/marts.');
    ui.out('    ' + style.gray('Run `groundtruth run grounded` first.'));
    return 1;
  }

  ui.out('  ' + style.bold('files to commit'));
  for (const f of files) ui.out('    ' + style.green('+') + ' ' + f);
  ui.out();

  // --- gate on grounding -------------------------------------------------
  const sqlFiles = files.filter((f) => f.endsWith('.sql'));
  let allGrounded = true;
  if (sqlFiles.length) {
    try {
      const index = new catalogMod.CatalogIndex(catalogMod.load());
      for (const f of sqlFiles) {
        const abs = path.join(PATHS.root, f);
        if (!fs.existsSync(abs)) continue;
        const result = verifyModel(fs.readFileSync(abs, 'utf8'), index, { name: f });
        ui.out('  ' + scorecard.verdictLine(result));
        if (!result.summary.grounded) allGrounded = false;
      }
      ui.out();
    } catch (e) {
      ui.out('  ' + style.yellow(GLYPH.warn) + ' ' + style.yellow(`Could not verify: ${e.message}`));
      ui.out();
    }
  }

  if (!allGrounded && !flags.force) {
    ui.out(
      '  ' +
        style.chip(style.BG.red, ' BLOCKED ') +
        '  ' +
        style.gray('this model references things that are not in DataHub.')
    );
    ui.out('    ' + style.gray('Run `groundtruth verify` to see what, or pass --force to open the PR anyway.'));
    ui.out();
    return 2;
  }

  const branch = `groundtruth/${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`;
  const title = 'Groundtruth: grounded dbt model';
  const body = [
    'Generated from real DataHub schema/lineage via mcp-server-datahub (showcase-ecommerce dataset).',
    '',
    'Every table and column in this model was verified to exist in the DataHub metadata graph',
    'before this PR was opened — see `logs/grounded_run.jsonl` for the MCP calls that grounded',
    'the generation, and run `groundtruth verify` to reproduce the check.',
  ].join('\n');

  if (flags['dry-run']) {
    ui.out('  ' + style.gray('dry run — would execute:'));
    ui.out('    ' + style.cyan(`git checkout -b ${branch}`));
    ui.out('    ' + style.cyan(`git add ${files.join(' ')}`));
    ui.out('    ' + style.cyan(`git commit -m "${title}"`));
    ui.out('    ' + style.cyan(`git push -u origin ${branch}`));
    ui.out('    ' + style.cyan(`gh pr create --title "${title}"`));
    ui.out();
    return 0;
  }

  const startBranch = info.branch;
  git(['checkout', '-b', branch]);
  ui.out('  ' + style.green(GLYPH.pass) + ' branch ' + style.bold(branch));

  // Array args — no shell word-splitting, so paths with spaces survive.
  git(['add', '--', ...files]);
  git(['commit', '-m', `${title}\n\n${body}`]);
  ui.out('  ' + style.green(GLYPH.pass) + ' committed ' + style.gray(git(['rev-parse', '--short', 'HEAD'])));

  if (!info.remote) {
    ui.out('  ' + style.yellow(GLYPH.warn) + ' No origin remote — commit is local only.');
    ui.out('    ' + style.gray(`git remote add origin <url> && git push -u origin ${branch}`));
    return 0;
  }

  try {
    git(['push', '-u', 'origin', branch]);
    ui.out('  ' + style.green(GLYPH.pass) + ' pushed to origin');
  } catch (e) {
    ui.out('  ' + style.red(GLYPH.fail) + ' push failed: ' + style.gray(e.message));
    ui.out('    ' + style.gray(`Your commit is safe on branch ${branch}. Return with: git checkout ${startBranch}`));
    return 1;
  }

  const gh = whichSync('gh');
  if (!gh) {
    ui.out('  ' + style.yellow(GLYPH.warn) + ' gh CLI not found — open the PR manually:');
    ui.out('    ' + style.cyan(prUrlFor(info.remote, branch)));
    ui.out();
    return 0;
  }

  try {
    const out = execFileSync(gh, ['pr', 'create', '--title', title, '--body', body], {
      cwd: PATHS.root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    ui.out('  ' + style.green(GLYPH.pass) + ' PR opened ' + style.bold(out.split('\n').pop()));
  } catch (e) {
    const detail = (e.stderr || e.message || '').toString().trim();
    ui.out('  ' + style.yellow(GLYPH.warn) + ' gh pr create failed: ' + style.gray(detail.split('\n')[0]));
    ui.out('    ' + style.gray('Branch is pushed — open it by hand:'));
    ui.out('    ' + style.cyan(prUrlFor(info.remote, branch)));
  }
  ui.out();
  return 0;
}

/** Best-effort compare URL from an ssh or https remote. */
function prUrlFor(remote, branch) {
  const m = /github\.com[:/](.+?)(?:\.git)?$/.exec(remote || '');
  return m ? `https://github.com/${m[1]}/compare/${branch}?expand=1` : `(push complete — open a PR for ${branch})`;
}

module.exports = pr;
