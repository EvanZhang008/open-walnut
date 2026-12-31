/**
 * bun scripts/voice/replay-streams.ts <out folder of a real-page run made with --dump-streams>
 *     [--word <stop.wav> --level 0.41 --at 1,1.5,2,3]
 *
 * Each take's dumped microphone and played sound, through the page's own cutter (ClipCutter), offline:
 * when it had the delay, when it began to cut clips, how much of the answer was left second by second,
 * how loud the take's word stood over that, and which clips it cut. Plays nothing, opens no device.
 *
 * `--word`: the same takes again with one more word mixed into the microphone, `--at` seconds after
 * the answer's first sound (each place a run of its own), `--level` times as loud as the answer is at
 * the microphone (0.41 is someone beside it, 0.17 someone a metre off, as the real page measured them).
 * The word is a mono 16-bit WAV. A place is left out in a take whose own word would sound over it.
 * Per run: whether a clip holds the word, where that clip begins, how loud what it holds before the
 * word is against the word, how far the word stands over what is left of the answer there, how much
 * of the word the filter that goes on learning kept and how far the word stands over all else in what
 * that filter leaves, and the same two of the clip (which is made again with the filter of before its
 * sound, echo-before.ts).
 *
 * The last lines count the clips that hold no word (per minute of answer): what the engine reads for nothing.
 */
import fs from 'node:fs';
import path from 'node:path';
import { SUBTRACT_RATE } from '../../web/src/voice/echo-subtract.js';
import { ClipCutter, Downsampler } from '../../web/src/voice/stop-word.js';

const arg = (name: string): string | undefined => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? undefined : process.argv[at + 1];
};
const OUT = process.argv[2];
const WORD = arg('word');
const LEVEL = Number(arg('level') ?? 0.41);
const AT = (arg('at') ?? '1,1.5,2,3').split(',').map(Number);
if (!OUT || OUT.startsWith('--') || !(LEVEL > 0) || AT.some((s) => !(s >= 0))) {
  console.error('usage: replay-streams.ts <folder> [--word <stop.wav> --level 0.41 --at 1,1.5,2,3]');
  process.exit(2);
}

/** The dumped streams: 32-bit float mono after a 44 byte header. */
const f32 = (file: string): Float32Array => {
  const b = fs.readFileSync(file);
  return new Float32Array(b.buffer.slice(b.byteOffset + 44, b.byteOffset + 44 + ((b.length - 44) >> 2 << 2)));
};
/** A mono 16-bit WAV brought to `rate`: each sample the mean of the file over its span. */
function wordAt(file: string, rate: number): Float32Array {
  const bytes = fs.readFileSync(file);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 12; at + 8 <= bytes.length;) {
    const id = bytes.toString('latin1', at, at + 4);
    const size = view.getUint32(at + 4, true);
    if (id === 'data') {
      const frames = Math.floor(Math.min(size, bytes.length - at - 8) / 2);
      const span = view.getUint32(24, true) / rate;
      const out = new Float32Array(Math.floor(frames / span));
      for (let i = 0; i < out.length; i++) {
        // The whole samples of the span, and the parts of the two at its ends.
        const from = i * span;
        const to = from + span;
        let sum = 0;
        for (let k = Math.floor(from); k < Math.min(frames, Math.ceil(to)); k++) sum += view.getInt16(at + 8 + k * 2, true) * (Math.min(to, k + 1) - Math.max(from, k));
        out[i] = sum / span / 32768;
      }
      return out;
    }
    at += 8 + size + (size % 2);
  }
  throw new Error(`${file}: no audio in it`);
}
const rms = (x: ArrayLike<number>, a = 0, b = x.length): number => {
  let s = 0;
  for (let i = Math.max(0, a); i < Math.min(x.length, b); i++) s += x[i]! * x[i]!;
  return Math.sqrt(s / Math.max(1, Math.min(x.length, b) - Math.max(0, a)));
};
const r3 = (v: number): number => Math.round(v * 10000) / 10000;
const r2 = (v: number): number => Math.round(v * 100) / 100;
const sq = (xs: number[]): number => Math.sqrt(xs.reduce((s, v) => s + v * v, 0) / Math.max(1, xs.length));
const CH = 2048;
/** Seconds after the answer's first sound between which what is left is told. */
const SPANS: [number, number][] = [[0.5, 1], [1, 1.5], [1.5, 2], [2, 3], [3, 4], [5, 6], [8, 12]];

