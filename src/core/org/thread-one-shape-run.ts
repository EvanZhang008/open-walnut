/**
 * The one change of every stored thread to today's shape (thread-one-shape.ts), asked for by hand, never at a start:
 * first in numbers alone (`dry_run`), then written, and taken back node by node. The answer holds ids and numbers, never
 * a word of a thread.
 *
 * - A write follows a dry run of the last half hour, named by its time. A node changed since is counted anew; one that
 *   did not change and counts otherwise stops the whole write.
 * - Each node is copied first, as it is stored (database rows too), to org/threads-before-wip/, read back and compared.
 *   A copy is never written over. A node changed between its copy and its write begins again.
 * - A node is written whole or not at all, under the lock of every write, and only when every number adds up; then it is
 *   read back from the store and counted again.
 * - What was done to each node is kept in run.json there: a second run finds it done and changes nothing, a run cut short
 *   goes on where it stopped.
 * - Taken back, after a dry run of its own: each message that still is as this change left it is what it was before; what
 *   was written on since, and everything new, stays (takenBack).
 * - What is written is the stored threads with only those messages put anew, never what a reader makes of them: a thread or
 *   a message no reader takes stays as it is, and is named.
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { log } from '../../logging/index.js';
import { readJsonFile, writeJsonFile, writeTextFile } from '../../utils/fs.js';
import fs from 'node:fs/promises';
import { yieldLoopTurn } from '../task-store-load.js';
import { added, countThread, COUNTED, faultsOf, NO_COUNTS, same, shaped, takenBack, type Raw, type ShapeCounts, type ShapeFault } from './thread-one-shape.js';
import type { OrgThread } from './threads-model.js';
import { rewriteThreads, storedThreads, threadTaskIds } from './threads-store.js';
import type { Rewritten, StoredThreads } from './threads-sync.js';

/** What a caller did wrong, or what stopped a run before it wrote anything. */
export class ShapeRefused extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); this.name = 'ShapeRefused'; }
}

export const BEFORE_DIR = 'org/threads-before-wip';
export const DRY_RUN_MS = 30 * 60_000;
const follows = (named: string | undefined, dryAt: string, now: number): boolean => named === dryAt && now - Date.parse(dryAt) <= DRY_RUN_MS;
const dryRunFirst = (): ShapeRefused => new ShapeRefused(409, 'dry_run_first', 'Read the numbers first: send dry_run true, then its `at` as dry_run_at within 30 minutes.');
/** How often a node may change under a copy before it is left for the next run. */
const TRIES = 5;
const LISTED = 50;
const SLICE_MS = 20;
const STEPS = ['told'];

const dir = (): string => path.join(WALNUT_HOME, BEFORE_DIR);
const runFile = (): string => path.join(dir(), 'run.json');
const hashOf = (stored: unknown): string => crypto.createHash('sha256').update(JSON.stringify(stored)).digest('hex');

interface NodeDone { at: string; steps: string[]; copies: string[]; undone?: string }
interface Kept { version: 1; dry?: { at: string; nodes: Record<string, { hash: string; before: ShapeCounts }> }; /** The last dry run of the way back, and its nodes. */ backDry?: { at: string; nodes: string[] }; nodes: Record<string, NodeDone> }
const readKept = async (): Promise<Kept> => { const k = await readJsonFile<Partial<Kept> | null>(runFile(), null, { readErrors: 'throw' }); return { version: 1, ...(k?.dry ? { dry: k.dry } : {}), ...(k?.backDry ? { backDry: k.backDry } : {}), nodes: k?.nodes ?? {} }; };
const keep = (k: Kept): Promise<void> => writeJsonFile(runFile(), k, { durable: true });

export interface ThreadRef { node: string; thread: string }
export interface MessageRef extends ThreadRef { reply: string }
export interface NotAdding extends ShapeFault { node: string; thread?: string }
interface Listed<T> { count: number; first: T[]; more: number }
const listed = <T,>(xs: readonly T[]): Listed<T> => ({ count: xs.length, first: xs.slice(0, LISTED), more: Math.max(0, xs.length - LISTED) });

