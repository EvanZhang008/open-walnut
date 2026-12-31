/**
 * A room made of numbers, for the tests of the stop word's sound path: a seeded noise shaped
 * like speech, played through a delay and a short room response into the mic, and run through
 * ClipCutter (stop-word.ts: what the worker runs) in the chunks the worker gets.
 */
import { SUBTRACT_RATE } from '../../../web/src/voice/echo-subtract.js';
import { ClipCutter } from '../../../web/src/voice/stop-word.js';

export const RATE = SUBTRACT_RATE;

export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
export const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
export const rms = (x: Float32Array, from = 0, to = x.length) => {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i]! * x[i]!;
  return Math.sqrt(s / Math.max(1, to - from));
};

/** Noise shaped like speech: low-passed, in syllables of about a fifth of a second with gaps. */
export function speechLike(r: () => number, seconds: number, level: number): Float32Array {
  const x = new Float32Array(Math.round(seconds * RATE));
  let low = 0;
  for (let i = 0; i < x.length; i++) {
    low += 0.25 * (gauss(r) - low);
    const syllable = Math.max(0, Math.sin(2 * Math.PI * 2.5 * i / RATE)) ** 2;
    x[i] = low * syllable;
  }
  const g = level / rms(x);
  for (let i = 0; i < x.length; i++) x[i]! *= g;
  return x;
}

/**
 * A voice as a made-up one is: each syllable one steady note (the same pulse again and again,
 * 160 to 200 Hz, with a little breath) through a mouth of its own (three resonances). A syllable
 * is like itself at every multiple of its pulse's period, so the voice's echo stands little over
 * the other delays. `oneNote`: every syllable on the same note, the hardest voice to place.
 */
export function steadyNoteVoice(r: () => number, seconds: number, level: number, oneNote = false): Float32Array {
  const x = new Float32Array(Math.round(seconds * RATE));
  const syllable = Math.round(RATE / 4);
  const RADIUS = 0.93;
  let period = 88;
  let sincePulse = 0;
  const a1 = [0, 0, 0];
  const y1 = [0, 0, 0];
  const y2 = [0, 0, 0];
  for (let i = 0; i < x.length; i++) {
    if (i % syllable === 0) {
      if (!oneNote) period = 80 + Math.floor(r() * 20);
      [300 + r() * 500, 900 + r() * 1300, 2400 + r() * 800].forEach((hz, f) => { a1[f] = 2 * RADIUS * Math.cos(2 * Math.PI * hz / RATE); });
    }
    const pulse = ++sincePulse >= period;
    if (pulse) sincePulse = 0;
    const breath = (pulse ? 1 : 0) + gauss(r) * 0.02;
    let sum = 0;
    for (let f = 0; f < 3; f++) {
      const y = breath + a1[f]! * y1[f]! - RADIUS * RADIUS * y2[f]!;
      y2[f] = y1[f]!;
      y1[f] = y;
      sum += y;
    }
    x[i] = sum * Math.sin(Math.PI * (i % syllable) / syllable) ** 2;
  }
  const g = level / rms(x);
  for (let i = 0; i < x.length; i++) x[i]! *= g;
  return x;
}

/** What the mic hears of `played`: after `delayMs`, through a short room, with the mic's own hiss. */
export function throughRoom(r: () => number, played: Float32Array, delayMs: number): Float32Array {
  const delay = Math.round(delayMs / 1000 * RATE);
  const h = new Float32Array(200);
  h[0] = 0.8;
  for (let k = 1; k < h.length; k++) h[k] = gauss(r) * 0.08 * Math.exp(-k / 50);
  const mic = new Float32Array(played.length);
  for (let n = 0; n < played.length; n++) {
    const x = played[n]!;
    if (x === 0) continue;
    for (let k = 0; k < h.length && n + delay + k < mic.length; k++) mic[n + delay + k] += x * h[k]!;
  }
  for (let i = 0; i < mic.length; i++) mic[i] += gauss(r) * 0.0005;
  return mic;
}

/**
 * What the mic hears of `played` in a room that rings on: the direct sound after `delayMs`, then a tail
 * that falls 60 dB in `rt60` seconds, `drr` dB under it (far longer than the subtraction's filter), from
 * a small speaker that bends what it plays a little, with the mic's own hiss. As scripts/voice/hear-check.ts makes its rooms.
 */
