/**
 * The file of the starts asked while this Mac was away (`cache/asked-starts.json`, asked-starts.ts): each kept from
 * before its record's ack until it is known where its words are, and then what became of the ones the companion still
 * owes, until the companion heard that.
 *
 * One way out: drop, which asks where the words are (leader/start-late.ts WordsAt), as the companion's own book does.
 *
 * One start per task of each writer: a later ask replaces an earlier one not run yet (the caller was told "with these
 * start settings"). Not one the companion owes: each of those is somebody's own words, and stays beside the others,
 * in the order they came.
 */
import fs from 'node:fs';
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { log } from '../../logging/index.js';
import { writeJsonFile, writeTextFile } from '../../utils/fs.js';
import { askedStartArgs } from '../../lib/asked-start-args.js';
import { checkWordsAt, hasWords, type WordsAt } from '../leader/start-late.js';
import type { JournalActorLike } from './journal-actor.js';

export interface AskedStart {
  taskId: string;
  /** The journal it came from (a host key, or `companion`). */
  hostKey: string;
  opId: string;
  rev: number;
  /** task_start's arguments, without `id`. */
  args: Record<string, unknown>;
  actor?: JournalActorLike;
  /** Its host could not prove the asking session (lib/caller-unproven.ts): started as an outside caller. */
  unproven?: true;
  /** The host the asking session runs on, as the companion's gateway named it (a host's own record is its host). */
  callerHost?: string;
  /** The companion's: a start it made itself that got no answer (leader/starts-owed.ts); `person`: a person pressed it. */
  owed?: true;
  person?: true;
  /** Of an owed one: it went out there, and may have started. */
  sent?: true;
  /** Of an owed one: the task as its writer names it, and the session its op id makes there. */
  mintedId?: string;
  sid?: string;
  /** When it was asked (this Mac's clock), and kept here. */
  askedAt: number;
  keptAt: number;
  tries?: number;
}

/** What became of a start the companion owes, by the task's name there. */
export interface SettledStart { taskId: string; opId: string; in: 'session' | 'task' }
/** At most this many wait for the companion to read them: the oldest go, and its own bound ends theirs (starts-owed-pay.ts). */
const MAX_SETTLED = 200;

interface Book { starts: Map<string, AskedStart>; settled: SettledStart[] }

const fileOf = (): string => path.join(WALNUT_HOME, 'cache', 'asked-starts.json');
const keyOf = (s: Pick<AskedStart, 'taskId' | 'opId' | 'owed'>): string => (s.owed ? `${s.taskId}\n${s.opId}` : s.taskId);

let cache: Book | null = null;
/** Every read-change-write of the file runs one at a time. */
let chain: Promise<unknown> = Promise.resolve();

function locked<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

let loading: Promise<Book> | null = null;

