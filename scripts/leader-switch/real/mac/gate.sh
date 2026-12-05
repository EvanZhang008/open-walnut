#!/bin/sh
# Rehearsal (b) on a Mac: what the machine is, read only (no write, no dialog, no walk of a guarded folder). The operator runs
# it before anything is made (the "before"), and again after the cleanup (the "after"); mac-judge.ts parseGate reads it:
#
#   host_exec {host: "__local__", command: <this text>, args or env: ROOT=<root> CD=<ssh alias of clouddev>}
#
# The 3 hour limit on the lease entries: an older one is a stale file, not a run in progress.
# Each part starts with `@@ <name>`. Nothing here names a Keychain or a script runtime, so the host's inline-text guard has
# nothing to refuse. `ssh -G` makes no connection; `ssh-keygen -F` and `ssh-add -l` only read.
ROOT=${ROOT:-/private/tmp/wrb-none}
CD=${CD:-}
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
# Whether the Mac can resolve the clouddev alias's hostname (read only: the system resolver, no connection): the first real run
# stopped at the ssh master when it could not (the Mac on a network whose DNS does not know the name). An address is skipped.
sec resolve
if [ -n "$CD" ]; then
  n=$(ssh -G "$CD" 2>/dev/null | awk '$1 == "hostname" {print $2; exit}')
  echo "name $n"
  case "$n" in *[!0-9.]*) dscacheutil -q host -a name "$n" 2>/dev/null | grep -cE '^ipv?6?_?address:' ;; *) echo 1 ;; esac
fi
sec sshagent; ssh-add -l 2>/dev/null | grep -c . 
sec home; (cd "$HOME" && pwd -P)
sec user; id -un
sec uid; id -u
sec root_exists; if [ -e "$ROOT" ]; then echo yes; else echo no; fi
# The gate's own shell: the judge leaves it, its parents (the host_exec job) and its children (this ps) out of "another run".
sec self; echo $$
sec now_ms; perl -MTime::HiRes=time -e 'printf "%d\n", time * 1000'
sec listeners; lsof -nP -iTCP -sTCP:LISTEN -Fpn 2>/dev/null
sec launchctl; launchctl list 2>/dev/null | sort
sec launchagents; ls -la "$HOME/Library/LaunchAgents" 2>/dev/null
sec pwlease; d=$(getconf DARWIN_USER_TEMP_DIR 2>/dev/null); [ -d "${d}walnut-pw-lease" ] && find "${d}walnut-pw-lease" -mindepth 1 -maxdepth 1 -mmin -180 2>/dev/null
sec simlock; [ -s /tmp/walnut-ios-sim.lock ] && head -3 /tmp/walnut-ios-sim.lock
sec fw; /usr/libexec/ApplicationFirewall/socketfilterfw --getglobalstate 2>/dev/null
exit 0
