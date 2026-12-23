/**
 * What the reference cards know (experiment threads_ref_cards): where each asked id lives, gathered
 * from every row drawn in one tick into one request per chat (api/thread-refs.ts). A found id is kept
 * for the page; a click asks again once the answer is older than LOOK_AGAIN_MS (a thread moves and merges). A request that
 * failed is asked again while a drawn row still wants its ids: after RETRY_MS, and at once when the
 * server comes back. A row hears only of its own ids (refsStamp), so a lookup elsewhere draws nothing.
 */
import { fetchThreadRefs, THREAD_REFS_MAX, type ThreadRefRow } from '@/api/thread-refs';
import { wsClient } from '@/api/ws';
import { log } from '@/utils/log';

export const LOOK_AGAIN_MS = 30_000;
/** The waits between tries of a failed lookup; the last one repeats. */
export const RETRY_MS = [3_000, 10_000, 30_000, 120_000] as const;
/** An id no task held is asked again this often while a row draws it, then left: it may be filed a moment later. */
export const MISS_AGAIN_MS = [LOOK_AGAIN_MS, 120_000] as const;
const keyOf = (chat: string, id: string) => `${chat}\n${id}`;
let stamps = 0;
const kept = new Map<string, { row: ThreadRefRow; at: number; stamp: number }>();
const waiting = new Map<string, Promise<ThreadRefRow | null>>();
const queued = new Map<string, Map<string, (row: ThreadRefRow | null) => void>>();
/** The ids drawn rows want, by how many rows. */
const wanted = new Map<string, { chat: string; id: string; rows: number }>();
const relooked = new Set<string>();
const listeners = new Set<() => void>();
const tell = () => { for (const fn of [...listeners]) fn(); };

export const subscribeThreadRefs = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

/** Moves only when what is known of one of these ids moves. */
export const refsStamp = (chat: string, ids: readonly string[]): string => ids.map((id) => kept.get(keyOf(chat, id))?.stamp ?? 0).join();

export const threadRefOf = (chat: string, id: string): ThreadRefRow | undefined => kept.get(keyOf(chat, id))?.row;

function keep(chat: string, id: string, row: ThreadRefRow): void {
  const had = kept.get(keyOf(chat, id));
  const h = had?.row;
  const same = !!h && h.task_id === row.task_id && h.thread_id === row.thread_id && !!h.below === !!row.below && !!h.gone === !!row.gone;
  if (!same) { stamps += 1; relooked.delete(keyOf(chat, id)); }
  kept.set(keyOf(chat, id), { row: same ? h : row, at: Date.now(), stamp: same ? had!.stamp : stamps });
}

/** Where `id` lives, asked with every other id wanted in this tick; null: the request failed. `fresh`: asked whatever is kept. */
export function resolveThreadRef(chat: string, id: string, fresh = false): Promise<ThreadRefRow | null> {
  const key = keyOf(chat, id);
  const have = kept.get(key);
  if (have && !fresh && (have.row.task_id || have.row.gone || Date.now() - have.at <= LOOK_AGAIN_MS)) return Promise.resolve(have.row);
  const going = waiting.get(key);
  if (going) return going;
  let done!: (row: ThreadRefRow | null) => void;
  const p = new Promise<ThreadRefRow | null>((r) => { done = r; });
  waiting.set(key, p);
  let q = queued.get(chat);
  if (!q) { queued.set(chat, q = new Map()); queueMicrotask(() => void flush(chat)); }
  q.set(id, done);
  return p;
}

/** For his click: where `id` lives now, or where it was last known to when the server does not answer. */
export async function lookThreadRef(chat: string, id: string): Promise<ThreadRefRow | null> {
  const have = kept.get(keyOf(chat, id));
  return (await resolveThreadRef(chat, id, !!have && Date.now() - have.at > LOOK_AGAIN_MS)) ?? have?.row ?? null;
}

async function flush(chat: string): Promise<void> {
  const q = queued.get(chat);
  queued.delete(chat);
  if (!q) return;
  const ids = [...q.keys()];
  for (let i = 0; i < ids.length; i += THREAD_REFS_MAX) {
    const chunk = ids.slice(i, i + THREAD_REFS_MAX);
    let got: ThreadRefRow[] | null = null;
    try {
      got = await fetchThreadRefs(chunk, chat);
    } catch (err) {
      log.warn('thread-refs', 'thread reference lookup failed', { taskId: chat, count: chunk.length, error: err instanceof Error ? err.message : String(err) });
    }
    for (const id of chunk) {
      const row = got ? got.find((r) => r.id === id) ?? { id } : null;
      if (row) keep(chat, id, row);
      waiting.delete(keyOf(chat, id));
      q.get(id)!(row);
      if (row && !row.task_id && !row.gone) askMissAgain(chat, id);
    }
    if (got) { tries = 0; tell(); } else retryLater();
  }
}

