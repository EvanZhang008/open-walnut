#!/bin/sh
# Puts a downloaded Walnut.app in place of the running one and opens it: the
# step Squirrel's ShipIt does for an Electron app's quitAndInstall.
# AppUpdater.swift copies the verified new app NEXT TO the old one first (same
# folder, same volume, so every move below is a rename) and starts this script;
# the app then stops its server and quits. Nothing is replaced while it runs.
#
#   apply-update.sh <app pid> <installed Walnut.app> <new app> <log file>
#
# A pid of 0 means no app to wait for: how a build you made yourself goes in
# place (desktop/README.md, "Putting a build in place"). It refuses while the
# app itself still runs, and opens the new app in the background.
#
# Never keep the old app as a copy: every copy is one more app with Walnut's
# identity, and a process left running from one asks macOS for permissions
# (Local Network, files) as that copy (2026-11-12). The old app has another
# name only until the new one is known to work and is deleted in the same run, and
# the session hosts that ran from it (the daemon's, a deploy's server) are ended so
# they start again under the new app.
#
# Whatever fails, and wherever this is stopped, one whole app is at the target:
#  - the two apps change places in one step, so there is no moment without one;
#  - which app is the old one is read from the disk (its inode, which a rename
#    keeps), so every way out can tell what was done so far;
#  - the work runs in a child, and this shell finishes for one that is killed.
# When the old app could not be put back it stays under its other name, and that is opened.
#
# WALNUT_APPLY_UPDATE_STARTING=<file>: the new app says when it starts. The file is
# made before the swap and the app removes it (AppUpdateStarts; removing works on a full
# disk). An app that ends without that, or still has not after ten minutes, goes out
# again, and $WALNUT_APPLY_UPDATE_FAILED (<file>.failed without it) then has a line with
# $WALNUT_APPLY_UPDATE_VERSION, so it is not offered by itself again. Only the app takes a
# line out, when the person tries that one again.
# Exit codes: 0 updated, 1 the old app kept, 2 bad arguments.

pid="$1"; target="$2"; staged="$3"; log="${4:-/dev/null}"
# Tests swap the opener for a stub (tests/scripts/apply-update.test.ts).
open_app="${WALNUT_APPLY_UPDATE_OPEN:-/usr/bin/open}"
say() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >> "$log"; }

if [ -z "$pid" ] || [ -z "$target" ] || [ -z "$staged" ]; then
  say "usage: apply-update.sh <pid> <target> <staged> <log>"; exit 2
fi
case "$pid" in *[!0-9]*) say "refusing a pid that is not a number: $pid"; exit 2 ;; esac
case "$target" in *.app) ;; *) say "refusing a target that is not an .app: $target"; exit 2 ;; esac
[ -d "$target" ] || { say "no app at $target"; exit 2; }
[ -d "$staged" ] || { say "no staged app at $staged"; exit 2; }

# A planned restart's marker (src/core/planned-restart.ts): the server this update stops
# (the app's own, or a deploy's under one of the session hosts ended below) says it stopped
# for an app update, so the next boot on the same build is not counted as a restart on its
# own (the server.restarts alarm; 2026-11-20 two installs rang it). Best effort. The app
# writes it itself before it stops the server it started (AppUpdateBridge.swift); this script
# writes it before it ends the old app's session hosts, and, for a build put in place by hand
# with no host to end, before the new app opens (the app was quit first, with its server).
walnut_home="${OPEN_WALNUT_HOME:-$HOME/.open-walnut}"
write_planned_restart() {
  [ -d "$walnut_home" ] || return 0
  mkdir -p "$walnut_home/local" 2>/dev/null || return 0
  marker="$walnut_home/local/planned-restart.json"
  # A deploy's fresh marker, left right before its own stop, keeps its reason; a stale one
  # (older than the server's 5 minutes) or an earlier update's is replaced.
  if [ -e "$marker" ] && [ -n "$(find "$marker" -mmin -5 2>/dev/null)" ] \
    && ! grep -q '"reason":"app-update"' "$marker" 2>/dev/null; then
    return 0
  fi
  printf '{"at":"%s","reason":"app-update"}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$marker.$$.tmp" 2>/dev/null \
    && mv -f "$marker.$$.tmp" "$marker" 2>/dev/null || rm -f "$marker.$$.tmp" 2>/dev/null
  return 0
}
# A build put in place by hand (pid 0) with no host ended: the app was quit first, and with it the
# server it started; the new app starts it again on its build. The next boot finds the marker.
by_hand() { [ "$pid" = 0 ] && [ -z "${old_hosts:-}" ] && write_planned_restart; }

