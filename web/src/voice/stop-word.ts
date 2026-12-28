/**
 * A short word said alone over an answer ("stop"): found in what is left of the unprocessed mic
 * once the answer is subtracted (echo-subtract.ts), read by the speech engine while the answer
 * goes on, and only a word that asks to stop cuts the answer.
 *
 * Why not the talk-over rule (voice-activity.ts): it takes 300 ms of loud sound, so that a key
 * press, a cough or what the room leaks of the answer does not stop it, and the loud part of a
 * "stop" is about 150 ms. Any rule on loudness short enough for the word also takes those noises
 * (tried on the recorded answers: 4 of 18 answers with nobody talking were stopped). Here a
 * noise costs one transcription and stops nothing: the answer is cut only when the speech
 * engine wrote exactly a stop phrase.
 *
 * Four parts, all pure: `ShortSoundFinder` cuts the clip of a short sound out of what is left,
 * `ClipCutter` is the whole way from the audio thread's chunks to those clips (what the worker
 * runs), `StopWordReader` decides which clips the speech engine reads and what its words do,
 * and `isStopPhrase` says whether those words ask to stop.
 */

import { EchoSubtractor, SUBTRACT_RATE } from './echo-subtract';

/** One block the finder judges: 20 ms. */
const BLOCK = SUBTRACT_RATE / 50;
/** What is left must be this many times what the echo and the room leave on their own. */
const LOUD_OVER_EXPECTED = 3;
/** And at least this loud (rms): the unprocessed mic's own hiss is below it. */
const LOUD_MIN_RMS = 0.004;
/** Loud blocks in a row that begin a sound: one is a click. */
const BEGIN_BLOCKS = 2;
/** Quiet blocks in a row that end it. */
const END_BLOCKS = 10;
/** A sound of fewer blocks than MIN is a click or a key; of more than MAX it is talk, which the talk-over rule hears. */
const MIN_BLOCKS = 3;
const MAX_BLOCKS = 70;
/** Kept before the sound's first loud block and after its last: the soft start and end of a word. */
const LEAD_BLOCKS = 15;
const TAIL_BLOCKS = 10;
/** Loud for this long without a pause: the room changed, not a sound in it; what the echo leaves is learned again. */
const RELEARN_BLOCKS = 150;
/** How much of an echo's level still counts one block later (about 60 dB in half a second, a room's tail). */
const ECHO_TAIL_FALL = 0.8;
/** An echo estimate over this (rms of a block) is the answer sounding; under it, nothing is played. */
const PLAYED_MIN_RMS = 0.002;
/** What the echo is taken to leave before anything was learned: half. */
const START_LEAK = 0.5;
const RING = SUBTRACT_RATE * 3;

const rms = (x: Float32Array, from: number, to: number): number => {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i]! * x[i]!;
  return Math.sqrt(s / Math.max(1, to - from));
};

export class ShortSoundFinder {
  private readonly ring = new Float32Array(RING);
  private written = 0;
  private readonly blockLeft = new Float32Array(BLOCK);
  private readonly blockEcho = new Float32Array(BLOCK);
  private fill = 0;
  /** What is left over the echo taken out, while only the answer sounds (how well the subtraction does). */
  private leak = START_LEAK;
  /** No clip holds a sample from before this one. */
  private since = 0;
  /** What is left while nothing is played: the room and the mic. */
  private room = 0.001;
  private echoTail = 0;
  private loudRun = 0;
  private quietRun = 0;
  /** The sample the sound began at and the one its last loud block ended at; null when no sound is on. */
  private began: number | null = null;
  private lastLoudEnd = 0;
  private blocks = 0;

  /**
   * The subtraction is not ready (it started afresh): a sound that was on is forgotten, what the
   * echo left is learned again, and no clip reaches back before now. What the room's own level is, is kept.
   */
  reset(): void {
    this.began = null;
    this.loudRun = 0;
    this.quietRun = 0;
    this.fill = 0;
    this.echoTail = 0;
    this.leak = START_LEAK;
    this.since = this.written;
  }

  /**
   * What is left (`left`) and the echo that was taken out (`echo`), the same length. Answers the
   * clip of a short sound (16 kHz mono) when one just ended, else null.
   */
  feed(left: Float32Array, echo: Float32Array): Float32Array | null {
    let clip: Float32Array | null = null;
    for (let n = 0; n < left.length; n++) {
      this.ring[this.written % RING] = left[n]!;
      this.written++;
      this.blockLeft[this.fill] = left[n]!;
      this.blockEcho[this.fill] = echo[n]!;
      if (++this.fill === BLOCK) {
        this.fill = 0;
        clip = this.block() ?? clip;
      }
    }
    return clip;
  }

