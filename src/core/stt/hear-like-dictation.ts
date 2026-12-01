/**
 * Hears a whole recorded clip the way dictation heard it: a clip long enough to
 * be heard ahead (take-ahead.ts) is cut into the same pieces of at most 20 s at
 * quiet spots (take-settle.ts), each heard alone, then the rest; a shorter one
 * is heard whole, as dictation hears it.
 *
 * 2026-12-01, on the user's own takes: Voice Accuracy heard a 137 s take of his
 * in one pass and the engine looped ("we, we, we, ..."), 85 word errors in 191,
 * where dictation, hearing the same take in pieces, made 24. A comparison that
 * hears long takes another way than dictation scores an engine he does not get.
 *
 * The clip is replayed as it grew: a cut is made only once 25 s are unsettled,
 * over what had arrived by then (take-ahead.ts settles as each part arrives), so
 * a last stretch under 25 s stays one tail heard at the stop. Parts arrive about
 * every second; dictation's own cuts may land a little elsewhere.
 */

import { hasSound } from './long-silence.js';
import { settleCuts, SETTLE_MIN_SEC } from './take-settle.js';
import { blockRepeatIn, heardOncePcm } from './wav-repair.js';
import { pcmToWav, joinSegmentTexts, SAMPLE_RATE } from './wav-segment.js';
import type { SttResult } from './types.js';

export interface HeardLikeDictation {
  text: string;
  /** The engine of the last piece heard. */
  engine?: string;
  model?: string;
  /** Pieces heard before the rest; 0 when the clip was heard whole. */
  pieces: number;
}

/** True when dictation would have heard a clip of `samples` in pieces. */
export function heardInPieces(samples: number): boolean {
  return samples >= SETTLE_MIN_SEC * SAMPLE_RATE;
}

/** How often a recording's next part arrives, about. */
const ARRIVAL_SEC = 1;

/** Where dictation would have cut `pcm` into pieces heard ahead, replaying it as it arrived. */
export function dictationCuts(pcm: Int16Array): number[] {
  const cuts: number[] = [];
  let settled = 0;
  let arrived = Math.min(pcm.length, SETTLE_MIN_SEC * SAMPLE_RATE);
  while (pcm.length - settled >= SETTLE_MIN_SEC * SAMPLE_RATE) {
    const made = settleCuts(pcm.subarray(0, arrived), settled);
    if (made.length) {
      cuts.push(...made);
      settled = made[made.length - 1];
      arrived = Math.min(pcm.length, Math.max(arrived, settled + SETTLE_MIN_SEC * SAMPLE_RATE));
    } else if (arrived < pcm.length) {
      arrived = Math.min(pcm.length, arrived + ARRIVAL_SEC * SAMPLE_RATE);
    } else break;
  }
  return cuts;
}

/**
 * `pcm` is the clip as decoded; a recorder that wrote each block twice is undone
 * first, as dictation undoes it before cutting. `signal` stops it between pieces.
 */
export async function hearLikeDictation(pcm: Int16Array, hear: (wav: Buffer) => Promise<SttResult>, signal?: AbortSignal): Promise<HeardLikeDictation> {
  const spoken = heardOncePcm(pcm, blockRepeatIn(pcm));
  const ends = heardInPieces(spoken.length) ? [...dictationCuts(spoken), spoken.length] : [spoken.length];
  const texts: string[] = [];
  let last: SttResult | null = null;
  let from = 0;
  for (const to of ends) {
    signal?.throwIfAborted();
    const samples = spoken.subarray(from, to);
    from = to;
    // Silence alone is never heard, as in dictation: the engine would fill it with words.
    if (!hasSound(samples, SAMPLE_RATE)) continue;
    last = await hear(pcmToWav(samples));
    texts.push(last.text);
  }
  return {
    text: joinSegmentTexts(texts),
    ...(last?.engine ? { engine: last.engine } : {}),
    ...(last?.model ? { model: last.model } : {}),
    pieces: ends.length - 1,
  };
}
