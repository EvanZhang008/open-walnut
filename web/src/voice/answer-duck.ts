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
 * when to turn the answer down and for how long, keeps the dips that are no
 * talk-over within a budget, and counts them for the log. Voice mode decides
 * nothing of it: it passes each sample of its timer (`sample`), each phase it
 * leaves (`left`) and a held answer going on (`wentOn`), as they are.
 * `DuckGain` is the level: one gain's envelope, ramps only (no click),
 * scheduled on the audio clock so a busy page never leaves an answer down.
 */

/** One sample of voice mode's timer (every 50 ms), as the rule is given it. */
export interface DipSample {
  /** The phase voice mode is in: only `speaking` is an answer being read (the waiting cue is none). */
  phase: string;
  /** The browser cancels the output from this mic. */
  cancelled: boolean;
  /** This sample is the talk-over itself: the answer is held now, there is nothing left to turn down. */
  talkOver: boolean;
  /** The loud time the detector counts toward a talk-over now (voice-activity.ts `loudTime`); null: none. */
  loudMs: number | null;
  /** When the sample was taken (ms). */
  nowMs: number;
}

/** A phase voice mode leaves, as the rule is given it. */
export interface PhaseLeft {
  /** The phase it leaves: only `speaking` is an answer being read. */
  phase: string;
  /** The event that made it leave (conversation-machine.ts): `barge-in` is a talk-over. */
  event: string;
  /** The browser cancels the output from this mic: there a talk-over holds the answer for its take to decide. */
  cancelled: boolean;
  /** When (ms). */
  nowMs: number;
}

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
   * The budget: the dips counted against it are the ones no talk-over followed, begun within this
   * long (ms). Key presses, a television, a cough: sounds that set a dip off and are nobody talking.
   */
  windowMs: number;
  /** With this many such dips in the window, a dip takes `strictMs` of loud time instead of `startMs`. */
  freeDips: number;
  /** The loud time a dip takes once the free ones are spent: the second loud sample in a row, which a key press never gives. */
  strictMs: number;
  /** With this many such dips in the window there is no dip at all until the oldest is out of it. */
  maxDips: number;
  /**
   * A talk-over says the dips begun this long before it were its own beginning: they are not counted
   * against the budget, unless its take holds no words and the answer goes on (a noise held it).
   */
  followMs: number;
}

/** The ramp starts this far ahead on the audio clock: the page reads that clock a few milliseconds late, and a ramp begun in the past is a step. */
export const DUCK_LEAD_S = 0.005;
/** The ramp down: fast, so the browser lets the voice through from its second syllable; long enough to make no click. */
export const DUCK_DOWN_S = 0.03;
/** The ramp back up: slow enough that the answer does not jump at the ear. */
export const DUCK_UP_S = 0.2;
/** How long the answer is below its full level in one dip: down, held, back up (ms). */
export const dipMs = (holdMs: number): number => (DUCK_DOWN_S + DUCK_UP_S) * 1000 + holdMs;

