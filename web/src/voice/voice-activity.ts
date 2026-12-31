/**
 * Voice activity from mic loudness, pure: fed one RMS sample at a time (about
 * every 50 ms), it says when speech starts and when a pause ends a take.
 *
 * The level that counts as speech follows the room: it is a multiple of the
 * noise floor (the quiet level, tracked while nobody talks), never below a fixed
 * minimum. While the answer is being read aloud the speaker leaks into the mic
 * (the mic runs with echo cancellation off, see voice-mic.ts), so talking over it
 * (barge-in) is judged against the output too: the first moments of each answer
 * measure how much of the output reaches the mic (nobody talks over the first
 * half second), and after that only a voice clearly louder than that leak counts.
 * When the output cannot be measured (the device's own voice), a fixed, louder
 * level stands in for it.
 *
 * Talking over the answer is judged by how much of a stretch was loud, not by an
 * unbroken run: speech dips between syllables, and a rule that started over at
 * every dip missed a third of ordinary talk-overs even with headphones. A quiet
 * sample takes time off instead (`quietCost`), so key presses, clicks and a
 * cough or two, loud less than about 70% of a stretch, still never add up. The numbers here are tuned on
 * made-up rooms (tests/web/voice/echo-bench.test.ts), which no speaker plays.
 *
 * The room's floor is learned only while nothing plays. What the mic hears under
 * an answer is the answer, not the room: learned as the room, it left the level
 * for speech too high right after the person talked over it, so their first
 * words were not heard (and a tap then dropped them). The steady level under an
 * answer has a floor of its own, used only while that answer plays.
 */

import { LoudStretch, type FiredNumbers } from './hold-numbers';

export interface VoiceActivityOptions {
  /** Loudness that always counts as speech, whatever the floor (RMS of samples in -1..1). */
  minSpeechRms: number;
  /** Speech = this many times the noise floor. */
  floorFactor: number;
  /** Speech must last this long to start a take (a click or a cough does not). */
  startMs: number;
  /** Quiet this long after speech ends the take. */
  endSilenceMs: number;
  /** Barge-in with an output nobody can measure (the device's voice): at least this loud. */
  blindMinRms?: number;
  /**
   * A quiet sample takes this many times its length off the loud time counted so
   * far, and the count starts over once it is spent. Absent: loud samples must
   * come in a row (a single quiet one starts over).
   */
  quietCost?: number;
  /**
   * The lowest level for speech while the output sounds and its leak is measured:
   * what reaches the mic is accounted for, so a normal voice need not be raised.
   * With nothing playing (the answer still loading, a gap between pieces) or an
   * output nobody can measure, `minSpeechRms` holds: a voice across the room
   * must not stop an answer.
   */
  measuredMinRms?: number;
  /**
   * The sound playing is the waiting cue, not an answer. Its measure sets the level for speech
   * while it plays and teaches nothing about the room: the browser's echo cancelling and noise
   * suppression take a steady tone down far more than a voice, so a room learned from it read
   * as quiet and every answer after it cut itself.
   */
  cue?: boolean;
  /** While the output sounds, and until its echo is over, speech lasts at least this long (over `startMs`). */
  startOverOutputMs?: number;
  /** While the output sounds, the mic is taken to hear at least this much of it, whatever was measured. */
  leastLeak?: number;
}

export const LISTEN_OPTIONS: VoiceActivityOptions = { minSpeechRms: 0.012, floorFactor: 3, startMs: 150, endSilenceMs: 1200 };
/** Talking over the answer: louder than what leaks from the speaker, and held longer. */
export const BARGE_IN_OPTIONS: VoiceActivityOptions = { minSpeechRms: 0.035, measuredMinRms: 0.02, floorFactor: 2.5, startMs: 350, endSilenceMs: 1200, blindMinRms: 0.08, quietCost: 2.5 };
/**
 * Talking over the answer through a mic whose browser cancels the output. Next to nothing of the
 * answer is left at such a mic (under a hundredth of the output on a silent sound card, in
 * bursts of 100 ms at most), so a much softer voice counts, also with nothing playing. The
 * cancelling takes most of a voice away as well while the answer sounds, most of all in the
 * first seconds of a conversation's first answer: a half to a quarter of its samples come
 * through, the rest read as silence. So a third of a stretch being loud is enough here (key
 * presses and clicks are loud for less), where the other mics ask for most of it. Measured
 * 2026-12-21 on recordings of Chromium with its cancelling on: with the levels above, a voice
 * as loud as the answer was heard under it in 0 of 14 takes; with these in 12, after 1.1 s in
 * the middle, and no answer of 46 cut itself.
 */
