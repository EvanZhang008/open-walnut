/**
 * bun scripts/voice/hear-check.ts --audio <folder> --walnut <url> [--seeds 3] [--level 1] [--creep 0.1] > runs.json
 *
 * The silent self-test of the stop word (web/src/voice/echo-subtract.ts and stop-word.ts): a lone
 * "Stop." said over an answer, in rooms made of numbers. Nothing is played and no microphone is
 * opened. `<folder>` holds made-up speech as mono 16-bit WAV of 16 or 48 kHz: `answer.wav` (20 s
 * or more of an answer read aloud) and `stop.wav` (one voice saying "Stop."); README.md says how
 * to make them. `<url>` is a Walnut with a speech engine of its own: each clip is read through
 * its draft route, which keeps nothing.
 *
 * Per room: the answer is played once with nobody talking, then again with the word in it, as
 * the page's worker hears it (ClipCutter) and its reader reads it (SOUND_VIEWS). Prints the
 * runs in the form record-heard.ts keeps. The progress goes to stderr. `--level` is how loud the
 * word is against the answer at the microphone: 1 is someone near it, a third someone a metre off
 * with the speaker beside the microphone. `stop.wav` is put through the simulated room unless
 * `--dry` says it is already the word as a room gives it. A run with a level under 1 also says
 * (`tested`) that a quieter word is no longer untested, for record-heard.ts to drop that line.
 * `--creep` makes the delay between playing and hearing grow by so many ms each second, as it does
 * where the speaker and the microphone run on two clocks (0.1 is a hundred parts in a million).
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SUBTRACT_RATE as RATE } from '../../web/src/voice/echo-subtract.js';
import { ClipCutter, clipToWav, isStopPhrase, SOUND_VIEWS, soundOnly } from '../../web/src/voice/stop-word.js';
import { AGAIN_LANGUAGE, readAgainAsEnglish, type ClipWords } from '../../web/src/voice/stop-word-reader.js';
import type { HeardRun } from './hearing-rules.js';

const arg = (name: string): string | undefined => {
  const at = process.argv.indexOf(`--${name}`);
  if (at < 0) return undefined;
  const value = process.argv[at + 1];
  // A switch with nothing after it is a mistake, not its default.
  return value === undefined || value.startsWith('--') ? '' : value;
};
const AUDIO = arg('audio');
const WALNUT = arg('walnut')?.replace(/\/$/, '');
const SEEDS = Number(arg('seeds') ?? 3);
const LEVEL = Number(arg('level') || (arg('level') === undefined ? 1 : NaN));
const DRY = process.argv.includes('--dry');
const CREEP = Number(arg('creep') || (arg('creep') === undefined ? 0 : NaN));
if (!AUDIO || !WALNUT || !(LEVEL > 0) || !(SEEDS > 0) || !(CREEP >= 0)) {
  console.error('usage: hear-check.ts --audio <folder with answer.wav and stop.wav> --walnut <url> [--seeds 3] [--level 1] [--dry] [--creep <ms per second>]');
  process.exit(2);
}

/** A mono WAV of 16 or 48 kHz as 16 kHz samples. */
function load(name: string): Float32Array {
  const bytes = readFileSync(join(AUDIO!, name));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 12;
  let rate = 0;
  let channels = 1;
  while (at + 8 <= bytes.length) {
    const id = bytes.toString('latin1', at, at + 4);
    const size = view.getUint32(at + 4, true);
    if (id === 'fmt ') { channels = view.getUint16(at + 10, true); rate = view.getUint32(at + 12, true); }
    if (id === 'data') {
      const step = rate / RATE;
      if (channels !== 1 || (step !== 1 && step !== 3)) throw new Error(`${name}: mono 16-bit WAV of 16 or 48 kHz is needed, this is ${channels} channel(s) at ${rate} Hz`);
      const frames = Math.floor(Math.min(size, bytes.length - at - 8) / 2 / step);
      const out = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        let sum = 0;
        for (let k = 0; k < step; k++) sum += view.getInt16(at + 8 + (i * step + k) * 2, true);
        out[i] = sum / step / 32768;
      }
      return out;
    }
    at += 8 + size + (size % 2);
  }
  throw new Error(`${name}: no audio in it`);
}

const rms = (x: Float32Array): number => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / Math.max(1, x.length));
const rng = (seed: number) => { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; };
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());