/**
 * Down to a fifth for 600 ms (830 ms with the ramps), set off by the first loud sample. Measured
 * 2026-12-22 in real voice mode on a silent sound card (headed Chromium with its cancelling on, a
 * voice as loud as the answer starting 1 to 10 s into it, the settings side by side in one stretch
 * of time, three takes of each scenario):
 * - How far down. At 0.2 the voice was heard within 1.6 s in 13 of 18 takes, at 0.35 in 6 of 11,
 *   at 0.5 in 6 of 12, and with no dips in 7 of 11: only 0.2 is sooner than nothing.
 * - How long. 400, 600 and 900 ms heard the voice alike (within 1.6 s in 6, 4 and 5 of 6 takes).
 *   With nobody talking 400 ms dipped about three times as often (22 times a minute of answer
 *   against 5 and 7), and 900 ms kept the answer down for 12% of it against 7%.
 * - Held down while the mic stays loud: no sooner (within 1.6 s in 13 of 17 takes over three such
 *   settings), and down for up to a fifth of an answer with nobody talking. Every dip is one length.
 * - What sets it off. The first loud sample: within 1.6 s in 8 of 9 takes, 0.7 s in the middle.
 *   The second in a row: 6 of 9, 1.4 s. The price, with nobody talking: 4 dips in 72 s of answer against 1 in 75 s.
 * With nobody talking the dips come in bunches: none in most answers, several in one where the
 * browser's cancelling loses its hold for a moment.
 *
 * The budget (the last four numbers). Key presses and a television set dips off too, and with
 * nothing to bound them an answer was mostly quiet: measured the same day and way with steady
 * typing under the answer (a key click every 0.3 to 1 s, three takes of each), the answer was
 * down for 69% of its time with no budget (50 dips a minute); 24% when the dips that no talk-over
 * followed, two within 10 s, only made the next one take the second loud sample in a row (a key
 * click is often two samples long); 32% with a gap of 1 s after each dip; and 17% with this
 * setting, the only one of the three with a bound: two such dips within 10 s and the next takes
 * the second loud sample in a row, three and there is none until the oldest is 10 s old, so the
 * answer is never down for more than a quarter of any 10 s for sounds that are nobody talking.
 * Under a television a tenth as loud as the answer: 23% with no budget, 14% with this one. A
 * person who talked over the answer 10 s into it while the typing went on was heard 0.4 and 0.6 s
 * after they began (two takes; in a third the typing had held the answer before them, as it did
 * in one take of three with every other setting).
 */
export const DUCK_OPTIONS: DuckOptions = { startMs: 0, depth: 0.2, holdMs: 600, windowMs: 10_000, freeDips: 2, strictMs: 40, maxDips: 3, followMs: 2000 };

/** What the log line says of the dips under one answer: how many, and how long the answer was below its full level in all. */
export interface DuckReport {
  dips: number;
  ms: number;
}

export class AnswerDuck {
  /** The dip going on: when it began, and when the answer is back at its full level (both ms). */
  private dip: { since: number; fullAt: number } | null = null;
  /** When each dip no talk-over followed began (ms), the oldest first. Kept from answer to answer: the room is the same one. */
  private wasted: number[] = [];
  /**
   * The dips just before the talk-over that holds the answer now (when each began, ms): set aside
   * until the take says what the sound was. Words: they were its beginning, and are dropped. None
   * (the answer goes on): they were a noise's, and go back to `wasted`.
   */
  private aside: number[] = [];
  private dips = 0;
  private ms = 0;

  /**
   * `on`: the experiment `voice_answer_dip`; off, nothing here ever does anything.
   * `turnDown(depth, holdMs)` turns the answer down now and answers whether it did (the speaker
   * does not when nothing of ours sounds: a gap between pieces, the device's own voice).
   */
  constructor(private readonly opts: DuckOptions, private readonly on: boolean, private readonly turnDown: (depth: number, holdMs: number) => boolean) {}

  /**
   * One sample of voice mode's timer; answers whether it set a dip off. Only with the experiment
   * on, only while an answer is read, only through a mic the browser cancels the output from (a
   * mic that hears the speaker counts the answer itself as loud time as often as a person, and the
   * answer would dip at its own words), and never at the sample that is the talk-over.
   */
  sample(s: DipSample): boolean {
    if (!this.on || s.phase !== 'speaking' || !s.cancelled || s.talkOver) return false;
    // An answer is read with nobody having said the held one goes on: that one was cut, its dips were a person's beginning.
    this.aside = [];
    if (this.dip && s.nowMs >= this.dip.fullAt) this.close(this.dip.fullAt);
    // One dip at a time, every one the same length: the next starts once this one is back up.
    if (this.dip || s.loudMs === null || s.loudMs < this.needs(s.nowMs)) return false;
    if (!this.turnDown(this.opts.depth, this.opts.holdMs)) return false;
    const since = s.nowMs + DUCK_LEAD_S * 1000;
    this.dip = { since, fullAt: since + dipMs(this.opts.holdMs) };
    this.dips++;
    this.wasted.push(s.nowMs);
    return true;
  }

  /** The loud time a dip takes now, by how many dips nothing followed are in the window (Infinity: none until one is out of it). */
  private needs(nowMs: number): number {
    while (this.wasted.length && nowMs - this.wasted[0]! >= this.opts.windowMs) this.wasted.shift();
    if (this.wasted.length < this.opts.freeDips) return this.opts.startMs;
    return this.wasted.length < this.opts.maxDips ? this.opts.strictMs : Infinity;
  }

