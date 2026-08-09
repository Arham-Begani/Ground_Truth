#!/usr/bin/env bash
# The "Groundtruth" core loop: query real DataHub schema/lineage via MCP,
# then generate a dbt model grounded in what actually exists.
source "$(dirname "${BASH_SOURCE[0]}")/_common.sh"

mkdir -p logs

MCP_CONFIG="mcp-config.json"
[ -f mcp-config.local.json ] && MCP_CONFIG="mcp-config.local.json"

"$CLAUDE_BIN" -p "$(cat prompts/demo_prompt.txt)" \
  --mcp-config "$MCP_CONFIG" \
  --strict-mcp-config \
  --allowedTools "mcp__datahub__search,mcp__datahub__get_entities,mcp__datahub__list_schema_fields,mcp__datahub__get_lineage,mcp__datahub__get_dataset_queries,Write" \
  --permission-mode acceptEdits \
  --output-format stream-json --verbose \
  | tee logs/grounded_run.jsonl
