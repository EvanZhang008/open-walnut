/**
 * One day of a busy server's search index, made up: how many passages the vector backfill embeds, and
 * whether its passes drain (2026-12-24). Sessions and tasks change on a virtual clock; the bodies come
 * from the real body builder, the passages from the real splitters (chunk.ts), and the walk is a model
 * of core/search/wiring.ts and lib/hybrid-search/index.ts backfillVectors (newest first, short docs
 * first, ten minutes between passes) over an embedder that only counts.
 *
 * The shape is the maintainer's Mac on 2026-12-23: 290 sessions with a turn that day, their turns in
 * rounds after a quiet spell of 10 min (2,310), 30 min (1,114), 60 min (730) and 180 min (483); about
 * 1,060 session upserts of 24 passages (40 the commonest) and 1,500 task upserts of 14; 700 passages
 * an hour while the model is there, which is 40 % of the time. What a turn says is not known from
 * numbers, so `turnScale` sweeps it (1: a user message of about 220 characters and one to three assistant
 * messages of about 420, footers aside). At every scale tried, a session past its window embeds 5 to 8
 * of its passages again at a write under the splitter of then, as a replay of 2026-10-25 found on real
 * ones (7 of 31, session-content-indexer.ts).
 *
 * No real conversation is read here. Run it for the table:
 *   bun tests/lib/passage-day-sim.ts
 */
import { createHash } from 'node:crypto';
import { buildIndexedContent } from '../../src/core/session-content-indexer.js';
import type { SessionHistoryMessage } from '../../src/core/history-parse.js';
import { passagesForDoc, passagesFromStart, type PassageSource } from '../../src/lib/hybrid-search/chunk.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export type SplitName = 'anchors' | 'from-start';

/** One write of a document to the index: its passages under each splitter. */
interface Version { at: number; doc: number; updatedAt: number; short: boolean; keys: Record<SplitName, string[]> }

export interface MadeUpDay {
  days: number;
  kinds: Array<'session' | 'task'>;
  first: Array<Record<SplitName, string[]>>;
  versions: Version[];
  /** Of the last day's writes, per splitter: lengths of the cover passages, characters the cap dropped. */
  shape: Record<SplitName, { lengths: number[]; dropped: number }>;
}

export interface SimOptions {
  split: SplitName;
  /** A doc of more than one passage waits until its last change is this old. 0: none waits. */
  settleMs: number;
  /** Share of the time the model is away. */
  away?: number;
  passagesPerHour?: number;
  /** Every ten minutes of a pass, the docs that rested since it went past them (rested-walk.ts). */
  rested?: boolean;
  /** Passages of old docs still to embed at the start. */
  backlog?: number;
  /** The index holds the vectors of the splitter before: every doc is laid out anew at its first change. */
  upgraded?: boolean;
}

export interface SimResult {
  /** Passages embedded, on the last day (as every number here). */
  embedded: number;
  /** The part of them that were a task's. */
  ofTasks: number;
  /** Passes that reached their end. */
  drains: number;
  /** Passages still missing at the end, and those of the old docs nobody touches. */
  left: number;
  leftOld: number;
  /** Hours from a doc's last change of the last day (of more than one passage, eight hours or more before its end) to
   *  its vectors, the middle one and the slowest tenth; one never done counts to the end. */
  waitP50: number;
  waitP90: number;
  /** Hours the passage worker was up: a pass with something to embed was open, and the model there. */
  workerHours: number;
  upserts: Record<'session' | 'task', { n: number; passages: number; same: number; held: number }>;
}

type Rng = () => number;
function generator(seed: number): Rng {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
}

const key = (t: string): string => createHash('sha1').update(t).digest('base64');

/** Sentences of made-up words, `chars` long or a little more. */
function prose(r: Rng, chars: number): string {
  let out = '';
  while (out.length < chars) {
    let w = '';
    for (let n = 2 + Math.floor(r() * 8); n > 0; n--) w += 'etaoinshrdlucmfwypvbgkqjxz'[Math.floor(r() ** 1.7 * 26)];
    out += (out ? ' ' : '') + w + (r() < 0.08 ? '.' : '');
  }
  return out;
}
/** Around `median`, with a long tail. */
const around = (r: Rng, median: number, spread = 0.8): number =>
  Math.round(median * Math.exp(spread * Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r())));

interface SimDoc {
  kind: 'session' | 'task';
  text(): PassageSource;
  change(at: number): void;
}

