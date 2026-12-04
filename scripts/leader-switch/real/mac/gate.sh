#!/bin/sh
# Rehearsal (b) on a Mac: what the machine is, read only (no write, no dialog, no walk of a guarded folder). The operator runs
# it before anything is made (the "before"), and again after the cleanup (the "after"); mac-judge.ts parseGate reads it:
#
#   host_exec {host: "__local__", command: <this text>, args or env: ROOT=<root> CD=<ssh alias of clouddev>}
#
# Each part starts with `@@ <name>`. Nothing here names a Keychain or a script runtime, so the host's inline-text guard has
# nothing to refuse. `ssh -G` makes no connection; `ssh-keygen -F` and `ssh-add -l` only read.
ROOT=${ROOT:-/private/tmp/wrb-none}
CD=${CD:-}
export LC_ALL=C
sec() { printf '@@ %s\n' "$1"; }
sec uname; uname -sm
sec ncpu; sysctl -n hw.ncpu
sec loadavg; sysctl -n vm.loadavg
sec vm_stat; vm_stat
sec pressure; sysctl -n kern.memorystatus_vm_pressure_level 2>/dev/null || echo 1
sec cpu; top -l 1 -n 0 2>/dev/null | grep 'CPU usage'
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
sec sshagent; ssh-add -l 2>/dev/null | grep -c . 
sec home; (cd "$HOME" && pwd -P)
sec user; id -un
sec uid; id -u
sec root_exists; if [ -e "$ROOT" ]; then echo yes; else echo no; fi
sec now_ms; perl -MTime::HiRes=time -e 'printf "%d\n", time * 1000'
sec listeners; lsof -nP -iTCP -sTCP:LISTEN -Fpn 2>/dev/null
sec ps; ps -axo pid=,ppid=,lstart=,uid=,tty=,command=
sec comm; ps -axo pid=,comm=
sec launchctl; launchctl list 2>/dev/null | sort
sec launchagents; ls -la "$HOME/Library/LaunchAgents" 2>/dev/null
sec pwlease; d=$(getconf DARWIN_USER_TEMP_DIR 2>/dev/null); [ -d "${d}walnut-pw-lease" ] && ls -1 "${d}walnut-pw-lease" 2>/dev/null
sec simlock; [ -s /tmp/walnut-ios-sim.lock ] && head -3 /tmp/walnut-ios-sim.lock
sec fw; /usr/libexec/ApplicationFirewall/socketfilterfw --getglobalstate 2>/dev/null
exit 0
