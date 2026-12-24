#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WALNUT_RECENT_BUILD="$(mktemp -d "${TMPDIR:-/tmp}/walnut-recent-native.XXXXXX")"
export WALNUT_RECENT_BUILD
trap 'rm -rf "$WALNUT_RECENT_BUILD"' EXIT
cd "$ROOT"
# This job's Mac has the WebKit voice mode's recording needs, and no microphone or speaker of a person.
voice=0
if [ "${GITHUB_ACTIONS:-}" = true ]; then bash scripts/test-desktop-voice.sh || voice=1; fi
bun run web:build
bash scripts/build-desktop-recent-test.sh
recent=0
PW_BUILT_SPA=1 WALNUT_WEB_STATIC_DIR="$ROOT/dist/web/static" PW_WEBKIT=1 \
  WALNUT_RECENT_NATIVE_BINARY="$WALNUT_RECENT_BUILD/RecentTests.app/Contents/MacOS/RecentTests" \
  WALNUT_RECENT_EVIDENCE_DIR="$WALNUT_RECENT_BUILD/evidence" \
  bun x playwright test tests/e2e/browser/recent-human-native.spec.ts --project webkit || recent=1
# The Mac app on Chromium in this one's place: the update to it, the way back, its memory.
electron=0
if [ "${GITHUB_ACTIONS:-}" = true ]; then bash scripts/test-desktop-electron.sh || electron=1; fi
exit $((voice + recent + electron))