export function throughRingingRoom(r: () => number, played: Float32Array, delayMs: number, rt60: number, drr: number): Float32Array {
  const len = Math.round(RATE * rt60 * 0.9);
  const delay = Math.round(delayMs / 1000 * RATE);
  const h = new Float32Array(len);
  let energy = 0;
  for (let i = 1; i < len; i++) {
    h[i] = gauss(r) * Math.exp(-6.9 * i / (RATE * rt60)) * (i < 40 ? i / 40 : 1);
    energy += h[i]! * h[i]!;
  }
  const gain = Math.sqrt(10 ** (-drr / 10) / energy);
  for (let i = 1; i < len; i++) h[i]! *= gain;
  h[0] = 1;
  const mic = new Float32Array(played.length);
  for (let n = 0; n < played.length; n++) {
    if (played[n] === 0) continue;
    const x = Math.tanh(0.8 * played[n]!) / 0.8 + 0.01 * played[n]! * played[n]!;
    for (let k = 0; k < len && n + delay + k < mic.length; k++) mic[n + delay + k] += x * h[k]!;
  }
  for (let i = 0; i < mic.length; i++) mic[i] += gauss(r) * 0.002;
  return mic;
}

/** `mic` heard later and later: `msPerS` ms more each second (a speaker and a microphone on two clocks), read between its samples. */
export function creeping(mic: Float32Array, msPerS: number): Float32Array {
  const HALF = 16;
  const out = new Float32Array(mic.length);
  for (let n = 0; n < mic.length; n++) {
    const t = n - msPerS / 1000 * n;
    const i0 = Math.floor(t);
    let sum = 0;
    for (let k = -HALF + 1; k <= HALF; k++) {
      const i = i0 + k;
      if (i < 0 || i >= mic.length) continue;
      const u = k - (t - i0);
      sum += mic[i]! * (u === 0 ? 1 : Math.sin(Math.PI * u) / (Math.PI * u)) * (0.5 + 0.5 * Math.cos(Math.PI * u / HALF));
    }
    out[n] = sum;
  }
  return out;
}

/**
 * The page tells the listener where an answer begins a little before its sound plays (useVoiceConversation.ts): here a
 * tenth of a second before, with the chunk that holds that moment. `answers`: the samples the answers begin at; `i`: the chunk's first sample.
 */
export function tellAnswers(cutter: ClipCutter, answers: readonly number[], i: number, chunk: number): void {
  for (const at of answers) if (i <= at - RATE / 10 && at - RATE / 10 < i + chunk) cutter.answerBegins((at - i) / RATE);
}

/**
 * One stretch through the whole path, in the chunks the worker gets (`answers`: where the page says an answer begins, see tellAnswers); what was left, the clips with the
 * time (ms) each came and the stretch each was cut from as the learning filter left it, when the delay was first known and clips first cut, every delay that was in use,
 * and what the listener held at each chunk's end (`states`; `at(sample)`: at the end of the chunk that holds that sample).
 */
export function listen(played: Float32Array, mic: Float32Array, cutter = new ClipCutter(RATE), answers: number[] = []) {
  const CHUNK = 683; // 2048 frames at 48 kHz, brought down
  const left = new Float32Array(mic.length);
  // `cut`: the same stretch as the filter that goes on learning left it; `lead`, `tail`: its samples before its sound's first loud block and after its last.
  const clips: { atMs: number; clip: Float32Array; cut: Float32Array; lead: number; tail: number }[] = [];
  const lags = new Set<number>();
  let knownAtMs: number | null = null;
  let readyAtMs: number | null = null;
  let lostReady = false;
  const states: { at: number; lagMs: number | null; ready: boolean }[] = [];
  for (let i = 0; i + CHUNK <= mic.length; i += CHUNK) {
    tellAnswers(cutter, answers, i, CHUNK);
    const clip = cutter.push(mic.subarray(i, i + CHUNK), played.subarray(i, i + CHUNK));
    left.set(cutter.lastLeft, i);
    const atMs = Math.round((i + CHUNK) / RATE * 1000);
    if (cutter.lagMs !== null) { lags.add(cutter.lagMs); knownAtMs ??= atMs; }
    if (cutter.ready) readyAtMs ??= atMs;
    else if (readyAtMs !== null) lostReady = true;
    states.push({ at: i + CHUNK, lagMs: cutter.lagMs, ready: cutter.ready });
    if (clip) {
      const { ago, lead, tail } = cutter.lastClip;
      const to = i + CHUNK - ago;
      clips.push({ atMs, clip, cut: left.slice(to - clip.length, to), lead, tail });
    }
  }
  return { left, clips, cutter, knownAtMs, readyAtMs, lostReady, lags: [...lags], states, at: (sample: number) => states.find((s) => s.at >= sample)! };
}

