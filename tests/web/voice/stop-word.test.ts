/**
 * A short word said alone over an answer ("stop") is found in what is left of the unprocessed
 * mic once the answer is subtracted, and only a stop phrase stops the answer.
 *
 * The room here is made of numbers (a seeded noise shaped like speech, played through a delay
 * and a short room response into the mic), so the pure parts run as they do in the page:
 * ClipCutter (stop-word.ts: what the worker runs, the subtraction of echo-subtract.ts and the
 * finder of short sounds) and StopWordReader.
 *
 * The class this guards: a sound under an answer that is not a stop phrase never stops it
 * (nobody, a click, a long sentence, words that are not a stop phrase, a reading that comes back
 * after the answer ended), and a lone short word always reaches the speech engine whole.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { EXPERIMENTAL_FEATURES, experimentalEnabled } from '../../../src/core/experimental.js';
import { SUBTRACT_RATE } from '../../../web/src/voice/echo-subtract.js';
import { answerNearText, answerSaid, ClipCutter, clipToWav, Downsampler, isStopPhrase, StopWordReader } from '../../../web/src/voice/stop-word.js';

const RATE = SUBTRACT_RATE;

// The cases that run seconds of sound through the filter are synchronous: the worker's event loop gets a turn between them.
afterEach(() => new Promise<void>((resolve) => { setTimeout(resolve, 0); }));

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
const rms = (x: Float32Array, from = 0, to = x.length) => {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i]! * x[i]!;
  return Math.sqrt(s / Math.max(1, to - from));
};

/** Noise shaped like speech: low-passed, in syllables of about a fifth of a second with gaps. */
function speechLike(r: () => number, seconds: number, level: number): Float32Array {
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

/** What the mic hears of `played`: after `delayMs`, through a short room, with the mic's own hiss. */
function throughRoom(r: () => number, played: Float32Array, delayMs: number): Float32Array {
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

/** One stretch through the whole path, in the chunks the worker gets; what was left, and the clips with the time (ms) each came. */
function listen(played: Float32Array, mic: Float32Array, cutter = new ClipCutter(RATE)) {
  const CHUNK = 683; // 2048 frames at 48 kHz, brought down
  const left = new Float32Array(mic.length);
  const clips: { atMs: number; clip: Float32Array }[] = [];
  let readyAtMs: number | null = null;
  let lostReady = false;
  for (let i = 0; i + CHUNK <= mic.length; i += CHUNK) {
    const clip = cutter.push(mic.subarray(i, i + CHUNK), played.subarray(i, i + CHUNK));
    left.set(cutter.lastLeft, i);
    if (cutter.ready) readyAtMs ??= Math.round((i + CHUNK) / RATE * 1000);
    else if (readyAtMs !== null) lostReady = true;
    if (clip) clips.push({ atMs: Math.round((i + CHUNK) / RATE * 1000), clip });
  }
  return { left, clips, cutter, readyAtMs, lostReady };
}

/** How closely the clip's best stretch follows `word` (a correlation, 0..1). */
function follows(clip: Float32Array, word: Float32Array): number {
  let best = 0;
  for (let at = 0; at + word.length <= clip.length; at++) {
    let dot = 0;
    for (let i = 0; i < word.length; i += 2) dot += clip[at + i]! * word[i]!;
    best = Math.max(best, dot / (word.length / 2) / (rms(word) * rms(clip, at, at + word.length)));
  }
  return best;
}

/** A sound of `ms` (speech-like, `level` rms) added to the mic at `atS` seconds. */
function addSound(r: () => number, mic: Float32Array, atS: number, ms: number, level: number): Float32Array {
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

describe('the answer is taken out of the unprocessed mic', () => {
  it('finds the delay of the sound devices and leaves a tenth or less of the answer', () => {
    const r = rng(7);
    const played = speechLike(r, 10, 0.1);
    const mic = throughRoom(r, played, 45);
    const { left, cutter, readyAtMs } = listen(played, mic);
    expect(cutter.ready).toBe(true);
    // Found within the first second, and listened in once the answer sounded for a second and a half more
    // (this one is silent half the time).
    expect(readyAtMs).toBeLessThan(4500);
    expect(Math.abs((cutter.lagMs ?? 0) - 45)).toBeLessThanOrEqual(3);
    expect(rms(left, 5 * RATE)).toBeLessThan(0.1 * rms(mic, 5 * RATE));
  });

  it('takes nothing out before it knows the delay', () => {
    const r = rng(8);
    const played = speechLike(r, 1, 0.1);
    const mic = throughRoom(r, played, 30);
    const { left, cutter } = listen(played, mic);
    expect(cutter.ready).toBe(false);
    // The first look for the delay comes at three quarters of a second.
    expect(Array.from(left.subarray(0, 683 * 17))).toEqual(Array.from(mic.subarray(0, 683 * 17)));
  });

  it.each([200, 450])('finds a delay of %i ms: a wireless speaker', (delayMs) => {
    const r = rng(9);
    const played = speechLike(r, 10, 0.1);
    const mic = throughRoom(r, played, delayMs);
    const { left, cutter } = listen(played, mic);
    expect(Math.abs((cutter.lagMs ?? 0) - delayMs)).toBeLessThanOrEqual(3);
    expect(rms(left, 6 * RATE)).toBeLessThan(0.1 * rms(mic, 6 * RATE));
  });

  it('headphones (the mic hears none of the answer): what is left is the mic itself, and a word in it is a clip', () => {
    const r = rng(10);
    const played = speechLike(r, 10, 0.1);
    const mic = new Float32Array(played.length);
    for (let i = 0; i < mic.length; i++) mic[i] = gauss(r) * 0.0005;
    const word = addSound(r, mic, 7, 250, 0.03);
    const { left, clips, cutter, readyAtMs } = listen(played, mic);
    // No delay is read from what the mic follows by chance: a filter put there would add the answer to the mic.
    expect(cutter.lagMs).toBeNull();
    expect(readyAtMs).toBeLessThan(3000);
    expect(Array.from(left)).toEqual(Array.from(mic.subarray(0, left.length)).map((x, i) => (i < Math.floor(mic.length / 683) * 683 ? x : 0)));
    expect(clips).toHaveLength(1);
    expect(follows(clips[0]!.clip, word)).toBeGreaterThan(0.95);
  });

  it('a delay that moves a few milliseconds (two sound devices drifting apart) keeps the filter: it never stops listening', () => {
    const r = rng(17);
    const played = speechLike(r, 14, 0.1);
    const mic = throughRoom(r, played, 45);
    const later = throughRoom(rng(17_000), played, 50);
    mic.set(later.subarray(6 * RATE), 6 * RATE);
    const { left, cutter, lostReady } = listen(played, mic);
    expect(lostReady).toBe(false);
    expect(Math.abs((cutter.lagMs ?? 0) - 45)).toBeLessThanOrEqual(3);
    expect(rms(left, 11 * RATE)).toBeLessThan(0.15 * rms(mic, 11 * RATE));
  });

  it('a delay that jumps (another speaker) is learned again, once it was found there twice', () => {
    const r = rng(18);
    const played = speechLike(r, 16, 0.1);
    const mic = throughRoom(r, played, 45);
    const later = throughRoom(rng(18_000), played, 300);
    mic.set(later.subarray(6 * RATE), 6 * RATE);
    const { left, cutter, lostReady } = listen(played, mic);
    expect(lostReady).toBe(true);
    expect(cutter.ready).toBe(true);
    expect(Math.abs((cutter.lagMs ?? 0) - 300)).toBeLessThanOrEqual(3);
    expect(rms(left, 14 * RATE)).toBeLessThan(0.15 * rms(mic, 14 * RATE));
  });
});

describe('a short sound under an answer', () => {
  const room = (seed: number) => {
    const r = rng(seed);
    const played = speechLike(r, 12, 0.1);
    const delayMs = 20 + seed * 7;
    return { r, played, delayS: delayMs / 1000, mic: throughRoom(r, played, delayMs) };
  };

  it.each([11, 12, 13])('nobody talks: no clip (room %i)', (seed) => {
    const { played, mic } = room(seed);
    expect(listen(played, mic).clips).toHaveLength(0);
  });

  // The answer's syllables are 200 ms of sound and 200 ms of gap; at the mic one begins at 6.8 s plus the delay.
  it.each([11, 13])('a word of a quarter second in a gap of the answer, a third as loud as the answer: one clip that holds it whole (room %i)', (seed) => {
    const { r, played, mic, delayS } = room(seed);
    const at = 7 + delayS;
    const word = addSound(r, mic, at, 250, 0.03);
    const { clips } = listen(played, mic);
    expect(clips).toHaveLength(1);
    const { atMs, clip } = clips[0]!;
    // It comes within half a second of the word's end, with the word's soft start inside it.
    expect(atMs).toBeGreaterThan((at + 0.25) * 1000);
    expect(atMs).toBeLessThan((at + 0.25) * 1000 + 500);
    expect(clip.length / RATE).toBeGreaterThan(0.25 + 0.3);
    expect(clip.length / RATE).toBeLessThan(0.25 + 0.3 + 0.2 + 0.1);
    expect(follows(clip, word)).toBeGreaterThan(0.9);
  });

  it.each([11, 13])('the same word right over a syllable of the answer: one clip that holds it (room %i)', (seed) => {
    const { r, played, mic, delayS } = room(seed);
    const word = addSound(r, mic, 6.8 + delayS, 250, 0.03);
    const { clips } = listen(played, mic);
    expect(clips).toHaveLength(1);
    expect(follows(clips[0]!.clip, word)).toBeGreaterThan(0.85);
  });

  it.each([11, 13])('a word as loud as the answer over a syllable of it: a clip holds it, and at most one more follows (room %i)', (seed) => {
    const { r, played, mic, delayS } = room(seed);
    const word = addSound(r, mic, 6.8 + delayS, 250, 0.1);
    const { clips } = listen(played, mic);
    // A loud word moves the filter, so the syllable after it may be cut out as a sound of its own: one more reading, no more.
    expect(clips.length).toBeGreaterThanOrEqual(1);
    expect(clips.length).toBeLessThanOrEqual(2);
    expect(Math.max(...clips.map((c) => follows(c.clip, word)))).toBeGreaterThan(0.85);
  });

  it('a click of 20 ms is no clip, at half the answer\'s level, in a gap or over a syllable', () => {
    for (const at of [6.9, 7]) {
      const { r, played, mic } = room(14);
      addSound(r, mic, at, 20, 0.05);
      expect(listen(played, mic).clips).toHaveLength(0);
    }
  });

  it('a click twice as loud as the answer moves the filter and is cut out with what follows: clips to read, which stop nothing', () => {
    const { r, played, mic } = room(14);
    addSound(r, mic, 7, 60, 0.2);
    const { clips } = listen(played, mic);
    // What it costs is bounded: the engine reads them (stop-word reader, below) and only a stop phrase stops the answer.
    expect(clips.length).toBeLessThanOrEqual(2);
    for (const { clip } of clips) expect(clip.length / RATE).toBeLessThan(1.4 + 0.3 + 0.2);
  });

  it('two seconds of unbroken talk are no clip: that is the talk-over rule\'s to hear', () => {
    const { r, played, mic } = room(15);
    addSound(r, mic, 6, 2000, 0.05);
    expect(listen(played, mic).clips).toHaveLength(0);
  });

  it('a sentence talked over the answer teaches the filter nothing: right after it the answer is still taken out', () => {
    const { r, played, mic } = room(16);
    addSound(r, mic, 4, 2000, 0.1);
    const { left } = listen(played, mic);
    expect(rms(left, 6.1 * RATE, 6.6 * RATE)).toBeLessThan(0.2 * rms(mic, 6.1 * RATE, 6.6 * RATE));
  });

  it('at 48 kHz, as the page runs it: the same word is one clip at 16 kHz', () => {
    const { r, played, mic, delayS } = room(11);
    const word = addSound(r, mic, 7 + delayS, 250, 0.03);
    const up = (x: Float32Array) => { const y = new Float32Array(x.length * 3); for (let i = 0; i < y.length; i++) y[i] = x[Math.floor(i / 3)]!; return y; };
    const [played48, mic48] = [up(played), up(mic)];
    const cutter = new ClipCutter(48_000);
    const clips: Float32Array[] = [];
    for (let i = 0; i + 2048 <= mic48.length; i += 2048) {
      const clip = cutter.push(mic48.subarray(i, i + 2048), played48.subarray(i, i + 2048));
      if (clip) clips.push(clip);
    }
    expect(clips).toHaveLength(1);
    expect(follows(clips[0]!, word)).toBeGreaterThan(0.9);
  });
});

describe('the stream brought down to 16 kHz', () => {
  it('48 kHz: each sample is the mean of three', () => {
    const d = new Downsampler(48000);
    const out = new Float32Array(6);
    expect(d.push(Float32Array.from([3, 6, 9, 1, 1, 1, 5]), out)).toBe(2);
    expect(Array.from(out.subarray(0, 2))).toEqual([6, 1]);
    // The seventh sample waits for its span.
    expect(d.push(Float32Array.from([5, 5]), out)).toBe(1);
    expect(out[0]).toBe(5);
  });

  it('44.1 kHz: two streams fed the same chunks give the same count every time, the right count overall, and the sound itself', () => {
    const a = new Downsampler(44100);
    const b = new Downsampler(44100);
    const out = new Float32Array(2048);
    const other = new Float32Array(2048);
    let total = 0;
    let worst = 0;
    for (let i = 0; i < 100; i++) {
      // A 100 Hz tone: slow enough that the mean over a span is the tone at the span's middle.
      const chunk = Float32Array.from({ length: 2048 }, (_, k) => Math.sin(2 * Math.PI * 100 * (i * 2048 + k) / 44100));
      const n = a.push(chunk, out);
      expect(b.push(chunk, other)).toBe(n);
      for (let k = 0; k < n; k++) worst = Math.max(worst, Math.abs(out[k]! - Math.sin(2 * Math.PI * 100 * ((total + k + 0.5) / 16000 - 0.5 / 44100))));
      total += n;
    }
    expect(Math.abs(total - Math.round(204800 * 16000 / 44100))).toBeLessThanOrEqual(1);
    expect(worst).toBeLessThan(0.01);
  });
});

describe('which words stop the answer', () => {
  it.each(['Stop.', 'stop', ' STOP! ', 'Stop it.', 'Wait.', 'Hold on.', 'Pause.', 'OK, stop.', 'Stopp.', '\u30b9\u30c8\u30c3\u30d7', '\u505c', '\u505c\u4e00\u4e0b\u3002', '\u7b49\u4e00\u4e0b', '\u522b\u8bf4\u4e86\uff01', '\u5225\u8aaa\u4e86', '\u6682\u505c', '\u66ab\u505c', '\u597d\u4e86\u597d\u4e86'])('%s does', (text) => {
    expect(isStopPhrase(text)).toBe(true);
  });

  // What a speech engine wrote for noises and for pieces of the answer on the recorded takes, and near misses.
  it.each(['', 'a.', 'Stunt.', 'Top.', 'Up.', 'Thank you.', 'The session.', 'Itself.', 'Agree.', "It's not.", 'Cancel this.', 'Stop the server first.', 'I will wait for you.', "Don't stop.", '\u55ef\u3002', '\u662f\u7684\u3002', '\u4e86\u89e3\u3002', '\u4e0d\u8981\u505c', '\u505c\u8f66\u573a'])('%s does not', (text) => {
    expect(isStopPhrase(text)).toBe(false);
  });
});

// 2026-12-22 review: the first rule looked for the heard word as letters anywhere in the text near the voice,
// spaces taken out, so "the first option" held a "stop" and the person's own word was taken for the speaker's.
describe('whether the answer itself says the heard words', () => {
  it.each([
    ['You can stop here.', 'Stop.'],
    ['Please stop it now', 'Stop it.'],
    ['OK, stop. Next', 'OK stop'],
    ['then it will wait.', 'Wait.'],
    ['Hold on, I will check', 'hold on'],
    ['\u8bf7\u7b49\u4e00\u4e0b\uff0c\u6211\u770b\u770b', '\u7b49\u4e00\u4e0b'],
    ['\u597d\u4e86\uff0c\u8fd9\u6837\u5c31\u53ef\u4ee5', '\u597d\u4e86\u3002'],
    // A file or a flag read aloud is said as its parts.
    ['Run stop.sh now', 'Stop.'],
    ['the flag voice_stop_word is', 'stop'],
    ["That's enough for now", "That's enough."],
    // Chinese has no sure word ends: a neighbouring character joined to the phrase by the word breaking still counts,
    ['\u8bf7\u7a0d\u7b49\u4e00\u4e0b', '\u7b49\u4e00\u4e0b'],
    ['\u505c\u5728\u8fd9\u91cc', '\u505c'],
    // and so does a phrase that is the end of a longer word ("it ran" ends in "that will do"): within a few seconds
    // of text the person's own word is then taken for the speaker's, and a repeat a moment later is heard.
    ['\u7a0b\u5e8f\u8fd0\u884c\u4e86\u4e09\u6b21', '\u884c\u4e86'],
  ])('%s says %s', (near, words) => {
    expect(answerSaid(near, words)).toBe(true);
  });

  it.each([
    ['the first option', 'Stop.'],
    ['the last operation', 'Stop.'],
    ['the best option is', 'stop'],
    ['it stopped there', 'Stop.'],
    ['we await the result', 'Wait.'],
    ['still waiting for it', 'Wait.'],
    ['stop the server', 'Stop it.'],
    ['it stops. It then', 'Stop it.'],
    ['', 'Stop.'],
    ['You can stop here.', ''],
  ])('%s does not say %s', (near, words) => {
    expect(answerSaid(near, words)).toBe(false);
  });
});

describe('the answer\'s text around where the voice is', () => {
  it('is about three seconds behind the voice and one ahead, never cut inside a word', () => {
    const said = 'First run the build. Then check the log for errors, and only when it is clean go on to the deploy step';
    const near = answerNearText(said, 'stopped the server before it finished, so start it again.');
    // Three seconds of English are about forty letters; the word the cut fell in is kept whole, on both ends.
    expect(near).toBe('only when it is clean go on to the deploy step stopped the server');
    expect(answerSaid(near, 'Stop.')).toBe(false);
    expect(answerSaid(answerNearText('you can stop', ' it there'), 'Stop it.')).toBe(true);
  });

  it('measures in time, not characters: Chinese said fifteen seconds ago is not near', () => {
    // "the log, wait wait" and then sixty more characters of answer: the person's "wait wait" now is their own.
    const said = '\u65e5\u5fd7\u7b49\u7b49' + '\u6211\u4eec\u7ee7\u7eed\u68c0\u67e5\u4e0b\u4e00\u4e2a\u6587\u4ef6'.repeat(5);
    const near = answerNearText(said, '');
    expect([...near.trim()].length).toBe(12);
    expect(answerSaid(near, '\u7b49\u7b49')).toBe(false);
    expect(answerSaid(answerNearText('\u65e5\u5fd7\u7b49\u7b49\u6211\u4eec\u7ee7\u7eed', ''), '\u7b49\u7b49')).toBe(true);
  });

  it('with nothing said and nothing coming it is empty', () => {
    expect(answerNearText('', '').trim()).toBe('');
  });
});

describe('what becomes of a clip', () => {
  const clip = new Float32Array(RATE / 2);
  /** An engine whose answer to each clip is given by hand, in the order the clips were read. */
  const setup = () => {
    const state = { armed: true, now: 0, stops: 0, offs: 0, answer: 1, near: '' };
    const reads: { clip: Float32Array; say: (text: string) => void; refuse: (err: unknown) => void }[] = [];
    const reader = new StopWordReader({
      armed: () => state.armed,
      read: (c) => new Promise<string>((say, refuse) => { reads.push({ clip: c, say, refuse }); }),
      answer: () => state.answer,
      answerNear: () => state.near,
      onStop: () => { state.stops++; },
      onOff: () => { state.offs++; },
      now: () => state.now,
    });
    return { state, reader, reads };
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('a stop phrase under an answer stops it, once', async () => {
    const { state, reader, reads } = setup();
    reader.onClip(clip);
    reads[0]!.say('Stop.');
    await settle();
    expect(state.stops).toBe(1);
    expect(reader.counts).toEqual({ clips: 1, read: 1, stops: 1, failed: 0, own: 0 });
  });

  it('other words stop nothing', async () => {
    const { state, reader, reads } = setup();
    reader.onClip(clip);
    reads[0]!.say('The session.');
    await settle();
    expect(state.stops).toBe(0);
  });

  it('no answer is under way: the clip is not read at all', async () => {
    const { state, reader, reads } = setup();
    state.armed = false;
    reader.onClip(clip);
    await settle();
    expect(reads).toHaveLength(0);
    expect(state.stops).toBe(0);
  });

  it('the answer ended while the engine read the clip: nothing is stopped', async () => {
    const { state, reader, reads } = setup();
    reader.onClip(clip);
    state.armed = false;
    reads[0]!.say('Stop.');
    await settle();
    expect(state.stops).toBe(0);
  });

  it('another answer is read by the time the words come back: it is not the one the word was said over', async () => {
    const { state, reader, reads } = setup();
    reader.onClip(clip);
    state.answer = 2;
    reads[0]!.say('Stop.');
    await settle();
    expect(state.stops).toBe(0);
  });

  it('the answer itself was saying the word when the clip came (the speaker was heard, not the person): nothing is stopped', async () => {
    const { state, reader, reads } = setup();
    state.near = 'and then it will wait. After that';
    reader.onClip(clip);
    // By the time the words come back the voice has moved on: what counts is what it said when the clip came.
    state.near = 'the next step is to build';
    reads[0]!.say('Wait.');
    await settle();
    expect(state.stops).toBe(0);
    expect(reader.counts).toMatchObject({ stops: 0, own: 1 });
    // The same word over text that does not say it is the person's.
    reader.onClip(clip);
    reads[1]!.say('Wait.');
    await settle();
    expect(state.stops).toBe(1);
  });

  it('a clip that waited keeps the text of the moment it came, not of the moment it is read', async () => {
    const { state, reader, reads } = setup();
    reader.onClip(clip);
    state.near = 'you can stop it there';
    reader.onClip(clip);
    state.near = 'something else entirely';
    reads[0]!.say('');
    await settle();
    reads[1]!.say('Stop.');
    await settle();
    expect(state.stops).toBe(0);
    expect(reader.counts.own).toBe(1);
  });

  it('one clip at a time: the newest that came meanwhile waits and is read next, an older one is dropped', async () => {
    const { state, reader, reads } = setup();
    const [first, cough, stop] = [new Float32Array(1), new Float32Array(2), new Float32Array(3)];
    reader.onClip(first);
    state.now = 300;
    reader.onClip(cough);
    state.now = 600;
    reader.onClip(stop);
    expect(reads.map((x) => x.clip.length)).toEqual([1]);
    state.now = 900;
    reads[0]!.say('');
    await settle();
    // A "stop" said right after a cough is the one read, and it stops the answer.
    expect(reads.map((x) => x.clip.length)).toEqual([1, 3]);
    reads[1]!.say('Stop.');
    await settle();
    expect(state.stops).toBe(1);
    expect(reader.counts).toMatchObject({ clips: 3, read: 2 });
  });

  it('a clip that waited more than a second and a half for the engine is not read any more', async () => {
    const { state, reader, reads } = setup();
    reader.onClip(clip);
    state.now = 100;
    reader.onClip(clip);
    state.now = 100 + 1501;
    reads[0]!.say('');
    await settle();
    expect(reads).toHaveLength(1);
    // The engine is free again: the next clip is read at once.
    reader.onClip(clip);
    expect(reads).toHaveLength(2);
  });

  it('a stop that was heard drops the clip that waited: the answer it was said over is gone', async () => {
    const { state, reader, reads } = setup();
    reader.onClip(clip);
    reader.onClip(clip);
    reads[0]!.say('Stop.');
    await settle();
    expect(state.stops).toBe(1);
    expect(reads).toHaveLength(1);
  });

  it('an engine that refuses three times in a row is not asked again, and says so once; one success in between starts the count afresh', async () => {
    const { state, reader, reads } = setup();
    const next = async (how: 'refuse' | 'ok') => {
      state.now += 1000;
      reader.onClip(clip);
      const read = reads.at(-1)!;
      if (how === 'ok') read.say(''); else read.refuse(new Error('no engine of your own'));
      await settle();
    };
    await next('refuse');
    await next('refuse');
    await next('ok');
    await next('refuse');
    await next('refuse');
    expect(reader.off).toBe(false);
    expect(state.offs).toBe(0);
    await next('refuse');
    expect(reader.off).toBe(true);
    expect(state.offs).toBe(1);
    reader.onClip(clip);
    reader.onClip(clip);
    expect(reads).toHaveLength(6);
    expect(state.offs).toBe(1);
    expect(state.stops).toBe(0);
  });

  it('an engine that only ran out of time is asked again: a model still loading answers the next clip', async () => {
    const { state, reader, reads } = setup();
    for (let i = 0; i < 5; i++) {
      state.now += 5000;
      reader.onClip(clip);
      reads.at(-1)!.refuse(Object.assign(new Error('the clip was not read in time'), { late: true }));
      await settle();
    }
    expect(reader.off).toBe(false);
    expect(state.offs).toBe(0);
    expect(reader.counts.failed).toBe(5);
    state.now += 5000;
    reader.onClip(clip);
    reads.at(-1)!.say('Stop.');
    await settle();
    expect(state.stops).toBe(1);
  });

  it('closed: nothing more is read or stopped', async () => {
    const { state, reader, reads } = setup();
    reader.onClip(clip);
    reader.onClip(clip);
    reader.close();
    reads[0]!.say('Stop.');
    await settle();
    reader.onClip(clip);
    expect(state.stops).toBe(0);
    expect(reads).toHaveLength(1);
  });
});

describe('the clip as the transcribe route takes it', () => {
  it('is a 16-bit mono WAV at 16 kHz', async () => {
    const wav = clipToWav(Float32Array.from([0, 0.5, -0.5, 1, -1]));
    const bytes = new DataView(await wav.arrayBuffer());
    const text = (at: number) => String.fromCharCode(...[0, 1, 2, 3].map((i) => bytes.getUint8(at + i)));
    expect(wav.size).toBe(44 + 10);
    expect([text(0), text(8), text(12), text(36)]).toEqual(['RIFF', 'WAVE', 'fmt ', 'data']);
    expect(bytes.getUint32(4, true)).toBe(36 + 10);
    // PCM, one channel, 16 000 samples a second of two bytes each.
    expect([bytes.getUint16(20, true), bytes.getUint16(22, true), bytes.getUint32(24, true), bytes.getUint32(28, true), bytes.getUint16(32, true), bytes.getUint16(34, true)]).toEqual([1, 1, 16000, 32000, 2, 16]);
    expect(bytes.getUint32(40, true)).toBe(10);
    expect([0, 1, 2, 3, 4].map((i) => bytes.getInt16(44 + i * 2, true))).toEqual([0, 16384, -16384, 32767, -32768]);
  });
});

describe('the tap on the audio thread (stop-word.worklet.ts)', () => {
  type Tap = { port: { onmessage: ((event: { data: unknown }) => void) | null }; process(inputs: Float32Array[][]): boolean };
  const load = async (): Promise<new () => Tap> => {
    let made: (new () => Tap) | null = null;
    const scope = globalThis as unknown as Record<string, unknown>;
    scope.AudioWorkletProcessor = class { port = { onmessage: null }; };
    scope.registerProcessor = (name: string, processor: new () => Tap) => { expect(name).toBe('stop-word-tap'); made = processor; };
    try {
      await import('../../../web/src/voice/stop-word.worklet.js');
    } finally {
      delete scope.AudioWorkletProcessor;
      delete scope.registerProcessor;
    }
    return made!;
  };
  const frame = (value: number) => [new Float32Array(128).fill(value)];

  it('hands both inputs on in step, 2048 frames at a time, an input with nothing connected as silence, and ends on stop', async () => {
    const Processor = await load();
    const tap = new Processor();
    const sent: { mic: Float32Array; played: Float32Array }[] = [];
    let closed = 0;
    // Before the worker's end of the line arrives, chunks go nowhere and nothing breaks.
    for (let i = 0; i < 16; i++) expect(tap.process([frame(0.5), frame(0.25)])).toBe(true);
    expect(sent).toHaveLength(0);
    tap.port.onmessage!({ data: { port: { postMessage: (chunk: { mic: Float32Array; played: Float32Array }) => { sent.push(chunk); }, close: () => { closed++; } } } });
    for (let i = 0; i < 15; i++) tap.process([frame(i + 1), frame(-(i + 1))]);
    expect(sent).toHaveLength(0);
    // Nothing plays: the second input has no channel.
    expect(tap.process([frame(16), []])).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.mic).toHaveLength(2048);
    expect([sent[0]!.mic[0], sent[0]!.mic[127], sent[0]!.mic[128], sent[0]!.mic[2047]]).toEqual([1, 1, 2, 16]);
    expect([sent[0]!.played[0], sent[0]!.played[128], sent[0]!.played[1919], sent[0]!.played[1920], sent[0]!.played[2047]]).toEqual([-1, -2, -15, 0, 0]);
    // The next chunk is a new one, not the one handed over.
    for (let i = 0; i < 16; i++) tap.process([[], frame(1)]);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.mic).not.toBe(sent[0]!.mic);
    expect([sent[1]!.mic[5], sent[1]!.played[5]]).toEqual([0, 1]);
    tap.port.onmessage!({ data: { stop: true } });
    expect(closed).toBe(1);
    expect(tap.process([frame(1), frame(1)])).toBe(false);
  });
});

// The hook cannot be run in a unit test (the mic, the audio context, the socket), so its side is held the way
// this repository holds the hook elsewhere: the lines that decide, as they are.
describe('the hook (useVoiceConversation.ts)', () => {
  const hook = readFileSync('web/src/hooks/useVoiceConversation.ts', 'utf8');
  const body = hook.slice(hook.indexOf('const listenForStop = ('), hook.indexOf('const closeMic = ('));

  it('listens only with the experiment on, through a mic the browser cancels, with a voice read through the page', () => {
    expect(body).toContain("if (!ctx || !speaker || speaker.currentEngine === 'device' || !mic.echoCancelled || !experimentalOn('voice_stop_word')) return;");
    // Nothing of the feature before that line: no second stream, no worker, no module of it.
    const before = body.slice(0, body.indexOf("experimentalOn('voice_stop_word')"));
    expect(before).not.toMatch(/openUnprocessed|import\(|StopWordListener/);
    expect(hook.match(/experimentalOn\('voice_stop_word'\)/g)).toHaveLength(1);
  });

  it('loads the listener only there, and nowhere by a static import: with the experiment off none of it is fetched', () => {
    expect(hook.match(/stop-word-listener/g)).toHaveLength(2); // the import below and a comment that names the file
    expect(body).toContain("const { StopWordListener } = await import('../voice/stop-word-listener');");
    expect(hook).not.toMatch(/^import .*stop-word-listener/m);
    expect(hook).not.toMatch(/^import .*(?:stop-word\.worker|stop-word\.worklet|echo-subtract)/m);
  });

  it('is asked for wherever a microphone is handed to the conversation, after it was', () => {
    const calls = [...hook.matchAll(/^(\s*)listenForStop\(mic, gen\);$/gm)];
    expect(calls).toHaveLength(2);
    for (const call of calls) expect(hook.slice(0, call.index).trimEnd().endsWith('micRef.current = mic;')).toBe(true);
  });

  it('the word cuts the answer through the machine alone, and is under an answer only where the machine has one to cut', () => {
    expect(body).toContain("onStop: () => dispatch({ type: 'stop-word' }),");
    expect(body).toContain("if (s.phase === 'speaking') return speakerRef.current?.outputLevel() !== null;");
    expect(body).toContain("return ((s.phase === 'listening' || s.phase === 'transcribing') && !!s.hold) || (s.phase === 'waiting' && !!s.turn && !!s.streamed);");
    // An engine that cannot read the clips: the second stream goes off again; the listener ends with the mic.
    expect(body).toContain('onOff: () => mic.closeUnprocessed(),');
    expect(body).toContain('if (listener) mic.closesWith(listener);');
    // No listener came of it (a browser that cannot run one, a module that did not load): the second stream is not left open.
    expect(body).toContain('else mic.closeUnprocessed();');
    expect(body).toMatch(/\.catch\(\(err\) => \{\s*mic\.closeUnprocessed\(\);/);
  });

  it('one answer is everything read between two messages sent: a word at the end of one piece still stops the next piece of it', () => {
    expect(hook.match(/answerSeqRef\.current\+\+/g)).toHaveLength(1);
    const send = hook.slice(hook.indexOf("case 'send': {"));
    expect(send.indexOf('answerSeqRef.current++;')).toBeGreaterThan(0);
    expect(send.indexOf('answerSeqRef.current++;')).toBeLessThan(send.indexOf('return;'));
  });
});

// 2026-12-22 review: the first version sent its clips to /api/stt/draft, which runs whatever engine is
// configured, a hosted one included: a bill for every cough. The v1 route refuses a hosted engine (tests/web/routes/stt-v1-draft.test.ts).
describe('the clips go to the user\'s own engine only', () => {
  it('the listener reads a clip through ownEngineTranscribe and no other transcribe call, and that one posts to the route that refuses a hosted engine', () => {
    const listener = readFileSync('web/src/voice/stop-word-listener.ts', 'utf8');
    expect(listener).toContain("import { ownEngineTranscribe, SttDraftError } from '@/api/stt';");
    expect(listener.match(/from '@\/api\//g)).toHaveLength(1);
    expect(listener).not.toMatch(/\bfetch\(|draftTranscribe|transcribeAudio/);
    const api = readFileSync('web/src/api/stt.ts', 'utf8');
    const own = api.slice(api.indexOf('export async function ownEngineTranscribe('));
    const body = own.slice(0, own.indexOf('\n}\n'));
    expect(body).toContain("sttFetch('/api/v1/stt/draft', {");
    expect(body.match(/\/api\//g)).toHaveLength(1);
  });
});

describe('the switch', () => {
  it('is off by default, and "Every experiment on" does not turn it on', () => {
    const feature = EXPERIMENTAL_FEATURES.find((f) => f.id === 'voice_stop_word')!;
    expect(feature.default).toBe(false);
    expect(experimentalEnabled({}, 'voice_stop_word')).toBe(false);
    expect(experimentalEnabled({ every_experiment: true }, 'voice_stop_word')).toBe(false);
    expect(experimentalEnabled({ voice_stop_word: true }, 'voice_stop_word')).toBe(true);
  });
});