interface Run {
  /** The answer's first sound (a sample of the stream), when the delay was known and when clips began to be cut (ms after it). */
  answer: number;
  lagAt: number | null;
  cutAt: number | null;
  turns: string[];
  rows: { t: number; mic: number; left: number; played: number; ready: boolean }[];
  /** What was left, and the mic as the cutter got it, at 16 kHz. */
  left: Float32Array;
  mic16: Float32Array;
  /** Each clip's first and last sample at 16 kHz, and its sound as the engine gets it. */
  clips: { from: number; to: number; sound: Float32Array }[];
  lagMs: number;
}

/**
 * Where the page told the listener a sound starts (frames of the stream): where its audio source starts, which is
 * before the sound by the silence at the head of the speech file. A dump made before 2026-12-30 does not hold that:
 * there each answer's first sound is the first over 0.02 (blocks of 20 ms) played from a tenth of a second before the
 * page went from waiting to speaking (the take's `phases`, on the harness's clock), and the mark is put HEAD_S before
 * it: the usual silence at a speech file's head (0.18 s, the median of 79 kept files; echo-delay.ts ANSWER_WAIT). The
 * waiting cue stays under 0.02 where the browser cancels the page's sound (a note of 0.014), as in every dump kept from before.
 */
const HEAD_S = 0.18;
function answersOf(meta: { answers?: number[] }, phases: string[], played: Float32Array, rate: number, msOf: (n: number) => number): number[] {
  if (Array.isArray(meta.answers)) return meta.answers;
  const out: number[] = [];
  const block = Math.round(rate / 50);
  phases.forEach((phase, n) => {
    const [ms, name] = phase.split(':');
    if (name !== 'speaking' || phases[n - 1]?.split(':')[1] !== 'waiting') return;
    for (let i = 0; i + block <= played.length; i += block) {
      if (msOf(i) < Number(ms) - 100 || rms(played, i, i + block) <= 0.02) continue;
      out.push(Math.max(0, i - Math.round(HEAD_S * rate)));
      return;
    }
  });
  return out;
}

/**
 * One take through the cutter, in the chunks the worker gets, told where each answer begins (`answers`, frames). `answerAtMs`: when the take says its answer began
 * (the harness's clock); the answer's first sound is the first played from then on. What sounds before it is the
 * waiting cue, which every take has had since 2026-12-29. Null (a take that does not say): the first sound played.
 */
function run(mic: Float32Array, played: Float32Array, rate: number, msOf: (n: number) => number, answerAtMs: number | null, answers: number[]): Run {
  const cutter = new ClipCutter(rate);
  const down = new Downsampler(rate);
  const out: Run = { answer: -1, lagAt: null, cutAt: null, turns: [], rows: [], left: new Float32Array(Math.ceil(mic.length * SUBTRACT_RATE / rate) + 1), mic16: new Float32Array(Math.ceil(mic.length * SUBTRACT_RATE / rate) + 1), clips: [], lagMs: 100 };
  const scratch = new Float32Array(CH);
  let was: boolean | null = null;
  let wasLag: number | null = null;
  let n16 = 0;
  for (let i = 0; i + CH <= mic.length; i += CH) {
    const m = mic.subarray(i, i + CH);
    const p = played.subarray(i, i + CH);
    const loud = rms(p);
    if (out.answer < 0 && loud > 0.002 && (answerAtMs === null || msOf(i + CH) >= answerAtMs)) out.answer = i;
    for (const at of answers) if (at >= i && at < i + CH) cutter.answerBegins((at - i) / rate);
    const clip = cutter.push(m, p);
    out.mic16.set(scratch.subarray(0, down.push(m, scratch)), n16);
    out.left.set(cutter.lastLeft, n16);
    n16 += cutter.lastLeft.length;
    const rel = out.answer < 0 ? null : Math.round(msOf(i + CH) - msOf(out.answer));
    if (cutter.lagMs !== wasLag && (wasLag === null || cutter.lagMs === null || Math.abs(cutter.lagMs - wasLag) >= 1)) {
      out.turns.push(`delay ${cutter.lagMs === null ? 'none' : Math.round(cutter.lagMs)} at +${rel}`);
      if (out.lagAt === null && cutter.lagMs !== null) out.lagAt = rel;
      wasLag = cutter.lagMs;
    }
    if (cutter.ready !== was) {
      out.turns.push(`${cutter.ready ? 'cutting' : 'not cutting'} at +${rel}`);
      if (cutter.ready && out.cutAt === null) out.cutAt = rel;
      was = cutter.ready;
    }
    out.rows.push({ t: msOf(i + CH), mic: rms(m), left: rms(cutter.lastLeft), played: loud, ready: cutter.ready });
    if (clip) {
      const to = n16 - cutter.lastClip.ago;
      out.clips.push({ from: to - clip.length, to, sound: clip.slice() });
    }
  }
  out.lagMs = cutter.lagMs ?? 100;
  return out;
}

