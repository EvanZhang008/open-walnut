#!/bin/sh
# The fake Mac's stand-in of `sandbox-exec -f <root>/run/rehearsal.sb` (rehearsal (b) with B on this Linux computer,
# `--real-dial-fake`): it runs a program, and everything that program starts, where the programs that are setuid or setgid
# on macOS cannot run, as macOS's sandbox refuses them (`Sandbox: <name>(<pid>) deny(1) forbidden-exec-sugid`).
#
#   sh sandbox.sh <kernel dir> <program> [args...]
#
# <kernel dir> is what prepare.sh (the fake's S5) made: `stub` (the stand-in of a refused exec), `stubbed` (the paths here of
# the programs macOS has setuid or setgid, one a line), `decoy-stub` and `decoy-target` (the self test's decoy program), and
# `kernel.log`, the stand-in of the Mac's unified log, which the stubs append to in its compact format.
#
# How: `unshare -r -m` (this account as uid 0 of a new user namespace, a mount namespace of its own), a bind mount of the stub
# over each stubbed path (seen only inside), then drop-root.py, which maps the account's own uid back (another user namespace)
# and runs the program. Nothing outside the namespaces changes; the mounts end with the last process inside.
#
# Writes, as the Mac's profile denies file-write* but the root (mac-sandbox.ts writeAllowed): with `<kernel dir>/root` (prepare.sh
# writes it), this account's home, /tmp and /var/tmp are read only inside, but the root and the kernel dir (the stand-in log) keep
# their writes (each its own bind mount first, carried by the recursive read-only bind of the folder it is in).
#
# Fidelity (fake-mac-sandbox.ts says it too): the Mac refuses by the file's setuid bit, this by its path; on the Mac the exec
# itself fails (EPERM) and no process starts, here the stub runs and exits 126 with no output; a write outside the root fails
# here with EROFS and is logged nowhere (the Mac logs a file-write denial); the per-user temp folders of the Mac have no stand-in;
# the rest of the profile (data folders, ports, the denied programs) is not stood in for.
set -eu
DIR=$(cd "$(dirname "$0")" && pwd -P)
if [ "${1:-}" = --inner ]; then
  K=$2; U=$3; G=$4; shift 4
  while IFS= read -r p; do [ -n "$p" ] && mount --bind "$K/stub" "$p"; done < "$K/stubbed"
  if [ -s "$K/root" ]; then
    R=$(cat "$K/root")
    for d in "$R" "$K"; do mount --bind "$d" "$d"; done
    for d in "$SANDBOX_ACCOUNT_HOME" /tmp /var/tmp; do
      [ -d "$d" ] || continue
      mount --rbind "$d" "$d" && mount -o remount,bind,ro "$d"
    done
  fi
  if [ -s "$K/decoy-target" ] && [ -e "$(cat "$K/decoy-target")" ]; then mount --bind "$K/decoy-stub" "$(cat "$K/decoy-target")"; fi
  exec /usr/bin/python3 -I "$DIR/drop-root.py" "$U" "$G" "$@"
fi
K=${1:?kernel dir}; shift
[ -f "$K/stub" ] && [ -f "$K/stubbed" ] || { echo "fake sandbox: $K is not a kernel dir prepare.sh made" >&2; exit 125; }
# This account's home by its passwd entry (the driver runs this with no HOME; inside the namespace the account is uid 0).
SANDBOX_ACCOUNT_HOME=$(getent passwd "$(id -u)" | cut -d: -f6)
[ -n "$SANDBOX_ACCOUNT_HOME" ] || SANDBOX_ACCOUNT_HOME=${HOME:-}
export SANDBOX_ACCOUNT_HOME
exec unshare -r -m /bin/sh "$DIR/sandbox.sh" --inner "$K" "$(id -u)" "$(id -g)" "$@"
