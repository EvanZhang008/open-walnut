#!/bin/bash
# The loop device for a Linux machine with no sound card: a PulseAudio of its own, in user space, no root.
# Every sink is a null sink, so nothing reaches a real device, and the machine's own sound server (if it
# has one) is never touched: this one has its own socket in <folder>/run.
#
#   the page plays into    PageOut  --(delay)-->  RoomOut  <-- the room plays into
#                                                    |
#                                                 PageIn      the one microphone, which hears both
#
# What the page plays reaches the microphone after a delay, as a real speaker's sound reaches a real
# microphone; what the room plays reaches it at once. With a delay of 0 there is one sink: the page and
# the room play into it and the microphone is its other end, as on a loop device with no delay.
#
# usage: linux-loop.sh install <folder>            fetch PulseAudio (Debian packages) and unpack it into <folder>
#        linux-loop.sh start <folder> [delay ms] [steady | creep=<ms per s>[:<span ms>]]
#                                                  start it (default 60) and write <folder>/env.sh
#                                                  steady: the delayed path never retunes itself (below)
#                                                  creep=0.1: the delay grows 0.1 ms each second until it is <span>
#                                                  (default 20) ms longer, then shrinks as fast, and so on
#        linux-loop.sh measure <folder>            the delay and the level, measured at the microphone
#        linux-loop.sh second <folder> <ms>        make a second path ready, <ms> longer than the first, and silent
#        linux-loop.sh jump <folder>               the page's sound takes the second path from now: the delay jumps
#        linux-loop.sh back <folder>               back to the first path; the second is taken away
#        linux-loop.sh stop <folder>               end it: it is asked to exit
# Then:  . <folder>/env.sh; bash run.sh ...        env.sh names the server and the devices (VOICE_LOOP_*)
# <folder> is never inside the repo. `install` is not needed where `pulseaudio` and `pactl` are installed.
set -u
D="$(cd "$(dirname "$0")" && pwd -P)"
REPO="$(cd "$D/../../.." && pwd -P)"
note() { echo "linux-loop.sh: $*" >&2; }
refuse() { note "$*"; exit 2; }
CMD="${1:-}"; DIR="${2:-}"
[ -n "$CMD" ] && [ -n "$DIR" ] || { sed -n '2,/^set -u/p' "$0" | sed -e '/^set -u/d' -e 's/^# \{0,1\}//'; exit 2; }
[ "$(uname -s)" = Linux ] || refuse "this is the loop for Linux (on macOS: a virtual loop device, see README.md)"
mkdir -p "$DIR" || exit 2
DIR="$(cd "$DIR" && pwd -P)"
case "$DIR/" in "$REPO"/*) refuse "$DIR is inside the repo: the sound server stays out of it" ;; esac
ROOT="$DIR/root"; RUN="$DIR/run"; SOCKET="$RUN/pulse/native"
MULTI="$(dpkg-architecture -qDEB_HOST_MULTIARCH 2> /dev/null || echo "$(uname -m)-linux-gnu")"
# The unpacked PulseAudio first, the machine's own second.
export PATH="$ROOT/usr/bin:$PATH"
# Its modules need each other, and look where a system install has them: the loader is told where they are.
mods() { ls -d "$ROOT"/usr/lib/pulse-*/modules 2> /dev/null | head -1; }
libs() { export LD_LIBRARY_PATH="$(mods):$ROOT/usr/lib/$MULTI/pulseaudio:$ROOT/usr/lib/$MULTI:$ROOT/lib/$MULTI${LD0:+:$LD0}"; }
LD0="${LD_LIBRARY_PATH:-}"; libs
export PULSE_SERVER="unix:$SOCKET" PULSE_RUNTIME_PATH="$RUN/pulse" PULSE_STATE_PATH="$DIR/state" PULSE_COOKIE="$DIR/state/cookie" XDG_RUNTIME_DIR="$RUN"
up() { pactl info > /dev/null 2>&1; }
# A delayed path is a loopback module; what it plays into the room's sink is a sink input, found by its module.
input_of() { pactl list sink-inputs | awk -v m="$1" '/^Sink Input #/ { i = substr($3, 2) } /Owner Module:/ && $3 == m { print i }'; }
# One path silent and the other sounding, in one connection to the server, so no gap and no doubling lies between.
switch() { # the sink input to silence, the one to sound
  printf 'set-sink-input-mute %s 1\nset-sink-input-mute %s 0\n' "$1" "$2" | pacmd > /dev/null 2>&1 && return
  pactl set-sink-input-mute "$1" 1; pactl set-sink-input-mute "$2" 0
}