/** Seconds after the answer's first sound at which the clips that hold no word are counted apart. */
const PARTS = [0, 3.2, 14, Infinity];
const tally = { takes: 0, answerS: 0, noWord: 0, parts: PARTS.slice(1).map(() => ({ clips: 0, answerS: 0 })), cutAt: [] as number[], lagAt: [] as number[], spans: SPANS.map(() => [] as number[]) };
const mixed = new Map<number, { runs: number; held: number; cutAt: number[]; over: number[]; lead: number[]; kept: number[]; stands: number[]; inClip: number[]; clear: number[] }>();

for (const line of fs.readFileSync(path.join(OUT, 'results.jsonl'), 'utf8').trim().split('\n')) {
  const r = JSON.parse(line);
  const stem = path.join(OUT, 'streams', `${r.scenario}-on-${r.rep}`);
  if (!fs.existsSync(`${stem}-mic.wav`)) continue;
  const mic = f32(`${stem}-mic.wav`);
  const played = f32(`${stem}-played.wav`);
  const meta = JSON.parse(fs.readFileSync(`${stem}-chunks.json`, 'utf8'));
  const rate: number = meta.rate;
  // The harness's clock (ms) of a sample: the chunks arrive as they end.
  const start = meta.chunks[0][0] - CH / rate * 1000;
  const msOf = (n: number): number => start + n / rate * 1000;
  const to16 = (n: number): number => Math.round(n * SUBTRACT_RATE / rate);
  const answerAtMs: number | null = typeof r.answerAtMs === 'number' ? r.answerAtMs : null;
  const answers = answersOf(meta, Array.isArray(r.phases) ? r.phases : [], played, rate, msOf);
  const plain = run(mic, played, rate, msOf, answerAtMs, answers);
  const { rows, lagMs: lag } = plain;
  const answerAt = msOf(plain.answer);
  const person: number | null = r.voiceMic?.personAt ?? null;
  const wordMs: number = r.voiceMic?.fileMs ?? 800;
  const inWord = (t: number): boolean => person !== null && t > person + lag && t <= person + lag + wordMs + 100;
  const before = rows.filter((x) => person !== null && x.t > person - 1500 && x.t <= person && x.played > 0.002);
  const during = rows.filter((x) => inWord(x.t));
  const overAnswer = rows.filter((x) => x.played > 0.002 && !inWord(x.t) && x.ready);
  const leftBefore = sq(before.map((x) => x.left));
  const leftDuring = sq(during.map((x) => x.left));
  const micBefore = sq(before.map((x) => x.mic));
  const word = Math.sqrt(Math.max(0, leftDuring ** 2 - leftBefore ** 2));
  // The take's own word, at 16 kHz, with what a clip keeps around a sound.
  const own: [number, number] | null = person === null ? null : [to16((person + lag - start) / 1000 * rate) - SUBTRACT_RATE * 0.3, to16((person + lag + wordMs - start) / 1000 * rate) + SUBTRACT_RATE * 0.3];
  const a16 = to16(plain.answer);
  const span = ([from, to]: [number, number], at: number): string => {
    const a = a16 + from * SUBTRACT_RATE;
    const b = a16 + to * SUBTRACT_RATE;
    if (own && a < own[1] && b > own[0]) return `${from}-${to} s: (the word)`;
    const left = rms(plain.left, a, b) / rms(plain.mic16, a, b);
    tally.spans[at]!.push(left);
    return `${from}-${to} s: ${r3(left)}`;
  };
  const noWord = plain.clips.filter((c) => !own || c.to < own[0] || c.from > own[1]);
  const answerS = rows.filter((x) => x.played > 0.002).length * CH / rate;
  tally.takes++;
  if (plain.cutAt !== null) tally.cutAt.push(plain.cutAt);
  if (plain.lagAt !== null) tally.lagAt.push(plain.lagAt);
  tally.answerS += answerS;
  tally.noWord += noWord.length;
  PARTS.slice(1).forEach((to, at) => {
    const within = (t: number): boolean => t >= PARTS[at]! && t < to;
    tally.parts[at]!.clips += noWord.filter((c) => within((c.to - a16) / SUBTRACT_RATE)).length;
    tally.parts[at]!.answerS += rows.filter((x) => x.played > 0.002 && within((x.t - answerAt) / 1000)).length * CH / rate;
  });
  console.log(`== ${r.scenario} #${r.rep}: ${r.outcome}; in the page: clips ${JSON.stringify((r.listenerClips ?? []).map((c: { at: number; ms: number }) => [c.at, c.ms]).slice(0, 6))}`);
  console.log(`   the answer began at ${Math.round(answerAt)}; the word at +${person === null ? '?' : Math.round(person - answerAt)} for ${wordMs} ms`);
  console.log(`   ${plain.turns.join('; ')}`);
  console.log(`   left of the mic after the answer's first sound: ${SPANS.map(span).join(', ')}`);
  console.log(`   in the 1.5 s before the word: mic ${r3(micBefore)}, left ${r3(leftBefore)} (${r3(leftBefore / micBefore)} of it); during the word: left ${r3(leftDuring)}, loudest chunk ${r3(Math.max(0, ...during.map((x) => x.left)))}; the word alone about ${r3(word)} = ${r3(word / micBefore)} of the answer at the mic, ${r3(word / leftBefore)} of what was left`);
  console.log(`   over the whole answer while cutting: mic ${r3(sq(overAnswer.map((x) => x.mic)))}, left ${r3(sq(overAnswer.map((x) => x.left)))}`);
  console.log(`   clips cut offline: ${JSON.stringify(plain.clips.map((c) => [Math.round(msOf(c.to * rate / SUBTRACT_RATE)), Math.round((c.to - c.from) / 16), person === null ? null : Math.round(msOf(c.from * rate / SUBTRACT_RATE) - person)]).slice(0, 8))} (end, ms, start after the word began); ${noWord.length} of them hold no word, in ${r2(answerS)} s of answer`);

  if (!WORD) continue;
  const said = wordAt(WORD, rate);
  // The word's own sound: from where a twentieth of its power lies behind to where a twentieth is still to come.
  let total = 0;
  for (const v of said) total += v * v;
  let first = 0;
  let last = said.length - 1;
  for (let s = 0; first < said.length && (s += said[first]! ** 2) < total * 0.05;) first++;
  for (let s = 0; last > first && (s += said[last]! ** 2) < total * 0.05;) last--;
  // As loud as asked against the answer at the mic in its first three seconds, the word's level taken over its whole file (as the real page's was).
  const answerLevel = sq(rows.filter((x) => x.played > 0.002 && x.t <= answerAt + 3000).map((x) => x.mic));
  const gain = LEVEL * answerLevel / rms(said);
  for (const at of AT) {
    const from = plain.answer + Math.round(at * rate);
    if (own && to16(from + said.length) + SUBTRACT_RATE * 0.25 > own[0] + SUBTRACT_RATE * 0.3) continue;
    const withWord = mic.slice();
    for (let i = 0; i < said.length && from + i < withWord.length; i++) withWord[from + i] = withWord[from + i]! + said[i]! * gain;
    const got = run(withWord, played, rate, msOf, answerAtMs, answers);
    const w0 = to16(from + first);
    const w1 = to16(from + last);
    // The word as it reached the cutter, and what the cutter made of it: this run less the one without the word.
    const word16 = got.mic16.map((v, i) => v - plain.mic16[i]!);
    let dot = 0;
    let own2 = 0;
    let bent = 0;
    for (let i = w0; i < w1; i++) {
      dot += (got.left[i]! - plain.left[i]!) * word16[i]!;
      own2 += word16[i]! * word16[i]!;
      bent += (got.left[i]! - word16[i]!) ** 2;
    }
    // How far the word stands over all else in what the learning filter leaves of its stretch: the answer left, and what the filter made of the word that is not the word.
    const stands = Math.sqrt(own2 / bent);
    // A clip holds the word when it holds that sound from end to end.
    const clip = got.clips.find((c) => c.from <= w0 && c.to >= w1);
    const others = got.clips.filter((c) => c !== clip && c.to > w0 - SUBTRACT_RATE * 0.3 && c.from < w1 + SUBTRACT_RATE * 0.3);
    // What is left of the answer under the word (the run without it) against the word; what the clip holds before the word against the word in it.
    const over = rms(word16, w0, w1) / rms(plain.left, w0, w1);
    const lead = clip ? rms(clip.sound, 0, w0 - clip.from) / rms(clip.sound, w0 - clip.from, w1 - clip.from) : NaN;
    // The clip itself against the word: how much of the word it holds, and how far the word stands over all else in its stretch of the clip.
    let inClip = NaN;
    let clear = NaN;
    if (clip) {
      let held = 0;
      let rest = 0;
      for (let i = w0; i < w1; i++) {
        const v = clip.sound[i - clip.from]!;
        held += (v - plain.left[i]!) * word16[i]!;
        rest += (v - word16[i]!) ** 2;
      }
      inClip = held / own2;
      clear = Math.sqrt(own2 / rest);
    }
    const sum = mixed.get(at) ?? { runs: 0, held: 0, cutAt: [], over: [], lead: [], kept: [], stands: [], inClip: [], clear: [] };
    mixed.set(at, sum);
    sum.runs++;
    if (clip) { sum.held++; sum.lead.push(lead); sum.inClip.push(inClip); sum.clear.push(clear); }
    if (got.cutAt !== null) sum.cutAt.push(got.cutAt);
    sum.over.push(over);
    sum.kept.push(dot / own2);
    sum.stands.push(stands);
    console.log(`   + a word at ${at} s, ${LEVEL} of the answer: cutting from +${got.cutAt}; the word ${r2(over)} times what is left of the answer under it, ${r2(dot / own2)} of it kept by the filter that goes on learning, where it stands ${r2(stands)} times over all else; ${clip ? `a clip holds it, from ${Math.round((w0 - clip.from) / 16)} ms before it, ${Math.round((clip.to - clip.from) / 16)} ms long, what it holds before the word ${r2(lead)} of the word; in the clip ${r2(inClip)} of the word, ${r2(clear)} times all else there` : `NO clip holds it${others.length ? ` (${others.map((c) => `${Math.round((c.from - w0) / 16)}..${Math.round((c.to - w0) / 16)} ms`).join(', ')} of it cut)` : ''}`}`);
  }
}

