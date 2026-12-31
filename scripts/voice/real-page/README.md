# Voice mode on the real page, in silence

This is the **real-page-sound-card** way of `scripts/voice/README.md`, "What voice mode hears". The real
web app runs in a headless Chrome whose speaker and microphone are one virtual loop device. A second
headless Chrome is the room: it plays a made-up voice, or a noise, into the same device while an answer
is read aloud. The harness counts how often the answer stopped and whether the words were sent.

Run it on a Linux dev host when that gives the same result, and on a person's own machine only for
what that machine alone has, inside the lines of `scripts/voice/README.md`, "Where they run" (not while
they use it or are in a call, not under its disk floor, the default devices as they were afterwards).

Three promises:

- No sound is heard. Every sound goes to the loop device; one that cannot be put there stays silent.
- Your microphone is never opened. The page gets the loop device or nothing.
- Your own browser is never touched. The two test browsers have profiles of their own and no window.

A run in which `app-init.js` had to refuse something ends there and writes no record. Never loosen it.

## What it needs

- macOS or Linux with a virtual loop sound device: what is played into it comes back as a microphone
  (BlackHole on macOS, for example). It must not be the system's default device. A Linux machine with
  no sound card gets one from `linux-loop.sh` ("On Linux, with no sound card" below).
- Google Chrome. On macOS it needs the microphone permission, or no device has a name. On Linux
  `VOICE_CHROME` names another browser file; with none, an installed Chrome or Chromium is taken, else
  the newest Chromium that Playwright fetched.
- bun (the harness and its small servers run on it) and python3.
- For `make-speech.sh`: an ffmpeg with the flite voices (`ffmpeg -filters | grep flite`), or, where
  that ffmpeg has none, the `flite` program beside any ffmpeg. Many builds for macOS have neither. Then
  make the files on another machine and copy `www/audio` and `tts-cache` into the work folder. The
  Chinese answer (`--answer zh`) is spoken by `espeak-ng`; without it that one answer gets no files.
- An isolated Walnut built from the commit you test, on the same machine.
- For the stop word: `--stt defer`, which keeps the clips to read afterwards; or, on a machine where no
  person's engine runs (a dev host), an isolated Walnut there with a speech engine of its own (start
  it with `WALNUT_STT_AUTO_SETUP=1`; `WALNUT_STT_LLAMA_HOME=<folder>` keeps the Linux engine's files
  between runs). Its draft route keeps nothing. Never the user's own Walnut: it refuses a test run
  its speech routes, and `run.sh` refuses an `--stt` address that is not on this machine. Not an
  opted-in isolated Walnut on the person's own Mac either: it takes over the engine already loaded
  there, which is the one the person talks through.
  With `TTS_SPEED=<speed>` in the environment the files in `tts-cache` are taken as made at that speed (the
  server's `tts.speed`), and the page is told so as the server tells it (`X-Walnut-Tts-Speed`, `speed` in
  the voice status); the tool does not stretch them itself.

Speech, profiles and results are kept in the work folder, `$TMPDIR/walnut-voice-real-page` unless
`--work <folder>` names another. It is never inside the repo.

## Steps

1. Make the speech, once: `bash scripts/voice/real-page/make-speech.sh`
2. Start an isolated Walnut: `bun run dev:ephemeral`. It prints its port. Never use port 3456.
3. Run it. The first run also measures the loop device's delay, about three minutes. After a change of
   device add `--calibrate`.

   ```bash
   VOICE_LOOP_DEVICE="BlackHole 2ch" bash scripts/voice/real-page/run.sh \
     --walnut http://localhost:<port> --stt <url of a Walnut with a speech engine> \
     --sets on --scenarios a:5,b:5,n-keys:5,n-cough:5,b-stop6:5,b-stopslow6:5 \
     --runs /tmp/real-page.json --commit <hash the isolated Walnut was built from>
   ```

