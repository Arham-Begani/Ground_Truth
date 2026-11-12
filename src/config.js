'use strict';
// Environment + toolchain resolution. Everything that used to live in
// scripts/_common.sh, made cross-platform and inspectable.

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '..');

const PATHS = {
  root: REPO_ROOT,
  env: path.join(REPO_ROOT, '.env'),
  state: path.join(REPO_ROOT, '.groundtruth'),
  catalog: path.join(REPO_ROOT, '.groundtruth', 'catalog.json'),
  logs: path.join(REPO_ROOT, 'logs'),
  examples: path.join(REPO_ROOT, 'examples'),
  prompts: path.join(REPO_ROOT, 'prompts'),
  demoPrompt: path.join(REPO_ROOT, 'prompts', 'demo_prompt.txt'),
  marts: path.join(REPO_ROOT, 'dbt_project', 'models', 'marts'),
  mcpConfig: path.join(REPO_ROOT, 'mcp-config.json'),
  mcpConfigLocal: path.join(REPO_ROOT, 'mcp-config.local.json'),
  report: path.join(REPO_ROOT, 'examples', 'report.html'),
};

// Minimal .env parser: KEY=VALUE, `#` comments, optional surrounding quotes.
// Deliberately does not support multiline values — the real .env has none.
function parseEnvFile(text) {
  const vars = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length > 1) ||
      (value.startsWith("'") && value.endsWith("'") && value.length > 1)
    ) {
      value = value.slice(1, -1);
    }
    if (key) vars[key] = value;
  }
  return vars;
}

function loadEnv({ required = false } = {}) {
  let fileVars = {};
  let found = false;
  if (fs.existsSync(PATHS.env)) {
    fileVars = parseEnvFile(fs.readFileSync(PATHS.env, 'utf8'));
    found = true;
  }
  // Real process env wins over .env, so CI/one-off overrides work.
  const merged = { ...fileVars, ...process.env };
  const cfg = {
    envFileFound: found,
    gmsUrl: (merged.DATAHUB_GMS_URL || 'http://localhost:8080').replace(/\/+$/, ''),
    gmsToken: merged.DATAHUB_GMS_TOKEN || '',
    mutationEnabled: String(merged.TOOLS_IS_MUTATION_ENABLED || 'false').toLowerCase() === 'true',
    raw: fileVars,
  };
  if (required && !cfg.gmsToken) {
    const err = new Error(
      'DATAHUB_GMS_TOKEN is not set. Copy .env.example to .env and paste a Personal Access Token ' +
        'from http://localhost:9002 -> Settings -> Access Tokens.'
    );
    err.code = 'ENOTOKEN';
    throw err;
  }
  return cfg;
}

function isExecutable(p) {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

// Resolve a command on PATH without shelling out to `which`/`where`.
function whichSync(cmd) {
  const exts =
    process.platform === 'win32'
      ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
      : [''];
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, cmd + ext);
      if (isExecutable(candidate)) return candidate;
    }
  }
  return null;
}

// The Claude Code CLI may not be on PATH when invoked from the IDE extension;
// fall back to the bundled native binary inside the installed VS Code extension.
function resolveClaudeBin() {
  if (process.env.CLAUDE_BIN && isExecutable(process.env.CLAUDE_BIN)) {
    return { path: process.env.CLAUDE_BIN, source: 'CLAUDE_BIN env var' };
  }
  const onPath = whichSync('claude');
  if (onPath) return { path: onPath, source: 'PATH' };

  const extRoot = path.join(os.homedir(), '.vscode', 'extensions');
  if (fs.existsSync(extRoot)) {
    const matches = fs
      .readdirSync(extRoot)
      .filter((d) => /^anthropic\.claude-code-/i.test(d))
      .sort(compareVersionLike);
    for (const dir of matches.reverse()) {
      for (const exe of ['claude.exe', 'claude']) {
        const candidate = path.join(extRoot, dir, 'resources', 'native-binary', exe);
        if (isExecutable(candidate)) return { path: candidate, source: 'VS Code extension' };
      }
    }
  }
  return { path: null, source: null };
}

// Sorts `name-1.2.10` after `name-1.2.9` (plain lexicographic would not).
function compareVersionLike(a, b) {
  const pa = a.match(/\d+/g) || [];
  const pb = b.match(/\d+/g) || [];
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (Number(pa[i]) || 0) - (Number(pb[i]) || 0);
    if (d !== 0) return d;
  }
  return a.localeCompare(b);
}

function resolveMcpConfig() {
  // A gitignored local override exists so users can hardcode an absolute uvx
  // path when `uvx` is not resolvable in the agent subprocess's PATH.
  if (fs.existsSync(PATHS.mcpConfigLocal)) {
    return { path: PATHS.mcpConfigLocal, isLocalOverride: true };
  }
  return { path: PATHS.mcpConfig, isLocalOverride: false };
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function readPrompt(promptPath = PATHS.demoPrompt) {
  if (!fs.existsSync(promptPath)) {
    throw new Error(`Prompt file not found: ${promptPath}`);
  }
  return fs.readFileSync(promptPath, 'utf8').trim();
}

function gitInfo() {
  const run = (args) => {
    try {
      return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      return null;
    }
  };
  return {
    isRepo: run(['rev-parse', '--is-inside-work-tree']) === 'true',
    branch: run(['rev-parse', '--abbrev-ref', 'HEAD']),
    remote: run(['remote', 'get-url', 'origin']),
  };
}

module.exports = {
  PATHS,
  REPO_ROOT,
  parseEnvFile,
  loadEnv,
  whichSync,
  isExecutable,
  resolveClaudeBin,
  resolveMcpConfig,
  ensureDir,
  readPrompt,
  gitInfo,
};