  private block(): Float32Array | null {
    const l = rms(this.blockLeft, 0, BLOCK);
    const e = rms(this.blockEcho, 0, BLOCK);
    // A room goes on sounding after a syllable ends: the echo counts for a while after it, falling.
    this.echoTail = Math.max(e, this.echoTail * ECHO_TAIL_FALL);
    const expected = Math.hypot(this.leak * this.echoTail, this.room);
    const loud = l > LOUD_OVER_EXPECTED * expected && l > LOUD_MIN_RMS;
    if (!loud && this.began === null) {
      // Only the answer or the room: what they leave is learned (slowly up, so a word's soft start does not teach it).
      // What the echo leaves is learned only while the answer itself sounds well over the room: in a gap of
      // the answer what is left is the room, and counted as echo it would hide the next word.
      if (e > Math.max(PLAYED_MIN_RMS, 4 * this.room)) this.leak += (l / this.echoTail > this.leak ? 0.05 : 0.1) * (Math.min(2, l / this.echoTail) - this.leak);
      else if (this.echoTail <= PLAYED_MIN_RMS) this.room += (l > this.room ? 0.02 : 0.1) * (l - this.room);
    }
    if (loud) {
      this.loudRun++;
      this.quietRun = 0;
      if (this.began === null && this.loudRun >= BEGIN_BLOCKS) {
        this.began = this.written - this.loudRun * BLOCK;
        this.blocks = this.loudRun - 1;
      }
      if (this.began !== null) {
        this.blocks++;
        this.lastLoudEnd = this.written;
        if (this.blocks > RELEARN_BLOCKS) {
          this.began = null;
          this.loudRun = 0;
          if (this.echoTail > PLAYED_MIN_RMS) this.leak = Math.min(2, l / this.echoTail);
          else this.room = l;
        }
      }
      return null;
    }
    this.loudRun = 0;
    if (this.began === null) return null;
    if (++this.quietRun < END_BLOCKS) return null;
    const began = this.began;
    const count = Math.round((this.lastLoudEnd - began) / BLOCK);
    this.began = null;
    this.quietRun = 0;
    if (count < MIN_BLOCKS || count > MAX_BLOCKS) return null;
    const from = Math.max(this.written - RING, this.since, began - LEAD_BLOCKS * BLOCK);
    const to = Math.min(this.written, this.lastLoudEnd + TAIL_BLOCKS * BLOCK);
    const clip = new Float32Array(to - from);
    for (let i = from; i < to; i++) clip[i - from] = this.ring[i % RING]!;
    return clip;
  }
}

/**
 * A stream at the audio context's rate brought down to 16 kHz: each output sample is the mean
 * of the input over its span (a span may end inside an input sample). Two of these fed the same
 * number of samples stay in step, sample for sample, which the subtraction depends on.
 */
export class Downsampler {
  private readonly span: number;
  private sum = 0;
  private filled = 0;

  constructor(rate: number) {
    this.span = Math.max(1, rate / SUBTRACT_RATE);
  }

  /** Writes what `input` completes into `out` (at least `input.length` long) and answers how many samples. */
  push(input: Float32Array, out: Float32Array): number {
    const span = this.span;
    let n = 0;
    for (let i = 0; i < input.length; i++) {
      const x = input[i]!;
      const room = span - this.filled;
      if (room > 1) {
        this.sum += x;
        this.filled += 1;
      } else {
        // This sample ends the span: the part of it that fits goes in, the rest begins the next.
        out[n++] = (this.sum + x * room) / span;
        this.sum = x * (1 - room);
        this.filled = 1 - room;
      }
    }
    return n;
  }
}

/**
 * From the audio thread's chunks to clips: the mic and what the page played are brought down to
 * 16 kHz, the answer is taken out of the mic, and the clip of a short sound in what is left is
 * answered when one just ended. The worker (stop-word.worker.ts) is this and nothing else.
 */
export class ClipCutter {
  private readonly subtractor = new EchoSubtractor();
  private readonly finder = new ShortSoundFinder();
  private readonly downMic: Downsampler;
  private readonly downPlayed: Downsampler;
  private mic = new Float32Array(0);
  private played = new Float32Array(0);
  private left = new Float32Array(0);
  private echo = new Float32Array(0);
  private count = 0;
  /** The power of the mic and of what was left, summed while the answer sounded and was being taken out. */
  private micPower = 0;
  private leftPower = 0;