/** The kept starts, read once from the file (off the event loop) and then kept in memory. Throws while it is there and cannot be read: whoever asks next reads it again. */
function load(): Promise<Book> {
  if (cache) return Promise.resolve(cache);
  loading ??= (async () => {
    const book: Book = { starts: new Map(), settled: [] };
    let text: string | null = null;
    try { text = await fs.promises.readFile(fileOf(), 'utf8'); } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
    }
    if (text !== null) {
      try {
        const raw = JSON.parse(text) as { starts?: Record<string, AskedStart>; settled?: SettledStart[] };
        // Keyed by the start's own task id, as drop and bump look it up (never the file's key).
        for (const s of Object.values(raw?.starts ?? {})) if (s && typeof s.taskId === 'string' && s.taskId) book.starts.set(keyOf(s), s);
        if (Array.isArray(raw?.settled)) book.settled = raw.settled.filter((s) => typeof s?.taskId === 'string' && typeof s.opId === 'string');
      } catch (err) {
        const aside = `${fileOf()}.unread-${Date.now()}`;
        await writeTextFile(aside, text);
        log.session.error('asked starts: the file could not be read; it is kept aside, and this starts with none', { aside, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return cache ??= book;
  })().finally(() => { loading = null; });
  return loading;
}

async function save(book: Book): Promise<void> {
  await fs.promises.mkdir(path.dirname(fileOf()), { recursive: true });
  await writeJsonFile(fileOf(), { v: 1, starts: Object.fromEntries(book.starts), ...(book.settled.length ? { settled: book.settled } : {}) }, { mode: 0o600, durable: true });
  cache = book;
}

/** One change of the starts, written before it counts. `to`: the change of a copy, and its answer; a null changes nothing. */
function change<T>(to: (starts: Map<string, AskedStart>, settled: SettledStart[]) => { answer: T } | null, none: T): Promise<T> {
  return locked(async () => {
    const book = await load();
    const next: Book = { starts: new Map(book.starts), settled: [...book.settled] };
    const r = to(next.starts, next.settled);
    if (!r) return none;
    next.settled = next.settled.slice(-MAX_SETTLED);
    await save(next);
    return r.answer;
  });
}

/** The starts kept here, waiting to run. */
export function askedStarts(): AskedStart[] {
  return cache ? [...cache.starts.values()] : [];
}
/** True once the file was read and none is kept. */
export const noneAsked = (): boolean => cache !== null && cache.starts.size === 0;

export const loadAskedStarts = async (): Promise<AskedStart[]> => [...(await load()).starts.values()];

/**
 * Keep one asked start (the drain's apply, before its ack). True when it replaced an earlier one of
 * the same task (a later ask's settings win: each caller was told its own would be used). Throws when
 * the file cannot be written: the drain retries the record, so it is never acked and lost.
 */
export function keepAskedStart(s: Omit<AskedStart, 'keptAt'>): Promise<boolean> {
  return change((starts) => {
    const have = starts.get(keyOf(s));
    starts.set(keyOf(s), { ...s, args: askedStartArgs(s.args), keptAt: have?.keptAt ?? Date.now() });
    return { answer: !!have };
  }, false);
}

/** The kept ask is still `s` (no later ask of its task replaced it meanwhile). */
const sameAsk = (a: AskedStart | undefined, s: AskedStart): boolean => !!a && a.opId === s.opId && a.rev === s.rev && a.hostKey === s.hostKey;

export const stillKept = async (s: AskedStart): Promise<boolean> => sameAsk((await load()).starts.get(keyOf(s)), s);

/** The one way out of a start that was run or is over: its words are `at`. False when a later ask of its task replaced it meanwhile (that one runs next). */
export function drop(s: AskedStart, at: WordsAt): Promise<boolean> {
  checkWordsAt(s.owed === true && hasWords(s.args), at);
  return change((starts, settled) => {
    if (!sameAsk(starts.get(keyOf(s)), s)) return null;
    starts.delete(keyOf(s));
    if (s.owed && (at.in === 'task' || at.in === 'session' || at.in === 'nothing said')) settled.push({ taskId: s.mintedId ?? s.taskId, opId: s.opId, in: at.in === 'task' ? 'task' : 'session' });
    return { answer: true };
  }, false);
}

/**
 * The companion called starts of a task off: its words are in a session or on the task there (`ops`, the ones it
 * names: leader/start-settle.ts), or the task was closed by the one who asked (asked up to `cutoff`).
 */
export function callOff(o: { taskId: string; hostKey: string; cutoff: number; ops?: readonly string[] }): Promise<boolean> {
  return change((starts) => {
    const gone = [...starts].filter(([, s]) => s.taskId === o.taskId && s.hostKey === o.hostKey && (o.ops ? o.ops.includes(s.opId) : s.askedAt <= o.cutoff));
    for (const [key] of gone) starts.delete(key);
    return gone.length ? { answer: true } : null;
  }, false);
}

/** Count a try of `s` that threw; 0 when a later ask replaced it (that one starts fresh). */
export function bump(ran: AskedStart): Promise<number> {
  return change((starts) => {
    const s = starts.get(keyOf(ran));
    if (!s || !sameAsk(s, ran)) return null;
    const tries = (s.tries ?? 0) + 1;
    starts.set(keyOf(ran), { ...s, tries });
    return { answer: tries };
  }, 0);
}

/** What became of the starts the companion owes, until it heard it (companion-journal-drain.ts). */
export const settledStarts = (): Promise<SettledStart[]> => load().then((b) => b.settled, () => []);
export function forgetSettled(told: readonly SettledStart[]): Promise<boolean> {
  const ops = new Set(told.map((s) => `${s.taskId}\n${s.opId}`));
  return change((_starts, settled) => {
    const left = settled.filter((s) => !ops.has(`${s.taskId}\n${s.opId}`));
    settled.splice(0, settled.length, ...left);
    return { answer: true };
  }, false).catch(() => false);
}

/** Tests only. */
export function _resetAskedStartsStoreForTesting(): void {
  cache = null;
  loading = null;
  chain = Promise.resolve();
}