function sessionOf(r: Rng, turnScale: number): SimDoc {
  const messages: SessionHistoryMessage[] = [];
  const title = prose(r, 40);
  let summary = prose(r, around(r, 700));
  const say = (role: 'user' | 'assistant', chars: number, at: number): void => {
    const paras: string[] = [];
    for (let left = chars; left > 0;) { const n = Math.max(60, Math.min(left, around(r, 260))); paras.push(r() < 0.12 ? `## ${prose(r, 20)}` : prose(r, n)); left -= n; }
    messages.push({
      role, text: paras.join('\n\n'), timestamp: new Date(at).toISOString(),
      ...(role === 'assistant' && r() < 0.8 ? { tools: Array.from({ length: 1 + Math.floor(r() * 4) }, () => ({ name: 'Bash', input: { command: prose(r, 90) } })) } : {}),
    } as SessionHistoryMessage);
  };
  const turn = (at: number): void => {
    say('user', Math.min(3_000, around(r, 220 * turnScale)), at);
    for (let n = 1 + Math.floor(r() * 3); n > 0; n--) say('assistant', Math.min(4_000, around(r, 420 * turnScale)), at + 1_000);
  };
  // A fifth of the sessions at work are past the 50 KB body cap, a third begin that day.
  const kind = r();
  const start = kind < 0.2 ? 60_000 : kind < 0.55 ? 1 : r() * 25_000;
  let has = 0;
  for (let t = 0; has < start; t++) { const n = messages.length; turn(1_760_000_000_000 + t * 10 * MIN); for (const m of messages.slice(n)) has += (m.text ?? '').length; }
  return {
    kind: 'session',
    text: () => ({ title, summary, note: buildIndexedContent(messages.slice(-240)).body }),
    change: (at) => { turn(1_766_000_000_000 + at); if (r() < 0.05) summary = prose(r, around(r, 700)); },
  };
}

function taskOf(r: Rng): SimDoc {
  const title = prose(r, 50);
  let summary = prose(r, around(r, 600));
  const size = Math.min(70_000, around(r, 7_500, 1));
  const request = Array.from({ length: Math.ceil(size / 4_000) }, () => prose(r, around(r, 350)));
  const status = Array.from({ length: Math.ceil(size / 3_500) }, () => prose(r, around(r, 320)));
  const line = (): string => `- 2026-12-${10 + Math.floor(r() * 14)}: ${prose(r, around(r, 170))}`;
  const logLines: string[] = [];
  for (let n = 0; n < size * 0.5;) { const l = line(); logLines.push(l); n += l.length; }
  const plan: string[] = [];
  for (let n = 0; n < size * 0.25;) { const p = prose(r, around(r, 300)); plan.push(r() < 0.2 ? `### ${prose(r, 24)}\n${p}` : p); n += p.length; }
  const words: string[] = Array.from({ length: Math.ceil(size / 5_000) }, () => prose(r, around(r, 160)));
  return {
    kind: 'task',
    text: () => ({
      title, summary,
      note: ['## User Request', ...request, '## Status', ...status, '## Plan', ...plan, '## Log', logLines.join('\n'), ...words].join('\n\n'),
    }),
    change: () => {
      const what = r();
      if (what < 0.35) logLines.push(line());
      else if (what < 0.45) logLines.unshift(line());
      else if (what < 0.65) { status[0] = prose(r, around(r, 320)); if (r() < 0.5) summary = prose(r, around(r, 600)); }
      else if (what < 0.85) words.push(prose(r, around(r, 160)));
      else plan[Math.floor(r() * plan.length)] = prose(r, around(r, 300));
    },
  };
}

/** Times of a day's turns for `docs` docs: rounds after quiet spells in the measured counts, a few
 *  docs busier than the rest, and `within` more turns inside each round. */
function dayOf(r: Rng, docs: number, share: number, gaps: Array<[count: number, from: number, to: number]>, within: number): number[][] {
  const of: number[][] = Array.from({ length: docs }, () => []);
  for (const [count, from, to] of gaps) {
    for (let i = 0; i < Math.round(count * share); i++) of[Math.floor(r() ** 1.6 * docs)]!.push(from + r() * (to - from));
  }
  return of.map((list) => {
    for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [list[i], list[j]] = [list[j]!, list[i]!]; }
    const total = list.reduce((a, b) => a + b, 0);
    // More quiet than the day holds: the long spells shrink to what is left.
    const fit = total > 0.96 * DAY ? (0.96 * DAY) / total : 1;
    let at = r() * (DAY - total * fit);
    const times = [at];
    for (const gap of list) {
      for (let n = Math.floor(r() * 2 * within + 0.5); n > 0; n--) { at += r() * 4 * MIN; times.push(at); }
      at += gap * fit;
      times.push(at);
    }
    return times.filter((t) => t < DAY);
  });
}