export const CANCELLED_BARGE_IN_OPTIONS: VoiceActivityOptions = { ...BARGE_IN_OPTIONS, minSpeechRms: 0.012, measuredMinRms: 0.006, startMs: 250, quietCost: 0.5 };
/**
 * Listening in the take a talk-over opened through such a mic (the answer is held, nothing
 * plays): the voice that stopped the answer is heard by the levels that stopped it. The
 * ordinary levels ask for 0.012 unbroken for 150 ms, and a soft voice that held the answer
 * never gave that: measured 2026-12-21 on the same sound card, in the 1.5 s after the hold a
 * voice a tenth as loud as the answer was over 0.012 in 1, 1 and 5 samples of 31 (2 in a row
 * at most) and over 0.006 in 13 to 15; one a third as loud in 8 (2 in a row) and 16. Between
 * syllables that mic reads nothing at all. So no speech start came, and the answer went on
 * over someone still talking. With these levels the same voice is heard 0.45 to 0.95 s into
 * the take. Ordinary listening keeps its own levels: there nothing has said yet that the
 * person is the one talking.
 */
export const HELD_TAKE_OPTIONS: VoiceActivityOptions = { ...LISTEN_OPTIONS, minSpeechRms: CANCELLED_BARGE_IN_OPTIONS.measuredMinRms!, quietCost: CANCELLED_BARGE_IN_OPTIONS.quietCost! };
/** Talking while the session works: heard the way talking over an answer is, with the waiting cue as the only output. */
export const WAITING_OPTIONS: VoiceActivityOptions = { ...BARGE_IN_OPTIONS, cue: true };
/**
 * Chromium's cancelling takes the cue's steady tones out of the mic for the half second in which the
 * leak is measured, or for a whole swell, and then lets them through whole: up to twice the output's level at
 * that moment, as the mic trails a falling note (2026-12-22, a silent sound card). With the leak measured
 * alone, a slow swell cut its own wait in 18 of 25. So the cue is taken to come through like that. It sounds
 * for a second or so now and then, and a voice near the mic is louder than it.
 * After a long rest it came through louder still, for the 0.3 s it takes a swell that gives way
 * (waiting-cue.ts `hush`) to leave the mic: so speech over a swell is asked to last longer than that; in the rests a
 * short word is heard as before. Nothing is being read then, and the take holds the sound from where it began.
 */
export const CANCELLED_WAITING_OPTIONS: VoiceActivityOptions = { ...CANCELLED_BARGE_IN_OPTIONS, cue: true, leastLeak: 1.6, startOverOutputMs: 400 };
/**
 * The rest of an answer that noises stopped a few times already, through a mic that hears the speaker (someone hammers,
 * a dog barks, the speaker was turned up): a sound lasts longer before it stops the answer again. A sentence does.
 */
export const HELD_OFTEN_OPTIONS: VoiceActivityOptions = { ...BARGE_IN_OPTIONS, startMs: 600 };
/** The levels for talking over an answer (`cue`: over the waiting cue), by whether the browser cancels the output from the mic. */
export function talkOverOptions(cancelled: boolean, cue = false): VoiceActivityOptions {
  if (cancelled) return cue ? CANCELLED_WAITING_OPTIONS : CANCELLED_BARGE_IN_OPTIONS;
  return cue ? WAITING_OPTIONS : BARGE_IN_OPTIONS;
}

