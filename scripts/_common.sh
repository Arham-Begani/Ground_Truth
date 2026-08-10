#!/usr/bin/env bash
# Shared setup for the wrapper scripts.
#
# The real implementation lives in the Node CLI (bin/groundtruth.js), which is
# cross-platform and does its own .env loading and binary resolution. These
# scripts stay as a convenience for the documented bash workflow.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: node (>= 18) is required. Install it from https://nodejs.org" >&2
  exit 1
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "ERROR: node >= 18 required, found $(node -v)" >&2
  exit 1
fi

groundtruth() {
  node "$REPO_ROOT/bin/groundtruth.js" "$@"
}

export REPO_ROOT