  /** `rate`: the audio context's, 16 kHz or more. */
  constructor(rate: number) {
    this.downMic = new Downsampler(rate);
    this.downPlayed = new Downsampler(rate);
  }

  /** The delay between what is played and the mic hearing it; null while it is not known (or nothing of it reaches the mic). */
  get lagMs(): number | null {
    return this.subtractor.lagMs;
  }

  /** The answer is being taken out (or none of it reaches the mic): clips are cut. */
  get ready(): boolean {
    return this.subtractor.ready;
  }

  /**
   * How much of the mic was left while the answer sounded (a share of its level, 0..1, over all of
   * the listening so far); null before any of it was taken out. With nobody talking it is what the
   * subtraction leaves of the answer; someone talking over it adds to it. A number for the log only.
   */
  get answerLeft(): number | null {
    return this.micPower > 0 ? Math.min(1, Math.sqrt(this.leftPower / this.micPower)) : null;
  }

  /** What was left of the last chunk at 16 kHz (the next `push` writes over it). */
  get lastLeft(): Float32Array {
    return this.left.subarray(0, this.count);
  }

  /** One chunk of the mic and of what was played over the same time, at the context's rate. */
  push(mic: Float32Array, played: Float32Array): Float32Array | null {
    if (this.mic.length < mic.length) {
      this.mic = new Float32Array(mic.length);
      this.played = new Float32Array(mic.length);
      this.left = new Float32Array(mic.length);
      this.echo = new Float32Array(mic.length);
    }
    const n = this.downMic.push(mic, this.mic);
    this.downPlayed.push(played, this.played);
    this.count = n;
    const left = this.left.subarray(0, n);
    const echo = this.echo.subarray(0, n);
    this.subtractor.process(this.played.subarray(0, n), this.mic.subarray(0, n), left, echo);
    // Until the room is learned what is left is the answer itself: nothing to look for in it.
    if (!this.subtractor.ready) { this.finder.reset(); return null; }
    // Counted where the answer reaches the mic (something of it was taken out), not where it is played: the two are a delay apart.
    if (rms(echo, 0, n) > PLAYED_MIN_RMS) {
      for (let i = 0; i < n; i++) {
        this.micPower += this.mic[i]! * this.mic[i]!;
        this.leftPower += left[i]! * left[i]!;
      }
    }
    return this.finder.feed(left, echo);
  }
}

/** How a clip is cut down to its sound: what counts as the sound, and how much is kept around it. */
export interface SoundView {
  /** Blocks at least the loudest block's level over this are the sound. */
  under: number;
  /** Kept before its first such block and after its last. */
  keepMs: number;
}

/**
 * The two ways a clip is handed to the speech engine, the second only when the first read no
 * stop phrase. A clip as the finder cuts it keeps 300 ms before the sound and 200 ms after it
 * (a word's soft start and end), and those hold what the subtraction left of the answer: quiet,
 * but words, and an engine given a short word after a quiet phrase writes the phrase. Measured
 * 2026-12-23 with a local speech engine, on 21 takes of a lone "Stop." over an answer (6
 * recorded on a silent sound card, 12 in two simulated rooms with reverberation, 3 in the real
 * page on that sound card): as cut, 11 read as a stop phrase (0 of the 3 from the real page);
 * the wide view 16 (3 of those 3); the narrow one 13 (3 of 3), one of them a take the wide one
 * missed; one after the other 17. Of 464 clips of the same runs that held no stop phrase, no
 * view read one as such. Both views were chosen among six tried on these same takes, so on
 * other voices they will do somewhat worse than here.
 *
 * The second read costs the engine's time again (120 to 350 ms a read in those runs), so it is
 * left out when a newer clip already waits: that one may be the "stop" itself.
 */
export const SOUND_VIEWS: readonly SoundView[] = [{ under: 6, keepMs: 150 }, { under: 3, keepMs: 60 }];
/** The cut's ends fade over this long, and this much silence goes on each side: an engine reads a short sound better out of silence. */
const VIEW_FADE = BLOCK;
const VIEW_SILENCE = SUBTRACT_RATE * 0.3;

