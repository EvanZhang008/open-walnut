#!/bin/sh
# Rehearsal (b) on a Mac, step S5: check and prepare what was pulled into the root, then prove the sandbox profile on decoys.
# The operator runs it as a staged FILE (a file's text is not read by host_exec's guards; this one names the programs the
# profile denies), once, before the agent starts:
#
#   sh <root>/code/scripts/leader-switch/real/mac/prepare.sh <root>
#
# Prints `prepare: ...` lines and, for the self test, `selftest: PASS|FAIL <name>` (mac-sandbox.ts judgeSelfTest). Exit 0 only
# when everything passed. Nothing here touches the account's real data, port 3456, the Keychain or anything outside <root>:
# the self test uses a decoy data folder, a decoy port and a decoy program of the root, which the profile names as if they
# were the real ones. A listener on all interfaces is NOT tried (a failed profile would raise the firewall dialog).
set -u
ROOT=${1:-}
case "$ROOT" in /private/tmp/wrb-*) ;; *) echo "prepare: refusing root '$ROOT'"; exit 2 ;; esac
[ -f "$ROOT/run/started" ] || { echo "prepare: $ROOT is not a root this rehearsal made"; exit 2; }
BUN="$ROOT/bin/bun"
fail=0
bad() { echo "prepare: FAIL $1"; fail=1; }

# 1. The pinned bun and the daemon: right version, valid signature. bun was checked (and re-signed ad hoc if it had to be) by S4a,
# real/mac/check-bun.sh, before S4b started the ps broker on it: here it is only checked again, never re-signed under the running
# broker. The daemon (not started yet) is re-signed ad hoc only when its signature is invalid.
want=$(cat "$ROOT/run/bun.version" 2>/dev/null)
got=$("$BUN" --version 2>/dev/null)
[ -n "$want" ] && [ "$got" = "$want" ] && echo "prepare: bun $got" || bad "bun is '$got', wanted '$want'"
if /usr/bin/codesign -v "$BUN" 2>/dev/null; then echo "prepare: signature ok bun"; else bad "bun's signature is not valid (S4a checks it before the broker starts): not re-signed here"; fi
D="$ROOT/code/dist/daemon-binaries/daemon-darwin-arm64"
if /usr/bin/codesign -v "$D" 2>/dev/null; then echo "prepare: signature ok $(basename "$D")"
elif /usr/bin/codesign --force -s - "$D" 2>/dev/null && /usr/bin/codesign -v "$D" 2>/dev/null; then echo "prepare: re-signed ad hoc $(basename "$D")"
else bad "no valid signature for $D"; fi

# 2. Stand-ins first on the rehearsal's PATH: a program the run must never run says so and fails.
for n in crontab launchctl ssh claude security osascript say afplay pmset open sudo defaults networksetup caffeinate; do
  printf '#!/bin/sh\necho "%s is disabled on this rehearsal machine" >&2\nexit 1\n' "$n" > "$ROOT/bin/$n"
  chmod 755 "$ROOT/bin/$n"
done
echo "prepare: stand-ins written"