/** How a room carries a sound: the direct path after `delayMs`, then a tail that falls 60 dB in `rt60` seconds, `drr` dB under it. */
function room(r: () => number, delayMs: number, rt60: number, drr: number): Float32Array {
  const len = Math.round(RATE * rt60 * 0.9);
  const first = Math.round(delayMs / 1000 * RATE);
  const h = new Float32Array(first + len);
  let energy = 0;
  for (let i = 1; i < len; i++) {
    const v = gauss(r) * Math.exp(-6.9 * i / (RATE * rt60)) * (i < 40 ? i / 40 : 1);
    h[first + i] = v;
    energy += v * v;
  }
  const gain = Math.sqrt(10 ** (-drr / 10) / energy);
  for (let i = 1; i < len; i++) h[first + i] = h[first + i]! * gain;
  h[first] = 1;
  return h;
}

function through(x: Float32Array, h: Float32Array): Float32Array {
  const y = new Float32Array(x.length);
  for (let n = 0; n < x.length; n++) {
    const xn = x[n]!;
    if (xn === 0) continue;
    const end = Math.min(h.length, y.length - n);
    for (let k = 0; k < end; k++) y[n + k] = y[n + k]! + xn * h[k]!;
  }
  return y;
}

/**
 * `x` heard later and later, `CREEP` ms more each second, read between its samples (a windowed sinc).
 * `before` is how many samples the delay has been growing already: the clocks do not start over with each answer.
 */
function creeping(x: Float32Array, before: number): Float32Array {
  if (CREEP === 0) return x;
  const HALF = 16;
  const y = new Float32Array(x.length);
  for (let n = 0; n < x.length; n++) {
    const t = n - CREEP / 1000 * (before + n);
    const i0 = Math.floor(t);
    let sum = 0;
    for (let k = -HALF + 1; k <= HALF; k++) {
      const i = i0 + k;
      if (i < 0 || i >= x.length) continue;
      const u = k - (t - i0);
      sum += x[i]! * (u === 0 ? 1 : Math.sin(Math.PI * u) / (Math.PI * u)) * (0.5 + 0.5 * Math.cos(Math.PI * u / HALF));
    }
    y[n] = sum;
  }
  return y;
}

/** A small speaker bends what it plays a little: the subtraction has to live with that. */
const speaker = (x: Float32Array): Float32Array => x.map((v) => Math.tanh(0.8 * v) / 0.8 + 0.01 * v * v);

async function words(clip: Float32Array, language?: string): Promise<ClipWords> {
  const audio = Buffer.from(await clipToWav(clip).arrayBuffer()).toString('base64');
  const res = await fetch(`${WALNUT}/api/v1/stt/draft`, {
    method: 'POST',
    // The header keeps what a Walnut server writes for this off the person's board.
    headers: { 'Content-Type': 'application/json', 'x-walnut-test-run': 'voice-hear-check' },
    // As the page asks: in the language set for dictation (or the one named), without the vocabulary as context.
    body: JSON.stringify({ audio, format: 'wav', configuredLanguage: true, noContext: true, ...(language ? { language, forceLanguage: true } : {}) }),
    signal: AbortSignal.timeout(240_000),
  });
  if (!res.ok) throw new Error(`the clip was not read: ${res.status} ${(await res.text()).slice(0, 200)}`);
  const got = (await res.json()) as { text?: string; language?: unknown };
  return { text: got.text ?? '', ...(typeof got.language === 'string' && got.language ? { language: got.language } : {}) };
}

/**
 * As the page's reader does: the clip cut down to its sound, one way after the other, until one reads as a
 * stop phrase; each read the engine made in another language than English is asked once more as English.
 */
async function readsAsStop(clip: Float32Array): Promise<boolean> {
  for (const view of SOUND_VIEWS) {
    const sound = soundOnly(clip, view);
    const first = await words(sound);
    if (isStopPhrase(first.text)) return true;
    if (readAgainAsEnglish(first) && isStopPhrase((await words(sound, AGAIN_LANGUAGE)).text)) return true;
  }
  return false;
}

/** One answer through the worker's cutter, told where it begins as the page tells it; each clip with the time (samples) it ended at. */
function clipsOf(cutter: ClipCutter, played: Float32Array, mic: Float32Array): { end: number; clip: Float32Array }[] {
  const clips: { end: number; clip: Float32Array }[] = [];
  const CHUNK = 320;
  cutter.answerBegins(LEAD / RATE);
  for (let i = 0; i + CHUNK <= mic.length; i += CHUNK) {
    const clip = cutter.push(mic.subarray(i, i + CHUNK), played.subarray(i, i + CHUNK));
    if (clip) clips.push({ end: i + CHUNK, clip });
  }
  return clips;
}

