#!/bin/bash
# Builds old-app-store.swift with the old app's bundle id inside the binary, where WebKit looks for it.
#   build-old-app-store.sh <output> [arch] [bundle id]
# A program outside a bundle's Contents/MacOS has no Info.plist but the one linked into it.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$1"; ARCH="${2:-$(uname -m)}"; ID="${3:-com.local.walnut-desktop}"
PLIST="$(mktemp -t old-app-store)"
trap 'rm -f "$PLIST"' EXIT
cat > "$PLIST" <<XML
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>$ID</string>
  <key>WalnutStoreOf</key><string>$ID</string>
  <key>CFBundleName</key><string>old-app-store</string>
  <key>LSBackgroundOnly</key><true/>
</dict></plist>
XML
swiftc -O -swift-version 5 -target "$ARCH-apple-macos12.0" -o "$OUT" "$HERE/old-app-store.swift" \
    -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$PLIST"
