#!/bin/bash
# Makes every sound file of the self-test: made-up speech with the flite voices (the answer slt,
# a woman's voice; the person rms, a man's voice), a room made of numbers, and noises. It plays nothing.
# The voices come from ffmpeg's flite filter, or, where that ffmpeg has none, from the `flite` program.
# An answer that is not English (answers.mjs has a Chinese one) is spoken by `espeak-ng`; without it
# that answer gets no files, and a take that asks for it ends with "no speech file".
# Near voices and the answer have the same mean level, -23 dBFS RMS. No file of it goes into the repo.
# usage: make-speech.sh [--work <folder>]     (default $TMPDIR/walnut-voice-real-page, as run.sh)
# It writes <work>/www/audio/*.wav (the room's sounds) and <work>/tts-cache/<hash>.wav (the answer, one
# file per piece of text the page asks for). They can be made on another machine and copied over.
set -euo pipefail
D="$(cd "$(dirname "$0")" && pwd -P)"
REPO="$(cd "$D/../../.." && pwd -P)"
refuse() { echo "make-speech.sh: $*" >&2; exit 2; }
WORK="${TMPDIR:-/tmp}"; WORK="${WORK%/}/walnut-voice-real-page"
while [ $# -gt 0 ]; do
  case "$1" in
    --work) [ $# -ge 2 ] || refuse "--work needs a folder"; WORK="$2"; shift 2 ;;
    --work=*) WORK="${1#*=}"; shift ;;
    -h|--help) sed -n '2,/^set -/p' "$0" | sed -e '/^set -/d' -e 's/^# \{0,1\}//'; exit 0 ;;
    *) refuse "unknown argument $1" ;;
  esac
done
WORK="$(python3 -c 'import os, sys; print(os.path.abspath(sys.argv[1]))' "$WORK")"
case "$WORK/" in "$REPO"/*) refuse "--work $WORK is inside the repo: sound files stay out of it" ;; esac
FLITE=filter
case "$(ffmpeg -hide_banner -filters 2> /dev/null)" in *" flite "*) ;; *) FLITE=program; command -v flite > /dev/null || refuse "this ffmpeg has no flite voices (a build with --enable-libflite), and there is no flite program either" ;; esac

A="$WORK/www/audio"; TTS="$WORK/tts-cache"; mkdir -p "$A" "$TTS"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/walnut-voice-speech.XXXXXX")"; trap 'rm -rf "$TMP"' EXIT
cd "$TMP"   # flite's text file is then named with no folder, whose signs a filter could misread
ff() { ffmpeg -hide_banner -loglevel error -nostdin -y "$@"; }
level() { # in out mean|max target_db: a 48 kHz mono 16 bit copy at that level
  local now gain
  now="$(ffmpeg -hide_banner -nostdin -i "$1" -af volumedetect -f null - 2>&1 | sed -nE "s/.*$3_volume: (-?[0-9.]+) dB.*/\1/p")"
  [ -n "$now" ] || refuse "no level could be read for $2"
  gain="$(awk -v m="$now" -v t="$4" 'BEGIN{printf "%.2f", t-m}')"
  ff -i "$1" -af "volume=${gain}dB" -ar 48000 -ac 1 -c:a pcm_s16le "$2"
}
speak() { # text file, voice, out
  if [ $FLITE = filter ]; then ff -f lavfi -i "flite=textfile=$1:voice=$2" "$3"; else flite -voice "$2" -f "$1" -o "$3"; fi
}
quieter() { ff -i "$1" -af "volume=-$3dB" -c:a pcm_s16le "$2"; } # in out dB

