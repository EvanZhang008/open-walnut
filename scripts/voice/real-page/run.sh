#!/bin/bash
# The silent self-test of what voice mode hears, on the real page: two headless test browsers on one
# virtual loop device, against an isolated Walnut that already runs. Nothing here makes a sound.
#
# usage: VOICE_LOOP_DEVICE="<label or part of it>" run.sh --walnut <url> [options]
#   --walnut <url>      the isolated Walnut under test, on this machine (start one: bun run dev:ephemeral).
#                       Never production's port 3456.
#   --scenarios <list>  such as a:5,b:5 (id, or id:takes; README.md lists them). Default a,b
#   --sets <list>       off,on: the experiment voice_answer_dip. Default off
#   --reps <n>          takes per scenario that names none. Default 2
#   --stt <url>         an isolated Walnut on this machine with a speech engine of its own (never where a person's engine runs): turns voice_stop_word on, and its clips are read there
#   --stt defer         no engine is reached from here: the stop word is on, its clips are kept and read afterwards
#                       (read-deferred.mjs), and the page never stops for one (README.md)
#   --runs <file>       write what was heard, for record-heard.ts; needs --commit
#   --commit <hash>     the commit the isolated Walnut was built from
#   --work <folder>     speech, profiles and results. Default $TMPDIR/walnut-voice-real-page
#   --out <name>        the results' folder in <work>/out. Default: the time of the run
#   --muted             headphones: the answer does not reach the microphone
#   --gain <x>          the answer's level, over 0 and at most 1
#   --bed               the room's own noise under every take
#   --collect           learn the pieces of text the page asks to be spoken (README.md)
#   --answer <id>       which answer is read aloud (answers.mjs: repo, report, halt, still, words, zh). Default repo
#   --video <file.mp4>  the page of a take as a video (needs ffmpeg)
#   --walk              no scenarios: one whole round of voice mode, step by step (README.md)
#   --delay-jump <ms>@<s>  the Linux loop's delay grows by <ms>, <s> seconds into each take's answer (README.md)
#   --dump-streams      with --stt, a look inside: each take's microphone and played sound as the stop word's listener gets
#                       them; such a take is never counted (README.md)
#   --no-cue            each take's answer is there at once after the question, with no waiting cue before it; else it comes
#                       3 s after the question, a second after the cue began, as in real use (README.md)
#   --calibrate         measure the loop device's delay again (after a change of device)
set -u
D="$(cd "$(dirname "$0")" && pwd -P)"
REPO="$(cd "$D/../../.." && pwd -P)"
A_PORT=9391; B_PORT=9392; ROOM_PORT=4391; STT_PORT=4393
note() { echo "run.sh: $*" >&2; }
refuse() { note "$*"; exit 2; }

WORK="${TMPDIR:-/tmp}"; WORK="${WORK%/}/walnut-voice-real-page"
WALNUT=; STT=; OUT="run-$(date +%Y%m%d-%H%M%S)"; CALIBRATE=
MORE=("--a=$A_PORT" "--b=$B_PORT" "--stt-port=$STT_PORT")
while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) sed -n '2,/^set -u/p' "$0" | sed -e '/^set -u/d' -e 's/^# \{0,1\}//'; exit 0 ;;
    --muted|--bed|--collect|--calibrate|--walk|--dump-streams|--no-cue) K="${1#--}"; V=1; shift ;;
    --*=*) K="${1%%=*}"; K="${K#--}"; V="${1#*=}"; shift ;;
    --*) [ $# -ge 2 ] || refuse "$1 needs a value (or is unknown: see --help)"; K="${1#--}"; V="$2"; shift 2 ;;
    *) refuse "unknown argument $1 (see --help)" ;;
  esac
  case "$K" in
    walnut) WALNUT="$V" ;;
    stt) STT="$V" ;;
    work) WORK="$V" ;;
    out) OUT="$V" ;;
    calibrate) CALIBRATE=1 ;;
    scenarios|sets|reps|runs|commit|muted|gain|bed|collect|video|walk|delay-jump|dump-streams|answer|no-cue) MORE+=("--$K=$V") ;;
    *) refuse "unknown argument --$K (see --help)" ;;
  esac
done

