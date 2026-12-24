#!/usr/bin/env bash
# Says, as a warning on the run, when a Mac job ran on another macOS than its name asks for:
# mac-system.sh <the runner label asked for>. A job run again may take GitHub's other Apple silicon
# image (.github/workflows/ci.yml says when), and its name stays, as the retry finds a leg by it.
set -euo pipefail
asked=${1:?the runner label asked for, such as macos-26}
case $asked in macos-*) ;; *) exit 0 ;; esac
got="macos-$(sw_vers -productVersion | cut -d. -f1)"
[ "$got" = "${asked%-intel}" ] || echo "::warning::this job asked for $asked and ran on $got (attempt ${GITHUB_RUN_ATTEMPT:-?} of its run)"