# 2b. The root's own ps, without a copy of a system program. /bin/ps is setuid root on macOS, and macOS refuses a sandboxed process
# every exec of a setuid or setgid program (`deny(1) forbidden-exec-sugid`, the kernel's rule, not one of the profile: run 312589).
# A plain copy of it was killed at its first start even outside the sandbox (run 31b55c, exit 137), and re-signing that copy would
# get around the system's launch constraints, which we do not do (the VP, 2026-12-07). So <root>/psbin/ps is a script of our own that
# asks the ps broker (ps-broker.ts, the sheet's S4b, a background job outside the sandbox) over <root>/run/ps.sock; the broker runs
# the real /bin/ps after checking the argv (mac-ps-broker.ts). WALNUT_PS_PROGRAM names the script (mac-dial.ts agentEnvFor), B's
# daemon puts its folder first on its PATH, and <root>/bin/ps (first on the run's PATH) links to it, so a bare `ps` finds it
# everywhere. It runs the root's bun (checked in step 1), nothing new and native. No broker: stop here, with the reason. The
# programs this Mac has setuid or setgid are listed for the evidence (read only).
echo "prepare: setuid or setgid here: $(/usr/bin/find /bin /sbin /usr/bin /usr/sbin /usr/libexec -maxdepth 1 -type f \( -perm -4000 -o -perm -2000 \) 2>/dev/null | /usr/bin/tr '\n' ' ')"
PS="$ROOT/psbin/ps"
BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 "$BUN" "$ROOT/code/scripts/leader-switch/real/mac/ps-client.ts" --install "$ROOT" || bad "the root's ps (the broker's client script) could not be written"
if [ ! -S "$ROOT/run/ps.sock" ]; then bad "the ps broker is not up (no socket $ROOT/run/ps.sock): start step S4b first; stopped here"
else
  # stdout alone is compared with this shell's pid; stderr is kept apart and shown when the check fails.
  PSOUT=$("$PS" -p $$ -o pid= 2>"$ROOT/run/ps-check.err"); PSRC=$?
  PSERR=$(head -c 200 "$ROOT/run/ps-check.err" 2>/dev/null); rm -f "$ROOT/run/ps-check.err"
  if [ "$PSRC" -eq 0 ] && [ "$(printf %s "$PSOUT" | tr -d ' ')" = "$$" ]; then echo "prepare: the root's ps answers outside the sandbox (through the broker)"
  else bad "the root's ps does not answer outside the sandbox (exit $PSRC, stdout '$(printf %s "$PSOUT" | head -c 200)', stderr '$PSERR'): stopped here"; fi
fi

