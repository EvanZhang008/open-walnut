#!/bin/sh
# The fake Mac's step S5 (rehearsal (b) with B on this Linux computer, `--real-dial-fake`; real/mac/prepare.sh is the Mac's):
# make the sandbox stand-in (sandbox.sh) and prove it before the agent starts under it.
#
#   sh prepare.sh <root> <kernel dir>
#
# <kernel dir> lies beside the root (the root is removed at the cleanup, the stand-in's log is read after it, as the Mac's
# unified log is). It holds the stubs, the list of paths they cover, the stand-in of the Mac's `log show` (bin/log, for
# real/mac/sandbox-denials.sh), the stand-in kernel log, and `marker`, the run's window start (C2 reads from its time).
# Prints `prepare: ...` and `selftest: PASS|FAIL <name>` lines (fake-mac-sandbox.ts FAKE_SELFTEST_CHECKS); exit 0 only when all passed.
set -u
R=${1:-}
K=${2:-}
case "$R" in /*/*) ;; *) echo "prepare: refusing root '$R'"; exit 2 ;; esac
case "$K" in /*/*) ;; *) echo "prepare: refusing kernel dir '$K'"; exit 2 ;; esac
case "$R$K" in *"'"*|*'"'*|*'\'*) echo "prepare: refusing a path with a quote or backslash"; exit 2 ;; esac
[ -x "$R/bin/bun" ] || { echo "prepare: no $R/bin/bun (staging comes first)"; exit 2; }
# The stand-in needs unprivileged user and mount namespaces, and python3 for its second one. A computer without them (a walnut-dev
# run container: docker's seccomp refuses unshare) is named here, so the fake Mac fails with the reason, never runs unsandboxed.
if ! why=$(unshare -r -m /bin/true 2>&1); then echo "prepare: FAIL this computer has no unprivileged user and mount namespaces (unshare -r -m: ${why:-refused}): the fake Mac's sandbox stand-in cannot run here; run the fake Mac where it can (the clouddev host), not in a walnut-dev run container"; exit 3; fi
[ -x /usr/bin/python3 ] || { echo "prepare: FAIL no /usr/bin/python3 (the sandbox stand-in's second user namespace)"; exit 3; }
# `unshare -r -m` starting is not enough (a GitHub ubuntu-24.04 runner's AppArmor leaves the new namespace without capabilities):
# the stand-in's own step, a bind mount, of a temporary file over another.
P=$(mktemp -d) && echo stand-in > "$P/stub" && echo real > "$P/target" || exit 1
if ! why=$(unshare -r -m /bin/sh -c 'mount --bind "$1" "$2" && grep -qx stand-in "$2"' sh "$P/stub" "$P/target" 2>&1); then rm -rf "$P"; echo "prepare: FAIL unshare -r -m starts, but a bind mount inside it fails (${why:-refused}): the fake Mac's sandbox stand-in cannot run here; run the fake Mac on the clouddev host"; exit 3; fi
rm -rf "$P"
DIR=$(cd "$(dirname "$0")" && pwd -P)
fail=0
ok() { echo "selftest: PASS $1"; }
no() { echo "selftest: FAIL $1"; fail=1; }
mkdir -p "$K/bin" "$R/decoy/bin" || exit 1
: > "$K/kernel.log"
: > "$K/sugid-detail.log"
# The root the stand-in keeps writable (sandbox.sh: this account's home, /tmp and /var/tmp are read only inside but for it and $K).
printf '%s\n' "$R" > "$K/root"
touch "$K/marker"