4. Read the results, then keep them: `bun scripts/voice/record-heard.ts /tmp/real-page.json`, with
   the file of `hear-check.ts` beside it if you made one.

A take lasts 20 to 40 seconds. The record needs 3 takes or more of each scenario, and refuses a voice that
was heard in none: write that in `notTested` as a finding. `--sets on` turns the dip of the answer on
(`voice_answer_dip`); without it `answer-duck.ts` has no part in a take and is not covered. `--stt` turns
the stop word on (`voice_stop_word`). A take that could not be a test (the page was not ready, a clip
was not read) is not counted, and `notTested` says how many there were.

When a run ends with "no speech file for the text", the app now cuts the answer into other pieces. Run once
with `--collect`, then `make-speech.sh`, then the run again.

## On Linux, with no sound card

`linux-loop.sh` is the loop device there: a PulseAudio of its own in user space (no root, null sinks
only, a socket of its own, so the machine's sound server is not touched). It has one output for the
page, one for the room, and one microphone that hears both. What the page plays is at the microphone
after a delay, as a real speaker's sound is at a real microphone; what the room plays is there at once.

```bash
L=<a folder outside the repo>
bash scripts/voice/real-page/linux-loop.sh install $L   # once, on Debian: packages unpacked into $L (not needed where pulseaudio is installed)
bash scripts/voice/real-page/linux-loop.sh start $L 60  # the delay asked for, in ms; 0: one output for both, no delay
                                                        # `start $L 60 steady`: the delayed path never retunes itself
                                                        # `start $L 60 creep=0.1`: the delay moves at a speed that is set
bash scripts/voice/real-page/linux-loop.sh measure $L   # the delay and the level, measured at the microphone
( . $L/env.sh                                           # the sound server, and the devices' names (VOICE_LOOP_*)
  bash scripts/voice/real-page/run.sh --walnut http://localhost:<port> --calibrate ... )
bash scripts/voice/real-page/linux-loop.sh stop $L
```

On a machine with nothing installed (no PulseAudio, no desktop libraries) `install` also unpacks what
PulseAudio needs beneath it, and `env.sh` then names the unpacked client library for the browser.

Source `env.sh` in a subshell, as above: it sets `PULSE_SERVER`, `PULSE_COOKIE` and `XDG_RUNTIME_DIR`
(and `LD_LIBRARY_PATH`, where `install` unpacked the client library), and they would stay set in your
shell after `stop`, pointing every sound program at a server that is gone. The loop writes nothing
outside its folder: its server keeps no cookie, and `PULSE_COOKIE` keeps the browser's in the folder
(without it every PulseAudio client makes `~/.config/pulse/cookie`). `install`
needs `dpkg` and reads the package list of this machine's release from `https://deb.debian.org/debian`;
`VOICE_LOOP_MIRROR` names another Debian mirror. Each package is checked against the list's sha256.
It was run on Debian 12 only: on any other Linux install `pulseaudio` your own way and skip `install`.

`measure` plays short tones into the page's output and prints one line, `delayMs` the middle of twelve.
Measured on Debian 12 in a container: 63.6 ms (63.2 to 64.2) for 60 asked, and 5.0 ms for 0, which is
the measurement's own floor (one block of its recorder). The delay is PulseAudio's loopback, so it is
not the number asked for to the millisecond: measure it. In a container that forbids Chrome's own
sandbox, start with `VOICE_CHROME_SWITCHES="--no-sandbox --disable-dev-shm-usage"`.

`VOICE_LOOP_ROOM_DEVICE` (set by `env.sh`) names the output the room plays into, where that is not
the page's own; the page under test never sees it.

The delayed path is PulseAudio's loopback, and its delay is not still. It retunes itself all the time
(it plays a little faster or slower to stay near the delay asked for: twelve tones in six seconds were
spread over 1.0 ms, against 0.0 ms with no delayed path), and on a busy machine it runs dry now and
then and is made 5 ms longer ("Too many underruns, increasing latency" in `<folder>/pulse.log`). A
take's result names what the delayed path did during it (`loopEvents`). With `steady` it does not
retune (twelve tones spread over 0.0 ms), but its delay is another one after every page that opened
and closed its sound: 64.9 ms before six takes and 37.5 to 49.6 after, 56 to 67 after one walk. So
measure before and after. Only with delay 0 did the loop's delay never move (5.0 ms before and after
every run): use it for the stop word, whose listener has to follow the delay.

