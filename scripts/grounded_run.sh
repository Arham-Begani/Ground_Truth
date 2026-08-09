#!/usr/bin/env bash
# The "Groundtruth" core loop: query real DataHub schema/lineage via MCP,
# then generate a dbt model grounded in what actually exists.
source "$(dirname "${BASH_SOURCE[0]}")/_common.sh"

mkdir -p logs

"$CLAUDE_BIN" -p "$(cat prompts/demo_prompt.txt)" \
  --mcp-config mcp-config.json \
  --allowedTools "mcp__datahub__search,mcp__datahub__get_dataset,mcp__datahub__get_lineage,mcp__datahub__get_dataset_queries,Write" \
  --permission-mode acceptEdits \
  --output-format stream-json --verbose \
  | tee logs/grounded_run.jsonl