export interface ShapeReport {
  dry_run: boolean; at: string; ms: number; backup: string; steps: string[];
  nodes: { all: number; to_write: number; written: number; done_before: number; refused: number; skipped: number };
  before: ShapeCounts; after: ShapeCounts;
  handed_back: Listed<MessageRef>; handled_by_a_mark: Listed<MessageRef>; not_adding_up: Listed<NotAdding>;
  /** Threads no reader takes: they stay as stored. */
  no_reader: Listed<ThreadRef>;
  /** Nodes the dry run did not count: not written. */
  skipped: Listed<string>;
}
export interface BackReport {
  dry_run: boolean; at: string; ms: number; nodes: { all: number; taken_back: number; none: number };
  messages: { back: number; kept_as_now: number }; threads_gone_since: number; before: ShapeCounts; after: ShapeCounts;
}

interface Worked { stored: unknown; hash: string; next: Rewritten; before: ShapeCounts; after: ShapeCounts; back: MessageRef[]; marked: MessageRef[]; unread: ThreadRef[]; faults: NotAdding[]; wrote?: true }
/** Before each node: a server that stops, or hands its home over, writes no more of it; the next run goes on from there. */
function notStopping(): void { if (homeWritesStopped()) throw new ShapeRefused(503, 'stopping', 'This server is stopping: run it again when it is back. What was written stays, and is not made twice.'); }
const threadsIn = (stored: unknown): Raw[] => { const t = (stored as { threads?: unknown } | null)?.threads; return Array.isArray(t) ? t as Raw[] : []; };
const idOf = (t: unknown): string => String((t as { id?: unknown } | null)?.id);
/** `f` over each, the loop let go between them: a node of hundreds of threads never holds it for all. */
async function sliced<T>(xs: readonly T[], f: (x: T) => void): Promise<void> {
  let since = performance.now();
  for (const x of xs) {
    if (performance.now() - since > SLICE_MS) { await yieldLoopTurn(); since = performance.now(); }
    f(x);
  }
}
/** One stored thread as a reader takes it; none when it takes it not at all. */
const readBy = (read: StoredThreads['read'], t: unknown): OrgThread | undefined => { try { return read(t); } catch { return undefined; } };

/** One node brought to today's shape, in memory: the stored threads, those that change put anew. null: its file or rows cannot be read. */
async function work(node: string, now: number): Promise<Worked | null> {
  let is: StoredThreads;
  // Why is never told: a parser's own words can hold a piece of the text.
  try { is = await storedThreads(node); } catch { return null; }
  const threads: unknown[] = [], ids = new Set<string>();
  const out: Worked = { stored: is.stored, hash: hashOf(is.stored), next: { file: { ...(is.stored as object | null), threads }, ids }, before: NO_COUNTS, after: NO_COUNTS, back: [], marked: [], unread: [], faults: [] };
  await sliced(threadsIn(is.stored), (kept) => {
    const t = readBy(is.read, kept), at = { node, thread: idOf(kept) };
    if (!t) out.unread.push(at);
    const before = countThread(kept, t, now), { made, changes, back, marked } = shaped(kept, t);
    const after = changes ? countThread(made, readBy(is.read, made), now) : before;
    if (changes) { ids.add(at.thread); out.faults.push(...faultsOf(kept, made, back, before, after).map((f) => ({ ...at, ...f }))); }
    if (back) out.back.push({ ...at, reply: back });
    if (marked) out.marked.push({ ...at, reply: marked });
    out.before = added(out.before, before); out.after = added(out.after, after);
    threads.push(changes ? made : kept);
  });
  await yieldLoopTurn();
  return out;
}