install() {
  command -v dpkg > /dev/null || refuse "install unpacks Debian packages: dpkg is needed (or install pulseaudio your own way)"
  local suite arch idx mirror="${VOICE_LOOP_MIRROR:-https://deb.debian.org/debian}"
  suite="$(. /etc/os-release 2> /dev/null; echo "${VERSION_CODENAME:-bookworm}")"; arch="$(dpkg --print-architecture)"
  mkdir -p "$DIR/debs" "$ROOT"; idx="$DIR/debs/Packages-$suite-$arch"
  [ -s "$idx" ] || curl -fsSL "$mirror/dists/$suite/main/binary-$arch/Packages.gz" | gzip -dc > "$idx" || refuse "no package list for $suite/$arch at $mirror"
  fetch() { # a package: fetched, checked against the list's sha256, unpacked
    local file sum deb
    read -r file sum < <(awk -v p="$1" 'BEGIN { RS = ""; FS = "\n" } $1 == "Package: " p { for (i = 1; i <= NF; i++) { if ($i ~ /^Filename: /) f = substr($i, 11); if ($i ~ /^SHA256: /) s = substr($i, 9) } print f, s; exit }' "$idx")
    [ -n "${file:-}" ] || refuse "the package list has no $1"
    deb="$DIR/debs/$(basename "$file")"
    [ -s "$deb" ] || curl -fsSL -o "$deb" "$mirror/$file" || refuse "could not fetch $1"
    echo "$sum  $deb" | sha256sum -c --status || { rm -f "$deb"; refuse "$1 does not match the list's sha256"; }
    dpkg -x "$deb" "$ROOT" && echo "unpacked $(basename "$file")"
  }
  fetch pulseaudio; fetch pulseaudio-utils; libs
  # The libraries the machine lacks, by the name the loader misses; four rounds, as one may need another.
  local round lib pkg mods; mods="$(mods)"
  for round in 1 2 3 4; do
    for lib in $(ldd "$ROOT/usr/bin/pulseaudio" "$ROOT/usr/bin/pactl" "$ROOT/usr/bin/pacat" $mods/module-{native-protocol-unix,null-sink,loopback,remap-source}.so 2> /dev/null | awk '/not found/ { print $1 }' | sort -u); do
      case "$lib" in
        libpulsecore-*|libpulsecommon-*|libpulse.so.*|libpulse-simple.so.*) pkg=libpulse0 ;;
        libtdb.so.*) pkg=libtdb1 ;; libspeexdsp.so.*) pkg=libspeexdsp1 ;; libsoxr.so.*) pkg=libsoxr0 ;;
        libsndfile.so.*) pkg=libsndfile1 ;; libltdl.so.*) pkg=libltdl7 ;; liborc-0.4.so.*) pkg=liborc-0.4-0 ;;
        libwebrtc_audio_processing.so.*) pkg=libwebrtc-audio-processing1 ;; libfftw3f.so.*) pkg=libfftw3-single3 ;;
        libXtst.so.*) pkg=libxtst6 ;; libX11-xcb.so.*) pkg=libx11-xcb1 ;; libICE.so.*) pkg=libice6 ;; libSM.so.*) pkg=libsm6 ;;
        libasyncns.so.*) pkg=libasyncns0 ;; libdbus-1.so.*) pkg=libdbus-1-3 ;; libcap.so.*) pkg=libcap2 ;;
        libwrap.so.*) pkg=libwrap0 ;; libnsl.so.*) pkg=libnsl2 ;; libtirpc.so.*) pkg=libtirpc3 ;;
        libasound.so.*) pkg=libasound2 ;; libsystemd.so.*) pkg=libsystemd0 ;; libapparmor.so.*) pkg=libapparmor1 ;;
        # What libsndfile reads other formats with; libFLAC's package carries its version in its name.
        libFLAC.so.*) pkg="libflac${lib##*.so.}" ;; libvorbis.so.*) pkg=libvorbis0a ;; libvorbisenc.so.*) pkg=libvorbisenc2 ;;
        libogg.so.*) pkg=libogg0 ;; libopus.so.*) pkg=libopus0 ;; libmpg123.so.*) pkg=libmpg123-0 ;; libmp3lame.so.*) pkg=libmp3lame0 ;;
        # And what a machine with no desktop at all lacks beneath those.
        libgomp.so.*) pkg=libgomp1 ;; libX11.so.*) pkg=libx11-6 ;; libxcb.so.*) pkg=libxcb1 ;; libXau.so.*) pkg=libxau6 ;; libXdmcp.so.*) pkg=libxdmcp6 ;;
        libXext.so.*) pkg=libxext6 ;; libXi.so.*) pkg=libxi6 ;; libbsd.so.*) pkg=libbsd0 ;; libmd.so.*) pkg=libmd0 ;; libuuid.so.*) pkg=libuuid1 ;;
        *) refuse "$lib is missing and this script knows no package for it" ;;
      esac
      fetch "$pkg"; libs
    done
  done
  pulseaudio --version || refuse "the unpacked pulseaudio does not start"
}