/** How much of the output's recent peak is kept from one sample to the next. */
const ECHO_KEEP = 0.85;
/**
 * The same for the waiting cue: its echo is still in the mic a fifth of a second after it stops, and falls
 * slower than the cue does while the browser's gain control turns the mic up (2026-12-22, a silent sound card).
 */
const CUE_KEEP = 0.95;
/** Output this quiet is no sound (a pause between pieces). */
const ECHO_MIN_RMS = 0.003;
/** How long, of output that sounds, the leak is measured before anything counts as barge-in. */
export const ECHO_LEARN_MS = 500;
/** The leak expected is taken this much larger than measured, then added to the level for speech as power. */
const ECHO_MARGIN = 1.25;
/** What the mic hears is the leak only as far as it is over the room's floor times this. */
const ROOM_NOISE_MARGIN = 1.5;
/** The leak measured is never taken above this (a mic that hears more than the output holds is someone talking). */
const MAX_LEAK = 1;
/**
 * Someone talking through the half second the leak is measured in reads as a
 * leak, and a leak that high let nobody talk over the rest of that answer. Two
 * signs say the measure is theirs and not the room's: they were already talking
 * when the sound began (this much loud time right before it; a cough is shorter),
 * or it reads far over what earlier answers in this room measured. The room's
 * earlier leak is used then.
 */
const ONSET_TALK_MS = 200;
/**
 * "Far over": more than this many times the room's leak, plus a little for a room that leaks
 * next to nothing. Only a room that quiet (headphones) is judged this way: there a voice stands
 * far out, and the volume turned up changes nothing. Through a speaker the same jump is as
 * likely the volume, and taking it for a voice would cut the answer.
 */
const LEAK_JUMP = 2.5;
const LEAK_JUMP_MIN = 0.1;
const QUIET_ROOM_LEAK = 0.1;
/** With an earlier measure: this much over it is allowed for. With none (the first answer): this leak is assumed. */
const EARLIER_LEAK_MARGIN = 1.1;
const EARLIER_LEAK_MIN = 0.02;
const UNKNOWN_LEAK = 0.15;
/**
 * What a mic whose browser cancels the output is taken to leak before any answer was measured:
 * next to nothing, so a measure far over it is a voice from the first answer on. Where the
 * cancelling does not work after all, the first answer cuts itself once and the next one's
 * measure is taken for the room (see `settleLeak`).
 */
export const CANCELLED_ROOM_LEAK = 0.1;
/** A first measure this high may be a voice (nothing says which): it is used, and not kept as the room's. */
const FIRST_LEAK_MAX = 0.6;
/**
 * Someone who talked over an answer is still talking when the take after it opens. Speech that
 * starts later than this after the cut says nothing about what cut it: an answer that cut itself
 * (the room leaks more than assumed) is followed by silence, then by "why did it stop".
 */
const CUT_TALK_MS = 1000;
/**
 * What the room leaks is read from the body of an answer that was read to its end: the middle
 * (median) of mic over output across the samples where the output is well over the room, once
 * the half second is over. Words at the start of the answer do not reach it, and a few words
 * under it do not move a median. It takes this many such samples (2 s). The half second's
 * measure is the highest of its samples, about 1.6 times this middle; the room's leak is kept
 * at the low side of that (1.2), since it stands in only when someone is talking at the start
 * of an answer, and hearing them matters more than an answer that cuts itself once.
 */
const BODY_MIN_SAMPLES = 40;
const BODY_MAX_SAMPLES = 600;
const BODY_MIN_ECHO = 0.02;
const BODY_OVER_ROOM = 3;
const BODY_TO_MEASURE = 1.2;
/**
 * A voice this loud always counts (a raised voice near the mic), unless the leak
 * itself is louder: a speaker that loud beside the mic interrupted itself.
 */
const MAX_ECHO_THRESHOLD = 0.15;

/** A gap between two samples counts as this long at most (a timer held back by a busy page). */
const MAX_STEP_MS = 200;

/** A sample this fraction of the level for speech counts as sound (see `sound`). */
const SOUND_FACTOR = 0.6;
/** That many such samples in a take (about 300 ms in all, not in a row) and it may hold words. */
const SOUND_MIN_SAMPLES = 6;