  /**
   * Voice mode left a phase: the dips of the answer it was reading, for the log, and a new count
   * from here. Null, and nothing changes, when it was not reading an answer through a mic the
   * browser cancels the output from (and with the experiment off). Through such a mic a talk-over
   * (`barge-in`) holds the answer, so the dips just before it are set aside (see `report`).
   */
  left(step: PhaseLeft): DuckReport | null {
    if (step.phase !== 'speaking' || !step.cancelled) return null;
    return this.report(step.nowMs, step.event === 'barge-in');
  }

  /**
   * The answer a talk-over held goes on: its take held no words, so a noise held it (a cough,
   * keys, a television) and the dips before it were no person's beginning. They count against
   * the budget again, as begun when they began. Without this a noise that holds the answer took
   * the budget away each time: three dips, a hold, three more.
   */
  wentOn(): void {
    if (!this.aside.length) return;
    this.wasted = [...this.wasted, ...this.aside].sort((a, b) => a - b);
    this.aside = [];
  }

  /**
   * The answer was left (read, held, stopped): its dips for the log (null with the experiment
   * off), and a new count from here. The speaker is at its full level again by itself. `held`: a
   * talk-over held it, so the dips just before may be the beginning of that: they are set aside,
   * out of the budget, until the answer goes on (`wentOn`: counted again) or anything else is
   * read or left (dropped: the take held words, or the answer ended some other way).
   */
  report(nowMs: number, held = false): DuckReport | null {
    if (!this.on) return null;
    if (this.dip) this.close(Math.min(nowMs, this.dip.fullAt));
    this.aside = held ? this.wasted.filter((at) => nowMs - at <= this.opts.followMs) : [];
    if (held) this.wasted = this.wasted.filter((at) => nowMs - at > this.opts.followMs);
    const report = { dips: this.dips, ms: Math.round(this.ms) };
    this.dips = 0;
    this.ms = 0;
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
 * scheduled on the audio clock at once, so the way back needs no timer, and it starts
 * `DUCK_LEAD_S` ahead of the clock as the page reads it, so its beginning is never in the past.
 * Where the level is at any moment is worked out here (not read back from the param: browsers
 * disagree on what its `value` says under automation), so a second call part way starts from
 * where the level is.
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

  /** A dip is on its way at `time` (asked for, down, or coming back up), or one ended within `afterS` before it. */
  lowWithin(time: number, afterS: number): boolean {
    return this.env !== null && time < this.env.upEnd + afterS;
  }

  /** Down to `depth` from where the level is, held there `holdS`, then back up. `now`: the audio clock as the page reads it. */
  down(depth: number, holdS: number, now: number): void {
    const at = now + DUCK_LEAD_S;
    const moving = this.env !== null && at < this.env.upEnd;
    const from = moving ? this.valueAt(at) : 1;
    this.param.cancelScheduledValues(at);
    // Cancelling took away the end of a ramp still on its way, and the level would fall back to
    // where that ramp began until `at`: put the ramp's own piece up to `at` back. With nothing on
    // its way the level is full, and stays there until `at`.
    if (moving) this.param.linearRampToValueAtTime(from, at);
    else this.param.setValueAtTime(1, at);
    // Already down: nothing to ramp.
    const downEnd = from > depth ? at + DUCK_DOWN_S : at;
    if (downEnd > at) this.param.linearRampToValueAtTime(depth, downEnd);
    const holdEnd = downEnd + holdS;
    this.param.setValueAtTime(depth, holdEnd);
    this.param.linearRampToValueAtTime(1, holdEnd + DUCK_UP_S);
    this.env = { from, at, downEnd, depth, holdEnd, upEnd: holdEnd + DUCK_UP_S };
  }

  /** Full level at once: only ever called with nothing sounding (the answer was held or stopped, or a new one starts). */
  full(now: number): void {
    if (!this.env) return;
    this.env = null;
    this.param.cancelScheduledValues(now);
    this.param.setValueAtTime(1, now);
  }
}
