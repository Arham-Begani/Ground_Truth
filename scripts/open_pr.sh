#!/usr/bin/env bash
# Deterministic PR flow, kept out of the agent's tool loop for reliability.
# Run this right after grounded_run.sh has written a model file.
source "$(dirname "${BASH_SOURCE[0]}")/_common.sh"

MODEL_FILE=$(git status --porcelain dbt_project/models/marts | awk '{print $2}' | head -1)
if [ -z "$MODEL_FILE" ]; then
  echo "ERROR: no new/changed file found under dbt_project/models/marts. Did grounded_run.sh write one?" >&2
  exit 1
fi

BRANCH="groundtruth/$(date +%s)"
git checkout -b "$BRANCH"
git add "$MODEL_FILE"
git commit -m "Add grounded model via Groundtruth agent

Generated from real DataHub schema/lineage via mcp-server-datahub.
See logs/grounded_run.jsonl for the MCP tool calls."
git push -u origin "$BRANCH"

if command -v gh >/dev/null 2>&1; then
  gh pr create \
    --title "Groundtruth: grounded dbt model" \
    --body "Generated from real DataHub schema/lineage via mcp-server-datahub (nyc-taxi dataset). See logs/grounded_run.jsonl for the MCP calls that grounded this generation."
else
  echo "gh CLI not found — branch pushed to $BRANCH. Open the PR manually on GitHub, or install gh and rerun 'gh pr create' above."
fi
