/**
 * What waits for a session's next message, as the chat's held-notes line reads it (experiment
 * held_notes_visible; GET /api/sessions/:id/held-notes). One store per session, shared by every
 * chat that shows it (Home's columns, the Org page, a Notes tab): one read, however many are mounted.
 *
 * A read happens when the first chat of a session mounts, when the server says that session's held
 * items changed (`session:held-notes-changed`, held-notices-store.ts heldChanged), on a reconnect,
 * and when the window comes back. Reads are coalesced (COALESCE_MS), one at a time per session (a
 * request meanwhile reads once more after it), and an answer is taken only when it is the newest
 * one asked for that store: a store a session switch dropped never takes a late answer.
 *
 * A list that cannot be read is never shown as "nothing waits" nor as the last answer: a replica's
 * needs_leader (the held notes live on the leader only) reads `unavailable: 'leader'`, a server
 * whose store cannot answer (held_notes_unavailable) `'unread'`, a list past the server's deadline
 * (held_notes_unavailable, why `timeout`) and any other failed read `'failed'` (the line offers
 * Retry), with no notes, until a read answers again.
 */
import { useSyncExternalStore } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { wsClient } from '@/api/ws';
import { fetchHeldNotes, type HeldNote } from '@/api/held-notes';
import { ApiError } from '@/api/api-error';
import { log } from '@/utils/log';

export const HELD_NOTES_EVENT = 'session:held-notes-changed';
export const COALESCE_MS = 250;

/** What the chat shows: the notes, or why they cannot be read now (then no notes). */
export interface HeldNotesView {
  notes: readonly HeldNote[];
  /** leader: a replica (they live on the leader); unread: the server's store could not answer; failed: this read failed. */
  unavailable: null | 'leader' | 'unread' | 'failed';
}

interface Entry {
  view: HeldNotesView;
  subs: number;
  listeners: Set<() => void>;
  inFlight: boolean;
  again: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  /** The newest read started, and the newest whose answer was taken. */
  asked: number;
  taken: number;
}

const EMPTY: HeldNotesView = { notes: [], unavailable: null };
const entries = new Map<string, Entry>();
let fetcher: (sessionId: string) => Promise<HeldNote[]> = fetchHeldNotes;
let wired = false;

function sameNotes(a: readonly HeldNote[], b: readonly HeldNote[]): boolean {
  return a.length === b.length && a.every((n, i) => n.key === b[i].key && n.mid === b[i].mid && n.title === b[i].title
    && n.at === b[i].at && n.from === b[i].from && n.why === b[i].why && n.goesAt === b[i].goesAt);
}

async function read(sessionId: string, e: Entry): Promise<void> {
  if (entries.get(sessionId) !== e) return;
  if (e.inFlight) { e.again = true; return; }
  e.inFlight = true;
  const mine = ++e.asked;
  try {
    let next: HeldNotesView;
    try {
      next = { notes: await fetcher(sessionId), unavailable: null };
    } catch (err) {
      const body = err instanceof ApiError ? err.body as { error?: { code?: unknown; why?: unknown }; code?: unknown } | undefined : undefined;
      const code = body?.error?.code ?? body?.code;
      // A list that took too long (why `timeout`) may answer on a retry: the line offers one.
      const unavailable = code === 'needs_leader' ? 'leader'
        : code === 'held_notes_unavailable' && body?.error?.why !== 'timeout' ? 'unread' : 'failed';
      log.warn('held-notes', 'held notes read failed', { sessionId, unavailable, error: err instanceof Error ? err.message : String(err) });
      next = { notes: EMPTY.notes, unavailable };
    }
    if (entries.get(sessionId) === e && mine > e.taken) {
      e.taken = mine;
      if (next.unavailable !== e.view.unavailable || !sameNotes(e.view.notes, next.notes)) {
        e.view = next;
        for (const l of e.listeners) l();
      }
    }
  } finally {
    e.inFlight = false;
    if (e.again && entries.get(sessionId) === e) { e.again = false; void read(sessionId, e); }
  }
}

/** Ask for a read of this session's list soon (coalesced); nothing when no chat shows it. */
export function requestHeldNotes(sessionId: string): void {
  const e = entries.get(sessionId);
  if (!e || e.timer) return;
  e.timer = setTimeout(() => { e.timer = null; void read(sessionId, e); }, COALESCE_MS);
}

const readAll = () => { for (const sid of entries.keys()) requestHeldNotes(sid); };

function wire(): void {
  if (wired) return;
  wired = true;
  wsClient.onEvent(HELD_NOTES_EVENT, (data: unknown) => {
    const sid = (data as { sessionId?: unknown } | null)?.sessionId;
    if (typeof sid === 'string') requestHeldNotes(sid);
  });
  wsClient.onEvent('_ws:reconnected', readAll);
  if (typeof window !== 'undefined') window.addEventListener('focus', readAll);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') readAll(); });
}

function subscribe(sessionId: string, listener: () => void): () => void {
  wire();
  let e = entries.get(sessionId);
  if (!e) {
    e = { view: EMPTY, subs: 0, listeners: new Set(), inFlight: false, again: false, timer: null, asked: 0, taken: 0 };
    entries.set(sessionId, e);
    void read(sessionId, e);
  }
  const entry = e;
  entry.subs++;
  entry.listeners.add(listener);
  return () => {
    entry.listeners.delete(listener);
    if (--entry.subs > 0) return;
    if (entry.timer) clearTimeout(entry.timer);
    if (entries.get(sessionId) === entry) entries.delete(sessionId);
  };
}

/** The held notes of `sessionId` (none for null), kept current while mounted. */
export function useHeldNotes(sessionId: string | null): HeldNotesView {
  const sub = useLeanCallback((l: () => void) => (sessionId ? subscribe(sessionId, l) : () => {}), [sessionId]);
  const snap = useLeanCallback(() => (sessionId ? entries.get(sessionId)?.view ?? EMPTY : EMPTY), [sessionId]);
  return useSyncExternalStore(sub, snap, snap);
}

/** Test seam: the reader, and a clean store. */
export function _setHeldNotesFetcher(fn: (sessionId: string) => Promise<HeldNote[]>): void { fetcher = fn; }
export function _resetHeldNotesStore(): void {
  for (const e of entries.values()) if (e.timer) clearTimeout(e.timer);
  entries.clear();
  fetcher = fetchHeldNotes;
}