exe="$target/Contents/MacOS/Walnut"
# Processes started from the app's executable: "<pid> host" for a session host
# (`Walnut --session-host -- <program>`), "<pid> main" for the app itself, "<pid> app"
# for its other programs (`Walnut --app-core`). Of a
# host's two generations (it re-execs itself once to disclaim) only the outer
# one is listed: a signal to it reaches the inner one and the program below.
# This person's only: another one logged in on this Mac may run the same app. And whole lines (ww).
me="$(id -u)"
app_processes() {
  ps -xww -U "$me" -o pid= -o ppid= -o command= 2>/dev/null | awk -v exe="$exe" '
    { cmd = $0; sub(/^ *[0-9]+ +[0-9]+ /, "", cmd)
      if (cmd != exe && index(cmd, exe " ") != 1) next
      if (index(cmd, exe " --session-host ") == 1) host[$1] = $2; else other[$1] = cmd == exe ? "main" : "app" }
    END { for (p in host) if (!(host[p] in host)) print p " host"
          for (p in other) print p " " other[p] }' || true
}

only() { app_processes | awk -v kind="$1" '$2 == kind { print $1 }'; }
runs() { [ -n "$(only main)" ]; }

starting="${WALNUT_APPLY_UPDATE_STARTING:-}"
open_flags=""
if [ "$pid" = 0 ]; then
  if app_processes | grep -v ' host$' | grep -q .; then
    say "Walnut is still running from $target; quit it first"
    exit 1
  fi
  open_flags="-g"
  starting=""
fi

# macOS answers an `open` right after a swap with an error now and then.
open_it() {
  tries=1
  until "$open_app" $open_flags "$1"; do
    [ "$tries" -ge 3 ] && { say "could not open $1"; return 1; }
    tries=$((tries + 1))
    sleep 1
    runs && return 0
  done
}

# The two names an app has while it is not at the target; a run that is killed leaves them, and
# the next one that finishes deletes them.
backup="${target%.app}.previous-$$.app"
aside="${target%.app}.previous-$$-aside.app"
id() { ls -di "$1" 2>/dev/null | awk '{ print $1; exit }'; }
old="$(id "$target")"
in_place() { [ "$(id "$target")" = "$1" ]; }

# `mv` onto a folder that is there would put the app inside it.
move() { [ ! -e "$2" ] && mv "$1" "$2"; }
# Both names change places at once: renameatx_np with RENAME_SWAP, or renameat2 on the Linux the
# tests run on. No program of macOS does this, and Perl is the one there that can ask for it.
exchange() {
  perl -e 'my ($call, $here) = $^O eq "darwin" ? (488, -2) : (316, -100);
    exit(syscall($call, $here, $ARGV[0], $here, $ARGV[1], 2) == 0 ? 0 : 1)' "$1" "$2" 2>/dev/null
}
# Puts the app whose inode is $1 at the target, from wherever this run left it.
place() {
  [ -n "$1" ] || return 1
  in_place "$1" && return 0
  from=""
  for name in "$backup" "$aside"; do [ "$(id "$name")" = "$1" ] && from="$name"; done
  [ -n "$from" ] || return 1
  exchange "$from" "$target"
  in_place "$1" && return 0
  # Without that, in two steps.
  free="$backup"; [ -e "$free" ] && free="$aside"
  if [ -e "$target" ]; then move "$target" "$free" || return 1; fi
  move "$from" "$target"
  in_place "$1" && return 0
  [ -e "$target" ] || move "$free" "$target"
  return 1
}

# The app of these hosts is no longer in place, so whatever starts a host again (the
# server for its daemon, launchd for a deploy's server) starts it from the one that is.
# SIGTERM: the host passes it on, the daemon keeps its sessions for the next one.
end_hosts() {
  [ -n "$1" ] || return 0
  write_planned_restart
  say "ending the session hosts of the $2 app: $(echo $1)"
  end_all "$1" "${WALNUT_APPLY_UPDATE_HOST_TICKS:-200}" || say "session hosts still running from the $2 app:$alive"
}
# SIGTERM, then a wait of $2 ticks of 0.1 s. False: `alive` still run.
end_all() {
  for p in $1; do [ "$p" -gt 1 ] 2>/dev/null && kill -TERM "$p" 2>/dev/null; done
  ticks=0
  while :; do
    alive=""
    for p in $1; do kill -0 "$p" 2>/dev/null && alive="$alive $p"; done
    [ -z "$alive" ] && return 0
    ticks=$((ticks + 1))
    [ "$ticks" -gt "$2" ] && return 1
    sleep 0.1
  done
}

# Every other app of this run, and one a run before it could not delete (it was stopped).
delete_rest() {
  rm -rf "$backup"
  rm -rf "$aside"
  for left in "${target%.app}".previous-*.app; do
    [ -d "$left" ] || continue
    owner="${left##*.previous-}"; owner="${owner%.app}"
    kill -0 "${owner%%-*}" 2>/dev/null && continue
    rm -rf "$left" && say "removed a leftover old app: $left"
  done
}

# The new app stays. One that says when it starts was opened before this.
finish() {
  trap : TERM HUP INT
  delete_rest
  say "updated $target"
  if [ -z "$starting" ]; then
    by_hand
    [ -n "${stopping:-}" ] || runs || open_it "$target"
  fi
  exit 0
}