/**
 * Still: no louder than this, a third of the lowest level for speech. The same in every room: real ones read 0.001 to
 * 0.003, and in a louder one a soft word cannot be told from the room, so nothing there is still and takes are heard whole.
 */
const STILL_MAX_RMS = 0.004;
/** Two samples further apart than this (they come every 50 ms) may have a short word between them. */
const STILL_MAX_STEP_MS = 110;
export type ActivityEvent = 'speech-start' | 'end-of-speech' | null;

export class VoiceActivity {
  private floor: number | null = null;
  private quietSince: number | null = null;
  private speaking = false;
  /** How much of the output reaches the mic (mic RMS / output RMS), measured per answer. */
  private leak = 0;
  private echoSince: number | null = null;
  /** What the room is taken to leak: the first answer's measure, then the body of each answer read to its end, until `forgetRoom()` (a new conversation, another device). */
  private roomLeak: number | null = null;
  private talkAtOnset = false;
  private leakSettled = false;
  /** Mic over output for each sample of the answer's body (see BODY_MIN_SAMPLES). */
  private body: number[] = [];
  /**
   * A measure far over a quiet room's with no words before the sound: a voice, or the room
   * changed with nobody saying so (headphones unplugged). `jumped` while its answer plays;
   * `cutOnJump` once the mic cut that answer, until the take after it or the next answer's
   * measure says which it was.
   */
  private jumped = false;
  private cutOnJump = false;
  /** When the answer that set `cutOnJump` was cut (the time of its last sample). */
  private cutAt: number | null = null;
  /** The output's recent peak: the room's echo trails the sound that made it. */
  private echoEnv = 0;
  /** The steady level under the answer being read (the room plus what leaks), for this answer only. */
  private echoFloor: number | null = null;
  /** Samples since the last reset that were louder than the room, speech or not. */
  private soundSamples = 0;
  /** Since when no sample was a sound (see `stillMs`); null right after one. */
  private stillSince: number | null = null;
  /** Loud time counted toward a speech start, less what quiet samples took off; null with no loud sample to count from. */
  private loudMs: number | null = null;
  private lastLoudAt: number | null = null;
  /** When the count in `loudMs` began: the time of its first loud sample. */
  private loudFrom = 0;
  private lastAt: number | null = null;
  /** What was heard under the answer since the last reset, for the log line real use tunes these numbers by. */
  private heard = { micPeak: 0, outPeak: 0, level: 0, earlier: false };
  /** The loud stretch being counted, sample by sample, for the log only (hold-numbers.ts): nothing is decided by it. */
  private stretch = new LoudStretch();

  constructor(private opts: VoiceActivityOptions) {}

  /** The loudness above which a sample counts as voice now (`min`: the lowest it may be, the options' own by default). */
  threshold(min = this.opts.minSpeechRms): number {
    return Math.max(min, Math.max(this.floor ?? 0, this.echoFloor ?? 0) * this.opts.floorFactor);
  }

  /**
   * Something near the level of speech was picked up since the last reset, for
   * SOUND_MIN_SAMPLES samples in all: the take may hold words even though no
   * speech start was reported (soft speech, a few short words). A take like that
   * is transcribed before it is dropped. A click or a key press is too short.
   */
  get sound(): boolean {
    return this.soundSamples >= SOUND_MIN_SAMPLES;
  }

  /**
   * How long nothing but the room was heard; null right after any sound. Stricter than the pause
   * that ends a take: a voice trailing off under the level for speech is a sound here.
   */
  get stillMs(): number | null {
    return this.stillSince === null || this.lastAt === null ? null : this.lastAt - this.stillSince;
  }

  get inSpeech(): boolean {
    return this.speaking;
  }

  /** Loud time is being counted toward a speech start right now: someone may be starting to talk. */
  get rising(): boolean {
    return this.loudMs !== null;
  }

  /** The time of the last sample loud enough for speech, before a speech start or in it; null with none since the last reset. */
  get loudAt(): number | null {
    return this.lastLoudAt;
  }