# The person: one unbroken sentence, one with a pause, and a lone "Stop.", quick and slow (0.6 of the speed).
printf '%s' "Can you tell me which file you changed first and why you wanted to start with that one" > flow.txt
printf '%s' "Wait, stop for a second. I have a question about that." > halt.txt
printf '%s' "Stop." > stop.txt
for t in flow halt stop; do speak $t.txt rms $t-raw.wav; done
ff -i stop-raw.wav -af atempo=0.6 stopslow-raw.wav
level flow-raw.wav "$A/person-rms-p2.wav" mean -23
level halt-raw.wav "$A/voice-near.wav" mean -23
level stop-raw.wav "$A/person-rms-stop.wav" max -9
level stopslow-raw.wav "$A/person-rms-stop-slow.wav" max -9
quieter "$A/person-rms-p2.wav" "$A/person-rms-p2-mid.wav" 10
quieter "$A/person-rms-p2.wav" "$A/person-rms-p2-far.wav" 20
quieter "$A/voice-near.wav" "$A/voice-far.wav" 20
# Other short words a person says while an answer is read, none of which asks to stop (the `w-*` scenarios).
for w in okay yes right start still top store; do
  printf '%s' "$(printf '%s' "$w" | cut -c1 | tr a-z A-Z)$(printf '%s' "$w" | cut -c2-)." > $w.txt
  speak $w.txt rms $w-raw.wav
  level $w-raw.wav "$A/person-rms-$w.wav" max -9
done
# Lone words that are also made as a room gives them (`room` below), as "Stop." is: <word>:<file stem>.
# First the English ones that only sound like "stop" (the `r-room-start-*`, `-still-`, `-top-` and `-store-` scenarios).
ROOM_WORDS=""
for w in start still top store; do ROOM_WORDS="$ROOM_WORDS $w:person-rms-$w"; done

# Lone words in Chinese: a stop word (the `r-room-ting-*` and `r-room-dengyixia-*` scenarios), and three that only
# sound like "stop" (`r-room-sida-*`, `-sidabu-`, `-dabo-`: "si da", "si da bu", "da bo"). flite speaks no Chinese: the
# words are spoken by the command in VOICE_ZH_SPEAK (the text on its input, the WAV named as its last argument;
# a piper voice, say: VOICE_ZH_SPEAK="piper --model zh_CN-huayan-medium.onnx --output_file"), else by espeak-ng.
# With neither, those files are not made and a take that asks for one ends with "no speech file".
if [ -n "${VOICE_ZH_SPEAK:-}" ] || command -v espeak-ng > /dev/null; then
  for pair in "ting:\xe5\x81\x9c\xe3\x80\x82" "dengyixia:\xe7\xad\x89\xe4\xb8\x80\xe4\xb8\x8b\xe3\x80\x82" \
    "sida:\xe5\x9b\x9b\xe5\xa4\xa7\xe3\x80\x82" "sidabu:\xe5\x9b\x9b\xe5\xa4\xa7\xe6\xad\xa5\xe3\x80\x82" "dabo:\xe5\xa4\xa7\xe4\xbc\xaf\xe3\x80\x82"; do
    w="${pair%%:*}"; printf "${pair#*:}" > zh-$w.txt
    if [ -n "${VOICE_ZH_SPEAK:-}" ]; then $VOICE_ZH_SPEAK "$PWD/zh-$w-raw.wav" < zh-$w.txt > /dev/null 2>&1; else espeak-ng -v cmn -f zh-$w.txt -w zh-$w-raw.wav; fi
    [ -s zh-$w-raw.wav ] || refuse "the Chinese word $w was not spoken"
    level zh-$w-raw.wav "$A/person-zh-$w.wav" max -9
    ROOM_WORDS="$ROOM_WORDS $w:person-zh-$w"
  done
fi

# Noises: two bursts of dull noise and the start of a third (a cough), and 13 clicks (keys).
ff -f lavfi -i "anoisesrc=color=pink:sample_rate=48000:duration=1.9:seed=1" -af "lowpass=f=2500,volume='between(mod(t,0.7),0.3,0.6)':eval=frame" cough-raw.wav
level cough-raw.wav "$A/noise-cough.wav" mean -25
ff -f lavfi -i "anoisesrc=color=white:sample_rate=48000:duration=2.5:seed=2" -af "highpass=f=1500,volume='between(t,0.3,2.4)*lt(mod(t-0.3,0.17),0.04)':eval=frame" keys-raw.wav
level keys-raw.wav "$A/noise-keys.wav" mean -25
ff -f lavfi -i "anoisesrc=color=pink:sample_rate=48000:duration=60:seed=3" noise-raw.wav
level noise-raw.wav "$A/room-noise.wav" mean -50

