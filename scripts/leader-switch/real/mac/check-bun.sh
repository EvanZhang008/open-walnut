#!/bin/sh
# Rehearsal (b) on a Mac, step S4a (after S4 pulled the root, before S4b starts the ps broker on the root's bun, its first start):
# the pinned bun is the version the stage named and carries a valid signature. Our own bun only is re-signed ad hoc, and only when
# its signature is invalid; never a system program. prepare.sh (S5) checks it again and never re-signs it (the broker runs on it).
#
#   sh <root>/code/scripts/leader-switch/real/mac/check-bun.sh <root>
#
# Prints `check-bun: ...` lines; exit 0 only when bun is ready.
set -u
ROOT=${1:-}
case "$ROOT" in /private/tmp/wrb-*) ;; *) echo "check-bun: refusing root '$ROOT'"; exit 2 ;; esac
BUN="$ROOT/bin/bun"
[ -x "$BUN" ] || { echo "check-bun: no $BUN (S4 stages it)"; exit 2; }
[ -x /usr/bin/codesign ] || { echo "check-bun: no /usr/bin/codesign here"; exit 2; }
if /usr/bin/codesign -v "$BUN" 2>/dev/null; then echo "check-bun: signature ok"
elif /usr/bin/codesign --force -s - "$BUN" 2>/dev/null && /usr/bin/codesign -v "$BUN" 2>/dev/null; then echo "check-bun: re-signed ad hoc (the signature was invalid)"
else echo "check-bun: FAIL no valid signature for $BUN"; exit 1; fi
want=$(cat "$ROOT/run/bun.version" 2>/dev/null)
got=$("$BUN" --version 2>/dev/null)
if [ -n "$want" ] && [ "$got" = "$want" ]; then echo "check-bun: bun $got"; else echo "check-bun: FAIL bun is '$got', wanted '$want'"; exit 1; fi
echo "check-bun: ready"
exit 0