const missed = new Map<string, number>();

function askMissAgain(chat: string, id: string): void {
  const key = keyOf(chat, id);
  const wait = MISS_AGAIN_MS[missed.get(key) ?? 0];
  if (wait === undefined || !wanted.has(key)) return;
  missed.set(key, (missed.get(key) ?? 0) + 1);
  setTimeout(() => { if (wanted.has(key)) void resolveThreadRef(chat, id, true); }, wait);
}

let tries = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let hearsServer = false;

function askWanted(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  for (const w of wanted.values()) if (!kept.has(keyOf(w.chat, w.id))) void resolveThreadRef(w.chat, w.id);
}

function retryLater(): void {
  if (timer) return;
  timer = setTimeout(askWanted, RETRY_MS[Math.min(tries, RETRY_MS.length - 1)]);
  tries += 1;
}

/** A drawn row wants these ids known, until the returned call. */
export function wantThreadRefs(chat: string, ids: readonly string[]): () => void {
  if (!hearsServer) { hearsServer = true; wsClient.onEvent('_ws:reconnected', () => { tries = 0; askWanted(); }); }
  for (const id of ids) {
    const key = keyOf(chat, id);
    const w = wanted.get(key);
    if (w) w.rows += 1; else wanted.set(key, { chat, id, rows: 1 });
    if (!kept.has(key)) void resolveThreadRef(chat, id);
  }
  return () => {
    for (const id of ids) {
      const w = wanted.get(keyOf(chat, id));
      if (w && (w.rows -= 1) <= 0) wanted.delete(keyOf(chat, id));
    }
  };
}

/** Its task's list was read and has no such thread: it moved or merged since. Looked up once for each answer. */
export function relookThreadRef(chat: string, id: string): void {
  const key = keyOf(chat, id);
  if (relooked.has(key)) return;
  relooked.add(key);
  void resolveThreadRef(chat, id, true);
}

/** Chat and thread, to the rows drawing a reference to it with each row's time: read once by a row as it is first drawn. */
const rows = new Map<string, Map<string, number>>();

/** The row `row` (at `at`, ms) draws a reference to `thread` in `chat`, until the returned call. */
export function putRefRow(chat: string, thread: string, row: string, at: number): () => void {
  const key = keyOf(chat, thread);
  let m = rows.get(key);
  if (!m) rows.set(key, m = new Map());
  m.set(row, at);
  return () => {
    m.delete(row);
    if (!m.size && rows.get(key) === m) rows.delete(key);
  };
}

/** Whether no row of this chat with a reference to `thread` is newer than `at`. */
export function isNewestRefRow(chat: string, thread: string, at: number): boolean {
  for (const other of rows.get(keyOf(chat, thread))?.values() ?? []) if (other > at) return false;
  return true;
}

/** The threads he opened under a row by a click, kept so a redrawn row shows them again (bounded). */
const picked = new Map<string, readonly string[]>();
const PICKED_ROWS_MAX = 200;
const NONE: readonly string[] = [];

export const pickedRefsOf = (row: string): readonly string[] => picked.get(row) ?? NONE;

function setPicked(row: string, ids: readonly string[]): void {
  picked.delete(row);
  if (ids.length) picked.set(row, ids);
  if (picked.size > PICKED_ROWS_MAX) picked.delete(picked.keys().next().value!);
  tell();
}

export function pickRef(row: string, id: string): void {
  if (!pickedRefsOf(row).includes(id)) setPicked(row, [...pickedRefsOf(row), id]);
}

export const unpickRef = (row: string, id: string): void => setPicked(row, pickedRefsOf(row).filter((x) => x !== id));

/** Test seam. */
export function resetThreadRefsForTest(): void {
  for (const m of [kept, waiting, queued, wanted, rows, picked]) m.clear();
  relooked.clear(); listeners.clear();
  if (timer) clearTimeout(timer);
  timer = null; tries = 0;
}
