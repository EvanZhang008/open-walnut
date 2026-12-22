#!/bin/sh
# Rehearsal (b) on a Mac: what the machine is, read only (no write, no dialog, no walk of a guarded folder). The operator runs
# it before anything is made (the "before"), and again after the cleanup (the "after"); mac-judge.ts parseGate reads it, on the Mac only:
#
#   host_exec {host: "__local__", command: <this text>, args or env: ROOT=<root> CD=<ssh alias of clouddev> OUT=<file on the Mac>}
#   then real/mac/gate-facts.ts <OUT> on the Mac: the only part of a gate that leaves the Mac
#
# The 3 hour limit on the lease entries: an older one is a stale file, not a run in progress.
# Each part starts with `@@ <name>`. Nothing here names a Keychain or a script runtime, so the host's inline-text guard has
# nothing to refuse. `ssh -G` makes no connection; `ssh-keygen -F` and `ssh-add -l` only read; the reach part makes one
# BatchMode ssh (the VP's rule of 12-05).
ROOT=${ROOT:-/private/tmp/wrb-none}
CD=${CD:-}
# The output is the Mac's whole process list (the person's other sessions with their prompts and work paths): it stays on the Mac.
# OUT names the file it goes to (owner only); gate-facts.ts reads it there and prints only the whitelisted facts (mac-gate-facts.ts).
# Without an absolute OUT nothing is read or printed; at the end one line says where the output went. Its errors go to $OUT.err.
OUT=${OUT:-}
case "$OUT" in /*) ;; *) echo "gate: refused: OUT=<an absolute file on this Mac> is required (the gate's output never leaves the Mac)"; exit 2 ;; esac
umask 077
( : >"$OUT" ) 2>/dev/null || { echo "gate: refused: OUT cannot be written"; exit 2; }
exec 3>&1 >"$OUT" 2>"$OUT.err"
export LC_ALL=C
sec() { printf '@@ %s\n' "$1"; }
# The two large parts come first: the host keeps the END of a long answer (a cut drops the start), and the small facts below must survive it.
sec ps; ps -ax -o pid= -o ppid= -o lstart= -o uid= -o tty= -o command=
sec comm; ps -ax -o pid= -o comm=
# The program and folder of each Walnut-shaped process (the same filter as kindOf in mac-judge.ts), so the baseline snapshot has the
# real program paths the agent's later snapshots have. The bracket keeps this grep out of its own list.
sec paths; pids=$(ps -ax -o pid= -o command= | grep -E '[c]laude|[a]cp|[w]alnut|[d]aemon-(linux|darwin)-' | awk '{print $1}' | paste -sd, -); [ -n "$pids" ] && lsof -a -p "$pids" -d cwd,txt -Fpfn 2>/dev/null
sec uname; uname -sm
sec ncpu; sysctl -n hw.ncpu
sec loadavg; sysctl -n vm.loadavg
sec vm_stat; vm_stat
sec pressure; sysctl -n kern.memorystatus_vm_pressure_level 2>/dev/null || echo 1
sec cpu; top -l 2 -s 1 -n 0 2>/dev/null | grep 'CPU usage' | tail -1
sec df; df -Pk /private/tmp
sec hold; if [ -e "$HOME/.config/walnut/hold" ]; then echo yes; head -1 "$HOME/.config/walnut/hold"; else echo no; fi
sec holdlines; if [ -e "$HOME/.config/walnut/hold" ]; then awk 'END { print NR }' "$HOME/.config/walnut/hold"; fi
sec night; if [ -e "$HOME/.config/walnut/night-quiet" ]; then echo yes; else echo no; fi
sec hour; date +%H
sec clt; xcode-select -p 2>/dev/null || echo none
sec tools; for t in codesign sandbox-exec ssh tar lsof shasum caffeinate perl; do if command -v "$t" >/dev/null 2>&1; then echo "$t=yes"; else echo "$t=no"; fi; done
sec ssh; if [ -n "$CD" ]; then ssh -G "$CD" 2>/dev/null | grep -E '^(hostname|user|port|proxycommand|identityfile|controlpath|hostkeyalias) '; fi
sec hostkey
if [ -n "$CD" ]; then
  h=$(ssh -G "$CD" 2>/dev/null | awk '$1 == "hostkeyalias" {print $2; exit}')
  [ -n "$h" ] || h=$(ssh -G "$CD" 2>/dev/null | awk '$1 == "hostname" {print $2; exit}')
  p=$(ssh -G "$CD" 2>/dev/null | awk '$1 == "port" {print $2; exit}')
  [ "$p" = 22 ] || h="[$h]:$p"
  ssh-keygen -F "$h" 2>/dev/null | grep -c . 
else echo 0; fi
# Whether the Mac reaches clouddev the way the ssh master (S3) will: one BatchMode ssh to the alias that runs `true` there, with
# S3's host key rule, no forward, no shared master, under a 30 s alarm. It is the one connection the gate makes, and BatchMode
# never asks for anything. A DNS look-up is not enough: the user's ssh config may reach the host through a ProxyCommand
# (the first real run stopped at S3 on a name the Mac's DNS did not know; the second gate's look-up then judged a reachable host
# unreachable). Prints `rc <exit>` and ssh's last line.
sec reach
if [ -n "$CD" ]; then
  out=$(perl -e 'alarm 30; exec @ARGV' /usr/bin/ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o CheckHostIP=no -o UpdateHostKeys=no -o ConnectTimeout=20 -o ControlMaster=no -o ControlPath=none -o ClearAllForwardings=yes -o ForwardAgent=no -o ForwardX11=no -o LogLevel=ERROR "$CD" true </dev/null 2>&1); rc=$?
  echo "rc $rc"; printf '%s\n' "$out" | tail -1
fi
sec sshagent; ssh-add -l 2>/dev/null | grep -c . 
sec home; (cd "$HOME" && pwd -P)
sec user; id -un
sec uid; id -u
sec root_exists; if [ -e "$ROOT" ]; then echo yes; else echo no; fi
# The run root (its run id names this run's freeze) and the deploy queue runner's last line: a deploy that only waits under this
# run's freeze (F1) is no wait (mac-judge.ts heldByRunFreeze). Read only; nothing printed when the file is missing.
sec root; echo "$ROOT"
sec runner; tail -1 "$HOME/.local/state/open-walnut/deploy-queue/runner.log" 2>/dev/null
# The gate's own shell: the judge leaves it, its parents (the host_exec job) and its children (this ps) out of "another run".
sec self; echo $$
# The Mac's zone (read only): ps's lstart is local time; the judge converts it to UTC with the zone's rules (or this offset).
sec tz; date +%z; readlink /etc/localtime 2>/dev/null
sec now_ms; perl -MTime::HiRes=time -e 'printf "%d\n", time * 1000'
# The ports the OS picks for a listener (the plan's range must hold them: a daemon there opens one).
sec ephemeral; sysctl -n net.inet.ip.portrange.first net.inet.ip.portrange.last 2>/dev/null
sec listeners; lsof -nP -iTCP -sTCP:LISTEN -Fpn 2>/dev/null
sec launchctl; launchctl list 2>/dev/null | sort
sec launchagents; ls -la "$HOME/Library/LaunchAgents" 2>/dev/null
sec pwlease; d=$(getconf DARWIN_USER_TEMP_DIR 2>/dev/null); [ -d "${d}walnut-pw-lease" ] && find "${d}walnut-pw-lease" -mindepth 1 -maxdepth 1 -mmin -180 2>/dev/null
sec simlock; [ -s /tmp/walnut-ios-sim.lock ] && head -3 /tmp/walnut-ios-sim.lock
sec fw; /usr/libexec/ApplicationFirewall/socketfilterfw --getglobalstate 2>/dev/null
# The end marker, last: a file without it was cut, and is refused (mac-judge.ts gate-complete).
sec end; echo complete
echo "gate: written to $OUT" >&3
exit 0
