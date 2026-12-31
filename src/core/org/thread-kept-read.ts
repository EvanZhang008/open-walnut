/**
 * What an answer may carry of the threads a task keeps private, for the task that reads it (thread-kept-from.ts has who
 * has them). Every answer to an agent passes `keptOut` once at the exit (web/middleware/kept-exit.ts), judged by
 * structure alone, never by comparing words: an object whose id names a thread kept from the reader becomes that id and
 * the one sentence; an object whose id names a task whose threads are kept from it (the private task, a task below it)
 * keeps its own fields but loses those Walnut fills from its threads (its status's words, its questions, its threads);
 * a map keyed by such an id the same. A pointer of the reader's own (a move or merge that left its node) keeps its own
 * fields, and what it names of where it went follows the same rule. Without this, every list, status row and search
 * that copies a thread's words carries them to a task the thread was never handed to.
 *
 * The sentences Walnut writes itself (a note to a session, a refusal, a line) carry no id to judge by: each is composed
 * with its reader handed in (keptNodeFrom). The reader of a request is the calling session's own task, never an id it
 * types; he on his page reads everything (web/routes/thread-kept-gate.ts readerOf).
 *
 * The rule knows a thread's words only by an id beside them. These shapes would pass whole, and no route or event sends
 * a thread's words in them now; a writer who adds one names the thread or task by a key listed below: a map from a kept
 * task's id to a string or to an object with `text`, `{taskId, title, body, message}`, `{from_thread, text}`.
 */
import { log } from '../../logging/index.js';
import { keptWords } from './thread-kept-from.js';

/** The threads and tasks kept from one reader, read before its answer is written. */
export interface KeptIndex {
  /** The task that reads ('' for a session Walnut cannot place). */
  reader: string;
  /** Tasks whose threads are kept from it. */
  nodes: ReadonlySet<string>;
  /** The records on those tasks kept from it: their threads (but one handed to the reader) and what a move or merge left there. */
  threads: ReadonlySet<string>;
  /** What a move or merge left on the reader's own task: its own record, whose fields it keeps whatever id it bears. */
  own: ReadonlySet<string>;
  /** Tasks in `nodes` whose threads cannot be read now: which of their threads are kept is known only as last read, if at all. */
  unread?: ReadonlySet<string>;
  /** While `unread` has one: the threads known not to be kept (the reader's own, those handed to it); any other is shown as kept (uncheckedWords). */
  known?: ReadonlySet<string>;
}

/**
 * What stands for a thread Walnut cannot place while a private task's threads cannot be read (KeptIndex.unread): its id
 * and this sentence, as for a kept one. No answer is refused for it: a write that was stored answers with its id, so
 * nobody sends it again, and a list goes out without the few it cannot place.
 */
export const uncheckedWords = (id: string): string => `Walnut could not check whether thread ${id} is private; read it again later.`;

type File = Awaited<ReturnType<typeof import('./threads-store.js').readThreads>>;
interface Kinds { real: Array<{ id: string; tasks: readonly string[] }>; left: string[] }
/** Each task's records by kind, kept with its parse (the store hands one object per version): an unchanged task is not read again. */
const byKind = new WeakMap<File, Kinds>();
function kindsOf(file: File): Kinds {
  let k = byKind.get(file);
  if (!k) {
    k = { real: [], left: [] };
    for (const t of file.threads) (t.movedTo || t.mergedInto ? k.left.push(t.id) : k.real.push({ id: t.id, tasks: t.tasks ?? [] }));
    byKind.set(file, k);
  }
  return k;
}

/**
 * Each task's records as last read right. One task whose threads cannot be read must not stop every agent's work: while
 * they cannot, the index takes what was read last, and names the task in KeptIndex.unread, as a thread opened after
 * that read may still be in a copy elsewhere (search, a ledger): a thread it cannot place is shown as kept (uncheckedWords).
 */
const lastRight = new Map<string, Kinds>();
/** The tasks whose unreadable threads were logged: once each, until they read right again, not once per call. */
const told = new Set<string>();
async function kindsNow(node: string): Promise<{ kinds: Kinds | null; now: boolean }> {
  try {
    const kinds = kindsOf(await (await import('./threads-store.js')).readThreads(node));
    lastRight.set(node, kinds);
    if (told.delete(node)) log.task.info('private threads: the threads of a task read right again', { taskId: node });
    return { kinds, now: true };
  } catch (err) {
    const kinds = lastRight.get(node) ?? null;
    if (!told.has(node)) {
      told.add(node);
      log.task.warn('private threads: the threads of a task did not read; its last read stands in, and a thread it cannot place is shown as kept', { taskId: node, lastRead: !!kinds, error: err instanceof Error ? err.message : String(err) });
    }
    return { kinds, now: false };
  }
}

