/**
 * Made-up rooms for the voice activity rules: no speaker plays and no mic records.
 *
 * Every signal is a loudness (RMS) every 50 ms, the way the voice mode hook samples
 * it: the answer's output level, what of it reaches the mic (a gain that moves by
 * sentence and by sample, a delay, a short tail), the room's noise, clicks, a
 * cough, typing beside the mic, and a person talking. The numbers are relative:
 * they compare one set of rules with another on the same rooms, and they are not
 * a measurement of any real room.
 *
 * Where it is known to differ from a real mic: the hook reads a short snapshot
 * every 50 ms (about 21 ms of mic, 43 ms of output), not a 50 ms average, so real
 * samples jump more and catch fewer key presses; and a browser's automatic gain
 * may move the mic's level in the middle of an answer. The log line the hook
 * writes on leaving an answer (`echo`) is what real use corrects these rooms by.
 */
import { CANCELLED_ROOM_LEAK, VoiceActivity, type VoiceActivityOptions } from '../../../web/src/voice/voice-activity';

export const STEP_MS = 50;

/** A small seeded generator: the same rooms on every run. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Voice { rms: number[]; sentence: number[] }

/** A voice's loudness over time (syllables, soft words, gaps between sentences), and the sentence of each sample (-1 in a gap). */
function voice(r: () => number, ms: number, level: number, gapMs: [number, number]): Voice {
  const rms: number[] = [];
  const sentence: number[] = [];
  let n = 0;
  for (let t = 0; t < ms; n++) {
    const len = 1200 + r() * 2800;
    const rate = 1.8 + r() * 0.8; // 3.6 to 5.2 syllables a second
    const phase = r() * Math.PI;
    for (let s = 0; s < len && t < ms; s += STEP_MS, t += STEP_MS) {
      const syllable = Math.abs(Math.sin(Math.PI * rate * (s / 1000) + phase));
      const soft = r() < 0.06 ? 0.15 : 1;
      rms.push(level * (0.3 + 0.7 * syllable) * (0.8 + r() * 0.4) * soft);
      sentence.push(n);
    }
    const gap = gapMs[0] + r() * (gapMs[1] - gapMs[0]);
    for (let g = 0; g < gap && t < ms; g += STEP_MS, t += STEP_MS) {
      rms.push(0);
      sentence.push(-1);
    }
  }
  return { rms, sentence };
}

export interface Room {
  name: string;
  /** Mic level over output level: 0.05 headphones that bleed, 0.3 a laptop's speakers, 1 a loud speaker beside the mic. */
  gain: number;
  delayMs: number;
  noise: number;
  /** The device's own voice: the output cannot be measured. */
  blind?: boolean;
  /** The browser cancels the output from the mic: next to nothing of it is left, and the hook says so to the rules. */
  cancelled?: boolean;
}

/** What the mic hears of the output. */
function leaked(r: () => number, out: Voice, room: Room): number[] {
  const d = Math.round(room.delayMs / STEP_MS);
  const bySentence = new Map<number, number>();
  const mic: number[] = [];
  let tail = 0;
  for (let i = 0; i < out.rms.length; i++) {
    const s = out.sentence[i - d] ?? -1;
    if (!bySentence.has(s)) bySentence.set(s, 0.75 + r() * 0.5);
    const direct = (out.rms[i - d] ?? 0) * room.gain * bySentence.get(s)! * (0.85 + r() * 0.3);
    tail = Math.max(direct, tail * 0.55);
    mic.push(tail);
  }
  return mic;
}

/** Sounds that do not know of each other add as power. */
const mix = (...parts: number[]) => Math.hypot(...parts);

export interface Rules { listen: VoiceActivityOptions; bargeIn: VoiceActivityOptions }

