/**
 * What becomes of each clip the stop word's listener cuts (stop-word.ts `ClipCutter`): which ones
 * the speech engine reads, what its words do, and what happens while the engine refuses them.
 * Pure: the listener (stop-word-listener.ts) hands in the engine, the answer and the clock, and
 * tests run it without a browser.
 */

import { SUBTRACT_RATE } from './echo-subtract';
import { answerSaid, isStopPhrase, SOUND_VIEWS, soundOnly } from './stop-word';

/**
 * How long the engine has for one reading of a clip (it may get two, SOUND_VIEWS). Long, on purpose: someone who said "stop" wants
 * the answer stopped, and late is better than not at all. It was 3 s until 2026-12-27, when a
 * machine whose engine took 3.5 to 4 s a clip (a large model on one core) stopped nothing in any
 * take though every "Stop." was cut and read as one, and showed nothing of it. Words that come back
 * late still stop only the answer they were said over (`answer`), never the next one.
 */
export const READ_DEADLINE_MS = 10_000;
/**
 * Clips that wait for the engine at most; one more and the oldest is let go (and the person told, `onUnread`).
 * A slow engine is still with one sound when the next comes, and what is left of the answer gives a sound
 * every few seconds: with one place to wait, a "Stop." that a newer sound took the place of was never read
 * (2026-12-27, the real reader on a clock, a sound every 5 s: 90 of 400 words lost at 4 s a reading).
 */
const WAITING_MOST = 3;
/** Readings the engine refuses one after another before it is off: the clips are no longer read, and the person is told. */
const FAILS_BEFORE_OFF = 3;
/**
 * While it is off the engine is still tried now and then, and one answer from it puts the reader back on.
 * The first try comes RETRY_FIRST_MS after the third refusal and each pause is twice the one before, up to
 * RETRY_MOST_MS (10 s, 20 s, 40 s, 80 s, 160 s, then every 5 minutes): an engine that restarts or still loads
 * its model answers again within a minute, and one that is not there (a hosted engine, which the route
 * refuses) is not asked every few seconds for it. The tries never end while the microphone is open, so an
 * engine that comes back after an hour is found too: twelve short requests an hour at most by the clock.
 * Another answer is tried without waiting (the person may have set the engine right between two answers);
 * that is one request an answer, and it lengthens the pause like any other try.
 */
const RETRY_FIRST_MS = 10_000;
const RETRY_MOST_MS = 300_000;

export interface StopWordHooks {
  /** An answer is being read through the page's own audio now: only then is a new clip read. */
  armed: () => boolean;
  /**
   * The words the speech engine writes for a clip (a preview: nothing is kept). It rejects with
   * `late: true` on the error when the engine did not refuse the clip: it ran out of time, or
   * was not reached at all.
   */
  read: (clip: Float32Array) => Promise<string>;
  /**
   * The answer's text around where the voice is now. Asked when a clip arrives (by the time its
   * words come back the voice has moved on, or ended): a stop phrase in it is the speaker's own,
   * heard by the mic, not the person's.
   */
  answerNear?: () => string;
  /** Which answer is being read now (any value that differs between two answers): words that come back under another answer stop nothing. */
  answer?: () => unknown;
  /** The person said a stop phrase over the answer. */
  onStop: (heard: { clipMs: number; readMs: number; view: number }) => void;
  /**
   * The engine refused its third clip in a row (`refusal`: what `read` rejected that one with): it is off, and
   * saying the word does nothing (told once each time it goes off).
   */
  onOff?: (refusal: unknown) => void;
  /** The engine answered a try made while it was off: it is on again. */
  onBack?: () => void;
  /**
   * A sound under the answer was not read (the engine refused it, ran out of time or was not reached, or was
   * so far behind that the sound was let go) and that answer is still being read: if it was the word,
   * nothing came of it, and the person is told.
   */
  onUnread?: () => void;
  now?: () => number;
}

/** While the reader is off: the pause before the next try, when that try is due, the answer the last one came under, and the clip the engine refused last. */
interface Off { pauseMs: number; retryAt: number; answer: unknown; clip: Float32Array }

/**
 * What becomes of each clip. One is with the speech engine at a time (cut down to its sound, in
 * up to two ways: SOUND_VIEWS, the second only while no newer clip waits); those that came
 * meanwhile wait for it (WAITING_MOST), the newest read first (a "stop" said right after a cough,
 * or said again because nothing happened, is the one that matters), for as long as the answer
 * they came under is being read. A stop phrase stops the answer if that same answer is still being read when the words
 * come back and was not saying them itself when the clip came. An engine that refuses three times in a row is off;
 * running out of time or not being reached does not count (a model still loading, or a network that dropped for
 * a moment, answers the next one).
 *
 * While it is off the engine is tried when a try is due (RETRY_FIRST_MS): with the next clip, read as any
 * clip is, or, when no clip comes, with the clip it refused last (`tick`), which asks the engine only and
 * stops nothing. One answer from the engine puts the reader back on. No timer of its own: a try is a clip,
 * or a `tick` of its owner, that came when one was due.
 */
export class StopWordReader {
  /**
   * `read`: clips handed to the engine; `asked`: the engine's reads (up to one per view of a clip, and one per
   * `tick` that tried it); `wentOff`, `cameBack`: how often the engine's refusals put it off and an answer put
   * it back on; `retries`: tries made while it was off, with a new clip or with the last refused one.
   */
  readonly counts = { clips: 0, read: 0, asked: 0, stops: 0, failed: 0, own: 0, letGo: 0, wentOff: 0, cameBack: 0, retries: 0 };
  private inFlight = false;
  /** Oldest first. */
  private waiting: { clip: Float32Array; answer: unknown; near: string }[] = [];
  private failedInARow = 0;
  private offNow: Off | null = null;
  private closed = false;