  /** The loud time counted toward a speech start now (ms, less what quiet samples took off); null with none being counted. */
  get loudTime(): number | null {
    return this.loudMs;
  }

  /**
   * When the loud time being counted began (the time of its first loud sample, on the clock of
   * `push`); null with none being counted. A speech start is reported `startMs` of loud time and
   * more after this: what it stops (the answer) went on sounding under the noise since then.
   */
  get loudSince(): number | null {
    return this.loudMs === null ? null : this.loudFrom;
  }

  /**
   * The numbers behind the last answer's barge-in decisions, rounded for a log line:
   * the leak used (`leakFromEarlier`: the measure was someone's voice, so an earlier
   * answer's stood in), what the room is taken to leak, the room's floor, the loudest the mic and the output were under
   * the answer, and the level a voice had to pass at the end.
   */
  levels(): { leak: number; leakFromEarlier: boolean; roomLeak: number | null; room: number; micPeak: number; outPeak: number; level: number } {
    const r = (x: number) => Math.round(x * 1000) / 1000;
    return { leak: r(this.leak), leakFromEarlier: this.heard.earlier, roomLeak: this.roomLeak === null ? null : r(this.roomLeak), room: r(this.floor ?? 0), micPeak: r(this.heard.micPeak), outPeak: r(this.heard.outPeak), level: r(this.heard.level) };
  }

  /**
   * What the loud stretch counted last was made of, for a log row; null with none since the last reset.
   * Read right after a speech start, it is the stretch that began it: its samples, the levels they had to
   * pass, the output under them, and what was made of the leak's measure.
   */
  fired(): FiredNumbers | null {
    return this.stretch.numbers(this.echoSince, Math.max(this.leak, this.opts.leastLeak ?? 0), this.jumped, this.talkAtOnset);
  }

  /**
   * One sample: its RMS and the time it was taken (ms). `echo` is the output's RMS
   * at the same moment while an answer is read: a number when it can be measured,
   * null when it plays but cannot be (the device's voice), undefined while listening.
   * `dipped`: the answer is turned down for a moment, or was within the last half second
   * (answer-duck.ts). The sample is judged like any other and is not counted toward what the
   * room leaks: the output's recent peak kept here trails a dip by about that long, so the mic
   * reads too small against it, and an answer with many dips taught a leak lower than the room's.
   */
  push(rms: number, nowMs: number, echo?: number | null, dipped = false): ActivityEvent {
    const event = this.judge(rms, nowMs, echo, dipped);
    // Speech going on in the take right after an answer that was cut on a jump in the leak: it was their voice.
    if (event === 'speech-start' && echo === undefined && this.cutAt !== null && nowMs - this.cutAt <= CUT_TALK_MS) this.cutOnJump = false;
    return event;
  }

