# Recordings of a mic whose browser cancels the output

`answers.json` holds six answers recorded on 2026-12-21 on a silent virtual sound card (PulseAudio
null sinks, no real device, no person): Chromium 145 on Linux read an answer of about 23 seconds
through Web Audio with `echoCancellation`, `noiseSuppression` and `autoGainControl` on, the output
was fed back into its microphone at full volume, and a synthetic voice (ffmpeg's flite) was played
into the same microphone while the answer sounded. Every 50 ms the page read the microphone's and
the output's loudness the way voice mode does.

Each row is `[ms from the answer's start, mic RMS x 10000, output RMS x 10000]`; the rows before 0
are the room with nothing playing. `voices` says when each voice file started (its sound begins
about 300 ms later): `near` and `unbroken` are as loud as the answer (a phrase with pauses, and one
without), `far` is a tenth as loud and is left out by the test. `step2`, `step2-48k` (no
resampling), `step2-room` (a path that echoes) and `step2-second` (the first of two answers on one
stream) are the harness runs they come from.

Read by `tests/web/voice/cancelled-mic-recordings.test.ts`, which holds the detector's options for
such a mic (`CANCELLED_BARGE_IN_OPTIONS`) to what these recordings show.
