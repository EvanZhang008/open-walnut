import { fetchSessionSupervision, setSessionSupervision, terminateSession, type SessionSupervision } from '@/api/sessions';
import { isBrowserNetworkMessage, readErrorWords } from '@/utils/operation-error-words';
import { sessionReplaced } from '@/stores/session-status-store';
import { keepEqual } from '@/utils/keep-equal';
import { pageHiddenSince } from '@/api/read-lifecycle';
import { runWhenVisible } from '@/utils/page-visibility';
import { processIsLive } from '@/utils/session-status';

export interface SupervisionSnapshot {
  value: SessionSupervision | null;
  error: string | null;
  loading: boolean;
  unavailable: boolean;
  /** The last read failed because Walnut itself did not answer (a restart, a crash). */
  unreachable?: boolean;
  writing: boolean;
  stopping: boolean;
  stopPending: boolean;
  requestedEnabled: boolean | null;
}

const EMPTY: SupervisionSnapshot = {
  value: null, error: null, loading: true, unavailable: false, writing: false,
  stopping: false, stopPending: false, requestedEnabled: null,
};

interface Entry {
  snapshot: SupervisionSnapshot;
  listeners: Set<() => void>;
  /** Mounted readers, on show or not (the hidden Home page): they keep the last state, never a poll. */
  holds: number;
  revision: number;
  read: Promise<void> | null;
  refreshAgain: boolean;
  actionError: string | null;
  /** The poll's next read, POLL_MS after the last read ended (null: no subscriber). */
  timer: ReturnType<typeof setTimeout> | null;
  /** What the last session event that asked for a read said of the process (statusClass; null: none, or one with no status). */
  askedClass: string | null;
  /** A session event asked for the next read (refreshSessionSupervisionSoon), not the poll. */
  eventAsked: boolean;
  /** When the reads started failing after a good one (0: they do not). */
  failingSince: number;
  retry: ReturnType<typeof setTimeout> | null;
  /** A read asked for by a session event, waiting for the rest of its burst (refreshSessionSupervisionSoon). */
  soon: ReturnType<typeof setTimeout> | null;
}

/**
 * A read that fails right after a good one is most often the server restarting
 * for a deploy: the last value stays shown and the read is asked again quickly,
 * and only a failure that lasts this long reads as unavailable. 2026-11-03: every
 * deploy flashed "Recovery status unavailable / Failed to fetch" on each open
 * session for the few seconds the server was down.
 */
export const READ_FAILURE_GRACE_MS = 8_000;
const READ_RETRY_MS = 1_500;
/**
 * A send changes a session's status three or four times within a second (queued, running,
 * idle), and each change was a read of its own (2026-11-16: four a send). One read
 * for the burst, once it has gone quiet this long.
 */
const EVENT_REREAD_MS = 250;
/**
 * The poll: a read this long after the last read ended, whatever asked for that one. A fixed
 * interval also read in the middle of a send's own reads (2026-12-12: a third read
 * in a send's window, on a loaded runner).
 */
const POLL_MS = 15_000;

const entries = new Map<string, Entry>();

class StaleSupervisionRead extends Error {
  constructor(readonly value: SessionSupervision) { super('The host did not answer'); }
}

function entryFor(sid: string): Entry {
  let entry = entries.get(sid);
  if (!entry) {
    entry = { snapshot: EMPTY, listeners: new Set(), holds: 0, revision: 0, read: null, refreshAgain: false, actionError: null, timer: null, askedClass: null, eventAsked: false, failingSince: 0, retry: null, soon: null };
    entries.set(sid, entry);
  }
  return entry;
}

/** A read that answers what the panel already shows (the 15 s poll, mostly) tells no one: each
 *  open session panel drew again for every poll of every session (2026-11-25). */
function publish(entry: Entry, patch: Partial<SupervisionSnapshot>): void {
  const next = keepEqual(entry.snapshot, { ...entry.snapshot, ...patch });
  if (next === entry.snapshot) return;
  entry.snapshot = next;
  for (const listener of entry.listeners) listener();
}