/** The node as stored, kept beside the store: the name of the copy, one that was there with the same text or a new one. */
async function copied(node: string, stored: unknown, hash: string): Promise<string> {
  for (let n = 1; ; n++) {
    const name = n === 1 ? `${node}.json` : `${node}.${n}.json`, file = path.join(dir(), name);
    // Any error but "no such file" stops the run: a copy that cannot be read just now is a copy, never written over.
    const there = await readJsonFile<unknown>(file, undefined, { readErrors: 'throw' });
    if (there !== undefined && hashOf(there) !== hash) continue;
    if (there === undefined) {
      await fs.mkdir(dir(), { recursive: true });
      await writeTextFile(file, JSON.stringify(stored), { durable: true });
      if (hashOf(await readJsonFile<unknown>(file, undefined, { readErrors: 'throw' })) !== hash) throw new Error(`The copy of ${node} does not read back as it was.`);
    }
    return name;
  }
}

/** What happens beside a node's write, in a test: a session that writes, a stop. */
let atWrite: ((side: 'before' | 'after', node: string) => Promise<void>) | null = null;
export const _atNodeWriteForTesting = (fn: typeof atWrite): void => { atWrite = fn; };

/** One node copied, written and read back; what it was and is, or why it was left as it is. */
async function writeOne(node: string, now: number, noted: (copy: string) => Promise<void>): Promise<Worked | string> {
  for (let i = 0; i < TRIES; i++) {
    const w = await work(node, now);
    if (!w) return UNREADABLE;
    if (threadsIn(w.stored).length) await noted(await copied(node, w.stored, w.hash));
    if (w.faults.length || !w.next.ids.size) return w;
    let moved = false;
    await atWrite?.('before', node);
    await rewriteThreads(node, (stored) => { moved = hashOf(stored) !== w.hash; return moved ? null : w.next; });
    await atWrite?.('after', node);
    if (moved) continue;
    // Counted from the store again. A thread a session wrote on since is that write's: it was counted as this one left it.
    const { stored, read } = await storedThreads(node);
    const kept = new Map(threadsIn(stored).map((t) => [idOf(t), t]));
    w.after = NO_COUNTS;
    await sliced(threadsIn(w.next.file), (t) => {
      const is = kept.get(idOf(t)), asLeft = !!is && is.updatedAt === t.updatedAt;
      if (asLeft && !same(is, t)) w.faults.push({ node, thread: idOf(t), what: 'stored otherwise than written' });
      const left = asLeft ? is : t;
      w.after = added(w.after, countThread(left, readBy(read, left), now));
    });
    w.wrote = true;
    return w;
  }
  return 'it kept changing under its copy';
}
const UNREADABLE = 'its threads cannot be read';

let running: Promise<unknown> | null = null;
let last: ShapeReport | BackReport | { failed: string } | null = null;
/** One at a time; `last` is kept for a caller whose wait ran out. */
function alone<T extends ShapeReport | BackReport>(run: () => Promise<T>): Promise<T> {
  if (running) throw new ShapeRefused(409, 'running', 'A run is under way: GET /api/v1/org/threads-one-shape says when it is done.');
  const p = run().then((r) => { last = r; return r; }, (err: unknown) => { last = { failed: err instanceof Error ? err.message : String(err) }; throw err; }).finally(() => { running = null; });
  running = p.catch(() => undefined);
  return p;
}
export const oneShapeState = (): { running: boolean; report: typeof last } => ({ running: !!running, report: last });