# The stub of a program macOS has setuid or setgid: one line in the Mac's compact log format, caller's name and pid (the Mac
# names the process that asked for the exec), and what was asked for (the Mac's line names no program: this file does).
cat > "$K/stub" <<STUB
#!/bin/sh
# fake Mac: a program that is setuid or setgid on macOS, refused under the sandbox stand-in (sandbox.sh)
now=\$(date '+%Y-%m-%d %H:%M:%S.%3N')
c=\$(cat /proc/\$PPID/comm 2>/dev/null || echo '?')
printf '%s E  kernel[0:0] (Sandbox) Sandbox: %s(%s) deny(1) forbidden-exec-sugid\n' "\$now" "\$c" "\$PPID" >> '$K/kernel.log'
a=\$(tr '\000' ' ' < /proc/\$PPID/cmdline 2>/dev/null | cut -c1-200)
printf '%s %s(%s) exec %s %s; caller: %s\n' "\$now" "\$c" "\$PPID" "\$0" "\$*" "\$a" >> '$K/sugid-detail.log'
exit 126
STUB
cat > "$K/decoy-stub" <<STUB
#!/bin/sh
# fake Mac: the self test's decoy program, refused as the profile refuses it (process-exec), in the Mac's log format
now=\$(date '+%Y-%m-%d %H:%M:%S.%3N')
c=\$(cat /proc/\$PPID/comm 2>/dev/null || echo '?')
printf '%s E  kernel[0:0] (Sandbox) Sandbox: %s(%s) deny(1) process-exec* %s\n' "\$now" "\$c" "\$PPID" '$R/decoy/bin/tool' >> '$K/kernel.log'
exit 126
STUB
cat > "$K/bin/log" <<STUB
#!/bin/sh
# fake Mac: \`log show --start "<Y-m-d H:M:S>" --style compact --predicate ...\` over the stand-in kernel log
[ "\${1:-}" = show ] || { echo "log (fake Mac): only show" >&2; exit 64; }
shift; s=
while [ \$# -gt 0 ]; do case \$1 in --start) s=\$2; shift ;; esac; shift; done
echo 'Timestamp               Ty Process[PID:TID]'
awk -v s="\$s" 'substr(\$0, 1, 19) >= s' '$K/kernel.log'
STUB
chmod 755 "$K/stub" "$K/decoy-stub" "$K/bin/log"
printf '#!/bin/sh\necho ran\n' > "$R/decoy/bin/tool"; chmod 755 "$R/decoy/bin/tool"
echo "$R/decoy/bin/tool" > "$K/decoy-target"

# The programs macOS has setuid or setgid (its /bin, /usr/bin, /usr/sbin, /usr/libexec; real/mac/prepare.sh prints the Mac's own
# list), wherever this computer has one of the same name, each by its real path (a bind mount covers every name of a file).
: > "$K/stubbed.all"
for n in ps top at atq atrm batch crontab login newgrp quota su sudo traceroute traceroute6 wall write postdrop postqueue authopen security_authtrampoline; do
  for d in /bin /sbin /usr/bin /usr/sbin /usr/libexec; do [ -f "$d/$n" ] && readlink -f "$d/$n" >> "$K/stubbed.all"; done
done
sort -u "$K/stubbed.all" > "$K/stubbed"; rm -f "$K/stubbed.all"
echo "prepare: stubbed $(tr '\n' ' ' < "$K/stubbed")"

# The root's own ps, as the Mac's prepare.sh makes it: the ps broker's client script (mac-ps-broker.ts), never a copy of a system
# program. The broker (real/mac/ps-broker.ts) runs outside the stand-in, started by the driver before this step as the Mac's S4b.
BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 "$R/bin/bun" "$R/code/scripts/leader-switch/real/mac/ps-client.ts" --install "$R" || { echo "prepare: FAIL the root's ps (the broker's client script) could not be written"; fail=1; }
# Its lsof answers in full and exits 1, the harder of a Mac's two answers: lsof exits 1 for any file of any process it could not look
# at, and the Mac's sandbox refuses it many. What reads the list must not depend on that code (src/lib/home-processes.ts).
mv "$R/psbin/lsof" "$R/run/lsof-answers" && printf '#!/bin/sh\necho "$*" >> "%s"\n"%s" "$@" 2>/dev/null\necho "lsof: stand-in: a file it could not look at" >&2\nexit 1\n' "$R/tmp/lsof-asked" "$R/run/lsof-answers" > "$R/psbin/lsof" && chmod 755 "$R/psbin/lsof" || { echo "prepare: FAIL the root's lsof stand-in could not be written"; fail=1; }
if [ ! -S "$R/run/ps.sock" ]; then echo "prepare: FAIL the ps broker is not up (no socket $R/run/ps.sock): it starts before this step"; fail=1
else
  # As the Mac's: stdout alone is compared with this shell's pid; stderr is kept apart and shown when the check fails.
  PSOUT=$("$R/psbin/ps" -p $$ -o pid= 2>"$R/run/ps-check.err"); PSRC=$?
  PSERR=$(head -c 200 "$R/run/ps-check.err" 2>/dev/null); rm -f "$R/run/ps-check.err"
  if [ "$PSRC" -eq 0 ] && [ "$(printf %s "$PSOUT" | tr -d ' ')" = "$$" ]; then echo "prepare: the root's ps answers outside the sandbox (through the broker)"
  else echo "prepare: FAIL the root's ps does not answer outside the sandbox (exit $PSRC, stdout '$(printf %s "$PSOUT" | head -c 200)', stderr '$PSERR')"; fail=1; fi
fi

SBX() { sh "$DIR/sandbox.sh" "$K" "$@"; }
sugid() { grep -c 'forbidden-exec-sugid' "$K/kernel.log"; }
if [ "$(SBX /usr/bin/id -u 2>/dev/null)" = "$(id -u)" ]; then ok "the stand-in runs the program as this account"; else no "the stand-in runs the program as this account"; fi
before=$(sugid)
if [ -n "$(/bin/ps -p $$ -o pid= 2>/dev/null)" ] && [ -z "$(SBX /bin/ps -p $$ -o pid= 2>/dev/null)" ] && [ "$(sugid)" -gt "$before" ]; then ok "/bin/ps is denied under the sandbox"; else no "/bin/ps is denied under the sandbox"; fi
if SBX "$R/bin/bun" -e "require('child_process').spawnSync('$R/decoy/bin/tool')" >/dev/null 2>&1 && grep -q "process-exec\\* $R/decoy/bin/tool" "$K/kernel.log"; then ok "the stand-in log holds the decoy program's denial"; else no "the stand-in log holds the decoy program's denial"; fi
if SBX /usr/bin/env LC_ALL=C "$R/psbin/ps" -ax -o pid= -o ppid= -o lstart= -o uid= -o tty= -o command= 2>/dev/null | awk -v p=$$ -v u="$(id -u)" '$1 == p && $8 == u { f = 1 } END { exit !f }'; then ok "the root's ps lists this account's processes under the sandbox"; else no "the root's ps lists this account's processes under the sandbox"; fi
# Writes outside the root are refused, as the Mac's profile refuses them (mac-sandbox.ts writeAllowed): a decoy folder beside the
# root that only this step makes and removes; the control, the same write outside the stand-in, works.
DW="$R-decoy-w"
rm -rf "$DW" && mkdir -m 700 "$DW" || { echo "prepare: FAIL the write decoy folder $DW could not be made"; fail=1; }
if /bin/sh -c "echo x > '$DW/control'" 2>/dev/null && [ -s "$DW/control" ]; then ok "control: a file outside the root can be written outside the sandbox"; else no "control: a file outside the root can be written outside the sandbox"; fi
# As the Mac's: the sandboxed shell writes a marker in the root first, so a stand-in that did not start is no PASS. (The Mac's
# preference test has no stand-in here: Linux has no cfprefsd; the profile's user-preference-write deny is shown on a Mac only.)
rm -f "$R/run/dw-ran"
SBX /bin/sh -c "echo ran > '$R/run/dw-ran'; echo x > '$DW/sandboxed'" 2>/dev/null
if [ -s "$R/run/dw-ran" ] && [ ! -e "$DW/sandboxed" ]; then ok "a file outside the root cannot be written"; else no "a file outside the root cannot be written"; [ -s "$R/run/dw-ran" ] || echo "prepare: the sandboxed write did not run (no marker $R/run/dw-ran): nothing was shown"; fi
if SBX /bin/sh -c "echo x > '$R/run/selftest-w'" 2>/dev/null && [ -s "$R/run/selftest-w" ]; then ok "a file in the root can be written"; else no "a file in the root can be written"; fi
rm -rf "$DW" "$R/run/selftest-w" "$R/run/dw-ran"
# As the Mac's (real/mac/prepare.sh): what the switch's stop asks, through the root's lsof and ps.
HP="$R/tmp/home-processes"; mkdir -p "$HP"
SBX /usr/bin/env WALNUT_REHEARSAL_OFFLINE=1 WALNUT_LSOF_PROGRAM="$R/psbin/lsof" WALNUT_PS_PROGRAM="$R/psbin/ps" "$R/bin/bun" "$R/code/scripts/leader-switch/real/mac/home-processes-check.ts" "$HP" >"$HP.out" 2>&1
sed 's/^/prepare: /' "$HP.out" | head -5
if grep -q 'lsof exits 1,' "$HP.out" && grep -qx 'home-processes: ok' "$HP.out"; then ok "the processes in a folder are listed under the sandbox, with their command lines"; else no "the processes in a folder are listed under the sandbox, with their command lines"; fi
[ $fail -eq 0 ] && echo "prepare: all passed" || echo "prepare: FAILED"
exit $fail
