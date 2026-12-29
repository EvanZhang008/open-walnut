/**
 * The way back of the one change of older threads, written down (org/threads-before-wip/made/, one file beside each copy):
 * every thread a step changed, as that step left it, and which messages it joined. Taken back is read from here, never
 * made again by the step's code, so a step's code may change or go and what it did can still be undone. Any step: it is
 * known by its name alone. The files hold what the copies hold and stay on this machine; every answer is ids and numbers.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { readJsonFile, writeTextFile } from '../../utils/fs.js';
import { asLeft, isRaw, refOf, repliesIn, same, withHeads, type Joined, type Raw } from './thread-one-shape.js';

/** A step on one copy: the threads it changed, by their key in the node. None: it changed nothing. */
export interface Stage { step: string; threads: Record<string, { made: Raw; joined: readonly Joined[] }> }
interface Written { version: 1; /** Of which text of the copy. */ copy: string; stages: Stage[] }
/** One step on one thread, for takenBack. */
export interface Undo { step: string; was: Raw; made: Raw; joined: readonly Joined[] }

const fileOf = (dir: string, name: string): string => path.join(dir, 'made', name);

/** What was written down for the copy `name`, whose text is `hash`; null when it was not, or of another text. */
export async function readStages(dir: string, name: string, hash: string): Promise<Stage[] | null> {
  const w = await readJsonFile<Written | null>(fileOf(dir, name), null, { readErrors: 'throw' });
  return w?.copy === hash && Array.isArray(w.stages) ? w.stages : null;
}

/** Written down and read back. `order`: every step's name, the first made first. A step made on the same copy again takes the place of its older one. */
export async function writeStages(dir: string, name: string, hash: string, stages: readonly Stage[], order: readonly string[]): Promise<void> {
  const had = await readStages(dir, name, hash) ?? [], made = new Set(stages.map((s) => s.step));
  const all = [...had.filter((s) => !made.has(s.step)), ...stages].sort((a, b) => order.indexOf(a.step) - order.indexOf(b.step));
  await fs.mkdir(path.join(dir, 'made'), { recursive: true });
  await writeTextFile(fileOf(dir, name), JSON.stringify({ version: 1, copy: hash, stages: all } satisfies Written), { durable: true });
  if (!same(await readStages(dir, name, hash), JSON.parse(JSON.stringify(all)))) throw new Error(`The way back of ${name} does not read back as it was written.`);
}

/** Each step on the thread `key` of a copy, the first first: what it was before the step and after. */
export function undosOf(kept: Raw, key: string, stages: readonly Stage[]): Undo[] {
  let was = kept;
  return stages.flatMap(({ step, threads }) => { const t = threads[key]; if (!t) return []; const u = { step, was, made: t.made, joined: t.joined }; was = t.made; return [u]; });
}

/** Why a message is not as the way back says. All but the last speak of a way back that may be wrong. */
export const UNLIKE = ['joined away, and still there', 'gone, and not written down', 'gone before the next copy, and not written down', 'as it was before the change', 'not there any more', 'written on since'] as const;
export type Unlike = (typeof UNLIKE)[number];
/** Those that say a message is not on its node: it may stand on another. */
export const NOT_HERE: ReadonlySet<Unlike> = new Set<Unlike>(['gone, and not written down', 'gone before the next copy, and not written down', 'not there any more']);

/** The messages of the node on a thread, found by id, else by where they stand and their name: an older one got its id only later. */
interface Placed { ref: string; at: string; r: Raw }
const placed = (t: Raw): Placed[] => { const out: Placed[] = []; withHeads(t, (h) => { for (const r of repliesIn(h)) out.push({ ref: refOf(r), at: JSON.stringify([h.id ?? null, r.name ?? null]), r }); return h; }); return out; };
type Find = (x: Placed) => Raw | undefined;
const finder = (all: readonly Placed[]): Find => {
  const ids = new Map<unknown, Raw>(), places = new Map<string, Raw>();
  for (const x of all) { if (x.r.id !== undefined) ids.set(x.r.id, x.r); places.set(x.at, x.r); } 
  return (x) => { const byId = x.r.id === undefined ? undefined : ids.get(x.r.id), there = places.get(x.at); return byId ?? (there && (there.id === undefined || x.r.id === undefined) ? there : undefined); };
};

/** Every message of the node in these threads, for one that only moved to another thread is not gone, nor one that is a thread's first post now. */
export const messagesIn = (threads: readonly unknown[]): Find => finder(threads.filter(isRaw).flatMap((t) => [...placed(t), ...(isRaw(t.opener) && typeof t.opener.id === 'string' ? [{ ref: t.opener.id, at: `first ${t.opener.id}`, r: t.opener }] : [])]));

/**
 * The thread `now` beside what its copies (the oldest first) and the way back say of it: each message of the node that is
 * otherwise, with why. `node`: messagesIn of the node today.
 */
export function unlikeNow(now: Raw, copies: ReadonlyArray<{ kept: Raw; undos: readonly Undo[] }>, node: Find): Array<{ reply: string; what: Unlike }> {
  const want = new Map<string, { x: Placed; made: Raw | null }>(), is = finder(placed(now)), out: Array<{ reply: string; what: Unlike }> = [];
  for (const { undos } of copies) for (const u of undos) {
    const made = finder(placed(u.made));
    for (const x of placed(u.was)) { const m = made(x); if (!m || !same(x.r, m)) want.set(x.ref, { x, made: m ?? null }); }
    const was = finder(placed(u.was));
    for (const x of placed(u.made)) if (!was(x)) want.set(x.ref, { x, made: x.r });
  }
  const tell = (reply: string, what: Unlike): void => { out.push({ reply, what }); };
  for (const [ref, { x, made }] of want) {
    const r = is(x);
    if (!made) { if (r) tell(ref, 'joined away, and still there'); } else if (!r) { if (!node(x)) tell(ref, 'not there any more'); } else if (!asLeft(r, made)) tell(ref, same(r, x.r) ? 'as it was before the change' : 'written on since');
  }
  // Of every copy: what an earlier step joined stands on an earlier one. Gone before the next copy, a session may have taken it too.
  const gone = new Map<string, Unlike>();
  copies.forEach(({ kept }, i) => {
    const next = copies[i + 1], then = next && finder(placed(next.kept));
    for (const x of placed(kept)) if (!want.has(x.ref) && !is(x) && !node(x)) gone.set(x.ref, then && !then(x) ? 'gone before the next copy, and not written down' : 'gone, and not written down');
  });
  gone.forEach((what, ref) => { tell(ref, what); });
  return out;
}