The page's own listeners see a longer delay than the loop's: Chrome's output and input add theirs.
With delay 0 the stop word's listener worked on 90 to 117 ms in most takes and on 140 to 180 ms in
the others, where it heard a lone "Stop." less often. A take's `listenerClips` has that delay for
every clip cut (`lagMs`), and beside it how far the page itself says its audio had fallen behind the
clock when it cut the clip (`behindMs`, `web/src/voice/audio-behind.ts`); `listenerFalls` has each fall
the page told. The number decides nothing in the page: it is there so a run, and the voice log of real
use, says whether the machine's audio kept up.

To move the delay at a speed that is set, as a speaker and a microphone on two clocks do (a wireless
speaker beside a laptop's microphone): `start $L 60 creep=<ms per s>[:<span ms>]`. The delayed path is
then no loopback but `linux-loop-creep.mjs` between a recorder and a player: the delay grows by so many
ms each second until it is `<span>` (default 20) ms longer, then shrinks as fast, and so on. 0.1 is a
hundred parts in a million, what two sound devices differ by; PulseAudio's own loopback moves about ten
times as fast. `<folder>/creep.log` has a line every ten seconds: the delay added and the longest wait
for sound. The player holds about a tenth of a second ahead, so the loop's delay is that much longer than
the one asked for (measured on Debian 12 with half of that: 118 to 125 ms for 60 asked, creeping 1 ms a
second); a longer wait is a gap in what the microphone heard, after which the delay is longer for good
(`creep-player.log` then says "underrun"). `measure` reads the delay at one moment; a take's `listenerClips[].lagMs` is the delay the page's listener followed.

To make the delay jump on purpose while an answer plays:

```bash
bash scripts/voice/real-page/run.sh --walnut http://localhost:<port> --sets on --scenarios a:6 --delay-jump 20@6
```

`--delay-jump <ms>@<s>`: before each take a second path, `<ms>` longer, is made ready and kept silent
(`linux-loop.sh second`); `<s>` seconds into the answer the page's sound moves to it (`jump`: one path
silenced and the other sounded in one command to the sound server), and after the take it is taken
away (`back`). The take's result has `delayJump` (when it came, in ms into the answer) beside `holds`.
A run whose delay cannot jump ends at that take (a loop started with delay 0 has no delayed path), and
`--delay-jump` is refused with `--runs`: the record has no place for it.

### A slow speech engine

`VOICE_STT_HOLD_S=12` before `run.sh` holds each of the engine's answers that many seconds more, as a
cold or busy engine would. A stop word's clip then runs out of its reading time while the answer is
still read, and the composer's bar says "Did not catch that" (with `--video`, the take's pictures show
it); held less than the reading time, the word still stops its own answer late.

### A machine that reaches no speech engine

`--stt defer` turns the stop word on with no engine: the listener, its delay search, the subtraction
and the clip cutting all run, each clip is kept (`<out>/clips/clip-<n>.wav`, with when it came and the
fields the page sent in `log.jsonl`) and answered at once as a sound with no words. So the page never
stops for a stop word in such a run, a take's result says `sttDeferred`, and the walk's lone "Stop."
step only says whether the listener cut a clip of it. Afterwards, against an isolated Walnut that has an
engine, on a machine where no person's engine runs (the user's own Walnut refuses a test run, and an
opted-in isolated one on the person's Mac would read them with the person's engine):

```bash
bun scripts/voice/real-page/read-deferred.mjs --clips <work>/out/<name>/clips --walnut <url of an isolated Walnut with a speech engine>
```