/** The clip cut down to its sound (see SOUND_VIEWS), faded at both ends, with silence around it. */
export function soundOnly(clip: Float32Array, view: SoundView): Float32Array {
  const blocks = Math.floor(clip.length / BLOCK);
  if (blocks === 0) return clip;
  let loudest = 0;
  const levels = new Float32Array(blocks);
  for (let b = 0; b < blocks; b++) {
    levels[b] = rms(clip, b * BLOCK, (b + 1) * BLOCK);
    if (levels[b]! > loudest) loudest = levels[b]!;
  }
  let first = 0;
  let last = blocks - 1;
  while (first < last && levels[first]! < loudest / view.under) first++;
  while (last > first && levels[last]! < loudest / view.under) last--;
  const keep = Math.round(view.keepMs / 1000 * SUBTRACT_RATE);
  const from = Math.max(0, first * BLOCK - keep);
  const to = Math.min(clip.length, (last + 1) * BLOCK + keep);
  const out = new Float32Array(VIEW_SILENCE * 2 + to - from);
  out.set(clip.subarray(from, to), VIEW_SILENCE);
  const fade = Math.min(VIEW_FADE, Math.floor((to - from) / 2));
  for (let i = 0; i < fade; i++) {
    out[VIEW_SILENCE + i] = out[VIEW_SILENCE + i]! * i / fade;
    out[VIEW_SILENCE + to - from - 1 - i] = out[VIEW_SILENCE + to - from - 1 - i]! * i / fade;
  }
  return out;
}

/** A 16-bit mono WAV of the clip, the form the transcribe route takes. */
export function clipToWav(clip: Float32Array, rate = SUBTRACT_RATE): Blob {
  const bytes = new DataView(new ArrayBuffer(44 + clip.length * 2));
  const text = (at: number, s: string) => { for (let i = 0; i < s.length; i++) bytes.setUint8(at + i, s.charCodeAt(i)); };
  text(0, 'RIFF'); bytes.setUint32(4, 36 + clip.length * 2, true); text(8, 'WAVEfmt ');
  bytes.setUint32(16, 16, true); bytes.setUint16(20, 1, true); bytes.setUint16(22, 1, true);
  bytes.setUint32(24, rate, true); bytes.setUint32(28, rate * 2, true); bytes.setUint16(32, 2, true); bytes.setUint16(34, 16, true);
  text(36, 'data'); bytes.setUint32(40, clip.length * 2, true);
  for (let i = 0; i < clip.length; i++) bytes.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(clip[i]! * 32768))), true);
  return new Blob([bytes.buffer], { type: 'audio/wav' });
}

/**
 * The phrases that ask the voice to stop, as a speech engine writes them, without case,
 * spaces or punctuation. Whole phrases only: "stop" inside a sentence is a sentence, and the
 * talk-over rule hears sentences.
 */
const STOP_PHRASES = new Set([
  'stop', 'stopstop', 'stopit', 'stopplease', 'pleasestop', 'okstop', 'okaystop', 'stoptalking',
  'wait', 'waitwait', 'holdon', 'pause', 'shutup', 'bequiet', 'enough', 'thatsenough',
  // The same word as a speech engine set to German or Japanese writes it.
  'stopp', '\u30b9\u30c8\u30c3\u30d7',
  // Chinese, in simplified and in traditional characters.
  '\u505c', '\u505c\u505c', '\u505c\u505c\u505c', '\u505c\u4e00\u4e0b', '\u505c\u4e0b', '\u505c\u4e0b\u6765', '\u505c\u4e0b\u4f86', '\u505c\u6b62', '\u6682\u505c', '\u66ab\u505c',
  '\u7b49\u4e00\u4e0b', '\u7b49\u7b49', '\u7b49\u4e00\u7b49', '\u7b49\u4f1a', '\u7b49\u4f1a\u513f', '\u7b49\u6703', '\u7b49\u6703\u5152',
  '\u522b\u8bf4\u4e86', '\u5225\u8aaa\u4e86', '\u4e0d\u8981\u8bf4\u4e86', '\u4e0d\u8981\u8aaa\u4e86', '\u522b\u8bb2\u4e86', '\u5225\u8b1b\u4e86', '\u4e0d\u7528\u8bf4\u4e86', '\u4e0d\u7528\u8aaa\u4e86',
  '\u591f\u4e86', '\u5920\u4e86', '\u95ed\u5634', '\u9589\u5634', '\u597d\u4e86', '\u597d\u4e86\u597d\u4e86', '\u884c\u4e86', '\u53ef\u4ee5\u4e86',
]);

