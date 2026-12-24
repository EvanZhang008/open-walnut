#!/bin/bash
# The Mac app on Chromium for desktop/build.sh and desktop/build-release.sh, which build it in the
# place of the Swift one while src/flavor.json says so, or WALNUT_APP_REPLACES=1. Source it with SCRIPT_DIR as desktop/.

# Whether the app on Chromium is the one that is built and released.
electron_replaces() { [ "${WALNUT_APP_REPLACES:-}" = 1 ] || grep -q '"replacesInstalledApp": *true' "$SCRIPT_DIR/electron/src/flavor.json"; }

# electron_app <Walnut.app to make> <arm64|x64>: the app with nothing built for macOS in it yet and no
# signature. $FINISH then names the script that adds the native parts and signs (finish-mac.sh).
electron_app() {
    local app="$1" arch="$2" icon="$SCRIPT_DIR/.icon-rounded.png"
    # The rounded shape of the Mac's icons, as the Swift app has.
    swift "$SCRIPT_DIR/make-icon.swift" "$SCRIPT_DIR/../web/public/walnut-icon.png" "$icon"
    (
        cd "$SCRIPT_DIR/electron"
        "${WALNUT_BUN:-bun}" install --frozen-lockfile
        "${WALNUT_BUN:-bun}" ./build.mjs
        WALNUT_APP_ICON="$icon" "${WALNUT_BUN:-bun}" ./package-mac.mjs "$arch"
    )
    rm -rf "$app"
    mv "$SCRIPT_DIR/electron/dist/Walnut-darwin-$arch/Walnut.app" "$app"
    FINISH="$SCRIPT_DIR/electron/dist/Walnut-darwin-$arch/finish/finish-mac.sh"
}