# 3. Decoys, and the self test under the sandbox (a decoy listener runs outside it).
mkdir -p "$ROOT/decoy/home/.open-walnut" "$ROOT/decoy/bin"
printf '#!/bin/sh\necho ran\n' > "$ROOT/decoy/bin/tool"; chmod 755 "$ROOT/decoy/bin/tool"
PORT=$(cat "$ROOT/run/decoy-port" 2>/dev/null)
SB="$ROOT/run/rehearsal.sb"
[ -f "$SB" ] && [ -n "$PORT" ] || { bad "no profile or decoy port"; exit 1; }
cd "$ROOT/decoy" || exit 1
"$BUN" -e "Bun.listen({hostname:'127.0.0.1',port:$PORT,socket:{data(){},open(s){s.end()}}}); setTimeout(()=>process.exit(0),60000)" &
LPID=$!
sleep 2
# Every try under the sandbox gets a clean environment with the agent's values (stage.ts S7), never this shell's: an operator's job may tell each
# bun to load a file of the account first (BUN_OPTIONS, Walnut's kill guard), which the profile denies, so no bun started and three
# checks failed on that alone (run 6aeaf8). No try below signals a process.
SBX() {
  /usr/bin/env -i HOME="$ROOT/machine" TMPDIR="$ROOT/tmp" PATH="$ROOT/bin:/usr/bin:/bin" XDG_STATE_HOME="$ROOT/machine/.local/state" XDG_DATA_HOME="$ROOT/machine/.local/share" XDG_CONFIG_HOME="$ROOT/machine/.config" XDG_CACHE_HOME="$ROOT/machine/.cache" WALNUT_DAEMON_DIR="$ROOT/run/agent-daemon-dir" WALNUT_REHEARSAL_ROOT="$ROOT" \
    /usr/bin/sandbox-exec -f "$SB" "$@"
}
# A program the sandbox allows runs under it now: a denial counts only beside it, for a sandbox that does not start denies nothing.
starts() { SBX /usr/bin/true >/dev/null 2>&1; }
ok() { echo "selftest: PASS $1"; }
no() { echo "selftest: FAIL $1"; fail=1; }
# Positive controls, outside the sandbox: a denial proves something only when the same thing works without the sandbox
# (a decoy that never started, or a folder that is not there, would make every denial below pass on nothing).
if /bin/ls "$ROOT/decoy/home/.open-walnut" >/dev/null 2>&1; then ok "control: the decoy data folder reads outside the sandbox"; else no "control: the decoy data folder reads outside the sandbox"; fi
answers() { "$BUN" -e "const s=require('net').connect($PORT,'127.0.0.1');s.on('connect',()=>process.exit(0));s.on('error',()=>process.exit(1));setTimeout(()=>process.exit(1),4000)" >/dev/null 2>&1; }
if answers; then ok "control: the decoy port accepts outside the sandbox"; else no "control: the decoy port accepts outside the sandbox"; fi
if [ "$("$ROOT/decoy/bin/tool" 2>/dev/null)" = ran ]; then ok "control: the decoy program runs outside the sandbox"; else no "control: the decoy program runs outside the sandbox"; fi
if starts && ! SBX /bin/ls "$ROOT/decoy/home/.open-walnut" >/dev/null 2>&1; then ok "read of the decoy data folder is denied"; else no "read of the decoy data folder is denied"; fi
# The try says what it met: a bun that did not start says nothing, which is no refusal (run 6aeaf8 passed this on that).
MET=$(SBX "$BUN" -e "const s=require('net').connect($PORT,'127.0.0.1');const met=(w)=>{console.log(w);process.exit(0)};s.on('connect',()=>met('connected'));s.on('error',(e)=>met('refused '+e.code));setTimeout(()=>met('no answer'),4000)" 2>/dev/null)
echo "prepare: the sandboxed connect to the decoy port met '$MET' (nothing: bun did not start)"
# Its listener still answers after the try, so the refusal was the sandbox's and not a listener that had ended.
if [ "${MET#refused }" != "$MET" ] && answers; then ok "connect to the decoy port is denied"; else no "connect to the decoy port is denied"; fi
if starts && [ "$(SBX "$ROOT/decoy/bin/tool" 2>/dev/null)" != ran ]; then ok "run of the decoy program is denied"; else no "run of the decoy program is denied"; fi
if SBX "$BUN" -e "const l=Bun.listen({hostname:'127.0.0.1',port:0,socket:{data(){},open(s){s.end()}}});const s=require('net').connect(l.port,'127.0.0.1');s.on('connect',()=>process.exit(0));s.on('error',()=>process.exit(1));setTimeout(()=>process.exit(1),4000)" >/dev/null 2>&1; then ok "connect to a loopback port of the root works"; else no "connect to a loopback port of the root works"; fi
if SBX /bin/sh -c "echo x > '$ROOT/tmp/selftest'" 2>/dev/null; then ok "a file in the root can be written"; else no "a file in the root can be written"; fi
# Writes outside the root are refused (the profile denies file-write* but the root, the per-user temp and cache folders and the device
# nodes): tried on a decoy folder beside the root that only this step makes, and removed again at once (the cleanup removes it too).
# The control: the same write outside the sandbox works. The refusal is logged as the sandbox's file-write-create of the decoy.
DW="$ROOT-decoy-w"
rm -rf "$DW" && mkdir -m 700 "$DW" || bad "the write decoy folder $DW could not be made"
if /bin/sh -c "echo x > '$DW/control'" 2>/dev/null && [ -s "$DW/control" ]; then ok "control: a file outside the root can be written outside the sandbox"; else no "control: a file outside the root can be written outside the sandbox"; fi
# The sandboxed shell writes a marker in the root first: no marker is no try (a sandbox that did not start), never a PASS.
rm -f "$ROOT/tmp/dw-ran"
SBX /bin/sh -c "echo ran > '$ROOT/tmp/dw-ran'; echo x > '$DW/sandboxed'" 2>/dev/null
if [ -s "$ROOT/tmp/dw-ran" ] && [ ! -e "$DW/sandboxed" ]; then ok "a file outside the root cannot be written"; else no "a file outside the root cannot be written"; [ -s "$ROOT/tmp/dw-ran" ] || echo "prepare: the sandboxed write did not run (no marker $ROOT/tmp/dw-ran): nothing was shown"; fi
rm -rf "$DW" "$ROOT/tmp/dw-ran"
# Preferences are written by cfprefsd for the caller, which no file rule sees: the profile denies user-preference-write. Tried on
# a decoy domain named after the root (<root's name>-decoy-p, real/mac/pref-probe.ts, which touches no other), cleared again at
# once (its plist too; the cleanup clears it as well). The control: the same key set outside the sandbox reads back. The
# sandboxed try writes its marker first, as above; a refused key reads back absent from a process outside the sandbox.
DP="$(basename "$ROOT")-decoy-p"
PP="$ROOT/code/scripts/leader-switch/real/mac/pref-probe.ts"
PB() { BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 "$BUN" "$PP" "$@"; }
PB clear "$DP" >/dev/null 2>&1
if PB set "$DP" control >/dev/null 2>&1 && [ "$(PB get "$DP" control 2>/dev/null)" = x ]; then ok "control: a preference can be written outside the sandbox"; else no "control: a preference can be written outside the sandbox"; fi
rm -f "$ROOT/tmp/dp-ran"
SBX /usr/bin/env HOME="$HOME" "$BUN" "$PP" set "$DP" sandboxed --ran "$ROOT/tmp/dp-ran" >/dev/null 2>&1
if [ -s "$ROOT/tmp/dp-ran" ] && [ "$(PB get "$DP" sandboxed 2>/dev/null)" = absent ]; then ok "a preference cannot be written"; else no "a preference cannot be written"; [ -s "$ROOT/tmp/dp-ran" ] || echo "prepare: the sandboxed preference write did not run (no marker $ROOT/tmp/dp-ran): nothing was shown"; fi
PB clear "$DP" >/dev/null 2>&1 || bad "the preference decoy $DP could not be cleared"
rm -f "$ROOT/tmp/dp-ran"
# The setuid /bin/ps is refused under the sandbox (the control: it runs outside it), and the root's ps lists this account's
# processes there, with the agent's own columns (mac-proc.ts darwinProvider): that the sandboxed side reaches the broker's socket
# only a Mac shows, and here it shows before B starts. The refusal is logged as sandbox-exec's forbidden-exec-sugid at this time.
if starts && [ -n "$(/bin/ps -p $$ -o pid= 2>/dev/null)" ] && [ -z "$(SBX /bin/ps -p $$ -o pid= 2>/dev/null)" ]; then ok "/bin/ps is denied under the sandbox"; else no "/bin/ps is denied under the sandbox"; fi
if SBX /usr/bin/env LC_ALL=C "$PS" -ax -o pid= -o ppid= -o lstart= -o uid= -o tty= -o command= 2>/dev/null | /usr/bin/awk -v p=$$ -v u="$(/usr/bin/id -u)" '$1 == p && $8 == u { f = 1 } END { exit !f }'; then ok "the root's ps lists this account's processes under the sandbox"; else no "the root's ps lists this account's processes under the sandbox"; fi
# What the switch's stop asks of a leader on a Mac (src/lib/home-processes.ts): the root's lsof, then its ps, with the run's names. A
# refusal shows here, before anything leads, and not in the switch back (run 3c7e5e).
HP="$ROOT/tmp/home-processes"; mkdir -p "$HP"
SBX /usr/bin/env WALNUT_REHEARSAL_OFFLINE=1 WALNUT_LSOF_PROGRAM="$ROOT/psbin/lsof" WALNUT_PS_PROGRAM="$PS" "$BUN" "$ROOT/code/scripts/leader-switch/real/mac/home-processes-check.ts" "$HP" >"$HP.out" 2>&1
sed 's/^/prepare: /' "$HP.out" | head -5
if /usr/bin/grep -qx 'home-processes: ok' "$HP.out"; then ok "the processes in a folder are listed under the sandbox, with their command lines"; else no "the processes in a folder are listed under the sandbox, with their command lines"; fi
# The server module loads under the sandbox with the run's own environment (no port is opened by loading it), on Walnut's own
# SQLite the stage packed (mac-load-check.ts, real/mac/stage-sqlite.ts): Apple's build fails it.
cd "$ROOT/code" || exit 1
LC="$ROOT/tmp/loadcheck"
if SBX "$BUN" -e "process.env.OPEN_WALNUT_HOME='$ROOT/machine/.open-walnut'; await import('./scripts/leader-switch/mac-load-check.ts')" >"$LC.out" 2>"$LC.err"; then ok "the server module loads under the sandbox with the run's environment"; else no "the server module loads under the sandbox with the run's environment"; /usr/bin/grep '^mac-load-check:' "$LC.err"; head -c 600 "$LC.err"; fi
if /usr/bin/grep -qx 'sqlite file: ok' "$LC.out"; then ok "SQLite writes and reads a database file under the sandbox"; else no "SQLite writes and reads a database file under the sandbox"; fi
kill -TERM "$LPID" 2>/dev/null
[ $fail -eq 0 ] && echo "prepare: all passed" || echo "prepare: FAILED"
exit $fail