  constructor(private readonly hooks: StopWordHooks) {}

  /** The engine refused too often: clips are not read (but for a try now and then), and the word stops nothing. */
  get off(): boolean {
    return this.offNow !== null;
  }

  private now(): number {
    return (this.hooks.now ?? (() => performance.now()))();
  }

  /** A try is due: none is with the engine, and the pause is over or another answer began. */
  private tryDue(off: Off, answer: unknown): boolean {
    return !this.inFlight && (this.now() >= off.retryAt || answer !== off.answer);
  }

  /** The engine answered: whatever a later read does, it did not refuse this clip, and if the reader was off it is on again. */
  private answered(): void {
    this.failedInARow = 0;
    if (!this.offNow) return;
    this.offNow = null;
    this.counts.cameBack++;
    if (!this.closed) this.hooks.onBack?.();
  }

  /** A try with no answer, refused or not: the next waits twice as long, RETRY_MOST_MS at most. */
  private notAnswered(off: Off, answer: unknown): void {
    off.pauseMs = Math.min(RETRY_MOST_MS, off.pauseMs * 2);
    off.retryAt = this.now() + off.pauseMs;
    off.answer = answer;
  }

  onClip(clip: Float32Array): void {
    if (this.closed) return;
    this.counts.clips++;
    if (!this.hooks.armed()) return;
    const answer = this.hooks.answer?.();
    const off = this.offNow;
    if (off) {
      // Off: this clip is read only when a try is due. It is a clip like any other: a stop phrase the engine reads in it stops the answer.
      if (!this.tryDue(off, answer)) return;
      this.counts.retries++;
    }
    const near = this.hooks.answerNear?.() ?? '';
    if (!this.inFlight) { this.read(clip, answer, near); return; }
    this.waiting.push({ clip, answer, near });
    if (this.waiting.length <= WAITING_MOST) return;
    // No place left: the oldest is let go unread. If it was the word, nothing comes of it.
    const gone = this.waiting.shift()!;
    this.counts.letGo++;
    if (this.hooks.answer?.() === gone.answer) this.hooks.onUnread?.();
  }

  /**
   * Time went by (the listener calls this every two seconds of sound in which no clip came). While the reader
   * is off and a try is due, the clip the engine refused last goes to it once more, between answers too. It
   * asks the engine only: that sound is long over, so whatever the engine writes for it stops nothing and is
   * told to nobody. Without it a quiet room (headphones, nobody moving) sends no clip, and an engine that came
   * back would never be found.
   */
  tick(): void {
    const off = this.offNow;
    if (this.closed || !off) return;
    const answer = this.hooks.answer?.();
    if (!this.tryDue(off, answer)) return;
    this.inFlight = true;
    this.counts.retries++;
    this.counts.asked++;
    void this.hooks.read(soundOnly(off.clip, SOUND_VIEWS[0]!)).then(() => this.answered(), () => {
      this.counts.failed++;
      this.notAnswered(off, answer);
    }).finally(() => { this.inFlight = false; });
  }

  private read(clip: Float32Array, answer: unknown, near: string): void {
    const began = this.now();
    this.inFlight = true;
    this.counts.read++;
    // The clip cut down to its sound, one way after the other, until one reads as a stop phrase
    // (or the answer it was said over is no longer the one being read).
    let view = 0;
    const words = async (): Promise<string> => {
      for (;;) {
        this.counts.asked++;
        const text = await this.hooks.read(soundOnly(clip, SOUND_VIEWS[view]!));
        this.answered();
        if (isStopPhrase(text) || view + 1 >= SOUND_VIEWS.length || this.waiting.length || this.closed || !this.hooks.armed() || this.hooks.answer?.() !== answer) return text;
        view++;
      }
    };
    void words().then((text) => {
      if (this.closed || !isStopPhrase(text) || !this.hooks.armed() || this.hooks.answer?.() !== answer) return;
      if (answerSaid(near, text)) { this.counts.own++; return; }
      this.counts.stops++;
      this.waiting = [];
      this.hooks.onStop({ clipMs: Math.round(clip.length / SUBTRACT_RATE * 1000), readMs: Math.round(this.now() - began), view });
    }, (err: unknown) => {
      this.counts.failed++;
      const late = !!(err as { late?: boolean } | null)?.late;
      // Told whenever no reading of it came back at all, refused or out of time: if it was the word, nothing
      // came of it. (One whose first reading came back was read, as other words.)
      if (view === 0 && !this.closed && this.hooks.armed() && this.hooks.answer?.() === answer) this.hooks.onUnread?.();
      const off = this.offNow;
      if (off) {
        // A try with no answer. What the engine refused is the clip the next `tick` asks it with.
        if (!late) off.clip = clip;
        this.notAnswered(off, answer);
        return;
      }
      // Only a refusal counts toward off: an engine that ran out of time or was not reached answers the next clip.
      if (late || ++this.failedInARow < FAILS_BEFORE_OFF) return;
      this.offNow = { pauseMs: RETRY_FIRST_MS, retryAt: this.now() + RETRY_FIRST_MS, answer, clip };
      this.counts.wentOff++;
      if (!this.closed) this.hooks.onOff?.(err);
    }).finally(() => {
      this.inFlight = false;
      if (this.closed || this.off || !this.hooks.armed()) { this.waiting = []; return; }
      // Those said over an answer that is gone are let go; of the rest the newest is read.
      const now = this.hooks.answer?.();
      this.waiting = this.waiting.filter((w) => w.answer === now);
      const next = this.waiting.pop();
      if (next) this.read(next.clip, next.answer, next.near);
    });
  }

  close(): void {
    this.closed = true;
    this.waiting = [];
  }
}
