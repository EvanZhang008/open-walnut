# Measure the voice before it changes

A change of the local voice's engine, model, reference recording or sound settings ships only after its
**audio** was measured. The voice's name in a log proves nothing: on 2026-12-22 every line named the same
voice while each sentence sounded like another person. `tests/core/tts/voice-measured-guard.test.ts`
fails until the steps below are done for the new settings.

Nothing here plays sound. The lines (`voice-lines.json`) are made up. It takes about a minute.

1. Write the changed daemon to a file: `bun scripts/voice/record-voice.ts --daemon > daemon.py`. It prints
   the command that starts it, with the file's own hash as its revision.
2. On an Apple silicon Mac with the local voice set up, start it on a free port (7896) with the voice's own
   Python (`~/.local/share/open-walnut/tts-mlx/bin/python`). Leave the running voice on 7895 alone.
3. There, ask it for the lines: `<that Python> scripts/voice/measure-voice.py ask out --daemon http://127.0.0.1:7896`.
   The same Python, because the version of its mlx-audio is part of what was measured.
4. Anywhere: `uv run scripts/voice/measure-voice.py report out > report.json` (it needs numpy and
   praat-parselmouth).
5. `bun scripts/voice/record-voice.ts report.json` checks the numbers and writes `measured.json`. It refuses
   numbers of another version of the daemon, and any outside the limits in `sound-settings.ts`: pitch, the
   largest pitch jump between two sentences, pace and its spread, loudness, breaths and pauses.
6. After the change is live, run step 3 with `--walnut http://127.0.0.1:3456` instead: the same lines through
   the server's own speak route, where a sentence read by another engine shows as such.

A new engine is measured the same way, or gets a line in `NOT_MEASURED` that says why not. So does a new
ElevenLabs model or voice.

What it does not measure: whether the words are right, and how alike two voices of the same pitch are.

# What voice mode hears

A change of what voice mode hears while it reads an answer aloud ships only after it was tried
**a silent way**, with the runs on record. "What it hears" is the code of
`web/src/voice/voice-activity.ts` and `answer-duck.ts` (talking over the answer) and of
`echo-subtract.ts`, `echo-delay.ts`, `echo-before.ts`, `stop-word.ts` and the stop word's reader, listener, worker and worklet (a lone "stop"):
a threshold, a time, a filter step, a stop phrase, a condition, a statement.
`tests/web/voice/heard-self-test-guard.test.ts` fails until the steps below are done for the changed
code, and names the declarations that changed. A comment, the layout, an import, a type or a
declaration moved within its file asks for nothing.

Never ask the person to open a page and talk at it, and never use their microphone or speaker: on
2026-12-22 a two-minute test of that kind was planned, and recordings and simulated rooms turned out
to try the same. What a silent way cannot reach is written in the record (`notTested`), not left out.

**Where they run.** On a Linux dev host whenever it gives the same result: the real page has a loop
there with no sound card at all (`real-page/README.md`, "On Linux, with no sound card"), and the
simulation needs only a Walnut with a speech engine of its own that the host can reach. On a
person's own machine only for what that machine alone has (its browser's echo cancelling, its sound
devices), and then inside these lines:

- No sound, no change of the system's volume, never their real microphone, never a window they use.
- Not while they use the machine or are in a call, and not under the machine's disk floor (the
  isolated server refuses to start there; free space or wait, never work around it).
- After every run the default input and output are the devices they were before. The tools never
  change them: read them before and after, and put back what something else moved.
- A machine may hold `~/.config/walnut/no-audio`. Leave the file as it is, and never work around a
  tool that it stops: ask whoever looks after that machine which line may be lifted.

The silent ways (`SILENT_WAYS` in `hearing-rules.ts`):

- **simulated-room**: made-up speech through rooms made of numbers. For the stop word this is one
  command, below.
- **recorded-sound-card**: takes recorded earlier on a virtual sound card, run through the modules.
- **real-page-sound-card**: the real page in a headless browser with a profile of its own, whose
  speaker and microphone are one virtual sound card (a loop device). The talk-over rules need this
  one: they hear the browser's echo-cancelled microphone.

Steps:

1. Make the speech (any made-up voice, never a recording of a person), mono 16-bit WAV of 16 or
   48 kHz, in one folder: `answer.wav` (20 s or more of an answer read aloud) and `stop.wav` (a voice
   saying "Stop."). With an ffmpeg that has the flite voices:
   `ffmpeg -f lavfi -i "flite=textfile=answer.txt:voice=slt" -ar 16000 -ac 1 answer.wav` and
   `ffmpeg -f lavfi -i "flite=text='Stop.':voice=rms" -ar 16000 -ac 1 stop.wav`.
2. The stop word: `bun scripts/voice/hear-check.ts --audio <folder> --walnut <url> > stop.json`, where
   `<url>` is an isolated Walnut with a speech engine of its own, on a machine where no person's
   engine runs (the user's own Walnut refuses a test run its speech routes). It plays nothing and takes a few minutes. `--level 0.33` makes the word a
   third as loud as the answer at the microphone (someone a metre off); `--dry` takes `stop.wav` as
   it is, for a file that is already the word as a room gives it from that distance. One file per
   distance; step 4 takes them all. `--creep 0.1` makes the delay between playing and hearing grow
   by 0.1 ms each second, as it does where the speaker and the microphone run on two clocks (a
   wireless speaker): a change of the delay follower (`echo-subtract.ts`, FOLLOW_*) needs a run with it.
3. The talk-over rules, when they changed: the real page on a virtual sound card, with a voice file
   played into it over an answer and, as controls, the answer alone and a short noise:
   `scripts/voice/real-page/` (its own `README.md` has the steps). It writes its counts as runs in
   the same form (`what`, `how`, `covers`, `said`, `takes`, `heard`, `date`, `commit`).
4. `bun scripts/voice/record-heard.ts stop.json <the second file>` checks them and writes
   `heard.json` with the rules as the checkout has them. It refuses runs made another way, a module
   with no run in which a voice sounded or with no control, and a control in which the answer stopped.

What it does not say: how well a real room, a real speaker or a real voice is heard. That is read
after the change is live, from the numbers real use already logs (no new recording).