function release(sid: string, entry: Entry): void {
  if (!entry.listeners.size && !entry.holds && !entry.read && !entry.snapshot.writing && entries.get(sid) === entry) entries.delete(sid);
}

export function getSessionSupervision(sid: string): SupervisionSnapshot {
  return entries.get(sid)?.snapshot ?? EMPTY;
}

/** The poll's next read, POLL_MS from now, while someone subscribes (a hidden page skips its turn). */
function armPoll(sid: string, entry: Entry): void {
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = null;
  if (!entry.listeners.size) return;
  entry.timer = setTimeout(() => {
    entry.timer = null;
    if (typeof document === 'undefined' || document.visibilityState === 'visible') void refreshSessionSupervision(sid);
    else armPoll(sid, entry);
  }, POLL_MS);
}

export function subscribeSessionSupervision(sid: string, listener: () => void): () => void {
  const entry = entryFor(sid);
  entry.listeners.add(listener);
  if (!entry.timer && !entry.read) {
    armPoll(sid, entry);
    void refreshSessionSupervision(sid);
  }
  return () => {
    entry.listeners.delete(listener);
    if (!entry.listeners.size) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = null;
      if (entry.retry) clearTimeout(entry.retry);
      entry.retry = null;
      if (entry.soon) clearTimeout(entry.soon);
      entry.soon = null;
      entry.eventAsked = false;
      release(sid, entry);
    }
  };
}

/**
 * Keeps a session's last state while a reader is mounted, with no poll, no retry and no
 * notification. A reader off its page (the hidden Home page) holds without subscribing, so what
 * it showed (a stop still pending) is there when it comes back and subscribes, which reads at
 * once if no one else polls. Subscribers (their polls) are untouched by holds.
 */
export function holdSessionSupervision(sid: string): () => void {
  const entry = entryFor(sid);
  entry.holds += 1;
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    entry.holds -= 1;
    release(sid, entry);
  };
}

/**
 * Whether a process status change can change nothing of `value`: its host answered, automatic
 * recovery is off and no stop is in flight. Then only a write (this page's, or another device's,
 * which the poll reads) changes it; the process going from running to idle to stopped does not.
 */
function statusChangesNothing(value: SessionSupervision | null): boolean {
  return !!value && value.available && !value.stale && !value.supervision?.enabled && !value.stopRequest;
}

/**
 * What a process status says about the process that supervision can change on. A live process
 * going from running to idle and back (a turn starting or ending) changes nothing the read
 * answers: the host's recovery state follows whether the process is alive and its crons, on the
 * host's own 30 s check (daemon-cron-runtime.ts), and the stop request a stop. So running and idle
 * are one class; stopped, and any other status, its own. An error is never one class with
 * anything (null: it always asks).
 */
function statusClass(status: string): string | null {
  if (status === 'error') return null;
  return processIsLive(status) ? 'live' : status;
}

/**
 * Whether the last answer is one that will not last: the read failed or timed out, the host did not
 * answer (stale), or its link is down (`startup` 'unavailable'). The next status event may be the
 * host back, so none is deduped. A host with no recovery at all (`startup` 'on-demand', not a
 * service) is not transient: it stays so until that host is set up again.
 */
function answerIsTransient(snapshot: SupervisionSnapshot): boolean {
  const value = snapshot.value;
  return snapshot.unavailable || !!value?.stale || (!!value && !value.available && value.startup === 'unavailable');
}

/** How a snapshot has status events judged: skipped (recovery off), never deduped (transient), or by class. */
function eventGate(snapshot: SupervisionSnapshot): string {
  return answerIsTransient(snapshot) ? 'transient' : statusChangesNothing(snapshot.value) ? 'skip' : 'class';
}

/** The stop request state the shown answer has (null: none). */
function shownStopState(snapshot: SupervisionSnapshot): string | null {
  return snapshot.value?.stopRequest?.state ?? null;
}

