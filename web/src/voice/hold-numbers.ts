/**
 * Numbers for the log about an answer that a sound held: what the loud stretch that set the hold
 * off was made of, and what the take that held the answer heard. Read afterwards, they tell a
 * person from the answer's own echo. A person goes on sounding while the answer is held, and an
 * echo ends with it; an echo's loud stretch follows the output, and a voice does not.
 *
 * Numbers and true or false only. Never a sound, and never a word of the take or of the answer:
 * the words are compared here, and only what the comparison says leaves this file
 * (tests/web/voice/hold-numbers.test.ts).
 *
 * Nothing here decides what is heard, held, stopped or sent.
 */

import type { TakeCounts } from './take-sound';

const rounded = (x: number): number => Math.round(x * 10000) / 10000;

/** The loud stretch that began speech (voice-activity.ts `fired()`). Levels are RMS of samples in -1..1. */
export interface FiredNumbers {
  /** From the stretch's first loud sample to the one that began speech. */
  ms: number;
  /** Samples of the stretch that were over the level for speech, and those that were not. */
  loud: number;
  quiet: number;
  /** The loud samples: their mean and the loudest. */
  loudMean: number;
  loudPeak: number;
  /** The level a sample had to pass, as a mean over the stretch. */
  levelMean: number;
  /** The output's recent peak (what its echo is expected from), as a mean over the stretch; 0 with nothing measured. */
  outMean: number;
  /** Samples taken while the answer was turned down for a moment, or just after. */
  dipped: number;
  /** How long the output had sounded, since it began or went on; null when none did. */
  soundMs: number | null;
  /** How much of the output the mic heard in the first moments, as measured; null when nothing was. */
  leakMeasured: number | null;
  /** The same as the level for speech was made of it (an earlier measure stands in for one taken for a voice). */
  leakUsed: number;
  /** The measure read far over a quiet room's: taken for a voice, or for a room that changed. */
  jumped: boolean;
  /** Someone was already making a sound when the output began. */
  onset: boolean;
}

/**
 * Counts the samples of one loud stretch, from its first loud sample on. Fed by the rules as they
 * count loud time toward a speech start; nothing is kept per sample but sums.
 */
export class LoudStretch {
  private from = 0;
  private at = 0;
  private loud = 0;
  private quiet = 0;
  private dipped = 0;
  private loudSum = 0;
  private loudPeak = 0;
  private levelSum = 0;
  private outSum = 0;
  private leak: number | null = null;

  /**
   * One sample while loud time is counted. `begins`: it is the first of a new count (what was
   * counted before came to nothing). `level`: what it had to pass; `out`: the output's recent peak.
   */
  sample(begins: boolean, nowMs: number, rms: number, loud: boolean, level: number, out: number, dipped: boolean): void {
    if (begins) {
      this.from = nowMs;
      this.loud = this.quiet = this.dipped = 0;
      this.loudSum = this.loudPeak = this.levelSum = this.outSum = 0;
    }
    this.at = nowMs;
    if (loud) {
      this.loud++;
      this.loudSum += rms;
      if (rms > this.loudPeak) this.loudPeak = rms;
    } else this.quiet++;
    if (dipped) this.dipped++;
    this.levelSum += level;
    this.outSum += out;
  }

  /** How much of the output the mic was measured to hear, before anything is made of it. */
  measured(leak: number): void {
    this.leak = leak;
  }

  /** A new take or a new answer: nothing is counted, nothing is measured. */
  forget(): void {
    this.loud = this.quiet = 0;
    this.leak = null;
  }

  /**
   * The stretch counted last, rounded for a log row; null with none. `soundAt`: when the output
   * began to sound (null: it did not); the rest is what the rules made of the measure.
   */
  numbers(soundAt: number | null, leakUsed: number, jumped: boolean, onset: boolean): FiredNumbers | null {
    const samples = this.loud + this.quiet;
    if (!samples) return null;
    return {
      ms: Math.round(this.at - this.from),
      loud: this.loud,
      quiet: this.quiet,
      loudMean: rounded(this.loudSum / this.loud),
      loudPeak: rounded(this.loudPeak),
      levelMean: rounded(this.levelSum / samples),
      outMean: rounded(this.outSum / samples),
      dipped: this.dipped,
      soundMs: soundAt === null ? null : Math.round(this.at - soundAt),
      leakMeasured: this.leak === null ? null : rounded(this.leak),
      leakUsed: rounded(leakUsed),
      jumped,
      onset,
    };
  }
}

/** What the answer had said and was about to say when a sound held it. Compared with, never logged. */
export interface AnswerAround {
  said: string;
  coming: string;
}

/** A take that held an answer and was not sent: what the mic heard in it, and what its words were. */
export interface HeldNumbers {
  /** Samples of the mic taken while the answer was held, and those of them over the room. */
  samples: number;
  sounds: number;
  /** The loudest of them. */
  micPeak: number;
  /** From the first sample to the last one over the room: after that it was quiet (0 with none over it). */
  quietAfterMs: number;
  /** How much voice was found in its sound (someone-spoke.ts; null: it could not be decoded). Absent when that was not asked. */
  voicedMs?: number | null;
  /** The words read in it are what the answer itself was saying; null when that could not be told. */
  ownWords: boolean | null;
  /** They are a phrase that asks to stop; null when that could not be told. */
  stopPhrase: boolean | null;
}

/** What the words of a take were, as true or false. Loaded on demand, as the hook loads both: a take with no words asks for neither. */
async function wordsAre(words: string, around: AnswerAround): Promise<Pick<HeldNumbers, 'ownWords' | 'stopPhrase'>> {
  if (!words.trim()) return { ownWords: false, stopPhrase: false };
  try {
    const [{ answersOwnWords }, { isStopPhrase }] = await Promise.all([import('./answer-echo'), import('./stop-word')]);
    return { ownWords: answersOwnWords(words, around.said, around.coming), stopPhrase: isStopPhrase(words) };
  } catch {
    return { ownWords: null, stopPhrase: null };
  }
}

/**
 * A take that a sound over the answer opened, as it ends: what the mic heard in it (counted until
 * now) and what the answer was saying when it was held.
 */
export class HeldTake {
  private voice: number | null | undefined;

  constructor(private readonly heard: TakeCounts, private readonly around: AnswerAround) {}

  /** Its sound was asked for a voice: how much was found. */
  voiced(ms: number | null): void {
    this.voice = ms;
  }

  /** The row's numbers once the take was read as `words`. Never fails, and gives none of the words back. */
  async numbers(words: string): Promise<HeldNumbers> {
    const { samples, sounds, peak, lastSoundMs } = this.heard;
    return {
      samples,
      sounds,
      micPeak: rounded(peak),
      quietAfterMs: Math.round(lastSoundMs),
      ...(this.voice === undefined ? {} : { voicedMs: this.voice === null ? null : Math.round(this.voice) }),
      ...(await wordsAre(words, this.around)),
    };
  }
}
