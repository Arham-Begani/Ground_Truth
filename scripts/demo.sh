#!/usr/bin/env bash
# The whole pitch, end to end: ungrounded run, grounded run, both verified
# against the live metadata graph, then the side-by-side HTML report.
source "$(dirname "${BASH_SOURCE[0]}")/_common.sh"

groundtruth demo "$@"