/**
 * A read for a session event: one for a burst of them (EVENT_REREAD_MS), only while someone reads.
 * Asked by what the event says, never by when it comes:
 * - `stopState`, the session's stop request state the event carries (null: none; undefined: the
 *   event says nothing of a stop): one other than the shown answer's always asks. 2026-12-13: a stop asked, withdrawn or failed
 *   from another device comes as a status event whose process status did not change.
 * - `status`, the process status: one of the class the last asking event's was says nothing new
 *   (statusClass), however long after it comes. 2026-12-12: a send's end came as `idle` then
 *   `stopped` 252 ms apart, or as two or three `stopped` events, each a read beside the one for
 *   `running`. Nor does a status change of a session whose recovery is off (statusChangesNothing),
 *   unless it is an error; a skipped event leaves the last asked class as it was.
 * - An error, an event with no status (a reconnect, a host back) and any event while the last
 *   answer is transient (answerIsTransient) always ask.
 */
export function refreshSessionSupervisionSoon(sid: string, status?: string, stopState?: string | null): void {
  const entry = entries.get(sid);
  if (!entry?.listeners.size) return;
  const asked = status === undefined ? null : statusClass(status);
  const news = (stopState !== undefined && stopState !== shownStopState(entry.snapshot)) || answerIsTransient(entry.snapshot);
  if (!news && asked !== null) {
    if (statusChangesNothing(entry.snapshot.value)) return;
    if (asked === entry.askedClass) return;
  }
  entry.askedClass = asked;
  entry.eventAsked = true;
  if (entry.soon) clearTimeout(entry.soon);
  entry.soon = setTimeout(() => {
    entry.soon = null;
    // Replaced while the read waited (its record is gone): the bar follows the new id.
    if (entry.listeners.size && !sessionReplaced(sid)) void refreshSessionSupervision(sid);
  }, EVENT_REREAD_MS);
}

export function refreshSessionSupervision(sid: string): Promise<void> {
  const entry = entryFor(sid);
  if (entry.snapshot.writing || entry.read) {
    entry.refreshAgain = true;
    return entry.read ?? Promise.resolve();
  }
  const revision = entry.revision;
  entry.refreshAgain = false;
  // An answer no session event asked for (the poll: another device turned recovery on or off, the
  // host's link went or came back) that changes how events are judged (eventGate) makes the next
  // status news, whatever the last asked: the events between were judged by the old answer. One an
  // event asked for keeps that event's class.
  const byEvent = entry.eventAsked;
  entry.eventAsked = false;
  const gateBefore = eventGate(entry.snapshot);
  const askedAt = Date.now();
  entry.read = (async () => {
    try {
      const value = await fetchSessionSupervision(sid);
      // The host did not answer this read and the server sent the last state it
      // confirmed: a failed read, held through the same grace, never live state.
      if (value.stale) throw new StaleSupervisionRead(value);
      entry.failingSince = 0;
      if (entry.revision === revision) {
        publish(entry, { value, loading: false, unavailable: false, unreachable: false, error: entry.actionError, stopPending: value.stopRequest?.state === 'pending' });
      }
    } catch (error) {
      const now = Date.now();
      // The answers of a page nobody sees come late, whatever the server and the host do (read-lifecycle.ts): a page
      // loaded while hidden said "Recovery status unavailable" over the chat to the person coming back to it. Asked
      // again as he is back, and that read counts.
      if ((error as { name?: unknown } | null)?.name === 'TimeoutError' && pageHiddenSince(askedAt)) {
        runWhenVisible(`session-supervision:${sid}`, () => { if (entries.get(sid) === entry && entry.listeners.size) void refreshSessionSupervision(sid); });
        return;
      }
      if (!entry.failingSince) entry.failingSince = now;
      const held = !!entry.snapshot.value && !entry.snapshot.unavailable && now - entry.failingSince < READ_FAILURE_GRACE_MS;
      if (held) {
        if (!entry.retry && entry.listeners.size) {
          entry.retry = setTimeout(() => { entry.retry = null; void refreshSessionSupervision(sid); }, READ_RETRY_MS);
        }
      } else if (entry.revision === revision) {
        if (error instanceof StaleSupervisionRead) {
          // Its title already says the status is unavailable; the last state stays readable under it.
          publish(entry, { value: error.value, loading: false, unavailable: true, error: entry.actionError, stopPending: error.value.stopRequest?.state === 'pending' });
        } else {
          const message = error instanceof Error ? error.message : String(error);
          // Walnut itself did not answer: plain words, never the browser's "Load failed".
          publish(entry, { loading: false, unavailable: true, unreachable: isBrowserNetworkMessage(message), error: entry.actionError ?? readErrorWords(message) });
        }
      }
    } finally {
      if (!byEvent && eventGate(entry.snapshot) !== gateBefore) entry.askedClass = null;
      entry.read = null;
      armPoll(sid, entry);
      if (entry.refreshAgain && entry.listeners.size && !entry.snapshot.writing) void refreshSessionSupervision(sid);
      release(sid, entry);
    }
  })();
  return entry.read;
}