[ -n "${VOICE_LOOP_DEVICE:-}" ] || refuse "VOICE_LOOP_DEVICE is not set: name the virtual loop device every sound goes to (its label or a part of it)"
export VOICE_LOOP_DEVICE
[ -n "$WALNUT" ] || refuse "--walnut <url> is needed: an isolated Walnut (bun run dev:ephemeral prints its port)"
# Clips are read on this machine only: the user's own Walnut refuses a test run its speech routes
# (src/web/middleware/stt-test-run.ts), and a relay to another machine's engine uses what a person talks through.
case "$STT" in ''|defer|http://localhost:*|http://127.0.0.1:*) ;; *) refuse "--stt $STT is not on this machine: 'defer' keeps the clips to read afterwards; on a machine where no person's engine runs (a dev host), name the isolated Walnut here, started with WALNUT_STT_AUTO_SETUP=1" ;; esac
command -v bun > /dev/null || refuse "bun is not installed"
WORK="$(bun -e 'console.log(require("path").resolve(process.argv[1]))' "$WORK")"
case "$WORK/" in "$REPO"/*) refuse "--work $WORK is inside the repo: sound files and profiles stay out of it" ;; esac
[ -f "$WORK/www/audio/person-rms-p2.wav" ] || refuse "no speech in $WORK: run make-speech.sh --work \"$WORK\" first"
[ -n "$STT" ] && MORE+=("--stop-word")
[ "$STT" = defer ] && MORE+=("--stt-defer")
# What the harness would refuse, before anything is started.
bun "$D/harness.mjs" --check --work="$WORK" --walnut="$WALNUT" "${MORE[@]}" || exit 2
# A port in use may be somebody else's browser: this run would drive it and then close it.
for P in $A_PORT $B_PORT $ROOM_PORT $STT_PORT; do
  if (exec 3<> "/dev/tcp/127.0.0.1/$P") 2> /dev/null; then refuse "port $P is in use: another run, or one that ended badly (its browsers end with: bun $D/end.mjs $A_PORT, then $B_PORT)"; fi
done

R="$WORK/out/$OUT"; mkdir -p "$R" || exit 2
cp "$D/room.html" "$WORK/www/room.html" || exit 2
ROOM_PID=; STT_PID=; HARNESS_PID=; BROWSERS=
finish() {
  trap - EXIT
  # The harness first: told to end, it closes its own pages.
  [ -n "$HARNESS_PID" ] && { kill -TERM "$HARNESS_PID" 2> /dev/null; wait "$HARNESS_PID" 2> /dev/null; }
  [ -n "$BROWSERS" ] && { bun "$D/end.mjs" $A_PORT; bun "$D/end.mjs" $B_PORT; } > /dev/null 2>&1
  for P in $ROOM_PID $STT_PID; do kill -TERM "$P" 2> /dev/null; done
}
trap finish EXIT
trap 'exit 130' INT TERM HUP
harness() { # log file, then the harness's switches
  local log="$1" rc; shift
  bun "$D/harness.mjs" --work="$WORK" "$@" > "$log" 2>&1 & HARNESS_PID=$!
  wait "$HARNESS_PID"; rc=$?; HARNESS_PID=
  return $rc
}

if [ -n "$STT" ]; then
  python3 -u "$D/stt-stand-in.py" $STT_PORT "$R/clips" "$STT" > "$R/stt.log" 2>&1 & STT_PID=$!
  # One clip before the first take: the engine may have to load, and one that cannot be reached ends the run here.
  # (With `defer` it is only kept, as clip 1: the stand-in answers, and that it runs is all this shows.)
  # `?preflight`: the stand-in marks it in its log, so nobody counts it as a clip of a take.
  bun run - "$WORK/www/audio/person-rms-stop.wav" "http://127.0.0.1:$STT_PORT/draft?preflight" << 'JS' || { note "the speech engine at $STT read no clip"; exit 5; }
import fs from 'node:fs'
const [file, url] = process.argv.slice(2)
// Asked as the page asks for a stop word's clip: with the engine's vocabulary as context it reads a lone word as nothing.
const body = JSON.stringify({ audio: fs.readFileSync(file).toString('base64'), format: 'wav', configuredLanguage: true, noContext: true })
let res = null
for (let i = 0; i < 25 && !res; i++) res = await fetch(url, { method: 'POST', body, signal: AbortSignal.timeout(250_000) }).catch(async () => { await new Promise((r) => setTimeout(r, 200)); return null })
const got = await res?.json()
console.log(`the speech engine reads the made-up "Stop." as: ${JSON.stringify(got?.text ?? got?.error ?? null)}`)
process.exit(typeof got?.text === 'string' ? 0 : 1)
JS
fi
bun "$D/serve.mjs" $ROOM_PORT "$WORK/www" > "$R/serve.log" 2>&1 & ROOM_PID=$!
echo "results in $R, load $(uptime | sed 's/.*averages*: //')"
BROWSERS=1
bash "$D/chrome.sh" a $A_PORT "$WORK" && bash "$D/chrome.sh" b $B_PORT "$WORK" || exit 4
sleep 10

if [ -n "$CALIBRATE" ] || [ ! -f "$WORK/out/onset.json" ]; then
  echo "measuring the loop device's delay, about three minutes"
  harness "$R/calibrate.log" --calibrate --a=$A_PORT --b=$B_PORT; RC=$?
  tail -1 "$R/calibrate.log"
  # A delay that was not measured is no delay: without the file the next run measures again.
  if [ $RC -ne 0 ] || grep -q '"onsetMs": null' "$WORK/out/onset.json" 2> /dev/null; then
    rm -f "$WORK/out/onset.json"; note "the loop device was not heard (see $R/calibrate.log)"; exit 6
  fi
fi
harness "$R/harness.log" --walnut="$WALNUT" --out="$OUT" "${MORE[@]}"; RC=$?
echo "HARNESS_RC $RC"
tail -30 "$R/harness.log" | cut -c1-300
[ -n "$STT" ] && { echo "clips $([ "$STT" = defer ] && echo "kept, to be read afterwards" || echo read): $(wc -l < "$R/clips/log.jsonl")"; [ "$STT" = defer ] || cut -c1-200 "$R/clips/log.jsonl" | tail -40; }
exit $RC