export const runOneShape = (o: { dryRun?: boolean; dryRunAt?: string; nodes?: readonly string[]; by?: string } = {}): Promise<ShapeReport> => alone(async () => {
  const t0 = Date.now(), at = new Date(t0).toISOString(), kept = await readKept();
  const all = (await threadTaskIds()).sort();
  let nodes = o.nodes?.length ? all.filter((n) => o.nodes!.includes(n)) : all;
  let skipped: string[] = [];
  const unknown = o.nodes?.filter((n) => !all.includes(n)) ?? [];
  if (unknown.length) throw new ShapeRefused(404, 'unknown_node', `No threads are kept for: ${unknown.slice(0, LISTED).join(', ')}`);
  const dry = kept.dry;
  if (!o.dryRun) {
    if (!dry || !follows(o.dryRunAt, dry.at, t0)) throw dryRunFirst();
    // Only what its numbers were read of: a dry run of one node allows no write of another.
    skipped = nodes.filter((n) => !dry.nodes[n]);
    nodes = nodes.filter((n) => dry.nodes[n]);
    // The same text must count the same, or what the numbers said is not what would be written.
    for (const n of nodes) {
      const was = dry.nodes[n]!;
      const w = await work(n, Date.parse(dry.at));
      if (w && w.hash === was.hash && COUNTED.some((k) => w.before[k] !== was.before[k])) throw new ShapeRefused(409, 'counts_moved', `The numbers of ${n} moved with nothing written on it: nothing was written. Make a new dry run.`);
    }
  }
  const out: ShapeReport = { dry_run: !!o.dryRun, at, ms: 0, backup: BEFORE_DIR, steps: STEPS, nodes: { all: nodes.length, to_write: 0, written: 0, done_before: 0, refused: 0, skipped: skipped.length }, before: NO_COUNTS, after: NO_COUNTS, handed_back: listed([]), handled_by_a_mark: listed([]), not_adding_up: listed([]), no_reader: listed([]), skipped: listed(skipped) };
  const noReader: ThreadRef[] = [], back: MessageRef[] = [], marked: MessageRef[] = [], faults: NotAdding[] = [];
  const counted: NonNullable<Kept['dry']>['nodes'] = {};
  for (const n of nodes) {
    notStopping();
    const done = kept.nodes[n];
    const over = !!done && !done.undone && STEPS.every((s) => done.steps.includes(s));
    const copies = [...(done?.copies ?? [])];
    const w = over || o.dryRun ? await work(n, t0) : await writeOne(n, t0, async (c) => {
      if (copies.includes(c)) return;
      copies.push(c);
      // Before the write, so a run cut short between the two leaves the way back known.
      kept.nodes[n] = { at, steps: [], copies };
      await keep(kept);
    });
    if (!w || typeof w === 'string') { out.nodes.refused++; faults.push({ node: n, what: w || UNREADABLE }); continue; }
    noReader.push(...w.unread);
    counted[n] = { hash: w.hash, before: w.before };
    out.before = added(out.before, w.before);
    // Done once: words an older server or phone wrote since are read right as they are.
    if (over) { out.nodes.done_before++; out.after = added(out.after, w.before); continue; }
    faults.push(...w.faults);
    if (w.faults.length && !w.wrote) { out.nodes.refused++; out.after = added(out.after, w.before); continue; }
    out.after = added(out.after, w.after);
    back.push(...w.back); marked.push(...w.marked);
    if (w.next.ids.size) out.nodes.to_write++;
    if (o.dryRun) continue;
    if (w.next.ids.size) out.nodes.written++;
    kept.nodes[n] = { at, steps: [...STEPS], copies };
    await keep(kept);
  }
  if (o.dryRun) { await fs.mkdir(dir(), { recursive: true }); await keep({ ...kept, dry: { at, nodes: counted } }); }
  out.handed_back = listed(back); out.handled_by_a_mark = listed(marked); out.not_adding_up = listed(faults); out.no_reader = listed(noReader); out.ms = Date.now() - t0;
  log.task.info('org threads: brought to one shape', { by: o.by, dryRun: out.dry_run, ...out.nodes, handedBack: back.length, notAdding: faults.length, ms: out.ms });
  return out;
});