It reads the clips one at a time through that Walnut's draft route, as the page would have sent them,
and writes `read.jsonl` beside them: each clip's words, and whether the app's own rule takes them for
a stop phrase. A take's own clips are `stopClips[].n` in its result. The page sends a clip cut two
ways while the first got no words, so both are there. A clip the engine read in another language
than English, as words that are no stop phrase, is read once more as English, as the page's reader
does (`again` in its line; in a run with an engine the page asks for that read itself, and it is
kept as a clip of its own whose `asked` names the language). The clip `run.sh` sends before the first take
is of no take: it is marked `preflight`, read and named, and not counted. An answer with no text in
it is no reading: the clip is asked for three times, then it is an error and the reader ends with 1.
What this cannot show is the page stopping.

### A machine that does not keep up

Every take and the walk say how far the audio fell behind the clock while the answer played
(`audioLostMs`), beside the machine's load when the take began (`load`, the 1, 5 and 15 minute
averages). The number is read from outside the page (`audio-clock.mjs`): about twenty times a second
the harness reads, through the debugger, the clock of each of the page's sound contexts against the
page's own clock. A context's clock counts the sound it has rendered, so one that falls behind the
wall clock and never makes it good has skipped sound or rendered it late, and that moves the echo's
delay under the stop word's filter just before the word it has to find. A wait that is made good (a
clock that moves in steps, a reading that came late) counts nothing. `audioLostMs` is the most any
context of the page fell behind; `audioClock` has each context's number. The harness's own microphone
meters are sound contexts too, and are not among them.

What is judged (`audioClock.span`): in a take with a voice, the answer from its start to that voice.
In a control, which has no such moment, the whole answer, by the 6 s of it that lost the most
(`audioClock.window`), so `a`, `n-keys` and `n-cough` are judged alike and as long as the longest
wait for a lone "Stop.".

A span the clock was not read over is not a clean one. `audioClock.read` says where the samples began
against the span's start and where they ended against its end (ms; under 0 is before). Where they do
not reach over the whole of it, or no context of the page was read in it, `audioLostMs` is null and
the take is `spoiled: "the audio clock was not read"`.

What the clock costs the page: a script that runs before the page's own keeps two lists, the sound
contexts the page makes and the microphone tracks it is given, and each reading is one short call on
the page's thread. Nothing those objects do is changed and no sound takes another way. The lists are
there because the debugger's own search for such objects is not free: it holds the page's thread for
as long as it looks through the page's memory, 0.8 s a time on an idle machine and 2.4 s and more on
a busy one, and it would have to look while the answer is read.