const median = (xs: number[]): number => xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]! : NaN;
for (const [at, sum] of mixed) {
  console.log(`a word at ${at} s, ${LEVEL} of the answer: a clip holds it in ${sum.held} of ${sum.runs} takes; cutting from +${Math.round(median(sum.cutAt))} ms (median); the word ${r2(median(sum.over))} times what is left under it (median), ${r2(median(sum.kept))} of it kept by the filter that goes on learning, where it stands ${r2(median(sum.stands))} times over all else; what its clip holds before it ${r2(median(sum.lead))} of the word (median); in the clip ${r2(median(sum.inClip))} of the word, ${r2(median(sum.clear))} times all else there (medians; least ${r2(Math.min(...sum.inClip))} and ${r2(Math.min(...sum.clear))})`);
}
console.log(`the delay known from +${median(tally.lagAt)} ms, clips cut from +${median(tally.cutAt)} ms (medians of ${tally.takes} takes; latest +${Math.max(...tally.cutAt)}); left of the mic (median): ${SPANS.map(([a, b], at) => `${a}-${b} s: ${r3(median(tally.spans[at]!))}`).join(', ')}`);
console.log(`clips that hold no word: ${tally.noWord} in ${tally.takes} takes, ${r2(tally.answerS / 60)} minutes of answer (${r2(tally.noWord / (tally.answerS / 60))} a minute); ${tally.parts.map((part, at) => `${part.clips} ${PARTS[at + 1] === Infinity ? `after ${PARTS[at]} s` : `at ${PARTS[at]}-${PARTS[at + 1]} s`} (${r2(part.clips / (part.answerS / 60))} a minute)`).join(', ')}`);