  private judge(rms: number, nowMs: number, echo: number | null | undefined, dipped: boolean): ActivityEvent {
    let threshold = this.threshold();
    if (echo === null) threshold = Math.max(threshold, this.opts.blindMinRms ?? 0);
    else if (echo !== undefined) {
      this.echoEnv = Math.max(echo, this.echoEnv * (this.opts.cue ? CUE_KEEP : ECHO_KEEP));
      if (this.echoEnv > ECHO_MIN_RMS) {
        if (this.echoSince === null) {
          this.echoSince = nowMs;
          this.talkAtOnset = (this.loudMs ?? 0) >= ONSET_TALK_MS;
        }
        if (nowMs - this.echoSince < ECHO_LEARN_MS) {
          this.leak = Math.min(MAX_LEAK, Math.max(this.leak, this.overRoom(rms) / this.echoEnv));
          this.loudMs = null;
          this.lastAt = nowMs;
          return null;
        }
        if (!this.leakSettled) this.settleLeak();
        // The voice and the leak add as power, so the level for speech rises by the leak expected
        // instead of jumping to a multiple of it: a normal voice over a soft speaker still counts.
        const base = this.threshold(this.opts.measuredMinRms);
        const leak = this.echoEnv * Math.max(this.leak, this.opts.leastLeak ?? 0) * ECHO_MARGIN;
        threshold = Math.min(Math.max(base, MAX_ECHO_THRESHOLD, leak), Math.hypot(base, leak));
      }
    }
    if (echo !== undefined) {
      this.heard.micPeak = Math.max(this.heard.micPeak, rms);
      this.heard.outPeak = Math.max(this.heard.outPeak, echo ?? 0);
      this.heard.level = Math.max(this.heard.level, threshold);
    }
    const loud = rms > threshold;
    if (loud) this.lastLoudAt = nowMs;
    // The half second returned above, so this is the answer's body. Only while the output is
    // measured: the device's voice taking over mid answer leaves the last level standing.
    if (typeof echo === 'number' && !dipped && !this.opts.cue && this.body.length < BODY_MAX_SAMPLES && this.echoEnv > Math.max(BODY_MIN_ECHO, (this.floor ?? 0) * BODY_OVER_ROOM)) {
      this.body.push(this.overRoom(rms) / this.echoEnv);
    }
    // The floor drops fast to the quiet between words and climbs slowly under a steady
    // sound, so a fan or a hum stops counting as speech after a few seconds while real
    // speech, with its gaps, keeps the floor down. It starts low, so speech already
    // going when the mic opens still counts. Under an answer being read the same rule
    // runs on that answer's own floor, and the room's is left as it was.
    const start = this.opts.minSpeechRms / this.opts.floorFactor;
    const follow = (floor: number) => (rms < floor ? floor * 0.7 + rms * 0.3 : floor * 0.997 + rms * 0.003);
    if (echo === undefined) this.floor = follow(this.floor ?? Math.min(rms, start));
    else this.echoFloor = follow(this.echoFloor ?? this.floor ?? Math.min(rms, start));
    if (rms > Math.max(this.opts.minSpeechRms, (this.floor ?? 0) * this.opts.floorFactor) * SOUND_FACTOR) this.soundSamples++;
    // Speech is never still, and neither is time nobody listened in (a page that was held up): the recording has it.
    const unheard = this.lastAt !== null && nowMs - this.lastAt > STILL_MAX_STEP_MS;
    if (loud || unheard || rms > STILL_MAX_RMS) this.stillSince = null;
    else this.stillSince ??= nowMs;
    const dt = this.lastAt === null ? 0 : Math.min(MAX_STEP_MS, nowMs - this.lastAt);
    this.lastAt = nowMs;
    if (!this.speaking && (loud || this.loudMs !== null)) this.stretch.sample(this.loudMs === null, nowMs, rms, loud, threshold, this.echoEnv, dipped);
    if (!this.speaking) {
      if (loud) {
        if (this.loudMs === null) {
          this.loudMs = 0;
          this.loudFrom = nowMs;
        } else this.loudMs += dt;
        const lasts = typeof echo === 'number' && this.echoEnv > ECHO_MIN_RMS ? Math.max(this.opts.startMs, this.opts.startOverOutputMs ?? 0) : this.opts.startMs;
        if (this.loudMs >= lasts) {
          this.speaking = true;
          this.quietSince = null;
          return 'speech-start';
        }
      } else if (this.loudMs !== null) {
        // Spent to nothing, the count starts over at the next loud sample.
        this.loudMs -= this.opts.quietCost === undefined ? Infinity : dt * this.opts.quietCost;
        if (this.loudMs <= 0) this.loudMs = null;
      }
      return null;
    }
    if (loud) {
      this.quietSince = null;
      return null;
    }
    this.quietSince ??= nowMs;
    if (nowMs - this.quietSince >= this.opts.endSilenceMs) {
      this.speaking = false;
      this.loudMs = null;
      this.quietSince = null;
      return 'end-of-speech';
    }
    return null;
  }

  /** What of a sample is over the room's own noise, which is no leak: at the first, soft sample of an answer it would read as a large one. */
  private overRoom(rms: number): number {
    return Math.sqrt(Math.max(0, rms * rms - ((this.floor ?? 0) * ROOM_NOISE_MARGIN) ** 2));
  }