/**
 * Each reader's index, kept while what it is made of stands: the task list (one list per version of the store: the
 * private marks, who is below whom), every stored write of threads (threads-sync.ts threadsWritten: a thread opened,
 * handed, moved), and at most KEEP_MS, for a file changed outside the server that no write counts and a task whose
 * threads read again. Without it every event to a program's socket and every agent call read every private task's
 * threads (2 to 3 ms on the database, up to 100 ms on files, per event).
 */
const KEEP_MS = 5_000;
const KEPT_MAX = 256;
const keptIx = new Map<string, { list: readonly unknown[]; writes: number; at: number; ix: Promise<KeptIndex | null> }>();
let stores: Promise<[typeof import('./org-store.js'), typeof import('./threads-sync.js')]> | undefined;

/**
 * The index for `reader`, or null when nothing is kept from it (Main; nothing private). A task whose threads cannot be
 * read now counts with its last read and in `unread` (kindsNow): never as a task with no threads.
 */
export async function keptIndexFor(reader: string): Promise<KeptIndex | null> {
  const [{ orgTaskView }, { threadsWritten }] = await (stores ??= Promise.all([import('./org-store.js'), import('./threads-sync.js')]));
  const tasks = await orgTaskView(), writes = threadsWritten(), at = Date.now();
  const hit = keptIx.get(reader);
  if (hit && hit.list === tasks && hit.writes === writes && at - hit.at < KEEP_MS) return hit.ix;
  const ix = indexOf(reader, tasks);
  keptIx.delete(reader);
  keptIx.set(reader, { list: tasks, writes, at, ix });
  if (keptIx.size > KEPT_MAX) keptIx.delete(keptIx.keys().next().value!);
  // A failed read is never kept: the next call reads again.
  ix.catch(() => { if (keptIx.get(reader)?.ix === ix) keptIx.delete(reader); });
  return ix;
}

/** Every kept index forgotten: a test that breaks a store underneath, which no write counts. */
export function _forgetKeptIndexForTests(): void { keptIx.clear(); }

async function indexOf(reader: string, tasks: Awaited<ReturnType<typeof import('./org-store.js').orgTaskView>>): Promise<KeptIndex | null> {
  if (reader) {
    const { isMainAgentTask } = await import('./main-stays-active.js');
    if (isMainAgentTask(tasks.find((t) => t.id === reader))) return null;
  }
  const kept = await (await import('./thread-popup.js')).keptFromViewer(reader);
  const nodes = new Set<string>();
  for (const t of tasks) if (t.id !== reader && kept(t.id)) nodes.add(t.id);
  if (!nodes.size) return null;
  const threads = new Set<string>(), unread = new Set<string>(), handed: string[] = [];
  for (const node of nodes) {
    const { kinds, now } = await kindsNow(node);
    if (!now) unread.add(node);
    for (const t of kinds?.real ?? []) (t.tasks.includes(reader) ? handed.push(t.id) : threads.add(t.id));
    for (const id of kinds?.left ?? []) threads.add(id);
  }
  const mine = reader ? (await kindsNow(reader)).kinds : null;
  const own = new Set(mine?.left ?? []);
  if (!unread.size) return { reader, nodes, threads, own };
  return { reader, nodes, threads, own, unread, known: new Set([...handed, ...own, ...(mine?.real.map((t) => t.id) ?? [])]) };
}

/** The status fields that carry no words: what a task whose threads are kept from the reader still shows of its status. */
const STATUS_WORDLESS: ReadonlySet<string> = new Set(['state', 'work', 'kind', 'source', 'at', 'stale', 'category', 'working', 'carriesOn', 'transient', 'checkedAt']);
/** The fields Walnut fills from a task's threads, on a task's record or a row about it (asks, children, same-ask folds). */
const FROM_THREADS: ReadonlySet<string> = new Set(['ask', 'ask_more', 'asks', 'threads', 'sameAsk', 'lines', 'line', 'options', 'choices', 'reply', 'latest', 'tldr', 'question', 'why', 'waitingOn', 'now', 'next', 'summary']);
/** A task's own report: what it shows of it carries no words either, as a task asks him its threads' questions there too. */
const REPORT_KEYS: ReadonlySet<string> = new Set(['status_report', 'report']);
/** The keys that name a thread, then a task, on an object. */
const THREAD_KEYS = ['id', 'thread_id', 'threadId', 'thread', 'into'] as const;
const TASK_KEYS = ['id', 'task_id', 'taskId', 'task', 'node'] as const;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
/** A record that left its node (a move's pointer, a merge's record): its own fields, and where it went judged apart. */
const isPointer = (o: Obj): boolean => isObj(o.movedTo) || isObj(o.mergedInto);

