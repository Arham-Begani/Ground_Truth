#!/usr/bin/env bash
# Shared setup: loads .env and resolves the Claude Code CLI binary.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

if command -v claude >/dev/null 2>&1; then
  CLAUDE_BIN="claude"
else
  CLAUDE_BIN="$(find "$HOME/.vscode/extensions" -maxdepth 1 -iname "anthropic.claude-code-*" 2>/dev/null | sort -V | tail -1)/resources/native-binary/claude.exe"
fi

if [ ! -x "$CLAUDE_BIN" ] && ! command -v claude >/dev/null 2>&1; then
  echo "ERROR: could not find the Claude Code CLI binary. Install it or check the extension path." >&2
  exit 1
fi

export CLAUDE_BIN REPO_ROOT
