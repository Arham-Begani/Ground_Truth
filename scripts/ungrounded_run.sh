#!/usr/bin/env bash
# The comparison path: same prompt, zero DataHub context, zero tools, and run
# from a neutral directory so it can't peek at this repo (which contains the
# real schema in its README/generated model) for hints.
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

if [ -f .env ]; then
  set -a; source .env; set +a
fi

if command -v claude >/dev/null 2>&1; then
  CLAUDE_BIN="claude"
else
  CLAUDE_BIN="$(find "$HOME/.vscode/extensions" -maxdepth 1 -iname "anthropic.claude-code-*" 2>/dev/null | sort -V | tail -1)/resources/native-binary/claude.exe"
fi

mkdir -p examples logs
EMPTY_MCP="$(mktemp)"
echo '{"mcpServers":{}}' > "$EMPTY_MCP"

NEUTRAL_DIR="$(mktemp -d)"
PROMPT="$(cat prompts/demo_prompt.txt) You have no access to any real schema, filesystem, or tools of any kind - do not attempt to look anything up. Just assume reasonable e-commerce table/column names from general knowledge and output the SQL directly in your answer now."

(cd "$NEUTRAL_DIR" && "$CLAUDE_BIN" -p "$PROMPT" \
  --tools "" \
  --mcp-config "$EMPTY_MCP" \
  --strict-mcp-config \
  --output-format text) | tee "$REPO_ROOT/examples/ungrounded_model.sql"