/** Those nodes (`all`: every one written) with what the change did taken back. */
export const takeOneShapeBack = (which: readonly string[] | 'all', o: { dryRun?: boolean; dryRunAt?: string; by?: string } = {}): Promise<BackReport> => alone(async () => {
  const t0 = Date.now(), at = new Date(t0).toISOString(), kept = await readKept();
  const done = Object.keys(kept.nodes).filter((n) => !kept.nodes[n]!.undone && kept.nodes[n]!.copies.length);
  let nodes = which === 'all' ? done : [...new Set(which)];
  const never = nodes.filter((n) => !done.includes(n));
  if (never.length) throw new ShapeRefused(404, 'nothing_to_take_back', `Never written, or taken back already: ${never.slice(0, LISTED).join(', ')}`);
  if (!o.dryRun) {
    const dry = kept.backDry;
    if (!dry || !follows(o.dryRunAt, dry.at, t0) || (which !== 'all' && nodes.some((n) => !dry.nodes.includes(n)))) throw dryRunFirst();
    nodes = nodes.filter((n) => dry.nodes.includes(n));
  }
  const out: BackReport = { dry_run: !!o.dryRun, at, ms: 0, nodes: { all: nodes.length, taken_back: 0, none: 0 }, messages: { back: 0, kept_as_now: 0 }, threads_gone_since: 0, before: NO_COUNTS, after: NO_COUNTS };
  for (const n of nodes) {
    notStopping();
    // The newest copy first: of two, the older is what the node was before the run that was cut short.
    const { stored: isNow, read } = await storedThreads(n);
    const steps: Array<Map<string, { was: Raw; made: Raw }>> = [];
    for (const name of [...kept.nodes[n]!.copies].reverse()) {
      const stored = await readJsonFile<unknown>(path.join(dir(), name), null, { readErrors: 'throw' });
      if (!threadsIn(stored).length) throw new Error(`The copy ${name} cannot be read: ${n} is as it was.`);
      const step = new Map<string, { was: Raw; made: Raw }>();
      await sliced(threadsIn(stored), (t) => { step.set(idOf(t), { was: t, made: shaped(t, readBy(read, t)).made }); });
      steps.push(step);
    }
    let moved = { back: 0, kept: 0 }, gone = 0, counts = { before: NO_COUNTS, after: NO_COUNTS };
    const undo = (stored: unknown): Rewritten | null => {
      moved = { back: 0, kept: 0 }; counts = { before: NO_COUNTS, after: NO_COUNTS };
      const there = new Set(threadsIn(stored).map(idOf)), ids = new Set<string>();
      gone = [...(steps.at(-1)?.keys() ?? [])].filter((id) => !there.has(id)).length;
      const threads = threadsIn(stored).map((t) => {
        let thread = t;
        for (const s of steps) { const x = s.get(idOf(t)); if (!x) continue; const r = takenBack(thread, x.was, x.made); if (r.back) { thread = r.thread; ids.add(idOf(t)); } moved.back += r.back; moved.kept += r.kept; }
        const before = countThread(t, readBy(read, t), t0);
        counts = { before: added(counts.before, before), after: added(counts.after, thread === t ? before : countThread(thread, readBy(read, thread), t0)) };
        return thread;
      });
      return ids.size ? { file: { ...(stored as object), threads }, ids } : null;
    };
    if (o.dryRun) undo(isNow); else {
      await rewriteThreads(n, undo);
      kept.nodes[n] = { ...kept.nodes[n]!, undone: at };
      await keep(kept);
    }
    if (moved.back) out.nodes.taken_back++; else out.nodes.none++;
    out.messages.back += moved.back; out.messages.kept_as_now += moved.kept; out.threads_gone_since += gone;
    out.before = added(out.before, counts.before); out.after = added(out.after, counts.after);
    await yieldLoopTurn();
  }
  if (o.dryRun) { await fs.mkdir(dir(), { recursive: true }); await keep({ ...kept, backDry: { at, nodes } }); }
  out.ms = Date.now() - t0;
  log.task.info('org threads: one shape taken back', { by: o.by, dryRun: out.dry_run, ...out.nodes, ...out.messages, ms: out.ms });
  return out;
});