/** `share`: of the docs and their changes (a test takes a sixth, and gives the model a sixth of its speed). */
export function makeUpDay(o: { turnScale?: number; days?: number; seed?: number; share?: number } = {}): MadeUpDay {
  const r = generator(o.seed ?? 20261223);
  const days = o.days ?? 2;
  const share = o.share ?? 1;
  const nSessions = Math.round(290 * share);
  const nTasks = Math.round(420 * share);
  const docs: SimDoc[] = [
    ...Array.from({ length: nSessions }, () => sessionOf(r, o.turnScale ?? 1)),
    ...Array.from({ length: nTasks }, () => taskOf(r)),
  ];
  const shape: MadeUpDay['shape'] = { anchors: { lengths: [], dropped: 0 }, 'from-start': { lengths: [], dropped: 0 } };
  const lastDay = (days - 1) * DAY;
  const keysOf = (d: SimDoc, at: number): { short: boolean; keys: Version['keys'] } => {
    const text = d.text();
    const keys = {} as Version['keys'];
    for (const [name, split] of [['anchors', passagesForDoc], ['from-start', passagesFromStart]] as const) {
      const { passages, droppedChars } = split(text, d.kind === 'session' ? { overflow: 'tail' } : {});
      keys[name] = passages.map(key);
      if (at < lastDay) continue;
      for (const p of passages.slice(1)) shape[name].lengths.push(p.length);
      shape[name].dropped += droppedChars;
    }
    return { short: (text.note ?? '').length <= 2_800, keys };
  };
  const first = docs.map((d) => keysOf(d, -1).keys);

  const events: Array<{ at: number; doc: number }> = [];
  for (let day = 0; day < days; day++) {
    const sessions = dayOf(r, nSessions, share, [[1196, 10 * MIN, 30 * MIN], [384, 30 * MIN, 60 * MIN], [247, HOUR, 3 * HOUR], [483 - 290, 3 * HOUR, 12 * HOUR]], 0.8);
    const tasks = dayOf(r, nTasks, share, [[620, 3 * MIN, 30 * MIN], [180, 30 * MIN, HOUR], [130, HOUR, 3 * HOUR], [200, 3 * HOUR, 12 * HOUR]], 0);
    [...sessions, ...tasks].forEach((times, doc) => { for (const t of times) events.push({ at: day * DAY + t, doc }); });
  }
  events.sort((a, b) => a.at - b.at);
  const versions: Version[] = [];
  const write = (at: number, doc: number, updatedAt: number): void => { versions.push({ at, doc, updatedAt, ...keysOf(docs[doc]!, at) }); };
  // A session's document at most every 30 minutes (wiring.ts SESSION_REEMBED_MIN_INTERVAL_MS).
  const waiting = new Map<number, number>();
  const lastSync = new Map<number, number>();
  const lastTurn = new Map<number, number>();
  const flush = (now: number): void => {
    for (const [doc, at] of [...waiting].sort((a, b) => a[1] - b[1])) {
      if (at > now) continue;
      waiting.delete(doc);
      lastSync.set(doc, at);
      write(at, doc, lastTurn.get(doc)!);
    }
  };
  for (const { at, doc } of events) {
    flush(at);
    docs[doc]!.change(at);
    lastTurn.set(doc, at);
    if (docs[doc]!.kind === 'task') write(at, doc, at);
    else if (!waiting.has(doc)) waiting.set(doc, Math.max(at + 2_000, (lastSync.get(doc) ?? -Infinity) + 30 * MIN));
  }
  flush(days * DAY);
  versions.sort((a, b) => a.at - b.at);
  return { days, kinds: docs.map((d) => d.kind), first, versions, shape };
}

