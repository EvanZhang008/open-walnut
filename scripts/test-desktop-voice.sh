#!/bin/bash
# Voice mode's recording in the Mac app's engine, on a CI Mac only: no real microphone, no sound.
#  1. The recorder in the system's own WKWebView: is a take asked for in the middle whole?
#  2. Voice mode's page in Playwright's WebKit: every scenario the engine can run.
#  3. The card that says voice is on, in the same WebKit: its essential cases.
set -euo pipefail
if [ "${GITHUB_ACTIONS:-}" != true ]; then
    echo "test-desktop-voice: runs on a CI Mac only, never on a Mac a person uses"
    exit 1
fi
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$(mktemp -d "${TMPDIR:-/tmp}/walnut-voice-recorder.XXXXXX")"
trap 'rm -rf "$OUT"' EXIT
cd "$ROOT"
# The server decodes every clip with it.
command -v ffmpeg >/dev/null || HOMEBREW_NO_AUTO_UPDATE=1 brew install --quiet ffmpeg
sw_vers
failed=0
bun build tests/desktop/voice-recorder-page.ts --target browser --format iife --outfile "$OUT/page.js"
# The probe holds the entry point, which swiftc takes only from a file named main.swift.
cp tests/desktop/voice-recorder-probe.swift "$OUT/main.swift"
swiftc "$ROOT/desktop/QuietKeyWindow.swift" "$OUT/main.swift" -framework Cocoa -framework WebKit -o "$OUT/voice-recorder-probe"
if "$OUT/voice-recorder-probe" "$OUT/page.js" "$OUT/clips.json"; then
    # It loads the server's decoder, and code outside Walnut's own programs names its data folder.
    OPEN_WALNUT_HOME="$OUT/home" bun tests/desktop/voice-recorder-judge.ts "$OUT/clips.json" || failed=1
else
    echo "voice recorder: the probe failed"
    failed=1
fi
# Every scenario of voice mode: talking over the answer, the line where the reading stopped, the words
# that were not sent. Left out by name are the four that need a mic the browser cancels the output from
# (WebKit is not asked to): three hold the answer on a noise, one listens for the stop word. They would only skip.
PW_WEBKIT=1 PW_IGNORE_LOAD=1 bun x playwright test tests/e2e/browser/voice-conversation.webkit.spec.ts --project webkit \
    --workers=1 --retries=0 --reporter=list --output=test-results/desktop-voice \
    --grep-invert "a noise over the answer only holds it|a noise over a streaming answer|a short sound over the answer never cuts it|with the stop word on and the speech engine refusing its clips" | tee "$OUT/pages.log" || failed=1
# A scenario that was skipped proved nothing.
if grep -qE '[0-9]+ skipped' "$OUT/pages.log"; then echo "voice pages: a scenario was skipped"; failed=1; fi
# The card that says voice is on, where this engine's layers, hit testing and layout may differ: on
# another page, over a dialog's mask and a picture shown large, two at once, the row in a phone's window.
PW_WEBKIT=1 PW_IGNORE_LOAD=1 bun x playwright test tests/e2e/browser/voice-elsewhere.webkit.spec.ts --project webkit \
    --workers=1 --retries=0 --reporter=list --output=test-results/desktop-voice-card | tee "$OUT/card.log" || failed=1
# A scenario that was skipped proved nothing.
if grep -qE '[0-9]+ skipped' "$OUT/card.log"; then echo "voice card: a scenario was skipped"; failed=1; fi
exit "$failed"
