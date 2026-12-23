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
  (BlackHole on macOS, for example). It must not be the system's default device. The Linux start of
  Chrome in `chrome.sh` has not been tried yet.
- Google Chrome. On macOS it needs the microphone permission, or no device has a name.
- bun (the harness uses its built-in WebSocket) and python3.
- For `make-speech.sh`: an ffmpeg with the flite voices (`ffmpeg -filters | grep flite`). Many builds for
  macOS have none. Then make the files on another machine and copy `www/audio` and `tts-cache` into the
  work folder.
- An isolated Walnut built from the commit you test, on the same machine.
- For the stop word: a Walnut with a speech engine of its own. Its draft route keeps nothing.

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

## Scenarios

| Id | What sounds over the answer |
|---|---|
| `a` | nothing (control) |
| `b` | a sentence near the microphone, 3 s into the answer |
| `n-keys` | keys typed near the microphone (control) |
| `n-cough` | a cough near the microphone (control): the answer may pause, and must read on |
| `b-stop6`, `b-stopslow6` | a lone "Stop.", quick or slow, 6 s into the answer; needs `--stt` |
| `d-stop`, `d-stopslow` | the same with headphones, 3 s into the answer; needs `--muted`, `--bed` and `--stt` (without the bed the loop device gives exact zeros, and the listener waits for a microphone that has begun) |
| `d-near`, `d-mid`, `d-far` | a sentence with headphones at three levels; needs `--muted`, not in the record |
| `r-room-sentence-near`, `-1m`, `-3m` | the sentence as a made-up room gives it from that distance |
| `r-room-stop-*`, `r-room-stopslow-*` | a lone "Stop." the same way; not in the record |

The rest of the list is `SCENARIOS` in `harness.mjs`. Ids with a number of takes: `a:5,b:3`.

## Files

`run.sh` starts and ends everything. `harness.mjs` drives the takes (`cdp.mjs` talks to Chrome) and
`heard-runs.mjs` counts them. `app-init.js` is the guard inside the page under test, `room.html` the page
of the room. `chrome.sh`, `end.mjs`, `serve.mjs` and `stt-stand-in.py` are the helpers, `make-speech.sh`
and `speech-texts.json` the made-up speech.