start() {
  local delay="${1:-60}" pa mods tune= creep= span=20
  # PulseAudio's loopback keeps its delay near the one asked for by playing a little faster or slower,
  # so the delay wanders (about a millisecond within seconds). `steady` turns that off: both ends run on
  # one clock here, so nothing drifts apart, and the delay stays where it began.
  # `creep=<ms per s>`: no loopback at all. The page's sound goes through linux-loop-creep.mjs, which moves the
  # delay at that speed, up and down over <span> ms: what a speaker and a microphone on two clocks do, at a speed that is set.
  case "${2:-}" in
    '') ;; steady) tune=" adjust_time=0" ;;
    creep=*) creep="${2#creep=}"; case "$creep" in *:*) span="${creep#*:}"; creep="${creep%%:*}" ;; esac
      echo "$creep $span" | grep -Eq '^[0-9]+(\.[0-9]+)? [0-9]+(\.[0-9]+)?$' && ! echo "$creep $span" | grep -Eq '(^| )0+(\.0+)?( |$)' \
        || refuse "creep=<ms per s>[:<span ms>], both over 0, such as creep=0.1 or creep=1:10"
      command -v bun > /dev/null || refuse "creep needs bun (it runs linux-loop-creep.mjs)" ;;
    *) refuse "start <folder> [delay ms] [steady | creep=<ms per s>[:<span ms>]]" ;;
  esac
  case "$delay" in ''|*[!0-9]*) refuse "the delay is a whole number of milliseconds (0: no delay)" ;; esac
  [ -z "$creep" ] || [ "$delay" -gt 0 ] || refuse "creep needs a delayed path: a delay over 0"
  pa="$(command -v pulseaudio)" && command -v pactl > /dev/null || refuse "no pulseaudio: run 'linux-loop.sh install $DIR' first"
  # A unix socket's path holds about a hundred letters.
  [ ${#SOCKET} -lt 100 ] || refuse "$DIR is too long a path for the server's socket: a shorter folder"
  up && refuse "a loop already runs in $DIR: 'linux-loop.sh stop $DIR' first"
  mkdir -p "$RUN/pulse" "$DIR/state" && chmod 700 "$RUN" || exit 2
  rm -f "$DIR/pulse.log" "$DIR/second" "$RUN/pulse/pid" "$DIR/creep.log" "$DIR/creep-player.log"
  local null="rate=48000 channels=1 channel_map=mono format=float32le"
  {
    # No cookie: anyone on this socket may talk to it anyway, and with one the server writes ~/.config/pulse/cookie.
    echo "load-module module-native-protocol-unix auth-anonymous=1 auth-cookie-enabled=0 socket=$SOCKET"
    echo "load-module module-cli-protocol-unix"
    # The default device is a sink nobody listens to: a sound not put on the loop by name is lost.
    echo "load-module module-null-sink sink_name=nowhere $null sink_properties=device.description=Nowhere"
    echo "load-module module-null-sink sink_name=spk $null sink_properties=device.description=VoiceLoopPageOut"
    if [ "$delay" -gt 0 ]; then
      echo "load-module module-null-sink sink_name=air $null sink_properties=device.description=VoiceLoopRoomOut"
      [ -n "$creep" ] || echo "load-module module-loopback source=spk.monitor sink=air latency_msec=$delay source_dont_move=true sink_dont_move=true remix=false$tune"
      echo "load-module module-remap-source master=air.monitor source_name=mic channels=1 channel_map=mono master_channel_map=mono remix=false source_properties=device.description=VoiceLoopPageIn"
    else
      echo "load-module module-remap-source master=spk.monitor source_name=mic channels=1 channel_map=mono master_channel_map=mono remix=false source_properties=device.description=VoiceLoopPageIn"
    fi
    echo "set-default-sink nowhere"
    echo "set-default-source nowhere.monitor"
  } > "$DIR/loop.pa"
  mods="$(mods)"
  # When the server's log begins (its lines count seconds from then): a run reads from it when the delay moved.
  date +%s.%N > "$DIR/started"; echo "$delay" > "$DIR/delay"; echo "$tune" > "$DIR/tune"
  nohup "$pa" -n --daemonize=no --exit-idle-time=-1 --high-priority=no --realtime=no \
    --log-target="file:$DIR/pulse.log" --log-time=yes -v ${mods:+-p "$mods"} -F "$DIR/loop.pa" > "$DIR/pulse.out" 2>&1 &
  echo $! > "$DIR/pulse.pid"
  local i; for i in $(seq 1 50); do up && break; sleep 0.2; done
  up || { note "the sound server did not start:"; tail -n 5 "$DIR/pulse.log" "$DIR/pulse.out" >&2; exit 3; }
  pactl list short modules | awk '$2 == "module-loopback" { print $1 }' > "$DIR/first"
  if [ -n "$creep" ]; then
    # The delayed path as three programs in a row; they end with the sound server (the recorder loses it, the rest their input).
    # The player is asked to hold a fifth of a second ahead (it holds about half of that), so a busy machine that hands the sound on late leaves no gap in it
    # (a gap makes the delay longer for good: the player says "underrun" in creep-player.log, and `measure` shows it).
    nohup bash -c 'raw="--format=float32le --rate=48000 --channels=1 --raw"
      parec --device=spk.monitor --latency-msec=5 $raw | bun "$1" "$2" "$3" "$4" 2> "$5/creep.log" | pacat -v --playback --device=air --latency-msec=200 $raw 2> "$5/creep-player.log"' \
      creep "$D/linux-loop-creep.mjs" "$delay" "$creep" "$span" "$DIR" > /dev/null 2>&1 &
    sleep 1; kill -0 $! 2> /dev/null || { note "the creeping path did not start:"; tail -n 3 "$DIR/creep.log" "$DIR/creep-player.log" >&2; pactl exit > /dev/null 2>&1; exit 3; }
    tune=", creeping $creep ms a second over $span ms"
  fi
  {
    echo "# Written by linux-loop.sh start: the loop's own sound server and the names of its inputs and outputs."
    # PULSE_COOKIE: a client with none named makes one in ~/.config/pulse; this keeps the browser's and ffmpeg's in this folder.
    echo "export PULSE_SERVER='unix:$SOCKET' XDG_RUNTIME_DIR='$RUN' PULSE_COOKIE='$DIR/state/cookie'"
    echo "export VOICE_LOOP_DEVICE=VoiceLoopPage VOICE_LOOP_ROOM_DEVICE=$([ "$delay" -gt 0 ] && echo VoiceLoopRoom || echo VoiceLoopPage)"
    # The microphone as this sound server names it: a video of a take (--video) gets what it heard as its sound.
    echo "export VOICE_LOOP_SOURCE=mic"
    # The folder of this loop: a run reads the server's log there, and moves the delay with --delay-jump.
    echo "export VOICE_LOOP_FOLDER='$DIR'"
    # On a machine with no PulseAudio of its own, the browser finds the client library where `install` unpacked it.
    [ -e "$ROOT/usr/lib/$MULTI/libpulse.so.0" ] && echo "export LD_LIBRARY_PATH='$ROOT/usr/lib/$MULTI:$ROOT/usr/lib/$MULTI/pulseaudio:$ROOT/lib/$MULTI'\${LD_LIBRARY_PATH:+:\$LD_LIBRARY_PATH}"
  } > "$DIR/env.sh"
  case "$tune" in ' adjust_time=0') tune=", steady" ;; esac
  echo "the loop runs (pid $(cat "$DIR/pulse.pid"), asked delay $delay ms$tune); next: . $DIR/env.sh"
}