  /** The half second is over: keep the leak measured, or the room's earlier one when the measure is someone's voice. */
  private settleLeak(): void {
    this.leakSettled = true;
    this.stretch.measured(this.leak);
    // The waiting cue: its own measure stands while it plays; the room and a cut waiting to be judged are left alone.
    if (this.opts.cue) return;
    const measured = this.leak;
    const room = this.roomLeak;
    const jumped = room !== null && room <= QUIET_ROOM_LEAK && measured > room * LEAK_JUMP + LEAK_JUMP_MIN;
    // The answer before jumped as well, was cut for it, and nobody spoke in the take between:
    // nobody is talking, the room changed. This measure is the room's now.
    const again = jumped && this.cutOnJump && !this.talkAtOnset;
    this.cutOnJump = false;
    this.jumped = jumped && !again && !this.talkAtOnset;
    if (again) {
      this.roomLeak = measured;
      return;
    }
    if (this.talkAtOnset || jumped) {
      this.leak = Math.min(measured, room === null ? UNKNOWN_LEAK : room * EARLIER_LEAK_MARGIN + EARLIER_LEAK_MIN);
      this.heard.earlier = true;
      return;
    }
    // A voice only ever adds to this measure, so it only ever brings the room's leak down
    // (half way); what raises it is the body of an answer read to its end (`answerOver`).
    if (room === null) this.roomLeak = measured < FIRST_LEAK_MAX ? measured : null;
    else if (measured < room) this.roomLeak = (room + measured) / 2;
  }

  /**
   * The answer stopped sounding, and how: `read` to its end, `cut` by a speech start under it,
   * or `stopped` any other way (a tap, the turn stopped, a failure). Read to its end, its body
   * says what the room leaks. Cut after a jump in the leak, the take that follows and the next
   * answer's measure say whether a voice did it (see `settleLeak`). Stopped, it teaches nothing.
   */
  answerOver(how: 'read' | 'cut' | 'stopped'): void {
    if (how === 'read' && this.body.length >= BODY_MIN_SAMPLES) {
      const sorted = [...this.body].sort((a, b) => a - b);
      this.roomLeak = Math.min(MAX_LEAK, sorted[Math.floor(sorted.length / 2)]! * BODY_TO_MEASURE);
    }
    // Only the take after it, or the next answer's measure, takes this back.
    if (how === 'cut') {
      this.cutOnJump = this.jumped;
      this.cutAt = this.lastAt;
    }
    this.body = [];
    this.jumped = false;
  }

  /**
   * Another room: a new conversation, or the sound now comes out of or goes into another device.
   * `assumed`: what it is taken to leak until an answer says (CANCELLED_ROOM_LEAK for a mic the
   * browser cancels the output from); null when nothing is known.
   */
  forgetRoom(assumed: number | null = null): void {
    this.roomLeak = assumed;
    this.jumped = false;
    this.cutOnJump = false;
    this.cutAt = null;
  }

  /**
   * A new take or a new answer: forget the speech state and the leak, keep the room's floor.
   * What `levels()` reports is kept while the options stay the same (more of one answer
   * after a gap) and starts over when they change (an answer after listening).
   */
  reset(opts?: VoiceActivityOptions): void {
    if (opts && opts !== this.opts) {
      this.heard = { micPeak: 0, outPeak: 0, level: 0, earlier: false };
      this.body = [];
      this.jumped = false;
    }
    this.heard.earlier = false;
    if (opts) this.opts = opts;
    this.quietSince = null;
    this.speaking = false;
    this.loudMs = null;
    this.lastAt = null;
    this.leak = 0;
    this.talkAtOnset = false;
    this.leakSettled = false;
    this.echoSince = null;
    this.echoEnv = 0;
    this.echoFloor = null;
    this.soundSamples = 0;
    this.lastLoudAt = null;
    this.stillSince = null;
    this.stretch.forget();
  }
}

/** RMS of float samples (-1..1). */
export function floatRms(samples: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i]! * samples[i]!;
  return samples.length ? Math.sqrt(sum / samples.length) : 0;
}
