#!/usr/bin/env bash
# The comparison path: same exact prompt, zero DataHub context.
# This is expected to hallucinate a column/table that doesn't exist.
source "$(dirname "${BASH_SOURCE[0]}")/_common.sh"

mkdir -p examples logs

"$CLAUDE_BIN" -p "$(cat prompts/demo_prompt.txt)" \
  --output-format stream-json --verbose \
  | tee logs/ungrounded_run.jsonl