# The person's voice as a room gives it: the direct sound, then a noise tail that falls 60 dB in 0.45 s.
# Further away there is less direct sound over the tail (drr, in dB) and the whole is quieter.
room() { # distance drr dB-quieter
  python3 - "ir-$1.wav" "$2" << 'PY'
import math, random, struct, sys, wave
out, drr = sys.argv[1], float(sys.argv[2])
random.seed(1); rate = 48000; rt60 = 0.45; n = int(rate * rt60 * 0.9)
tail = [random.gauss(0, 1) * math.exp(-6.9 * i / (rate * rt60)) * min(1.0, i / 120) for i in range(1, n)]
g = math.sqrt(10 ** (-drr / 10) / sum(v * v for v in tail))
h = [1.0] + [v * g for v in tail]
scale = 0.5 / max(abs(v) for v in h)
w = wave.open(out, 'wb'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate)
w.writeframes(b''.join(struct.pack('<h', int(v * scale * 32767)) for v in h)); w.close()
PY
  local pair word dry mean
  for pair in sentence:person-rms-p2 stop:person-rms-stop stopslow:person-rms-stop-slow $ROOM_WORDS; do
    word="${pair%%:*}"; dry="$A/${pair#*:}.wav"
    mean="$(ffmpeg -hide_banner -nostdin -i "$dry" -af volumedetect -f null - 2>&1 | sed -nE 's/.*mean_volume: (-?[0-9.]+) dB.*/\1/p')"
    # Float in between, so a loud moment is not clipped before its level is set.
    ff -i "$dry" -i "ir-$1.wav" -filter_complex "[0:a][1:a]afir,volume=0.25" -c:a pcm_f32le wet.wav
    level wet.wav "$A/room-$word-$1.wav" mean "$(awk -v m="$mean" -v q="$3" 'BEGIN{printf "%.2f", m-q}')"
  done
}
room near 6 0
room 1m 0 6
room 3m -5 14

# The answer: one file per piece of text, named by a hash of it (harness.mjs, speech()). The pieces of
# speech-texts.json, and those a run with --collect found since. And each piece's tails: an answer that
# a sound held goes on from the start of the clause it was in, so the page then asks for the rest of
# that piece from there (after a comma or the end of a sentence), which no run can list beforehand.
python3 - "$D/speech-texts.json" "$TTS/texts.json" << 'PY'
import hashlib, json, os, re, sys
texts = set()
for file in sys.argv[1:]:
    for text in (json.load(open(file, encoding='utf-8')).values() if os.path.exists(file) else ()):
        texts.add(text)
        for m in re.finditer(r'[,.;:?!]\s+|[\uff0c\u3002\uff1b\uff1a\uff1f\uff01\u3001]', text):
            if text[m.end():].strip(): texts.add(text[m.end():])
for text in texts:
    with open('say-' + hashlib.sha256(text.encode()).hexdigest()[:16] + '.txt', 'w', encoding='utf-8') as f: f.write(text)
PY
for t in say-*.txt; do
  hash="${t#say-}"; hash="${hash%.txt}"
  if LC_ALL=C grep -q '[^ -~]' "$t"; then
    # Not English: flite has no voice for it.
    command -v espeak-ng > /dev/null || { echo "make-speech.sh: no espeak-ng: no speech for the text $hash, which is not English" >&2; continue; }
    espeak-ng -v cmn -f "$t" -w answer-raw.wav
  else
    speak "$t" slt answer-raw.wav
  fi
  level answer-raw.wav "$TTS/$hash.wav" mean -23
done

for f in "$A"/*.wav "$TTS"/*.wav; do
  printf '%s: ' "${f#"$WORK"/}"; ffmpeg -hide_banner -nostdin -i "$f" -af volumedetect -f null - 2>&1 | sed -nE 's/.*(Duration: [0-9:.]+|(mean|max)_volume: .*)/\1/p' | tr '\n' ' '; echo
done