/** Words without case, spaces or punctuation: how a phrase is compared. */
export function barePhrase(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
}

/** Whether the words a speech engine wrote for a short sound are exactly a phrase that asks to stop. */
export function isStopPhrase(text: string): boolean {
  return STOP_PHRASES.has(barePhrase(text));
}

const CJK = /[\u3040-\u30ff\u3400-\u9fff]/;

/**
 * The words of `text`, each bare. Punctuation and underscores part words first (a file or flag
 * name read aloud, "stop.sh", is said as its parts), then the browser's own word breaking where
 * it has one, else spaces.
 */
function bareWords(text: string): string[] {
  type Segments = Iterable<{ segment: string; isWordLike?: boolean }>;
  const Segmenter = (Intl as unknown as { Segmenter?: new (locale: undefined, options: { granularity: 'word' }) => { segment(text: string): Segments } }).Segmenter;
  const parted = text.normalize('NFKC').replace(/[\p{P}\p{S}]+/gu, ' ');
  if (!Segmenter) return parted.split(/\s+/).map(barePhrase).filter(Boolean);
  const out: string[] = [];
  for (const part of new Segmenter(undefined, { granularity: 'word' }).segment(parted)) {
    const word = part.isWordLike ? barePhrase(part.segment) : '';
    if (word) out.push(word);
  }
  return out;
}

/**
 * Whether the answer itself says the words that were heard: `near` is the answer's text around
 * where the voice is (`answerNearText`). In a language written with spaces the heard words must
 * be whole words of it, in a row: letters run together hide a stop in ordinary text ("the first
 * option", "await"), and the person's own "stop" would be taken for the speaker's. Chinese and
 * Japanese have no spaces and no sure word ends, so there the heard characters are looked for as
 * they are; `near` is a few seconds of speech, so a wrong match costs the person one repeat.
 */
export function answerSaid(near: string, words: string): boolean {
  const heard = barePhrase(words);
  if (!heard) return false;
  if (CJK.test(heard)) return barePhrase(near).includes(heard);
  const said = bareWords(near);
  for (let i = 0; i < said.length; i++) {
    let run = '';
    for (let j = i; j < said.length && run.length < heard.length; j++) {
      run += said[j]!;
      if (run === heard) return true;
    }
  }
  return false;
}

/** About how long a voice takes over one character: a Chinese or Japanese one, and any other. */
const CJK_CHAR_S = 0.25;
const OTHER_CHAR_S = 0.07;
/** How far behind the voice its own words may still be what a clip holds (a clip comes about half a second after its sound, and its reading waits for the engine), and how far ahead a place still estimated may be. */
const NEAR_BEHIND_S = 3;
const NEAR_AHEAD_S = 1;
const inWord = (text: string, at: number): boolean => at > 0 && at < text.length && !/[\s\p{P}\p{S}]/u.test(text[at - 1]!) && !/[\s\p{P}\p{S}]/u.test(text[at]!) && !CJK.test(text[at - 1]!) && !CJK.test(text[at]!);

/**
 * The answer's text around where the voice is: the last three seconds or so of `said` (all that
 * was read so far) and the next second of `coming` (the rest of the piece being read), neither
 * cut inside a word. Measured in time, not characters: three seconds are forty letters of
 * English and twelve characters of Chinese.
 */
export function answerNearText(said: string, coming: string): string {
  let from = said.length;
  for (let s = 0; from > 0 && s < NEAR_BEHIND_S; from--) s += CJK.test(said[from - 1]!) ? CJK_CHAR_S : OTHER_CHAR_S;
  while (inWord(said, from)) from--;
  let to = 0;
  for (let s = 0; to < coming.length && s < NEAR_AHEAD_S; to++) s += CJK.test(coming[to]!) ? CJK_CHAR_S : OTHER_CHAR_S;
  while (inWord(coming, to)) to++;
  return `${said.slice(from)} ${coming.slice(0, to)}`;
}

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
 * While it is off, one clip is still tried now and then, and one that the engine answers puts it back on.
 * The first try comes this long after the third refusal and each pause is twice the one before (10 s, 20 s,
 * 40 s ... 320 s): an engine that restarts or still loads its model answers again within a minute, and one
 * that is not there (a hosted engine, which the route refuses) is not asked every few seconds for it. The
 * first clip under another answer is tried without waiting: the person may have set the engine right between
 * two answers. RETRIES_MOST tries in all, then none: with the three refusals that is nine short requests to
 * an engine that never answers, where an answer leaves a sound every few seconds.
 */