/** Sounds beside the mic that are not the person talking to Walnut; each must leave the answer alone. */
export const NOISES = {
  /** Three clicks and one cough of 200 ms, anywhere in the answer. */
  'clicks and a cough': (r: () => number, samples: number) => {
    const at = new Map<number, number>();
    for (let k = 0; k < 3; k++) at.set(Math.floor(r() * samples), 0.2);
    burst(at, Math.floor(20 + r() * (samples - 40)), [[4, 0.15]]);
    return at;
  },
  /** Five seconds of typing, five to nine keys a second. */
  typing: (r: () => number) => {
    const at = new Map<number, number>();
    const first = Math.floor(40 + r() * 200);
    for (let i = first; i < first + 5000 / STEP_MS;) {
      const level = 0.05 + r() * 0.15;
      at.set(i, level);
      if (r() < 0.3) at.set(i + 1, level * 0.6);
      i += Math.max(2, Math.round(1000 / (5 + r() * 4) / STEP_MS + (r() - 0.5)));
    }
    return at;
  },
  /** Two coughs of 250 ms with 50 ms between them. */
  'two coughs': (r: () => number) => burst(new Map(), Math.floor(40 + r() * 300), [[5, r() < 0.5 ? 0.15 : 0.05], [1, 0], [5, 0.12]]),
  /** A throat cleared for 300 ms, then a cough. */
  'a cleared throat and a cough': (r: () => number) => burst(new Map(), Math.floor(40 + r() * 300), [[6, 0.1], [2, 0], [4, 0.15]]),
  /** A laugh: six bursts of 150 ms with 100 ms between them. */
  'a laugh': (r: () => number) => burst(new Map(), Math.floor(40 + r() * 300), Array.from({ length: 6 }, () => [[3, 0.1], [2, 0]] as Array<[number, number]>).flat()),
} satisfies Record<string, (r: () => number, samples: number) => Map<number, number>>;
export type Noise = keyof typeof NOISES;

/** Lay runs of [samples, level] one after another from sample `from`. */
function burst(at: Map<number, number>, from: number, runs: Array<[number, number]>): Map<number, number> {
  let i = from;
  for (const [n, level] of runs) for (let k = 0; k < n; k++, i++) if (level) at.set(i, level);
  return at;
}

export interface RoomResult {
  runs: number;
  /** The answer alone for 20 s with one of the noises: runs where it was taken for the person, by noise. */
  cutBy: Record<Noise, number>;
  /** A voice across the room (0.03) for 2 s before the answer sounds: runs where it stopped the answer. */
  cutBeforeSound: number;
  /** The person talks over the answer for 3 s: runs where they were not heard within 2 s, or the answer cut itself before they spoke. */
  missed: number;
  /** How long after their first word they were heard (ms), in the runs they were. */
  heardAfterMs: number[];
  /** The take after a talk-over: runs where it reported no speech. */
  takeMissed: number;
  /** How long after their last word that take ended (ms). */
  endedAfterMs: number[];
  /**
   * A raised voice at the start of an answer: runs where it was not heard within 2 s. `first`: already
   * talking 250 ms before the conversation's first answer sounds; `later`: the same after two answers
   * nobody talked over; `inside`: from 200 ms after the sound, a later answer; `again`: the same, when
   * the answer before was talked over that way too; `fourth`: already talking before the sound, as
   * in each of the three answers before; `afterPhrase`: already talking before the sound, two answers
   * after a short phrase said over the start of one and one answer nobody talked over.
   */
  startMissed: { first: number; later: number; inside: number; again: number; fourth: number; afterPhrase: number };
  /**
   * The room changes between two answers and nobody talks: runs where an answer cut itself. `twice`:
   * the speaker turned up twice as loud. `told`: headphones swapped for this room's speaker, and the
   * browser said so. `cutTwice`: headphones swapped for this speaker with nobody saying so, then
   * five answers: runs where more than one of them cut itself. `coughed`: no change, a cough of
   * 250 ms right before the sound, which reads as someone already talking.
   */
  roomChangeCut: { twice: number; told: number; cutTwice: number; coughed: number };
  /** The price of telling a voice from the room: the one answer right after an unannounced change (three times as loud; headphones swapped for this speaker). */
  untoldChangeCut: { thrice: number; swapped: number };
}

