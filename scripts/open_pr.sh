#!/usr/bin/env bash
# Deterministic PR flow, kept out of the agent's tool loop for reliability.
# Refuses to open a PR for a model that references things DataHub doesn't have;
# pass --force to override.
source "$(dirname "${BASH_SOURCE[0]}")/_common.sh"

groundtruth pr "$@"