const RETRY_FIRST_MS = 10_000;
const RETRIES_MOST = 6;

export interface StopWordHooks {
  /** An answer is being read through the page's own audio now: only then is a clip read. */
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
  /** The engine refused its third clip in a row: it is off, and saying the word does nothing (told once each time it goes off). */
  onOff?: () => void;
  /** The engine answered a clip that was tried while it was off: it is on again. */
  onBack?: () => void;
  /** Every try made while it was off failed too (RETRIES_MOST): no more is asked of the engine (told once). */
  onGaveUp?: () => void;
  /**
   * A sound under the answer was not read (the engine ran out of time or was not reached, or was so
   * far behind that the sound was let go) and that answer is still being read: if it was the word,
   * nothing came of it, and the person is told.
   */
  onUnread?: () => void;
  now?: () => number;
}

/**
 * What becomes of each clip. One is with the speech engine at a time (cut down to its sound, in
 * up to two ways: SOUND_VIEWS, the second only while no newer clip waits); those that came
 * meanwhile wait for it (WAITING_MOST), the newest read first (a "stop" said right after a cough,
 * or said again because nothing happened, is the one that matters), for as long as the answer
 * they came under is being read. A stop phrase stops the answer if that same answer is still being read when the words
 * come back and was not saying them itself when the clip came. An engine that refuses three times in a row is off;
 * running out of time or not being reached does not count (a model still loading, or a network that dropped for
 * a moment, answers the next one). While it is off one clip is tried after a pause, and under each new answer
 * (RETRY_FIRST_MS): the engine's answer to it puts the reader back on, and after RETRIES_MOST tries with none
 * no more is asked. No timer: a try is a clip that came when one was due.
 */
export class StopWordReader {
  /** `read`: clips handed to the engine; `asked`: the engine's reads of them (up to one per view). */
  /** `wentOff`, `cameBack`: how often the engine's refusals put it off and an answer put it back on; `retries`: clips tried while it was off. */
  readonly counts = { clips: 0, read: 0, asked: 0, stops: 0, failed: 0, own: 0, letGo: 0, wentOff: 0, cameBack: 0, retries: 0 };
  private inFlight = false;
  /** Oldest first. */
  private waiting: { clip: Float32Array; answer: unknown; near: string }[] = [];
  private failedInARow = 0;
  /** While it is off: the tries made since it went off, when the next is due, and the answer the last refusal came under. */
  private offNow: { tries: number; retryAt: number; answer: unknown } | null = null;
  private closed = false;

  constructor(private readonly hooks: StopWordHooks) {}

  /** The engine refused too often: clips are not read (but for a try now and then), and the word stops nothing. */
  get off(): boolean {
    return this.offNow !== null;
  }

  private now(): number {
    return (this.hooks.now ?? (() => performance.now()))();
  }

  onClip(clip: Float32Array): void {
    if (this.closed) return;
    this.counts.clips++;
    if (!this.hooks.armed()) return;
    const answer = this.hooks.answer?.();
    const off = this.offNow;
    if (off) {
      // Off: this clip is a try if none is with the engine, some are left, and the pause is over or another answer began.
      if (this.inFlight || off.tries >= RETRIES_MOST || (this.now() < off.retryAt && answer === off.answer)) return;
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
        // The engine answered: whatever a later read does, it did not refuse this clip.
        this.failedInARow = 0;
        if (this.offNow) {
          this.offNow = null;
          this.counts.cameBack++;
          if (!this.closed) this.hooks.onBack?.();
        }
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
      // Told only when no reading of it came back at all: one that did was read, as other words.
      if (late && view === 0 && !this.closed && this.hooks.armed() && this.hooks.answer?.() === answer) this.hooks.onUnread?.();
      const off = this.offNow;
      if (off) {
        // A try with no answer, refused or not: the next waits twice as long, and the last one was the last.
        off.tries++;
        off.retryAt = this.now() + RETRY_FIRST_MS * 2 ** off.tries;
        off.answer = answer;
        if (off.tries === RETRIES_MOST && !this.closed) this.hooks.onGaveUp?.();
        return;
      }
      if (late || ++this.failedInARow < FAILS_BEFORE_OFF) return;
      this.offNow = { tries: 0, retryAt: this.now() + RETRY_FIRST_MS, answer };
      this.counts.wentOff++;
      if (!this.closed) this.hooks.onOff?.();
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