/** The day's writes and the backfill's passes over them. */
export function runDay(day: MadeUpDay, o: SimOptions): SimResult {
  const perPassage = HOUR / (o.passagesPerHour ?? 700);
  const awayShare = o.away ?? 0.6;
  const end = day.days * DAY;
  const lastDay = end - DAY;
  interface State { keys: string[]; have: Set<string>; missing: number; updatedAt: number; short: boolean; past: boolean }
  const state = day.first.map((keys): State => ({
    keys: keys[o.split], have: new Set(keys[o.upgraded ? 'from-start' : o.split]), missing: 0, updatedAt: -1, short: false, past: false,
  }));
  // Old docs nobody touches, still to embed.
  for (let left = o.backlog ?? 0, i = 0; left > 0; left -= 20, i++) {
    state.push({ keys: Array.from({ length: 20 }, (_, k) => `old-${i}-${k}`), have: new Set(), missing: 20, updatedAt: -DAY - i, short: false, past: false });
  }
  const out: SimResult = {
    embedded: 0, ofTasks: 0, drains: 0, left: 0, leftOld: 0, waitP50: 0, waitP90: 0, workerHours: 0,
    upserts: { session: { n: 0, passages: 0, same: 0, held: 0 }, task: { n: 0, passages: 0, same: 0, held: 0 } },
  };
  let next = 0;
  /** Every write up to `now`. */
  const advance = (now: number): void => {
    for (; next < day.versions.length && day.versions[next]!.at <= now; next++) {
      const v = day.versions[next]!;
      const s = state[v.doc]!;
      const kind = day.kinds[v.doc]!;
      const keys = v.keys[o.split];
      if (v.at >= lastDay) {
        const was = new Set(s.keys);
        const u = out.upserts[kind];
        u.n++;
        u.passages += keys.length;
        u.same += keys.filter((k) => was.has(k)).length;
        u.held += keys.filter((k) => s.have.has(k)).length;
      }
      s.keys = keys;
      s.missing = keys.filter((k) => !s.have.has(k)).length;
      s.updatedAt = v.updatedAt;
      s.short = v.short;
      // A `spread` doc past the cap keeps what it stops showing; another keeps it until it is complete.
      s.past = kind === 'task' && keys.length >= 40;
      if (s.missing === 0 && !s.past) s.have = new Set(keys);
    }
  };

  const cycle = 2 * HOUR;
  const away = awayShare * cycle;
  const isAway = (t: number): boolean => t % cycle < away;
  const changing = (s: State, i: number, now: number): boolean =>
    o.settleMs > 0 && s.keys.length > 1 && now - s.updatedAt < o.settleMs && Math.floor(now / HOUR) % 24 !== i % 24;
  const doneAt = new Map<number, number>();
  type At = [number, number];
  const top = (): At => [Infinity, Infinity];
  let now = 0;
  while (now < end) {
    // One pass, newest first: short docs, then all.
    let ran = false;
    const beganAt = now;
    let restedDue = now + 10 * MIN;
    let restedAt = 0;
    let rested: At | null = null;
    for (const phase of ['short', 'all'] as const) {
      let cursor = top();
      while (now < end) {
        if (isAway(now)) { now += away - (now % cycle); advance(now); }
        if (o.rested && !rested && now >= restedDue) { rested = top(); restedAt = now; }
        const from: At = rested ?? cursor;
        let pick = -1;
        for (let i = 0; i < state.length; i++) {
          const s = state[i]!;
          if (s.missing === 0 || (!rested && phase === 'short' && !s.short)) continue;
          if (rested && s.updatedAt < beganAt - o.settleMs) continue;
          if (!(s.updatedAt < from[0] || (s.updatedAt === from[0] && i < from[1]))) continue;
          if (pick >= 0 && s.updatedAt <= state[pick]!.updatedAt) continue;
          if (changing(s, i, now)) continue;
          pick = i;
        }
        if (pick < 0) {
          if (!rested) break;
          rested = null;
          restedDue = now + Math.max(10 * MIN, now - restedAt);
          continue;
        }
        const s = state[pick]!;
        const { keys, updatedAt } = s;
        for (const k of keys) {
          if (s.keys !== keys || isAway(now) || now >= end) break;
          if (s.have.has(k)) continue;
          now += perPassage;
          ran = true;
          if (now >= lastDay) { out.embedded++; if (day.kinds[pick] === 'task') out.ofTasks++; out.workerHours += perPassage / HOUR; }
          s.have.add(k);
          advance(now);
        }
        s.missing = s.keys.filter((k) => !s.have.has(k)).length;
        if (s.missing === 0) { doneAt.set(pick, now); if (!s.past) s.have = new Set(s.keys); }
        // Changed meanwhile: its new text is above the walk, the next one takes it. The model gone
        // in the middle: on from here.
        if (s.keys !== keys || s.missing === 0) { if (rested) rested = [updatedAt, pick]; else cursor = [updatedAt, pick]; }
      }
    }
    if (now >= end) break;
    if (now >= lastDay) { out.drains++; if (ran) out.workerHours += 20_000 / HOUR; } // and the model's load
    now += 10 * MIN;
    advance(now);
  }
  advance(end);
  out.left = state.reduce((n, s) => n + s.missing, 0);
  out.leftOld = state.slice(day.first.length).reduce((n, s) => n + s.missing, 0);
  const waits: number[] = [];
  state.slice(0, day.first.length).forEach((s, i) => {
    if (s.updatedAt < lastDay || s.updatedAt > end - 8 * HOUR || s.keys.length < 2) return;
    if (s.missing > 0) waits.push((end - s.updatedAt) / HOUR);
    else if ((doneAt.get(i) ?? 0) > s.updatedAt) waits.push((doneAt.get(i)! - s.updatedAt) / HOUR);
  });
  waits.sort((x, y) => x - y);
  out.waitP50 = waits[Math.floor(waits.length * 0.5)] ?? 0;
  out.waitP90 = waits[Math.floor(waits.length * 0.9)] ?? 0;
  return out;
}

