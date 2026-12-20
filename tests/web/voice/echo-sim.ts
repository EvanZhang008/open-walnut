/**
 * Made-up rooms for the voice activity rules: no speaker plays and no mic records.
 *
 * Every signal is a loudness (RMS) every 50 ms, the way the voice mode hook samples
 * it: the answer's output level, what of it reaches the mic (a gain that moves by
 * sentence and by sample, a delay, a short tail), the room's noise, clicks, a
 * cough, typing beside the mic, and a person talking. The numbers are relative:
 * they compare one set of rules with another on the same rooms, and they are not
 * a measurement of any real room.
 */
import { VoiceActivity, type VoiceActivityOptions } from '../../../web/src/voice/voice-activity';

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

export interface RoomResult {
  runs: number;
  /** The answer alone for 20 s, with three clicks and a cough: runs where it was taken for the person. */
  selfInterrupted: number;
  /** The same while the person types for 5 s. */
  interruptedByTyping: number;
  /** The person talks over the answer for 3 s: runs where they were not heard within 2 s. */
  missed: number;
  /** How long after their first word they were heard (ms), in the runs they were. */
  heardAfterMs: number[];
  /** The take after a talk-over: runs where it reported no speech. */
  takeMissed: number;
  /** How long after their last word that take ended (ms). */
  endedAfterMs: number[];
}

/** The hook listens before the first answer, so the room is known when it starts. */
function listenThenAnswer(r: () => number, room: Room, rules: Rules): { act: VoiceActivity; now: number } {
  const act = new VoiceActivity(rules.listen);
  let now = 0;
  for (; now < 3000; now += STEP_MS) act.push(room.noise * (0.7 + r() * 0.6), now);
  act.reset(rules.bargeIn);
  return { act, now };
}

/** One room, one loudness of the person's voice, `runs` made-up answers. */
export function simulate(room: Room, talk: number, rules: Rules, runs: number, seed: number): RoomResult {
  const res: RoomResult = { runs, selfInterrupted: 0, interruptedByTyping: 0, missed: 0, heardAfterMs: [], takeMissed: 0, endedAfterMs: [] };
  for (let run = 0; run < runs; run++) {
    const r = seeded(seed * 7919 + run);
    const out = voice(r, 20000, 0.08 + r() * 0.17, [250, 600]);
    const echo = leaked(r, out, room);
    const noise = () => room.noise * (0.7 + r() * 0.6);
    const fed = (i: number) => (room.blind ? null : out.rms[i]!);
    const alone = (extra: Map<number, number>): boolean => {
      const { act, now: from } = listenThenAnswer(r, room, rules);
      for (let i = 0, now = from; i < out.rms.length; i++, now += STEP_MS) {
        if (act.push(mix(noise(), echo[i]!, extra.get(i) ?? 0), now, fed(i)) === 'speech-start') return true;
      }
      return false;
    };

    const bumps = new Map<number, number>();
    for (let k = 0; k < 3; k++) bumps.set(Math.floor(r() * out.rms.length), 0.2);
    const cough = Math.floor(20 + r() * (out.rms.length - 40));
    for (let k = 0; k < 4; k++) bumps.set(cough + k, 0.15);
    if (alone(bumps)) res.selfInterrupted++;

    const keys = new Map<number, number>();
    const first = Math.floor(40 + r() * 200);
    for (let i = first; i < first + 5000 / STEP_MS;) {
      const level = 0.05 + r() * 0.15;
      keys.set(i, level);
      if (r() < 0.3) keys.set(i + 1, level * 0.6);
      i += Math.max(2, Math.round(1000 / (5 + r() * 4) / STEP_MS + (r() - 0.5)));
    }
    if (alone(keys)) res.interruptedByTyping++;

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
    if (heardAt === null) res.missed++;
    else if (heardAt >= from) {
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
