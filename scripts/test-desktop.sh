#!/bin/bash
set -euo pipefail

# Pure-logic tests for the Mac app shell. Each suite compiles one Foundation-only
# source file with its test file into a plain binary (no AppKit, no WebKit), so
# this runs anywhere swiftc does.

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT_DIR="${TMPDIR:-/tmp}"

swiftc \
    "$ROOT/desktop/DesktopDiagnostics.swift" \
    "$ROOT/tests/desktop/process-output-reader-tests.swift" \
    -o "$OUT_DIR/walnut-process-output-reader-tests"
"$OUT_DIR/walnut-process-output-reader-tests"

swiftc \
    "$ROOT/desktop/WebContentPolicy.swift" \
    "$ROOT/desktop/WebContentHolds.swift" \
    "$ROOT/tests/desktop/webcontent-policy-tests.swift" \
    -o "$OUT_DIR/walnut-webcontent-policy-tests"
"$OUT_DIR/walnut-webcontent-policy-tests"

swiftc \
    "$ROOT/desktop/WebContentPolicy.swift" \
    "$ROOT/desktop/WebContentHolds.swift" \
    "$ROOT/tests/desktop/webcontent-holds-tests.swift" \
    -o "$OUT_DIR/walnut-webcontent-holds-tests"
"$OUT_DIR/walnut-webcontent-holds-tests"

swiftc \
    "$ROOT/desktop/LinkPolicy.swift" \
    "$ROOT/tests/desktop/link-policy-tests.swift" \
    -o "$OUT_DIR/walnut-link-policy-tests"
"$OUT_DIR/walnut-link-policy-tests"

swiftc \
    "$ROOT/desktop/BundledRuntime.swift" \
    "$ROOT/tests/desktop/bundled-runtime-tests.swift" \
    -o "$OUT_DIR/walnut-bundled-runtime-tests"
"$OUT_DIR/walnut-bundled-runtime-tests"

swiftc \
    "$ROOT/desktop/AppBuiltCheckout.swift" \
    "$ROOT/tests/desktop/app-built-checkout-tests.swift" \
    -o "$OUT_DIR/walnut-app-built-checkout-tests"
"$OUT_DIR/walnut-app-built-checkout-tests"

swiftc \
    "$ROOT/desktop/AppLink.swift" \
    "$ROOT/desktop/BundledRuntime.swift" \
    "$ROOT/desktop/CommandLineTool.swift" \
    "$ROOT/tests/desktop/app-link-tests.swift" \
    -o "$OUT_DIR/walnut-app-link-tests"
"$OUT_DIR/walnut-app-link-tests"

swiftc \
    "$ROOT/desktop/DictationGuard.swift" \
    "$ROOT/tests/desktop/dictation-guard-tests.swift" \
    -o "$OUT_DIR/walnut-dictation-guard-tests"
"$OUT_DIR/walnut-dictation-guard-tests"

swiftc \
    "$ROOT/desktop/DictationShortcut.swift" \
    "$ROOT/tests/desktop/dictation-shortcut-tests.swift" \
    -o "$OUT_DIR/walnut-dictation-shortcut-tests"
"$OUT_DIR/walnut-dictation-shortcut-tests"

swiftc \
    "$ROOT/desktop/electron/native/helper/HelperLine.swift" \
    "$ROOT/tests/desktop/electron-helper-tests.swift" \
    -o "$OUT_DIR/walnut-electron-helper-tests"
"$OUT_DIR/walnut-electron-helper-tests"

swiftc \
    "$ROOT/desktop/AppUpdateMachine.swift" \
    "$ROOT/tests/desktop/app-update-tests.swift" \
    -o "$OUT_DIR/walnut-app-update-tests"
"$OUT_DIR/walnut-app-update-tests"

# The updater itself, in a home and a folder of its own: it looks beside its program and in its caches.
UPDATER="$(cd "$(mktemp -d "$OUT_DIR/walnut-app-updater.XXXXXX")" && pwd -P)"
mkdir -p "$UPDATER/home/Library/Caches/Walnut/Updates" "$UPDATER/apps/test"
swiftc \
    "$ROOT/desktop/AppUpdateMachine.swift" "$ROOT/desktop/AppUpdater.swift" \
    "$ROOT/tests/desktop/app-updater-tests.swift" \
    -o "$UPDATER/apps/test/app-updater-tests"
HOME="$UPDATER/home" CFFIXED_USER_HOME="$UPDATER/home" XDG_CACHE_HOME="$UPDATER/home/Library/Caches" APP_UPDATER_TEST_HOME="$UPDATER/home" RELEASES_PAGE="$UPDATER/page" \
    WALNUT_UPDATE_STARTUP_DELAY_MS=9999999 WALNUT_UPDATE_POLL_MS=9999999 \
    "${WALNUT_BUN:-bun}" "$ROOT/tests/fixtures/releases-page.mjs" "$UPDATER/apps/test/app-updater-tests"
rm -rf "$UPDATER"

swiftc \
    "$ROOT/desktop/WordsBackDecisions.swift" \
    "$ROOT/tests/desktop/words-back-tests.swift" \
    -o "$OUT_DIR/walnut-words-back-tests"
"$OUT_DIR/walnut-words-back-tests"

swiftc \
    "$ROOT/desktop/DesktopDiagnostics.swift" \
    "$ROOT/tests/desktop/server-lock-tests.swift" \
    -o "$OUT_DIR/walnut-server-lock-tests"
"$OUT_DIR/walnut-server-lock-tests"

if [ "$(uname -s)" = Darwin ]; then
    # The dictation pill and its close button: AppKit views, no window.
    swiftc \
        "$ROOT/desktop/DictationPillView.swift" \
        "$ROOT/tests/desktop/dictation-pill-tests.swift" \
        -o "$OUT_DIR/walnut-dictation-pill-tests"
    "$OUT_DIR/walnut-dictation-pill-tests"

    swiftc -D WALNUT_DEMO_TESTS \
        "$ROOT/tests/desktop/demo-app-tests.swift" \
        "$ROOT/desktop/DemoApp.swift" \
        "$ROOT/desktop/BundledRuntime.swift" \
        "$ROOT/desktop/ClaudeSignInBridge.swift" \
        "$ROOT/desktop/QuietKeyWindow.swift" \
        "$ROOT/desktop/WebContentProcess.swift" \
        -framework Cocoa -framework WebKit \
        -o "$OUT_DIR/walnut-demo-app-tests"
    "$OUT_DIR/walnut-demo-app-tests"

    swiftc -parse-as-library \
        "$ROOT/tests/desktop/layer-census-tests.swift" \
        "$ROOT/desktop/WebContentProcess.swift" \
        -framework Cocoa -framework WebKit \
        -o "$OUT_DIR/walnut-layer-census-tests"
    "$OUT_DIR/walnut-layer-census-tests"

    swiftc \
        "$ROOT/tests/desktop/claude-sign-in-tests.swift" \
        "$ROOT/desktop/ClaudeSignInBridge.swift" \
        -framework Cocoa -framework WebKit \
        -o "$OUT_DIR/walnut-claude-sign-in-tests"
    "$OUT_DIR/walnut-claude-sign-in-tests"
fi