export function lengthsLine(lengths: readonly number[]): string {
  const l = [...lengths].sort((a, b) => a - b);
  const at = (q: number): number => l[Math.min(l.length - 1, Math.floor(q * l.length))]!;
  return `mean ${Math.round(l.reduce((a, b) => a + b, 0) / l.length)}, p5 ${at(0.05)}, p25 ${at(0.25)}, p50 ${at(0.5)}, p75 ${at(0.75)}, under 350: ${(100 * l.filter((n) => n < 350).length / l.length).toFixed(1)} %`;
}

const BACKLOG = 20_000;

/** The table (the header comment). */
function main(): void {
  const rows: Array<[string, Omit<SimOptions, 'away'>]> = [
    ['before', { split: 'from-start', settleMs: 0 }],
    ['anchors only', { split: 'anchors', settleMs: 0 }],
    ['waiting only', { split: 'from-start', settleMs: 60 * MIN }],
    ['anchors, 30 min', { split: 'anchors', settleMs: 30 * MIN }],
    ['anchors, 60 min', { split: 'anchors', settleMs: 60 * MIN }],
    ['anchors, 180 min', { split: 'anchors', settleMs: 180 * MIN }],
    // The index as it is on the day of the change: the older splitter's vectors, and old docs still to do.
    ['before, backlog', { split: 'from-start', settleMs: 0, backlog: BACKLOG }],
    ['new, backlog', { split: 'anchors', settleMs: 60 * MIN, backlog: BACKLOG, upgraded: true }],
    ['new and rested walk, backlog', { split: 'anchors', settleMs: 60 * MIN, backlog: BACKLOG, upgraded: true, rested: true }],
  ];
  const line = (cells: unknown[]): void => { process.stdout.write(`| ${cells.join(' | ')} |\n`); };
  line(['turns', 'rule', 'model away', 'embedded', 'passes ended', 'left', 'left, old', 'wait p50, h', 'wait p90, h', 'worker up, h', 'same, sessions', 'same, tasks']);
  line(Array.from({ length: 12 }, () => '---'));
  for (const turnScale of (process.argv[2] ?? '0.2,0.5,1').split(',').map(Number)) {
    const day = makeUpDay({ turnScale });
    for (const away of [0.6, 0]) {
      for (const [name, o] of rows) {
        const r = runDay(day, { ...o, away });
        const same = (k: 'session' | 'task'): string => `${(100 * r.upserts[k].same / r.upserts[k].passages).toFixed(0)} % of ${(r.upserts[k].passages / r.upserts[k].n).toFixed(0)}`;
        line([turnScale, name, `${away * 100} %`, r.embedded, r.drains, r.left, r.leftOld, r.waitP50.toFixed(1), r.waitP90.toFixed(1), r.workerHours.toFixed(1), same('session'), same('task')]);
      }
    }
    for (const name of ['from-start', 'anchors'] as const) process.stdout.write(`turns ${turnScale}, ${name}: ${lengthsLine(day.shape[name].lengths)}\n`);
  }
}
if (process.argv[1]?.endsWith('passage-day-sim.ts')) main();