# An app that was opened and did not start. A hung one has nothing on the screen, and its files are
# about to go. Looked for twice: one opened a moment ago may not show yet.
end_new_app() {
  for look in 1 2; do
    mine="$(only main)"
    if [ -n "$mine" ] && ! end_all "$mine" "${WALNUT_APPLY_UPDATE_APP_TICKS:-100}"; then
      for p in $(only main); do
        for q in $mine; do [ "$p" = "$q" ] && kill -KILL "$p" 2>/dev/null; done
      done
    fi
    [ "$look" = 1 ] && [ -n "${stopping:-}" ] && sleep 1
  done
}

# The old app stays, or comes back.
go_back() {
  trap : TERM HUP INT
  say "$1"
  back="$target"; new_hosts=""
  # With no inode read at the start nothing was moved either.
  if [ -n "$old" ] && ! in_place "$old"; then
    # A second try: this one matters most.
    if place "$old" || { sleep 1; place "$old"; }; then
      say "the old app is back"
    else
      say "could not put the old app back"
      for name in "$backup" "$aside"; do [ "$(id "$name")" = "$old" ] && back="$name"; done
    fi
    new_hosts="$(only host)"
  fi
  # The app that quit is gone and the old one is opened below, so what runs meanwhile is the new one.
  if [ -n "$starting" ] && [ -e "$starting" ] && { [ -n "${has_quit:-}" ] || ! kill -0 "$pid" 2>/dev/null; }; then end_new_app; fi
  end_hosts "$new_hosts" new
  in_place "$old" && delete_rest
  [ -n "$starting" ] && rm -f "$starting"
  [ -n "${stopping:-}" ] || runs || open_it "$back"
  exit 1
}

# This run was stopped: by a signal (the Mac shuts down), or its child was killed.
settle() {
  trap : TERM HUP INT
  [ -n "$old" ] && [ -e "$target" ] && ! in_place "$old" && { [ -z "$starting" ] || [ ! -e "$starting" ]; } && finish
  go_back "stopped before the new app had started"
}

# Whether the new app starts. macOS may check a new app for a while before it runs: 60 looks, one a
# second. One that ran and is gone has ended. Moving the drafts of the app before it in may take
# three minutes, with no window yet.
did_start() {
  looks=0; missing=0; gone="${WALNUT_APPLY_UPDATE_MISSING_LOOKS:-60}"
  while [ -e "$starting" ] && [ "$looks" -lt "${WALNUT_APPLY_UPDATE_START_LOOKS:-600}" ]; do
    looks=$((looks + 1))
    if runs; then missing=0; [ "$gone" -gt 5 ] && gone=5; else missing=$((missing + 1)); fi
    [ "$missing" -ge "$gone" ] && break
    sleep 1
  done
  [ ! -e "$starting" ]
}

update() {
  trap 'stopping=1; settle' TERM HUP INT
  if [ "$pid" != 0 ]; then
    say "waiting for pid $pid to quit"
    # 600 ticks of 0.1 s; a test shortens the wait.
    ticks="${WALNUT_APPLY_UPDATE_WAIT_TICKS:-600}"
    i=0
    while kill -0 "$pid" 2>/dev/null; do
      i=$((i + 1))
      if [ "$i" -gt "$ticks" ]; then
        # The app never quit (an alert, a hang): leave everything as it is.
        say "pid $pid still running after $ticks ticks; update not applied"
        exit 1
      fi
      sleep 0.1
    done
    has_quit=1
  fi
  [ -n "$old" ] || go_back "could not look at $target; update not applied"
  if [ -n "$starting" ]; then
    printf '%s' "${WALNUT_APPLY_UPDATE_VERSION:-}" > "$starting"
    [ -e "$starting" ] || go_back "could not make $starting (a full disk?); update not applied"
  fi

  # Taken before the swap: after it, a host the new app starts has the same command line.
  old_hosts="$(only host)"
  move "$staged" "$backup" || go_back "could not move $staged; update not applied"
  place "$(id "$backup")" || go_back "could not put the new app in place"
  end_hosts "$old_hosts" old
  if [ -n "$starting" ]; then
    by_hand
    open_it "$target"
    if ! did_start; then
      failed="${WALNUT_APPLY_UPDATE_FAILED:-$starting.failed}"
      grep -qxF -e "${WALNUT_APPLY_UPDATE_VERSION:-}" "$failed" 2>/dev/null || printf '%s\n' "${WALNUT_APPLY_UPDATE_VERSION:-}" >> "$failed"
      go_back "the new app did not start"
    fi
  fi
  finish
}

( update ) &
work=$!
trap 'stopping=1; kill -TERM "$work" 2>/dev/null' TERM HUP INT
wait "$work"; status=$?
while kill -0 "$work" 2>/dev/null; do wait "$work"; status=$?; done
trap : TERM HUP INT
[ "$status" -lt 128 ] && exit "$status"
# What the killed child was in the middle of (a rename) has ended after this.
sleep 1
settle
