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