second() {
  local ms="${1:-}" base module input
  case "$ms" in ''|*[!0-9]*|0) refuse "second <folder> <ms>: how much longer the second path is, a whole number over 0" ;; esac
  up || refuse "no loop runs in $DIR"
  base="$(cat "$DIR/delay")"; [ "$base" -gt 0 ] || refuse "this loop has no delayed path (it was started with 0)"
  [ -s "$DIR/first" ] || refuse "this loop's delayed path creeps (start ... creep=): it has no second path"
  [ -f "$DIR/second" ] && refuse "a second path is there already: 'linux-loop.sh back $DIR' first"
  module="$(pactl load-module module-loopback source=spk.monitor sink=air latency_msec=$((base + ms)) source_dont_move=true sink_dont_move=true remix=false$(cat "$DIR/tune"))" || exit 3
  input="$(input_of "$module")"; pactl set-sink-input-mute "$input" 1 || exit 3
  echo "$module $input" > "$DIR/second"
  echo "a second path of $((base + ms)) ms is ready (silent until 'jump')"
}

jump() {
  local module input
  read -r module input < "$DIR/second" 2> /dev/null || refuse "no second path: 'linux-loop.sh second $DIR <ms>' first"
  switch "$(input_of "$(cat "$DIR/first")")" "$input"
  echo "the page's sound takes the second path"
}