/** The id and the one sentence that stand for a kept thread. */
function standIn(o: Obj, id: string, words = keptWords(id)): Obj {
  const out: Obj = {};
  for (const k of THREAD_KEYS) {
    const v = o[k];
    if (typeof v === 'string') out[k] = v;
    else if (isObj(v)) out[k] = Object.fromEntries((['id', 'threadId'] as const).filter((n) => typeof v[n] === 'string').map((n) => [n, v[n]]));
  }
  // The tasks it names are ids too, no words: where it lives, which the reader may be told.
  for (const k of TASK_KEYS) if (typeof o[k] === 'string' && !(k in out)) out[k] = o[k];
  return { ...out, kept_private: words };
}

/**
 * What stands where a kept task's threads were left out of an answer: that they are private, how many when the answer
 * listed them, and how to learn more. Without it a list read as complete (a count of open threads and no threads, and
 * "nothing more to do").
 */
export const keptListWords = (task: string, n?: number): string =>
  `Task ${task} keeps its threads private: ${n === undefined ? 'what they hold is' : `${n} of them ${n === 1 ? 'is' : 'are'}`} not shown here. To learn more, ask that task with task_send.`;
/** The same for search results left out (isHitOnKept). */
export const keptHitsWords = (n: number): string =>
  `${n} ${n === 1 ? 'result is' : 'results are'} in threads their tasks keep private, not shown here. To learn more, ask that task with task_send.`;

const said = (v: unknown): boolean => (Array.isArray(v) ? v.length > 0 : isObj(v) ? Object.keys(v).length > 0 : typeof v === 'string' ? v.trim() !== '' : v !== undefined && v !== null);

/** `o`, a record about task `task` whose threads are kept from the reader, without what Walnut filled from them, and saying so (keptListWords). */
function wordless(o: Obj, task: string): Obj {
  const out: Obj = {};
  let cut = false;
  for (const [k, v] of Object.entries(o)) {
    if (FROM_THREADS.has(k)) { cut ||= said(v); continue; }
    if ((k === 'user_status' || REPORT_KEYS.has(k)) && isObj(v)) {
      cut ||= Object.entries(v).some(([f, x]) => !STATUS_WORDLESS.has(f) && said(x));
      out[k] = Object.fromEntries(Object.entries(v).filter(([f]) => STATUS_WORDLESS.has(f)));
    } else out[k] = v;
  }
  if (cut) out.kept_private = keptListWords(task, Array.isArray(o.threads) ? o.threads.length : undefined);
  return out;
}

/** The thread a value names when it is an object about one, kept from the reader. */
function keptThreadOf(o: Obj, ix: KeptIndex): string | undefined {
  for (const k of THREAD_KEYS) {
    const v = o[k];
    if (typeof v === 'string' && ix.threads.has(v)) return v;
    // Words beside a thread it names as an object ({thread: {id}, text}) are about that thread too.
    if (k !== 'id' && isObj(v)) for (const n of ['id', 'threadId'] as const) { const x = v[n]; if (typeof x === 'string' && ix.threads.has(x)) return x; }
  }
  return undefined;
}
/** Whether `o` is a record about a task whose threads are kept from the reader. A thread's own record that names its task is not: it is judged as a thread (one handed to the reader stays whole). */
function keptNodeOf(o: Obj, ix: KeptIndex): string | undefined {
  if (typeof o.id === 'string' && o.id.startsWith('th-')) return undefined;
  for (const k of TASK_KEYS) { const v = o[k]; if (typeof v === 'string' && ix.nodes.has(v)) return v; }
  return undefined;
}

/** A search hit (core/search.ts: `type: 'thread'` with the thread it found) on a thread kept from the reader. */
const isHitOnKept = (v: unknown, ix: KeptIndex): boolean => isObj(v) && v.type === 'thread' && isObj(v.thread) && !!(keptThreadOf(v.thread, ix) ?? unplacedOf(v.thread, ix, true));

/** The thread `o` names that Walnut cannot place while a private task's threads cannot be read (KeptIndex.unread). */
function unplaced(id: unknown, ix: KeptIndex): boolean {
  return typeof id === 'string' && id.startsWith('th-') && !ix.threads.has(id) && !ix.known!.has(id);
}
/** Whether `o` carries more than ids: a thread named with nothing beside it tells nothing of its words. */
const IDS_ONLY: ReadonlySet<string> = new Set([...THREAD_KEYS, ...TASK_KEYS]);
/**
 * The thread Walnut cannot place that `o` carries words of (more than ids beside it), while KeptIndex.unread has one.
 * `named`: `o` only names the thread its holder's words are about (a search hit's `thread`).
 */
