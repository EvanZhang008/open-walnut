/**
 * Voice mode hears a take while its pause is still being waited out.
 *
 * A take ends after LISTEN_OPTIONS.endSilenceMs (1.2 s) of quiet, and only then was it transcribed:
 * about another second (2.7 s at worst, measured 2026-12-23) in which nothing happened for the person.
 * Here the take so far is transcribed as soon as it has been still for AHEAD_AFTER_MS. The pause
 * decides exactly as before, so nobody is cut off sooner: when it ends the take with nothing heard
 * since, these are the take's words; any sound since, even one softer than speech, drops them,
 * and the next still moment (or the end of the take) hears the whole take again.
 *
 * Pure: the recorder, the engine and the clock are the host's (useVoiceConversation).
 */

import type { Take } from './take-recorder';

/** Still for this long: longer than the gaps between words, a third of the pause that ends a take. */
export const AHEAD_AFTER_MS = 400;

/** Once the pause has ended the take, the pass begun in it gets this long, and a tenth of the take's length: then the whole take is heard. */
export const CLAIM_WAIT_MS = 4_000;

/** Passes in a row that were no use before no more are begun in this conversation. */
const LATE_MAX = 2;
const MISSED_MAX = 2;
/** An MP4 decodes to a little more than was recorded (its coding pads the end, 31 ms measured): that much must not hide a missing sound. */
const PADDING_MS = 100;

/**
 * Whether the clip holds the take up to its last sound. A recorder asked for its take in the middle may
 * hand over less than was said: each browser packs its recording its own way (WebM in Chromium and in
 * the Mac app's WebKit on macOS 26, where the clip often ends up to a second early). What may lack is
 * less than the still moment the clip was asked in, and the time the recorder took to begin counts
 * against it, never for it. A clip nobody measured (a server from before, or one that cannot decode it)
 * is not believed.
 */
export function holdsWholeTake(clip: Pick<Take, 'ms'>, audioMs: number | undefined): boolean {
  return audioMs !== undefined && audioMs >= clip.ms - AHEAD_AFTER_MS + PADDING_MS;
}

export interface Heard {
  text: string;
  /** What the engine took. */
  ms: number;
  /** How long the clip was once decoded, where the engine says. */
  audioMs?: number;
}

export interface HearAheadHost {
  /** The take up to now, while it goes on. */
  soFar(): Promise<Take | null>;
  /** Its words, from the pass that hears a finished take; null for one too big to ask. */
  hear(clip: Take, signal: AbortSignal): Promise<Heard | null>;
  /** The words are here, and nothing was heard since they were asked for. */
  heard(text: string): void;
  /** The clip did not hold all of the take, or could not be heard: no words of it are used. */
  missed?(clip: Take, audioMs: number | undefined): void;
}

interface Pass {
  take: number;
  abort: AbortController;
  /** How long the take was when it was asked for. */
  ms: number;
  words: Promise<Heard | null>;
}

export class HearAhead {
  private pass: Pass | null = null;
  /** The pass whose take ended: only `close` stops it from outside. */
  private claimed: Pass | null = null;

  /** Claims in a row the engine took too long for. Two, and it is that slow: asking twice for every take would only make it later. One is an engine that was still loading. */
  private late = 0;

  /** Clips in a row that were not whole or not heard: a recorder that is that way for every take. */
  private missed = 0;

  constructor(private readonly host: HearAheadHost) {}

  /** One mic sample of a take that holds speech. `stillMs`: how long nothing at all was heard (VoiceActivity.stillMs). */
  tick(take: number, stillMs: number | null): void {
    if (this.pass && (stillMs === null || this.pass.take !== take)) this.drop();
    // One pass for one still moment: one that failed is not asked for again, the end of the take hears it whole.
    if (this.late >= LATE_MAX || this.missed >= MISSED_MAX || this.pass || stillMs === null || stillMs < AHEAD_AFTER_MS) return;
    const pass: Pass = { take, abort: new AbortController(), ms: 0, words: Promise.resolve(null) };
    this.pass = pass;
    pass.words = this.run(pass);
  }

  private async run(pass: Pass): Promise<Heard | null> {
    const { signal } = pass.abort;
    let clip: Take | null = null;
    const miss = (audioMs?: number) => {
      this.missed++;
      this.host.missed?.(clip!, audioMs);
      return null;
    };
    try {
      clip = await this.host.soFar();
      if (!clip || signal.aborted) return null;
      pass.ms = clip.ms;
      const heard = await this.host.hear(clip, signal);
      if (!heard || signal.aborted) return null;
      if (!holdsWholeTake(clip, heard.audioMs)) return miss(heard.audioMs);
      this.missed = 0;
      const text = heard.text.trim();
      // No words is for the whole take to say: it decides whether what was heard was a noise.
      if (!text) return null;
      this.host.heard(text);
      return { ...heard, text };
    } catch {
      return clip && !signal.aborted ? miss() : null;
    }
  }

  /** The pause ended this take: its words, being heard or here already; null when it must be heard whole. */
  claim(take: number): Promise<Heard | null> | null {
    const pass = this.pass;
    if (!pass || pass.take !== take) return null;
    this.pass = null;
    this.claimed = pass;
    let timer: ReturnType<typeof setTimeout>;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => { this.late++; pass.abort.abort(); resolve(null); }, CLAIM_WAIT_MS + pass.ms / 10);
    });
    return Promise.race([pass.words.then((heard) => { if (heard) this.late = 0; return heard; }), late]).finally(() => clearTimeout(timer));
  }

  drop(): void {
    this.pass?.abort.abort();
    this.pass = null;
  }

  /** The conversation is over: nothing of it is heard any more. */
  close(): void {
    this.drop();
    this.claimed?.abort.abort();
    this.claimed = null;
    this.late = 0;
    this.missed = 0;
  }
}
