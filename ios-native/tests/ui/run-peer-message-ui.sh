#!/usr/bin/env bash
# PeerMessageUITests against its own loopback fixture (peer-message-server.mjs).
#
#   WALNUT_UITEST_UDID=<simulator> bash ios-native/tests/ui/run-peer-message-ui.sh [-only-testing:...]
#
# The class fails at the offline pairing, so CI leaves it out (IOS_CI_SKIP_UI) and nothing else
# started its fixture: from 2026-10-30 to 2026-12-12 five of its tests drifted from what the app
# shipped and no run saw it. This starts the fixture in a fresh evidence directory (the server
# refuses any other), writes the picture it serves, pairs the run to it through run-ui-tests.sh and
# stops it by its pid however the run ends. Arguments replace the default, the whole class.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
: "${WALNUT_UITEST_UDID:?Set the simulator to run on}"
OUT="${PEER_UI_OUT:-$(mktemp -d "${TMPDIR:-/tmp}/peer-message-ui.XXXXXX")}"
[ ! -e "$OUT/http-ready.json" ] || { printf '%s\n' 'Use a fresh evidence directory' >&2; exit 2; }
mkdir -p "$OUT"
RUNTIME=$(command -v node || command -v bun) || { echo "run-peer-message-ui: needs node or bun" >&2; exit 69; }
# The picture /api/v1/media answers with: a small opaque PNG, made here so no binary is committed.
python3 - "$OUT/fixture-image.png" <<'PY'
import struct, sys, zlib
w = h = 64
def chunk(kind, data):
    return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xffffffff)
rows = b''.join(b'\x00' + bytes((40, 120, 200)) * w for _ in range(h))
png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(rows)) + chunk(b'IEND', b'')
open(sys.argv[1], 'wb').write(png)
PY
PEER_HTTP_ROOT="$OUT" "$RUNTIME" "$ROOT/ios-native/tests/ui/peer-message-server.mjs" "$OUT" > "$OUT/server.log" 2>&1 &
FIXTURE_PID=$!
cleanup() { kill -TERM "$FIXTURE_PID" 2>/dev/null || true; wait "$FIXTURE_PID" 2>/dev/null || true; }
trap cleanup EXIT
trap 'exit 143' INT TERM HUP
# Ready, or the fixture's own words: a server that died at startup ends the wait at once.
for _ in $(seq 150); do
  [ -e "$OUT/http-ready.json" ] && break
  kill -0 "$FIXTURE_PID" 2>/dev/null && [ "$(ps -o stat= -p "$FIXTURE_PID" 2>/dev/null | cut -c1)" != Z ] || break
  sleep 0.2
done
[ -e "$OUT/http-ready.json" ] || { echo "run-peer-message-ui: the fixture did not start:" >&2; tail -20 "$OUT/server.log" >&2; exit 69; }
field() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])' "$OUT/http-ready.json" "$1"; }
echo "run-peer-message-ui: fixture $(field server), evidence in $OUT"
if [ "$#" -gt 0 ]; then ONLY=("$@"); else ONLY=(-only-testing:WalnutUITests/PeerMessageUITests); fi
WALNUT_UITEST_SERVER="$(field server)" WALNUT_UITEST_TOKEN="$(field token)" \
  WALNUT_UITEST_DD="${WALNUT_UITEST_DD:-$OUT/derived-data}" \
  WALNUT_UITEST_RESULT_BUNDLE="${WALNUT_UITEST_RESULT_BUNDLE:-$OUT/result.xcresult}" \
  bash "$ROOT/ios-native/tests/ui/run-ui-tests.sh" "${ONLY[@]}"