const answer = load('answer.wav');
const stop = load('stop.wav');
if (answer.length < RATE * 20) throw new Error('answer.wav: 20 s of an answer or more is needed');
const LEAD = RATE;
const played = new Float32Array(LEAD + answer.length);
played.set(answer, LEAD);
const tally = { takes: 0, heard: 0, quietTakes: 0, quietStopped: 0, clips: 0 };

// Two kinds of room (the tail 15 and 20 dB under the direct sound), each `SEEDS` times.
for (const drr of [15, 20]) {
  for (let seed = 1; seed <= SEEDS; seed++) {
    const r = rng(seed * 7919 + drr);
    // The devices' own delay between playing and hearing, on top of the room's: 20 to 80 ms.
    const still = through(speaker(answer), room(r, 20 + r() * 60, 0.35 + r() * 0.2, drr));
    // The two answers of a take follow each other, and a creeping delay goes on from the first into the second.
    const echoes = [creeping(still, 0), creeping(still, LEAD + answer.length)];
    const voiceRoom = room(r, 3 + r() * 6, 0.35 + r() * 0.2, 6);
    const voice = DRY ? stop : through(stop, voiceRoom);
    const take = (withVoice: boolean) => {
      const echo = echoes[withVoice ? 1 : 0]!;
      const mic = new Float32Array(LEAD + answer.length);
      for (let i = 0; i < echo.length; i++) mic[LEAD + i] = echo[i]! * 1.5;
      // The word, `LEVEL` times as loud as the answer is at the microphone, 3 to 12 s into it.
      const at = LEAD + Math.round((3 + r() * 9) * RATE);
      if (withVoice) {
        const gain = rms(echo) * 1.5 / rms(voice) * LEVEL;
        for (let i = 0; i < voice.length && at + i < mic.length; i++) mic[at + i] = mic[at + i]! + voice[i]! * gain;
      }
      for (let i = 0; i < mic.length; i++) mic[i] = mic[i]! + gauss(r) * 0.002;
      return { mic, at };
    };
    const cutter = new ClipCutter(RATE);
    // The first answer, with nobody: every clip is a sound that is no word.
    let stopped = false;
    for (const { clip } of clipsOf(cutter, played, take(false).mic)) {
      tally.clips++;
      if (await readsAsStop(clip)) stopped = true;
    }
    tally.quietTakes++;
    if (stopped) tally.quietStopped++;
    // The second, with the word: a clip is the word's own when it ended between its start and 1.2 s after its end.
    const said = take(true);
    let heard = false;
    for (const { end, clip } of clipsOf(cutter, played, said.mic)) {
      tally.clips++;
      const own = end >= said.at && end <= said.at + voice.length + RATE * 1.2;
      if (await readsAsStop(clip) && own) heard = true;
    }
    tally.takes++;
    if (heard) tally.heard++;
    console.error(`room ${drr} dB, seed ${seed}: the word ${heard ? 'heard' : 'not heard'}; nobody talking: ${stopped ? 'STOPPED' : 'read to its end'}`);
  }
}

const commit = execFileSync('git', ['rev-parse', '--short=10', 'HEAD'], { encoding: 'utf8' }).trim();
const date = new Date().toISOString().slice(0, 10);
const covers = ['echo-subtract', 'stop-word'];
const runs: HeardRun[] = [
  { what: `a lone "Stop." ${LEVEL === 1 ? 'as loud as the answer' : `${LEVEL} times as loud as the answer`}${DRY ? ', already as a room gives it' : ''}, over it${CREEP ? `, the delay growing ${CREEP} ms a second` : ''}`, how: 'simulated-room', covers, said: true, takes: tally.takes, heard: tally.heard, date, commit },
  { what: `the answer with nobody talking${CREEP ? `, the delay growing ${CREEP} ms a second` : ''} (${tally.clips} clips read in all)`, how: 'simulated-room', covers, said: false, takes: tally.quietTakes, heard: tally.quietStopped, date, commit },
];
const QUIETER = 'a "Stop." quieter than the answer is at the microphone';
const notTested = [
  'a real room and a real speaker (the rooms here are made of numbers)',
  LEVEL < 1 ? `a "Stop." under ${LEVEL} times as loud as the answer at the microphone` : QUIETER,
  'the talk-over rules (voice-activity.ts, answer-duck.ts): they hear the browser\'s echo-cancelled microphone, which this simulation does not make',
];
// `tested` takes a line out of what another file of the same record lists as not tested.
console.log(JSON.stringify({ runs, notTested, ...(LEVEL < 1 ? { tested: [QUIETER] } : {}) }, null, 2));