/** How closely the clip's best stretch follows `word` (a correlation, 0..1). */
export function follows(clip: Float32Array, word: Float32Array): number {
  let best = 0;
  for (let at = 0; at + word.length <= clip.length; at++) {
    let dot = 0;
    for (let i = 0; i < word.length; i += 2) dot += clip[at + i]! * word[i]!;
    best = Math.max(best, dot / (word.length / 2) / (rms(word) * rms(clip, at, at + word.length)));
  }
  return best;
}

/** A sound of `ms` (speech-like, `level` rms) added to the mic at `atS` seconds. */
export function addSound(r: () => number, mic: Float32Array, atS: number, ms: number, level: number): Float32Array {
  const n = Math.round(ms / 1000 * RATE);
  const sound = new Float32Array(n);
  let low = 0;
  for (let i = 0; i < n; i++) {
    low += 0.3 * (gauss(r) - low);
    sound[i] = low * Math.sin(Math.PI * i / n);
  }
  const g = level / rms(sound);
  const at = Math.round(atS * RATE);
  for (let i = 0; i < n; i++) { sound[i]! *= g; mic[at + i] += sound[i]!; }
  return sound;
}

/** The waiting cue as the page plays it where the browser cancels its sound (waiting-cue.ts ONE_NOTE), `seconds` long from `at`, ended as the page ends it (a short fade). */
export function cueNote(played: Float32Array, at: number, seconds: number, level = 0.02): void {
  for (let i = 0; i < seconds * RATE; i++) {
    const t = i / RATE;
    played[at + i] = level * (t < 0.3 ? t / 0.3 : Math.exp(-(t - 0.3) / 0.5)) * Math.sin(2 * Math.PI * 329.63 * t) * Math.min(1, (seconds - t) / 0.03);
  }
}

/**
 * A first answer as the page plays it: the cue 2 s into the stream for `cueS`, nothing for `gapS`, the page's mark (where its
 * audio source starts), `headS` of the speech file's own silence, the answer's sound (`headS` under 0: the mark came that long
 * after the sound began). `mark` and `sound` are samples.
 */
export function answerAfterMark(seed: number, delayMs: number, { cueS = 1.1, gapS = 0.5, headS = 0.3, cueLevel = 0.02 } = {}) {
  const r = rng(seed);
  const mark = Math.round(2 * RATE + (cueS + gapS) * RATE);
  const sound = Math.round(mark + headS * RATE);
  const played = new Float32Array(sound + 4 * RATE);
  played.set(speechLike(r, 4, 0.1), sound);
  cueNote(played, 2 * RATE, cueS, cueLevel);
  return { r, played, mic: throughRoom(r, played, delayMs), mark, sound };
}

/** Where the two answers of `twoMarkedAnswers` sound (samples). */
export const FIRST_SOUND = 2 * RATE;
export const SECOND_SOUND = 8.5 * RATE;
/**
 * Two answers (3.5 s and 4.5 s) whose sound begins at FIRST_SOUND and SECOND_SOUND, the first heard at `delayMs`, the second (and
 * the cue that ended half a second before its mark, which is `headS` before its sound) at `thenMs`: in the same room when the
 * delay is the same, else each in its own (the path was set up anew). `ringing`: the room rings on ([rt60 s, dB under the direct sound]).
 */
export function twoMarkedAnswers(seed: number, delayMs: number, thenMs: number, headS: number, ringing: readonly [number, number] | null = null) {
  const r = rng(seed);
  const one = new Float32Array(SECOND_SOUND + 4.5 * RATE);
  const two = new Float32Array(one.length);
  one.set(speechLike(r, 3.5, 0.1), FIRST_SOUND);
  two.set(speechLike(r, 4.5, 0.1), SECOND_SOUND);
  const mark = Math.round(SECOND_SOUND - headS * RATE);
  cueNote(two, mark - 1.6 * RATE, 1.1);
  const played = one.map((x, i) => x + two[i]!);
  const room = (sound: Float32Array, ms: number) => (ringing ? throughRingingRoom(r, sound, ms, ringing[0], ringing[1]) : throughRoom(r, sound, ms));
  if (thenMs === delayMs) return { r, played, mic: room(played, delayMs), mark };
  const mic = room(one, delayMs);
  const later = room(two, thenMs);
  for (let i = 0; i < mic.length; i++) mic[i] = mic[i]! + later[i]!;
  return { r, played, mic, mark };
}

/** How much of the mic is left between two samples (a share of its level). */
export const leftShare = (left: Float32Array, mic: Float32Array, from: number, to: number) => rms(left, from, to) / rms(mic, from, to);