The capture side is read where the browser counts it: `captureLostMs` is the sound the microphone had
and never delivered in the same span (a track's `stats`), null in a browser that gives no such numbers.
What happens between the microphone and the listener beyond that cannot be read without sending the
listener's sound through the page, which only `--dump-streams` does.

A take with 20 ms or more on either side is `spoiled: "the audio fell behind the clock by N ms"`: it
is left out of the counts, like a take the canceller or the speech engine spoiled, and named with its
reason in the take's line, in `results.jsonl` and in the lines that end the run. That is the machine,
not the page. One thing is never left out: a control whose answer stopped or was held by the talk-over
rule is counted and named, however spoiled the take, because a false stop or a false hold must not vanish
with its take (the line of a control says in how many of its takes the answer stopped and in how many it
was held; the record's own count is of the stops). The lines that end the run also
say when the takes left out leave a scenario under the three a run of the record needs. The walk
reads the numbers before its lone "Stop." the same way (`audioLostMs` and `captureLostMs` in
`walk.json`; `audioLostTalkOverMs` is the same under the first answer and spoils nothing;
`audioLostWalkMs` and `audioFalls` are for all of the walk that was read).

A speech engine that was stuck spoils a take the same way: one whose reading of any clip took over
6 s is `spoiled: "the speech engine took N s over one clip"` (`ENGINE_SLOW_MS` in `heard-runs.mjs`).
The word was cut and sent, and the answer read on while the engine sat on it, so the take says nothing
of the page. The line was taken from the takes of 2026-12-29: where the engine kept up a reading took
1.7 to 3.3 s and 5 in 100 took over 6 s; in the one folder where it was stuck the usual reading took
7.2 s. The rule is the same for every side of a comparison, so compare sides only by the takes that
count, and make enough takes that each side still has as many as you need. Two things to say with any
number that rests on it: the line was picked from the same day's takes it then judged, not beforehand;
and a stuck engine makes a miss sooner than a hit (the word is read too late to stop anything), so the
rule leaves out more misses than hits. Give a cell both ways, with the takes left out and without.

A machine other work had spoils a take too: one begun while the 1-minute load was two and a half times
the machine's processors or more is `spoiled: "the machine was busy with other work ..."`
(`BUSY_LOAD_PER_CPU` in `heard-runs.mjs`; a take says its machine's processors in `cpus`, and its load
alone: no idle CPU is on record for it). This line
too was picked after seeing the takes it then judged (2026-12-30, a host of 16 processors at a load of
30 to 66: of the takes begun at 40 or more, 43 in 100 were spoiled by the other rules, against 4 to 12
in 100 under 40), and it too leaves out more misses than hits: say so with any number that rests on it.
A take of nobody talking whose answer stopped or was held is counted whatever spoiled it, and so is
one that broke off after the page had cut the reading (`cuts`).

For a lone stop word the lines that end the run also say how the takes that heard it ended: by the stop
word alone, or by the stop word read while a talk-over hold held the answer; and how many a hold ended
with no stop word read, which is in none of the counts of heard. A take's result has `endedBy`
(`stop-word`, `stop-word-after-hold`, `hold`) and `stopWordAfterMs`: when the page's own line of the stop
word came, after the word began. `heardAfterMs` is when the answer first left `speaking`, and a hold
does that too, a fifth of a second after any loud sound: do not read it as the stop word's time.

To see what the stop word's listener worked on, sample for sample:

```bash
bash scripts/voice/real-page/run.sh --walnut http://localhost:<port> --stt <url> --sets on --scenarios b-stop6:8 --out lag --dump-streams
bun scripts/voice/real-page/stream-delay.mjs <work>/out/lag
```

`--dump-streams` keeps, per take, the unprocessed microphone and the played sound exactly as the audio
thread hands them to the listener's worker: `<out>/streams/<take>-mic.wav` and `-played.wav` (32-bit
float at the context's rate, in step sample for sample) and `-chunks.json` (when each chunk came, and
`answers`: the frames at which the page told the listener an answer begins, which
`scripts/voice/replay-streams.ts` tells its cutter in turn). For
that the chunks pass through the page's own thread on their way to the listener, the same samples in
the same order, perhaps later: the app never does that, so a take made with `--dump-streams` is a look
inside and is never counted (`spoiled`; `--walk` and `--runs` are refused with it). The take's result has `streams` (chunks whose two streams differ in length, and how far
the audio fell behind the clock for good: a block the audio thread skipped is never caught up) and
`contexts` (the latencies the browser states for the page's sound contexts, read once at the take's end).
`stream-delay.mjs` then gives, second by second, the delay the played sound really had in the
microphone beside the listener's `lagMs`, and says for each take whether the listener's delay was
within its filter's reach of the real one. It plays nothing.

## One whole round, as a video