function unplacedOf(o: Obj, ix: KeptIndex, named = false): string | undefined {
  if (!ix.unread?.size || (!named && !Object.keys(o).some((k) => !IDS_ONLY.has(k)))) return undefined;
  for (const k of THREAD_KEYS) {
    const v = o[k];
    if (unplaced(v, ix)) return v as string;
    if (k !== 'id' && isObj(v)) for (const n of ['id', 'threadId'] as const) if (unplaced(v[n], ix)) return v[n] as string;
  }
  return undefined;
}

/** How many values one exit walked, for the cost check (tests/core/org/thread-kept-read.test.ts). */
let walked = 0;
export const keptWalked = (): number => walked;

function walk(v: unknown, ix: KeptIndex, depth: number): unknown {
  walked++;
  if (depth > 64 || !v || typeof v !== 'object') return v;
  if (Array.isArray(v)) {
    let out: unknown[] | null = null;
    for (let i = 0; i < v.length; i++) {
      // A search hit on a kept thread is left out whole: a stand-in would still tell what words it holds.
      if (isHitOnKept(v[i], ix)) { out ??= v.slice(0, i); continue; }
      const next = walk(v[i], ix, depth + 1);
      if (out) out.push(next);
      else if (next !== v[i]) (out = v.slice(0, i)).push(next);
    }
    return out ?? v;
  }
  let o = v as Obj;
  // The reader's own record of a thread that left its task keeps its fields; any other record about a kept thread is its id.
  if (!(isPointer(o) && typeof o.id === 'string' && ix.own.has(o.id))) {
    const thread = keptThreadOf(o, ix);
    if (thread) return standIn(o, thread);
    const unsure = unplacedOf(o, ix);
    if (unsure) return standIn(o, unsure, uncheckedWords(unsure));
  }
  const node = keptNodeOf(o, ix);
  if (node) o = wordless(o, node);
  // A status that leaves its ask to such a task (its fold, same-ask.ts foldWords) says that ask in its wait: the id alone.
  else if (isObj(o.sameAsk) && keptNodeOf(o.sameAsk, ix) && typeof o.waitingOn === 'string') o = { ...o, waitingOn: `the same decision, asked in task ${String(o.sameAsk.id)}, whose threads are kept private` };
  let out: Obj | null = o === v ? null : o;
  for (const [k, x] of Object.entries(o)) {
    let next: unknown;
    // A map keyed by an id: its value is about that thread or task.
    if (ix.threads.has(k)) next = isObj(x) ? standIn({ id: k }, k) : typeof x === 'string' || Array.isArray(x) ? keptWords(k) : x;
    else if (ix.unread?.size && unplaced(k, ix) && (isObj(x) || typeof x === 'string' || Array.isArray(x))) next = isObj(x) ? standIn({ id: k }, k, uncheckedWords(k)) : uncheckedWords(k);
    else if (ix.nodes.has(k) && isObj(x)) next = walk(wordless(x, k), ix, depth + 1);
    else if (ix.nodes.has(k) && Array.isArray(x)) next = walk(x.filter((e) => typeof e !== 'string').map((e) => (isObj(e) ? wordless(e, k) : e)), ix, depth + 1);
    else next = walk(x, ix, depth + 1);
    if (next !== x) (out ??= { ...o })[k] = next;
    // Search results left out of a list here: the object that holds the list says how many (keptHitsWords).
    const hits = Array.isArray(x) ? x.filter((e) => isHitOnKept(e, ix)).length : 0;
    if (hits) { const cur = out ?? o; (out ??= { ...o }).kept_private = [cur.kept_private, keptHitsWords(hits)].filter(Boolean).join(' '); }
  }
  // What a pointer says of the thread it went into (`went`: that thread's words) goes with where it went.
  if (isPointer(o) && (out ?? o).went !== undefined) {
    const cur = out ?? o, to = ((isObj(cur.mergedInto) && cur.mergedInto) || cur.movedTo) as Obj;
    if (typeof to.kept_private === 'string' || keptNodeOf(to, ix) || (o.mergedInto && ix.threads.has(String((o.mergedInto as Obj).id)))) {
      const { went: _went, ...rest } = cur;
      return rest;
    }
  }
  return out ?? o;
}

/** `body` as the reader of `ix` may have it: the same object when nothing in it is kept. Pure. */
export function keptOut<T>(body: T, ix: KeptIndex | null): T {
  return ix ? walk(body, ix, 0) as T : body;
}
