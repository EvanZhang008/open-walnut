/**
 * The answer turns itself down for a moment when the mic hears the beginning of
 * something (the experiment `voice_answer_dip`), through a mic the browser
 * cancels the output from.
 *
 * Why: how much of a person's voice such a mic lets through depends on how much
 * louder the voice is than the answer. With the answer as loud as the voice, a
 * tenth to a third of the voice's samples reach the page and the talk-over is
 * heard after 0.4 s or after 3 s by luck; with the answer at a third of its
 * level, about half of them do. So the first loud sample turns the answer down:
 * if it is a person, the browser lets them through and the talk-over that
 * follows holds the answer; if nothing follows, the answer comes back up.
 *
 * Two parts, both pure. `AnswerDuck` is the rule: fed the loud time the
 * detector counts toward a talk-over (voice-activity.ts `loudTime`), it says
 * when to turn the answer down and for how long, and counts the dips for the
 * log. `DuckGain` is the level: one gain's envelope, ramps only (no click),
 * scheduled on the audio clock so a busy page never leaves an answer down.
 */

export interface DuckOptions {
  /**
   * The loud time counted toward a talk-over that sets a dip off: 0 is the first loud sample of a
   * count, 40 to 50 the second in a row (a sample comes every 50 ms).
   */
  startMs: number;
  /** The answer's level while it is down (1 is its full level). */
  depth: number;
  /** How long it stays down after the sample that asked for it. */
  holdMs: number;
  /**
   * A dip goes on while the mic stays loud: every sample that would set one off holds it down
   * `holdMs` more. False: every dip lasts `holdMs`, and the next one starts once this one is back up.
   */
  extend: boolean;
  /**
   * A dip is not extended past this. A sound that goes on without ever adding up to a talk-over
   * (it would have held the answer by then) is no person: the answer comes back up and stays up
   * until the mic has been quiet once.
   */
  maxMs: number;
}

/** The ramp down: fast, so the browser lets the voice through from its second syllable; long enough to make no click. */
export const DUCK_DOWN_S = 0.03;
/** The ramp back up: slow enough that the answer does not jump at the ear. */
export const DUCK_UP_S = 0.2;

/**
 * Down to a fifth for 600 ms (830 ms with the ramps), set off by the first loud sample, never
 * extended. Measured 2026-12-22 in real voice mode on a silent sound card (headed Chromium with
 * its cancelling on, a voice as loud as the answer starting 1 to 10 s into it, the settings side
 * by side in one stretch of time, three takes of each scenario):
 * - How far down. At 0.2 the voice was heard within 1.6 s in 13 of 18 takes, at 0.35 in 6 of 11,
 *   at 0.5 in 6 of 12, and with no dips in 7 of 11: only 0.2 is sooner than nothing.
 * - How long. 400, 600 and 900 ms heard the voice alike (within 1.6 s in 6, 4 and 5 of 6 takes).
 *   With nobody talking 400 ms dipped about three times as often (22 times a minute of answer
 *   against 5 and 7), and 900 ms kept the answer down for 12% of it against 7%.
 * - Extended while the mic stays loud: no sooner (within 1.6 s in 13 of 17 takes over three such
 *   settings), and down for up to a fifth of an answer with nobody talking.
 * - What sets it off. The first loud sample: within 1.6 s in 8 of 9 takes, 0.7 s in the middle.
 *   The second in a row: 6 of 9, 1.4 s. The price, with nobody talking: 4 dips in 72 s of answer against 1 in 75 s.
 * With nobody talking the dips come in bunches: none in most answers, several in one where the
 * browser's cancelling loses its hold for a moment.
 */
export const DUCK_OPTIONS: DuckOptions = { startMs: 0, depth: 0.2, holdMs: 600, extend: false, maxMs: 3000 };

/** What the log line says of the dips under one answer: how many, and how long the answer was below its full level in all. */
export interface DuckReport {
  dips: number;
  ms: number;
}

export class AnswerDuck {
  /** The dip going on: when it began, and when the answer is back at its full level (both ms). */
  private dip: { since: number; fullAt: number } | null = null;
  /** The last dip ran to `maxMs`: no new one until the loud count has run out once. */
  private capped = false;
  private dips = 0;
  private ms = 0;

  /**
   * `turnDown(depth, holdMs)` turns the answer down now and answers whether it did (the speaker
   * does not when nothing of ours sounds: a gap between pieces, the device's own voice).
   */
  constructor(private readonly opts: DuckOptions, private readonly turnDown: (depth: number, holdMs: number) => boolean) {}