`--walk` runs no scenarios. It walks one round, step by step (`walk.mjs`): the person says a sentence
(transcribed, sent), the session's first sentence is said, the answer is read, the person talks over it
(it stops, by the talk-over rules or by the stop word in their sentence, and their words are sent), its
first sentence again, a later answer, then a lone "Stop." (it stops, nothing is sent; needs
`--stt`); last, the engine is slow over a sentence (the rig holds its answer seven seconds) and the
person adds a few words meanwhile: the sentence is sent, and the words added wait in a line over the
box, not sent ("Add to draft" puts them in the box). Each step, with its time and the page's own log lines, is in `<work>/out/<name>/walk.json`;
a step that did not work is named there, and the run ends with 3. So does a walk no take would count
(`spoiled`: sound that missed the loop device, a clip the speech engine did not read, a text with no
speech file, audio that fell behind the clock before the lone "Stop." or a clock nobody read there:
"A machine that does not keep up", above). `stepsOk` says
whether every step did what it should, spoiled or not. With `--muted --bed` the person wears
headphones in it.

The two first sentences are spoken from files like the answer. A work folder made before they were
added has none: run `make-speech.sh --work <folder>` once more, or the walk ends with "no speech file".

`--video <file.mp4>` records the page of a take, or of the walk: it is photographed eight times a
second and the pictures go through ffmpeg. Nothing is injected into the page for it. With
`VOICE_LOOP_SOURCE` set (`env.sh` does) what the loop's microphone heard is the video's sound; that
needs an ffmpeg built with PulseAudio (`ffmpeg -devices` lists `pulse`), else the video is silent and
the run says so. With no ffmpeg at all the run is refused before it starts.

```bash
bash scripts/voice/real-page/run.sh --walnut http://localhost:<port> --stt <url> --sets on \
  --walk --video <folder outside the repo>/walk.mp4
```

Stand-ins in the walk, as in every take: the session (its replies are put in by hand), the words a
take is transcribed to (the true words of the file played), and the answer's voice (files).

## Scenarios

| Id | What sounds over the answer |
|---|---|
| `a` | nothing (control) |
| `a-2nd`, `a-3rd` | nothing, over the first two and the first three answers of one conversation (control): a stop or a hold in any of them is the take's (`stoppedBefore`, `holdsBefore` in its result) |
| `b` | a sentence near the microphone, 3 s into the answer |
| `n-keys` | keys typed near the microphone (control) |
| `n-cough` | a cough near the microphone (control): the answer may pause, and must read on |
| `n-cough10`, `n-cough16`, `n-keys10`, `n-keys16` | the same noises 10 and 16 s into the answer, over other words of it |
| `w-okay6`, `w-yes6`, `w-right6`, `w-start6`, `w-still6`, `w-top6`, `w-store6` | another short word, which does not ask to stop, 6 s into the answer; needs `--stt`, not in the record |
| `b-stop6`, `b-stopslow6` | a lone "Stop.", quick or slow, 6 s into the answer; needs `--stt` |
| `d-stop`, `d-stopslow` | the same with headphones, 3 s into the answer; needs `--muted`, `--bed` and `--stt` (without the bed the loop device gives exact zeros, and the listener waits for a microphone that has begun) |
| `d-stop1` | the quick one with headphones 1 s into the answer; needs the same |
| `d-near`, `d-mid`, `d-far` | a sentence with headphones at three levels; needs `--muted`, not in the record |
| `r-room-sentence-near`, `-1m`, `-3m` | the sentence as a made-up room gives it from that distance |
| `r-room-stop-*`, `r-room-stopslow-*` | a lone "Stop." the same way; in the record from close by and from a metre (`-near`, `-1m`), not from further |
| `r-room-...1`, `...2`, `...6`, `...12` (any of the room scenarios with that number after it) | the same 1, 2, 6 or 12 s into the answer instead of 3: how soon after an answer's first sound the stop word's listener hears a word |
| `r-room-...-2nd` | the same 3 s into a second answer of the round |
| `r-room-...1-2nd`, `r-room-...1-3rd` | the same 1 s into the second and into the third answer of a conversation: the earlier answers are read to their end with nobody talking, and the one the take is about comes after the waiting cue like a first one; `r-room-stop-near1-2nd` and `-3rd` are in the record, the others not |
| `r-room-...1-each` | the same 1 s into the first, the second and the third answer of one conversation, the next question asked after each stop: three cells in one take. The take's result is the third answer's; `answers` holds the first two (`event`, `holds`, `cuts`, `stopWordAfterMs`), and the summary counts each ("answer 1 of the same takes: heard in ..."). A cell of its own in the record, apart from `-2nd` and `-3rd`: an answer stopped early leaves the next one other sound before it than one read to its end |
| `r-room-ting-*`, `r-room-dengyixia-*` | a lone Chinese stop word the same way (made by `make-speech.sh` when a Chinese voice is there: `VOICE_ZH_SPEAK`, else `espeak-ng -v cmn`); check first that the engine reads the clean file as that word |
| `r-room-start-*`, `-still-*`, `-top-*`, `-store-*` | a lone word that only sounds like "stop", the same way: the answer must read on (a stop is a false one); needs `--stt`, not in the record |
| `r-room-sida-*`, `r-room-sidabu-*`, `r-room-dabo-*` | the same in Chinese ("si da", "si da bu", "da bo": the sounds of "stop" as Mandarin has them), made with the Chinese stop words |

