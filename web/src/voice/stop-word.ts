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
 * The parts, all pure: `ShortSoundFinder` cuts the clip of a short sound out of what is left,
 * `ClipCutter` is the whole way from the audio thread's chunks to those clips (what the worker
 * runs), `soundOnly` cuts a clip down to its sound for the engine, and `isStopPhrase` says
 * whether the engine's words ask to stop. Which clips the engine reads and what its words do is
 * `StopWordReader` (stop-word-reader.ts).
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
/**
 * What the echo is taken to leave before anything was learned: half, or what the subtraction says is
 * left now when that is less. For its first blocks what the echo leaves is their mean, that start
 * counted as one of them, and only then the slow average: the subtraction says it is ready while what
 * is left is still falling fast, and an average that takes half a second to come down hides a quiet
 * word said in that time. Measured 2026-12-28, a "Stop." from a metre (0.17 of the answer's level at
 * the mic) mixed in 1.0 s after an answer's first sound, clips cut from 0.65 s on: on 12 dumped takes
 * of the real page it got a clip in 4 from half and the slow average, 9 from what the subtraction
 * says, 7 with the mean of the first blocks, 11 with both; in 12 simulated rooms with reverberation
 * in 4, 8, 8 and 8. No clip was cut with nobody talking in any answer's first three seconds, either way.
 */
const START_LEAK = 0.5;
const START_BLOCKS = 10;
/**
 * And never under this, however well the subtraction does: a word said over the answer bends the
 * filter, and what the answer then leaves for a second or two is a few hundredths of it. Where the
 * room was learned so well that 0.006 of the mic was left (made-up rooms the filter spans whole,
 * 2026-12-28), a word a third as loud as the answer was followed by a clip of the answer's next
 * syllable, a word as loud by three, two seconds of talk by one; with this by none, one and none,
 * as before the room was learned so soon. A word mixed into the real page's takes and the simulated
 * rooms got a clip as often with it as without.
 */
const LEAK_LEAST = 0.03;
/**
 * A room goes on sounding after the answer pauses, for longer than the subtraction's filter spans
 * (32 ms against a few hundred): that part of the echo cannot be taken out. Where the echo has
 * fallen under PAUSE_UNDER of the level kept for it (ECHO_TAIL_FALL), what is left is expected to
 * be at least this share of that level. The better the answer is taken out while it sounds, the more
 * the room's tail stands out: with the room learned in the answer's first second, the clips cut with
 * nobody talking in 12 simulated rooms with reverberation (the tail 15 and 20 dB under the direct
 * sound, 4.3 minutes of answer) rose from 23 to 47; with this they are 4, and 13 on the real page's
 * 12 dumped takes, which have no room (20 before, 17 without this). A word mixed into the same takes
 * got a clip as often with it as without (2026-12-28: 1 s, 1.25 s and 3 s in, near and from a metre).
 * (Tried: the same share wherever the echo is under its kept level at all. A word from a metre 3 s
 * into the real page's takes then got a clip in 0 of 5, against 5 of 5.)
 */
const TAIL_LEAK = 0.15;
const PAUSE_UNDER = 0.25;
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
  /** What is left over the echo taken out, while only the answer sounds (how well the subtraction does), and the blocks it was learned from since the start (up to START_BLOCKS). */
  private leak = START_LEAK;
  private learned = 0;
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
  /** Of the clip answered last: the sample after its last one, and the samples in it before its sound's first loud block and after its last. */
  private clipTo = 0;
  private clipLead = 0;
  private clipTail = 0;

  /** Where the clip answered last lies: the samples fed since its last one, and the samples in it before its sound's first loud block and after its last. */
  get lastClip(): { ago: number; lead: number; tail: number } {
    return { ago: this.written - this.clipTo, lead: this.clipLead, tail: this.clipTail };
  }

  /**
   * The subtraction is not ready (it started afresh): a sound that was on is forgotten, what the
   * echo left is learned again, and no clip reaches back before now. What the room's own level is, is kept.
   * `left`: how much of the mic the subtraction says is left now (0..1), where it knows.
   */
  reset(left: number | null = null): void {
    this.began = null;
    this.loudRun = 0;
    this.quietRun = 0;
    this.fill = 0;
    this.echoTail = 0;
    this.leak = left === null ? START_LEAK : Math.min(START_LEAK, left);
    this.learned = 0;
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
    // What the echo leaves is never taken to be next to nothing (LEAK_LEAST), and in a pause of the answer the room's own tail is left (TAIL_LEAK).
    const expected = Math.hypot(Math.max(this.leak, LEAK_LEAST, e < PAUSE_UNDER * this.echoTail ? TAIL_LEAK : 0) * this.echoTail, this.room);
    const loud = l > LOUD_OVER_EXPECTED * expected && l > LOUD_MIN_RMS;
    if (!loud && this.began === null) {
      // Only the answer or the room: what they leave is learned (slowly up, so a word's soft start does not teach it).
      // What the echo leaves is learned only while the answer itself sounds well over the room: in a gap of
      // the answer what is left is the room, and counted as echo it would hide the next word.
      if (e > Math.max(PLAYED_MIN_RMS, 4 * this.room)) {
        if (this.learned < START_BLOCKS) this.learned++;
        // Down: the mean of the first blocks (START_BLOCKS), then the slow average.
        this.leak += (l / this.echoTail > this.leak ? 0.05 : Math.max(0.1, 1 / (this.learned + 1))) * (Math.min(2, l / this.echoTail) - this.leak);
      } else if (this.echoTail <= PLAYED_MIN_RMS) this.room += (l > this.room ? 0.02 : 0.1) * (l - this.room);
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
    this.clipTo = to;
    this.clipLead = began - from;
    this.clipTail = to - this.lastLoudEnd;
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
  private held: Float32Array | null = null;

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

  /** Where the last clip lies (samples at 16 kHz): how long before the last sample pushed it ended, and how much of it is before its sound and after it. A tool or a test places the clip in the take by it. */
  get lastClip(): { ago: number; lead: number; tail: number } {
    return this.finder.lastClip;
  }

  /** The page says an answer's first sound plays `inSeconds` after the last chunk pushed: its delay is looked for anew (EchoSubtractor.answerBegins). */
  answerBegins(inSeconds = 0): void {
    this.subtractor.answerBegins(inSeconds * SUBTRACT_RATE);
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
    const checking = this.subtractor.checking;
    if (!this.subtractor.ready && !checking) { this.finder.reset(this.subtractor.leftNowShare); this.held = null; return null; }
    // Counted where the answer reaches the mic (something of it was taken out), not where it is played: the two are a delay apart.
    if (!checking && rms(echo, 0, n) > PLAYED_MIN_RMS) {
      for (let i = 0; i < n; i++) {
        this.micPower += this.mic[i]! * this.mic[i]!;
        this.leftPower += left[i]! * left[i]!;
      }
    }
    // While a kept filter's delay is checked on a new sound (answerBegins) a clip waits: handed on when the delay is found as it was, dropped with the filter when not.
    const clip = this.finder.feed(left, echo) ?? this.held;
    this.held = checking ? clip : null;
    if (!clip || checking) return null;
    // The clip's sound once more, with the filter as it was before it: the one that goes on learning took part of a word for the answer (echo-before.ts).
    const { ago, lead, tail } = this.finder.lastClip;
    return this.subtractor.clipAgain(clip, ago, lead, tail) ?? clip;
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