export async function changeSessionSupervision(sid: string, enabled: boolean): Promise<void> {
  const entry = entryFor(sid);
  if (entry.snapshot.writing) return;
  entry.revision += 1;
  entry.actionError = null;
  // What this page changed makes the next status event news again, whatever the last one asked.
  entry.askedClass = null;
  publish(entry, { writing: true, requestedEnabled: enabled, error: null });
  try {
    const value = await setSessionSupervision(sid, enabled);
    publish(entry, { value, loading: false, unavailable: false, stopPending: value.stopRequest?.state === 'pending' });
  } catch (error) {
    entry.actionError = error instanceof Error ? error.message : String(error);
    publish(entry, { error: entry.actionError });
  } finally {
    publish(entry, { writing: false, requestedEnabled: null });
    if (entry.refreshAgain && entry.listeners.size) void refreshSessionSupervision(sid);
    release(sid, entry);
  }
}

/**
 * Does this refusal of a stop ask the person to confirm it? Only the refusal of a session that
 * owns scheduled jobs does (409 cron_owner): the stop goes again with force once they agree. Any
 * other refusal is only said, in the words the stop's error line already shows: a confirm box for
 * it would send the same stop again with force, which that refusal never asked for (2026-12-25: a
 * stop refused because the machine that runs the session was still starting it opened the box
 * "Stop session and automatic recovery?" over the panel).
 */
export function stopNeedsConfirm(error: unknown): boolean {
  const refusal = error as { status?: unknown; body?: unknown } | null | undefined;
  if (refusal?.status !== 409) return false;
  const body = refusal.body as { error?: unknown; code?: unknown } | null | undefined;
  const said = body?.error;
  // The web route says `{ error: 'cron_owner' }`, the v1 route `{ error: { code: 'cron_owner' } }`.
  return said === 'cron_owner' || body?.code === 'cron_owner'
    || (typeof said === 'object' && said !== null && (said as { code?: unknown }).code === 'cron_owner');
}

export async function stopSupervisedSession(sid: string, force = false): Promise<void> {
  const entry = entryFor(sid);
  if (entry.snapshot.writing) return;
  entry.revision += 1;
  entry.actionError = null;
  entry.askedClass = null;
  publish(entry, { writing: true, stopping: true, error: null });
  try {
    const result = await terminateSession(sid, { force });
    publish(entry, { stopPending: result.status === 'pending' && !result.stopRequest?.refused });
  } catch (error) {
    entry.actionError = error instanceof Error ? error.message : String(error);
    publish(entry, { error: entry.actionError });
    throw error;
  } finally {
    publish(entry, { writing: false, stopping: false });
    await refreshSessionSupervision(sid);
    release(sid, entry);
  }
}
