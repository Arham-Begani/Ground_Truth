#!/usr/bin/env bash
# Comparison path: the same prompt with zero DataHub context, zero tools, run
# from an isolated directory so it cannot peek at this repo (whose README and
# generated model both spell out the real schema) for hints.
source "$(dirname "${BASH_SOURCE[0]}")/_common.sh"

groundtruth run ungrounded "$@"
