#!/bin/bash
# On a Mac: a made-up old app fills its WebKit store and quits, then desktop/electron's exporter
# reads it. Leaves export.jsonl in the work folder, which electron-move.test.ts compares with
# tests/fixtures/old-app-store/made-up.js byte for byte. No window, no sound, no question.
#   old-app-store-check.sh <empty work folder> <move-page.js>
# Its bundle id is its own; its store goes when it ends. Never an installed app's id here.
# It puts two small .app bundles in the work folder and starts them: macOS rewrites its list of
# installed apps for each, so run it once for a change of the exporter, not in a loop.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$1"; PAGE="$2"
ID="dev.openwalnut.old-app-store-check"
NATIVE="${OLD_APP_STORE_NATIVE:-$HERE/../../desktop/electron/native}"
FIXTURE="${OLD_APP_STORE_FIXTURE:-$HERE/../fixtures/old-app-store}"
PORT="${PORT:-45677}"
APP="$WORK/Fill.app"
SERVER=""
finish() {
    [ -z "$SERVER" ] || kill "$SERVER" 2>/dev/null || true
    rm -rf "$HOME/Library/WebKit/$ID" "$HOME/Library/Caches/$ID" "$HOME/Library/HTTPStorages/$ID" "$HOME/Library/Preferences/$ID.plist" "$APP" "$WORK/Host.app" "$WORK/copy" "$WORK/again.jsonl" "$WORK/before.sql" "$WORK/after.sql" "$WORK/refused.jsonl"*
}
trap finish EXIT
[ ! -e "$HOME/Library/WebKit/$ID" ] || { echo "a store of $ID is there already" >&2; exit 1; }

mkdir -p "$APP/Contents/MacOS"
cat > "$APP/Contents/Info.plist" <<XML
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>$ID</string><key>CFBundleName</key><string>Fill</string>
  <key>CFBundleExecutable</key><string>Fill</string><key>CFBundlePackageType</key><string>APPL</string>
  <key>LSBackgroundOnly</key><true/>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
XML
nice -n 10 swiftc -swift-version 5 -o "$APP/Contents/MacOS/Fill" "$FIXTURE/fill-app.swift"
# Where it ships: inside an app with another id, signed with the hardened runtime.
HOST="$WORK/Host.app"; EXPORTER="$HOST/Contents/Resources/old-app-store"
mkdir -p "$HOST/Contents/MacOS" "$HOST/Contents/Resources"
sed -e "s/$ID/$ID.host/" "$APP/Contents/Info.plist" > "$HOST/Contents/Info.plist"
cp "$APP/Contents/MacOS/Fill" "$HOST/Contents/MacOS/Fill"
nice -n 10 bash "$NATIVE/build-old-app-store.sh" "$EXPORTER" "$(uname -m)" "$ID"
codesign --force --sign - --options runtime "$EXPORTER"
codesign --force --sign - --options runtime "$HOST"
codesign --verify --deep --strict "$HOST"

echo "== with no store"; code=0; "$EXPORTER" --page "$PAGE" --dry-run || code=$?; [ "$code" = 4 ]

/usr/bin/python3 -m http.server "$PORT" --bind 127.0.0.1 --directory "$FIXTURE" > /dev/null 2>&1 & SERVER=$!
sleep 1
echo "== filled, at two addresses"
"$APP/Contents/MacOS/Fill" "http://localhost:$PORT/fill.html"
"$APP/Contents/MacOS/Fill" "http://127.0.0.1:$PORT/fill.html?one"
kill "$SERVER"; SERVER=""
sleep 1
# Every row of the store's databases, read from a copy so that the look itself changes nothing.
# (WebKit folds a write-ahead log into its database when it opens it: other bytes, the same rows.)
rows() {
    rm -rf "$WORK/copy"; cp -R "$HOME/Library/WebKit/$ID" "$WORK/copy"
    (cd "$WORK/copy" && find . \( -name localstorage.sqlite3 -o -name IndexedDB.sqlite3 \) -print | sort | while IFS= read -r db; do echo "$db"; /usr/bin/sqlite3 "$db" .dump; done)
    rm -rf "$WORK/copy"
}
rows > "$WORK/before.sql"
grep -c INSERT "$WORK/before.sql"

echo "== dry run"; "$EXPORTER" --page "$PAGE" --dry-run | tee "$WORK/dry-run.json"
echo "== export"; "$EXPORTER" --page "$PAGE" --out "$WORK/export.jsonl"
stat -f '%Sp %z' "$WORK/export.jsonl"
echo "== again: the store is as it was"; "$EXPORTER" --page "$PAGE" --out "$WORK/again.jsonl" > /dev/null
diff <(sed '1d;$d' "$WORK/export.jsonl") <(sed '1d;$d' "$WORK/again.jsonl") && echo "both exports are the same"
rows > "$WORK/after.sql"; cmp "$WORK/before.sql" "$WORK/after.sql" && echo "every row of the store is the same"

# What desktop/electron/src/move/file.ts storeSign reads: the names, sizes and times of the databases.
sign() { find "$HOME/Library/WebKit/$ID" -type f \( -path '*/LocalStorage/*' -o -path '*/IndexedDB/*' \) ! -name '*-shm' -size +0 -exec stat -f '%N %z %Fm' {} + | sort; }
echo "== the files stay as an export left them, and change when the old app writes"
LEFT="$(sign)"
/usr/bin/python3 -m http.server "$PORT" --bind 127.0.0.1 --directory "$FIXTURE" > /dev/null 2>&1 & SERVER=$!
sleep 1; "$APP/Contents/MacOS/Fill" "http://localhost:$PORT/fill.html?later"; kill "$SERVER"; SERVER=""
[ "$LEFT" != "$(sign)" ]; echo "changed by one more draft"
"$EXPORTER" --page "$PAGE" --out "$WORK/again.jsonl" > /dev/null; LEFT="$(sign)"; grep -c 'typed after the export' "$WORK/again.jsonl"
sleep 6; [ "$LEFT" = "$(sign)" ]; echo "the same 6 s after an export"
"$EXPORTER" --page "$PAGE" --out "$WORK/again.jsonl" > /dev/null; [ "$LEFT" = "$(sign)" ]; echo "the same after one more export"

FILL="$APP/Contents/MacOS/Fill"
expect() { local want="$1"; shift; local code=0; "$@" || code=$?; echo "exit $code, expected $want"; [ "$code" = "$want" ]; }
echo "== asked by an app that carries the old app's id"
expect 0 env OPEN=1 "$FILL" none --run "$EXPORTER" --page "$PAGE" --out "$WORK/again.jsonl" --parent MYSELF
echo "== the same, but it does not say so"
expect 3 env OPEN=1 "$FILL" none --run "$EXPORTER" --page "$PAGE" --dry-run
echo "== with a program of the old app that has no window"
"$FILL" "http://127.0.0.1:1/none" > /dev/null & OPEN=$!
sleep 2; expect 0 "$EXPORTER" --page "$PAGE" --out "$WORK/again.jsonl"; kill "$OPEN"; wait "$OPEN" 2>/dev/null || true
echo "== with the old app open"
OPEN=1 "$FILL" "http://127.0.0.1:1/none" > /dev/null & OPEN=$!
sleep 2
expect 3 "$EXPORTER" --page "$PAGE" --dry-run
expect 3 env OPEN=1 "$FILL" none --run "$EXPORTER" --page "$PAGE" --out "$WORK/refused.jsonl" --parent MYSELF
kill "$OPEN"; [ ! -e "$WORK/refused.jsonl" ] && [ ! -e "$WORK/refused.jsonl.part" ]
echo "== all as expected"
