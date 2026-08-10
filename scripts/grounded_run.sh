#!/usr/bin/env bash
# Core loop: query real DataHub schema/lineage via MCP, generate a dbt model
# grounded in what actually exists, then verify every reference against the
# metadata graph.
source "$(dirname "${BASH_SOURCE[0]}")/_common.sh"

groundtruth run grounded "$@"