back() {
  local module input
  read -r module input < "$DIR/second" 2> /dev/null || { echo "no second path"; return 0; }
  switch "$input" "$(input_of "$(cat "$DIR/first")")"
  pactl unload-module "$module"; rm -f "$DIR/second"
  echo "the page's sound takes the first path"
}

stop() {
  local pid i; pid="$(cat "$DIR/pulse.pid" 2> /dev/null)"
  up && pactl exit > /dev/null 2>&1
  [ -n "$pid" ] || { echo "no loop was started in $DIR"; return 0; }
  for i in $(seq 1 25); do kill -0 "$pid" 2> /dev/null || break; sleep 0.2; done
  # Still there: only the process this script started (its command names this folder's own script).
  if kill -0 "$pid" 2> /dev/null && tr '\0' ' ' < "/proc/$pid/cmdline" | grep -qF "$DIR/loop.pa"; then kill -TERM "$pid"; fi
  rm -f "$DIR/pulse.pid" "$DIR/env.sh" "$DIR/second"
  echo "the loop ended"
}

case "$CMD" in
  install) install ;;
  start) start "${3:-}" "${4:-}" ;;
  measure) up || refuse "no loop runs in $DIR"; python3 "$D/linux-loop-delay.py" "${@:3}" ;;
  second) second "${3:-}" ;;
  jump) jump ;;
  back) back ;;
  stop) stop ;;
  *) refuse "unknown command $CMD (install, start, measure, second, jump, back, stop)" ;;
esac
