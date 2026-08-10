#!/usr/bin/env node
'use strict';
// Groundtruth CLI.
//
//   groundtruth check      preflight — is everything wired up?
//   groundtruth catalog    snapshot the real DataHub metadata graph
//   groundtruth run        generate a model (grounded or ungrounded)
//   groundtruth verify     grade a model against the catalog
//   groundtruth report     build the side-by-side HTML report
//   groundtruth demo       the full pitch, end to end
//   groundtruth pr         branch, commit, push, open the PR

const ui = require('../src/ui');
const { style } = ui;

const COMMANDS = {
  check: require('../src/commands/check'),
  catalog: require('../src/commands/catalog'),
  run: require('../src/commands/run'),
  verify: require('../src/commands/verify'),
  report: require('../src/commands/report'),
  demo: require('../src/commands/demo'),
  pr: require('../src/commands/pr'),
};

const HELP = `
${style.bold('groundtruth')} ${style.gray('— metadata-grounded dbt model generation, and proof that it worked')}

${style.bold('USAGE')}
  groundtruth <command> [options]

${style.bold('COMMANDS')}
  ${style.cyan('check')}                  Preflight: DataHub, token, MCP server, Claude CLI, git
  ${style.cyan('catalog')}                Snapshot the real DataHub schema graph to .groundtruth/
    --refresh                Re-fetch even if a snapshot already exists
    --search <text>          Print matching datasets and their real columns
  ${style.cyan('run')} [grounded|ungrounded|both]
                           Generate a model. Default: grounded
    --prompt <file>          Prompt file (default prompts/demo_prompt.txt)
    --no-verify              Skip the grounding check afterwards
  ${style.cyan('verify')} <file...>       Grade model files against the catalog
    --json                   Emit machine-readable results
    --quiet                  Only the verdict line
    --strict                 Exit non-zero on orphaned refs too, not just hallucinations
  ${style.cyan('report')}                 Build examples/report.html from the last two runs
    --open                   Open it in the default browser afterwards
  ${style.cyan('demo')}                   Run both paths, verify both, build the report
  ${style.cyan('pr')}                     Branch, commit, push and open a PR for the generated model
    --dry-run                Show what would happen without touching git

${style.bold('EXAMPLES')}
  ${style.gray('# first time')}
  groundtruth check && groundtruth catalog

  ${style.gray('# the whole pitch in one command')}
  groundtruth demo

  ${style.gray('# grade any dbt model against your real warehouse metadata')}
  groundtruth verify dbt_project/models/marts/orders_returns.sql

${style.bold('EXIT CODES')}
  0  success / model fully grounded
  1  runtime error
  2  hallucinated references found ${style.gray('(so this is usable as a CI gate)')}
`;

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

async function main() {
  const argv = process.argv.slice(2);
  const { positional, flags } = parseArgs(argv);
  const cmd = positional[0];

  if (!cmd || flags.help || cmd === 'help') {
    process.stdout.write(HELP + '\n');
    return 0;
  }

  const handler = COMMANDS[cmd];
  if (!handler) {
    ui.out(style.red(`Unknown command: ${cmd}`));
    ui.out(style.gray(`Try: groundtruth help`));
    return 1;
  }

  return (await handler({ args: positional.slice(1), flags })) ?? 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    ui.out();
    ui.out('  ' + style.red(style.bold('Error: ')) + (err.message || String(err)));
    if (err.code === 'ENOCATALOG') {
      ui.out('  ' + style.gray('Run `groundtruth catalog` to snapshot your DataHub instance first.'));
    }
    if (err.code === 'ENOTOKEN') {
      ui.out('  ' + style.gray('Run `groundtruth check` to see what is missing.'));
    }
    if (process.env.GROUNDTRUTH_DEBUG) {
      ui.out(style.gray(err.stack || ''));
    } else {
      ui.out('  ' + style.gray('Set GROUNDTRUTH_DEBUG=1 for a stack trace.'));
    }
    ui.out();
    process.exit(1);
  });
