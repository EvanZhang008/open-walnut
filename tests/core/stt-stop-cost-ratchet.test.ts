/**
 * The stop of a take heard ahead does no work that grows with the take.
 *
 * 2026-11-30: the stop decoded the whole clip again with ffmpeg (3.3 s for a
 * 13.7 minute take, about 0.25 s per minute recorded) before it could hear the
 * tail. The take is now decoded as it arrives (stream-decode.ts), and the stop
 * only hands its decoder the last bytes. A whole-clip decode or hearing added to
 * finishTake would bring that wait back for every long take, so each call there
 * that reads the whole clip is named here with why it may stay.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SRC = readFileSync(join(import.meta.dirname, '..', '..', 'src', 'core', 'stt', 'take-ahead.ts'), 'utf8');
const body = (() => {
  const from = SRC.indexOf('export async function finishTake(');
  const to = SRC.indexOf('\n}\n', from);
  expect(from).toBeGreaterThan(0);
  return SRC.slice(from, to);
})();

/** A call that decodes, repairs or hears a whole clip. */
const WHOLE = /\b(decodeToPcm|convertToWav|toHeardWav|transcribeAudio|repairWav|repairWavFile|decodeToWavFile)\s*\(/g;

/** Each one allowed in finishTake, by the text it is written as, with why. */
const ALLOWED: Record<string, string> = {
  'streamed ?? await decodeToPcm(clip, opts.format)': 'only when the decoder fed by the appends failed: the old path, so the take still finishes',
};

describe('the stop of a take heard ahead', () => {
  it('decodes the whole clip only when the decoder fed by the appends failed', () => {
    const calls = [...body.matchAll(WHOLE)].map((m) => {
      const line = body.slice(body.lastIndexOf('\n', m.index) + 1, body.indexOf('\n', m.index)).trim();
      return Object.keys(ALLOWED).find((ok) => line.includes(ok)) ?? line;
    });
    expect(calls.filter((c) => !(c in ALLOWED)), 'a whole-clip decode or hearing at the stop').toEqual([]);
  });

  it('gets the clip from the decoder before anything else decodes it', () => {
    expect(body).toMatch(/decoder\.finish\(clip\.subarray\(appended\.length\)/);
  });
});