  /**
   * One sample while an answer is read: the loud time the detector counts toward a talk-over now
   * (null: none), the time (ms), and whether the browser cancels the output from this mic. A mic
   * that hears the speaker never sets a dip off: there the loud time is the answer itself as often
   * as a person, and the answer would dip at its own words.
   */
  push(loudMs: number | null, nowMs: number, cancelled: boolean): void {
    if (this.dip && nowMs >= this.dip.fullAt) this.close(this.dip.fullAt);
    if (loudMs === null) this.capped = false;
    if (!cancelled || loudMs === null || loudMs < this.opts.startMs) return;
    const whole = (holdMs: number) => (DUCK_DOWN_S + DUCK_UP_S) * 1000 + holdMs;
    if (!this.dip) {
      if (this.capped || !this.turnDown(this.opts.depth, this.opts.holdMs)) return;
      this.dip = { since: nowMs, fullAt: nowMs + whole(this.opts.holdMs) };
      this.dips++;
      return;
    }
    if (!this.opts.extend) return;
    const left = this.dip.since + this.opts.maxMs - nowMs;
    if (left <= 0) {
      this.capped = true;
      return;
    }
    const holdMs = Math.min(this.opts.holdMs, left);
    if (this.turnDown(this.opts.depth, holdMs)) this.dip.fullAt = Math.max(this.dip.fullAt, nowMs + whole(holdMs));
  }

  /** The answer was left (read, held, stopped): its dips for the log, and a new count from here. The speaker is at its full level again by itself. */
  report(nowMs: number): DuckReport {
    if (this.dip) this.close(Math.min(nowMs, this.dip.fullAt));
    const report = { dips: this.dips, ms: Math.round(this.ms) };
    this.dips = 0;
    this.ms = 0;
    this.capped = false;
    return report;
  }

  private close(at: number): void {
    if (this.dip) this.ms += Math.max(0, at - this.dip.since);
    this.dip = null;
  }
}

/** The part of an AudioParam the level uses (Web Audio's own, or a test's). */
export interface GainParam {
  setValueAtTime(value: number, time: number): unknown;
  linearRampToValueAtTime(value: number, time: number): unknown;
  cancelScheduledValues(time: number): unknown;
}

/**
 * One gain's level over time: down to `depth`, held, back up to 1. The whole envelope is
 * scheduled on the audio clock at once, so the way back needs no timer. Where the level is at
 * any moment is worked out here (not read back from the param: browsers disagree on what its
 * `value` says under automation), so a second call part way starts from where the level is.
 */
export class DuckGain {
  private env: { from: number; at: number; downEnd: number; depth: number; holdEnd: number; upEnd: number } | null = null;

  constructor(private readonly param: GainParam) {}

  /** The level at `time` (the audio clock, seconds). */
  valueAt(time: number): number {
    const e = this.env;
    if (!e || time >= e.upEnd) return 1;
    if (time < e.downEnd) return e.from + (e.depth - e.from) * Math.max(0, (time - e.at) / (e.downEnd - e.at));
    if (time < e.holdEnd) return e.depth;
    return e.depth + (1 - e.depth) * ((time - e.holdEnd) / (e.upEnd - e.holdEnd));
  }

  /** Down to `depth` from where the level is at `now`, held there `holdS`, then back up. */
  down(depth: number, holdS: number, now: number): void {
    const from = this.valueAt(now);
    this.param.cancelScheduledValues(now);
    this.param.setValueAtTime(from, now);
    // Already down (a dip extended): nothing to ramp.
    const downEnd = from > depth ? now + DUCK_DOWN_S : now;
    if (downEnd > now) this.param.linearRampToValueAtTime(depth, downEnd);
    const holdEnd = downEnd + holdS;
    this.param.setValueAtTime(depth, holdEnd);
    this.param.linearRampToValueAtTime(1, holdEnd + DUCK_UP_S);
    this.env = { from, at: now, downEnd, depth, holdEnd, upEnd: holdEnd + DUCK_UP_S };
  }

  /** Full level at once: only ever called with nothing sounding (the answer was held or stopped, or a new one starts). */
  full(now: number): void {
    if (!this.env) return;
    this.env = null;
    this.param.cancelScheduledValues(now);
    this.param.setValueAtTime(1, now);
  }
}