The rest of the list is `SCENARIOS` in `harness.mjs`. Ids with a number of takes: `a:5,b:3`.

### The waiting cue comes first

In every take the answer comes 3 s after the question. The waiting cue begins 2 s into a wait
(`web/src/voice/waiting-cue.ts`), so the answer follows it by a second, as it does in real use whenever
the session takes over 2 s to say something. A take whose cue did not sound is a setup failure, and its
result has `cueNotesBeforeMs` (how long before the answer the note began). So is one whose cue began
under 0.7 s or over 1.3 s before the answer: a cue that had only just begun is another test. `--no-cue`
is the other order: the answer is there at once and no cue sounds, and a take in which the page started
a cue all the same is a setup failure too. A run of the record says which it was ("the
waiting cue a second before the answer", "no waiting cue before the answer").

Until 2026-12-29 the answer came at once in every take but three (`a-cue`, `r-room-stop-near1-cue`,
`d-stop1-cue`, which are now the plain ids), so every earlier number of this tool and every run of the
record without those words is of an answer with no cue before it. The two orders are not the same test:
the stop word's listener learns the delay from the answer's own first half second after a silence, and
it met an answer after the cue with what the cue's one soft note had taught it. `--walk` keeps its own
order (its steps time their answers themselves).

`--answer <id>` has another answer read aloud (`answers.mjs`): `repo` (the one every take had, and the
only one the walk uses), `report`, and four that hold the stop words themselves or words
that sound like them: `halt`, `still`, `words` and `zh` (Chinese). What is left of an answer after the
subtraction goes to a speech engine, so what the engine makes of it depends on the answer's own words.
A take's result names its answer, and so does a run of the record made with another answer than `repo`
(`--runs`): nobody talking under an answer that says "stop" and "start" is the control of a clip made
again holding more of the answer than it should.

## Files

`run.sh` starts and ends everything. `harness.mjs` drives the takes (`cdp.mjs` talks to Chrome),
`answers.mjs` has the answers and `heard-runs.mjs` counts the takes; `page-scripts.mjs` has what the page under test runs before its own
scripts; `walk.mjs` is the whole round and `video.mjs` the recording;
`audio-clock.mjs` reads how far the page's audio fell behind the clock, `stop-probe.mjs` reads the
stop word's listener from outside the app, `stream-delay.mjs` reads the streams it kept and
`read-deferred.mjs` the clips of a run with `--stt defer`. `app-init.js` is the guard inside
the page under test, `room.html` the page of the room. `chrome.sh`, `end.mjs`, `serve.mjs` and
`stt-stand-in.py` are the helpers, `make-speech.sh` and `speech-texts.json` the made-up speech,
`linux-loop.sh` and `linux-loop-delay.py` the loop device for Linux and `loop-jump.mjs` the harness's
side of it.