/** The hook listens before the first answer, so the room is known when it starts. */
function listenThenAnswer(r: () => number, room: Room, rules: Rules): { act: VoiceActivity; now: number } {
  const act = new VoiceActivity(rules.listen);
  if (room.cancelled) act.forgetRoom(CANCELLED_ROOM_LEAK);
  let now = 0;
  for (; now < 3000; now += STEP_MS) act.push(room.noise * (0.7 + r() * 0.6), now);
  act.reset(rules.bargeIn);
  return { act, now };
}

/** One room, one loudness of the person's voice, `runs` made-up answers. */
export function simulate(room: Room, talk: number, rules: Rules, runs: number, seed: number): RoomResult {
  const names = Object.keys(NOISES) as Noise[];
  const res: RoomResult = { runs, cutBy: Object.fromEntries(names.map((n) => [n, 0])) as Record<Noise, number>, cutBeforeSound: 0, missed: 0, heardAfterMs: [], takeMissed: 0, endedAfterMs: [], startMissed: { first: 0, later: 0, inside: 0, again: 0, fourth: 0, afterPhrase: 0 }, roomChangeCut: { twice: 0, told: 0, cutTwice: 0, coughed: 0 }, untoldChangeCut: { thrice: 0, swapped: 0 } };
  for (let run = 0; run < runs; run++) {
    const r = seeded(seed * 7919 + run);
    const out = voice(r, 20000, 0.08 + r() * 0.17, [250, 600]);
    const echo = leaked(r, out, room);
    const noise = () => room.noise * (0.7 + r() * 0.6);
    const fed = (i: number) => (room.blind ? null : out.rms[i]!);

    for (const name of names) {
      const extra = NOISES[name](r, out.rms.length);
      const { act, now: from } = listenThenAnswer(r, room, rules);
      for (let i = 0, now = from; i < out.rms.length; i++, now += STEP_MS) {
        if (act.push(mix(noise(), echo[i]!, extra.get(i) ?? 0), now, fed(i)) === 'speech-start') {
          res.cutBy[name]++;
          break;
        }
      }
    }

    // The answer is still loading (the phase is `speaking`, nothing sounds yet) while someone else talks in the room.
    {
      const { act, now: from } = listenThenAnswer(r, room, rules);
      const other = voice(r, 2000, 0.03, [150, 300]).rms;
      for (let i = 0, now = from; i < other.length; i++, now += STEP_MS) {
        if (act.push(mix(noise(), other[i]!), now, room.blind ? null : 0) === 'speech-start') {
          res.cutBeforeSound++;
          break;
        }
      }
    }

    // An answer after earlier ones in the same conversation, fed the way the hook does: each loads
    // for 400 ms (the phase is `speaking`, the output measured and silent), then sounds; a speech
    // start stops it; between two answers the hook listens. Its own generator, so the cases above
    // and below keep their rooms when this one changes.
    const r2 = seeded(seed * 7919 + run + 1_000_003);
    const LOADING = 400 / STEP_MS;
    const HEADPHONES = 0.05;
    interface Answer { gain?: number; talkFrom?: number | null; talkMs?: number; forget?: boolean; cough?: boolean }
    const HEARD_WITHIN = 2000 / STEP_MS;
    const noise2 = () => room.noise * (0.7 + r2() * 0.6);
    /** Feed one answer the way the hook does, until a speech start cuts it or it is read to its end; returns the sample of the speech start, or null. */
    const play = (act: VoiceActivity, at: { now: number }, a: Answer, sound: Voice, leak: number[]): number | null => {
      const words = a.talkFrom == null ? [] : voice(r2, a.talkMs ?? 3000, talk, [150, 300]).rms;
      let heardAt: number | null = null;
      for (let i = -LOADING; i < sound.rms.length && heardAt === null; i++, at.now += STEP_MS) {
        const p = a.cough && i >= -5 && i < 0 ? 0.15 : a.talkFrom != null && i >= a.talkFrom ? words[i - a.talkFrom] ?? 0 : 0;
        if (act.push(mix(noise2(), i >= 0 ? leak[i]! : 0, p), at.now, room.blind ? null : i >= 0 ? sound.rms[i]! : 0) === 'speech-start') heardAt = i;
      }
      act.answerOver(heardAt === null ? 'read' : 'cut');
      // The take after it: the rest of their words when they were heard, the room when the answer cut itself or ended.
      act.reset(rules.listen);
      for (let k = 0; k < 20; k++, at.now += STEP_MS) {
        const i = (heardAt ?? sound.rms.length) + 1 + k;
        act.push(mix(noise2(), a.talkFrom != null && heardAt !== null ? words[i - a.talkFrom] ?? 0 : 0), at.now);
      }
      return heardAt;
    };
    /** `earlier` answers of 8 s each, then `now` (the 20 s answer of this run): what came of `now`, and how many of them all cut themselves. */
    const conversation = (earlier: Answer[], now: Answer): { last: 'heard' | 'missed' | 'cut' | 'quiet'; cuts: number } => {
      const { act, now: from } = listenThenAnswer(r2, room, rules);
      const at = { now: from };
      let cuts = 0;
      for (const a of [...earlier, now]) {
        if (a.forget) act.forgetRoom(room.cancelled ? CANCELLED_ROOM_LEAK : null);
        act.reset(rules.bargeIn);
        const last = a === now;
        const sound = last ? out : voice(r2, 8000, 0.08 + r2() * 0.17, [250, 600]);
        const heardAt = play(act, at, a, sound, leaked(r2, sound, { ...room, gain: a.gain ?? room.gain }));
        if (a.talkFrom == null && heardAt !== null) cuts++;
        if (!last) continue;
        if (a.talkFrom == null) return { last: heardAt === null ? 'quiet' : 'cut', cuts };
        return { last: heardAt !== null && heardAt >= a.talkFrom && heardAt <= Math.max(a.talkFrom, 0) + HEARD_WITHIN ? 'heard' : 'missed', cuts };
      }
      return { last: 'quiet', cuts };
    };
    const CLEAN: Answer[] = [{}, {}];
    if (conversation([], { talkFrom: -5 }).last === 'missed') res.startMissed.first++;
    if (conversation(CLEAN, { talkFrom: -5 }).last === 'missed') res.startMissed.later++;
    if (conversation(CLEAN, { talkFrom: 4 }).last === 'missed') res.startMissed.inside++;
    if (conversation([...CLEAN, { talkFrom: 4 }], { talkFrom: 4 }).last === 'missed') res.startMissed.again++;
    if (conversation([...CLEAN, { talkFrom: -5 }, { talkFrom: -5 }, { talkFrom: -5 }], { talkFrom: -5 }).last === 'missed') res.startMissed.fourth++;
    if (conversation([...CLEAN, { talkFrom: -2, talkMs: 700 }, {}], { talkFrom: -5 }).last === 'missed') res.startMissed.afterPhrase++;
    if (conversation(CLEAN, { gain: room.gain * 2 }).last === 'cut') res.roomChangeCut.twice++;
    const onHeadphones: Answer[] = [{ gain: HEADPHONES }, { gain: HEADPHONES }];
    if (conversation(onHeadphones, { forget: true }).last === 'cut') res.roomChangeCut.told++;
    if (conversation([...onHeadphones, {}, {}, {}, {}], {}).cuts > 1) res.roomChangeCut.cutTwice++;
    if (conversation(CLEAN, { cough: true }).last === 'cut') res.roomChangeCut.coughed++;
    if (conversation(CLEAN, { gain: room.gain * 3 }).last === 'cut') res.untoldChangeCut.thrice++;
    if (conversation(onHeadphones, {}).last === 'cut') res.untoldChangeCut.swapped++;

    const { act, now: start } = listenThenAnswer(r, room, rules);
    let now = start;
    const from = Math.round((2000 + r() * 6000) / STEP_MS);
    const said = voice(r, 3000, talk, [150, 300]).rms;
    let heardAt: number | null = null;
    for (let i = 0; i <= from + 2000 / STEP_MS; i++, now += STEP_MS) {
      const p = i >= from ? said[i - from] ?? 0 : 0;
      if (act.push(mix(noise(), echo[i]!, p), now, fed(i)) === 'speech-start') {
        heardAt = i;
        break;
      }
    }
    // Cut before they said a word: the answer stopped itself, and they were not heard.
    if (heardAt === null || heardAt < from) res.missed++;
    else {
      res.heardAfterMs.push((heardAt - from) * STEP_MS);
      // The answer stops, its tail dies out, and the take listens to the rest of what they say.
      act.reset(rules.listen);
      let tail = echo[heardAt]!;
      let started = false;
      const stop = from + said.length;
      for (let i = heardAt + 1; i < stop + 3000 / STEP_MS; i++, now += STEP_MS) {
        tail *= 0.55;
        const ev = act.push(mix(noise(), tail, i < stop ? said[i - from] ?? 0 : 0), now);
        if (ev === 'speech-start') started = true;
        if (ev === 'end-of-speech' && i >= stop) {
          res.endedAfterMs.push((i - stop) * STEP_MS);
          break;
        }
      }
      if (!started) res.takeMissed++;
    }
  }
  return res;
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

/** The person's voice at the mic: normal, raised. */
const NORMAL = 0.06;
const RAISED = 0.12;
const NAMES = Object.keys(NOISES) as Noise[];
const pct = (x: number) => `${Math.round(x * 100)}%`;

/** One room on one set of rules: the shares the limits are about, and the table's row. */
export function measure(room: Room, rules: Rules, runs: number, seed: number) {
  const normal = simulate(room, NORMAL, rules, runs, seed * 10 + 1);
  const raised = simulate(room, RAISED, rules, runs, seed * 10 + 2);
  const cutBy = NAMES.map((n) => Math.max(normal.cutBy[n], raised.cutBy[n]) / runs);
  const ended = [...normal.endedAfterMs, ...raised.endedAfterMs];
  return {
    noise: Math.max(...cutBy),
    beforeSound: Math.max(normal.cutBeforeSound, raised.cutBeforeSound) / runs,
    missedNormal: normal.missed / runs,
    missedRaised: raised.missed / runs,
    takeMissed: normal.takeMissed + raised.takeMissed,
    ended,
    startMissed: Math.max(raised.startMissed.first, raised.startMissed.later, raised.startMissed.fourth, raised.startMissed.afterPhrase) / runs,
    insideMissed: Math.max(raised.startMissed.inside, raised.startMissed.again) / runs,
    roomChangeCut: Math.max(...Object.values(normal.roomChangeCut)) / runs,
    untoldChangeCut: Math.max(...Object.values(normal.untoldChangeCut)) / runs,
    row: `| ${room.name} | ${cutBy.map(pct).join(' / ')} | ${pct(Math.max(normal.cutBeforeSound, raised.cutBeforeSound) / runs)} | ${pct(normal.missed / runs)} | ${pct(raised.missed / runs)} | ${median(normal.heardAfterMs) ?? '-'} | ${median(raised.heardAfterMs) ?? '-'} | ${median(ended) ?? '-'} | ${Object.values(raised.startMissed).map((n) => pct(n / runs)).join(' / ')} | ${Object.values(normal.roomChangeCut).map((n) => pct(n / runs)).join(' / ')} | ${Object.values(normal.untoldChangeCut).map((n) => pct(n / runs)).join(' / ')} |`,
  };
}
export const HEADER = [`| room | answer cut by: ${NAMES.join(' / ')} | cut before it sounds | normal voice missed | raised voice missed | normal heard after ms | raised heard after ms | take ends after ms | raised voice missed at the start of an answer: first answer / a later one / from 200 ms in / the same again / the fourth such answer in a row / after a short phrase and one clean answer | after the room changed: cut when twice as loud / when swapped and told / cut more than once in five answers after an untold swap / after a cough right before the sound | cut by an untold change: 3x as loud / headphones swapped for this speaker |`, '|---|---|---|---|---|---|---|---|---|---|---|'];
