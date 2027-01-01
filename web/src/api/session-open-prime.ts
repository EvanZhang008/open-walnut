import { fetchSession, fetchSessionHistory, peekSessionRecord, HISTORY_TAIL_LIMIT, type SessionHistoryResult } from './sessions';
import { getHistoryCache, setHistoryCache } from '@/cache/session-cache';

interface Prime { promise: Promise<SessionHistoryResult>; timer: ReturnType<typeof setTimeout> }
const primes = new Map<string, Prime>();

/** Start the first read at the click, before mounting a dense Home page's column. */
export function primeSessionOpenHistory(sessionId: string): void {
  if (getHistoryCache(sessionId) || primes.has(sessionId)) return;
  const promise = fetchSessionHistory(sessionId, { source: 'streams', tail: HISTORY_TAIL_LIMIT, interactive: true });
  promise.catch(() => {});
  const timer = setTimeout(() => { if (primes.get(sessionId)?.promise === promise) primes.delete(sessionId); }, 30_000);
  primes.set(sessionId, { promise, timer });
}

/** Both history consumers mounted in the same commit join the click's read, not a new fetch. */
export function takeSessionOpenHistory(sessionId: string): Promise<SessionHistoryResult> | null {
  const prime = primes.get(sessionId);
  if (!prime) return null;
  queueMicrotask(() => {
    if (primes.get(sessionId) !== prime) return;
    primes.delete(sessionId);
    clearTimeout(prime.timer);
  });
  return prime.promise;
}

/**
 * Read what a panel draws first of a session that is to take another's place in it, its conversation and its record (which
 * says what came before it), so it draws at once there: until then the panel keeps the old one on screen. Resolves when both
 * are held, or after `maxMs` without them. Never rejects: what is missing the panel reads itself, and says what went wrong.
 */
export async function warmSessionOpen(sessionId: string, maxMs = 6_000): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((r) => { timer = setTimeout(r, maxMs); });
  const record = peekSessionRecord(sessionId) ? undefined : fetchSession(sessionId).catch(() => null);
  await Promise.race([Promise.all([warmHistory(sessionId).catch(() => {}), record]), late]);
  clearTimeout(timer);
}

async function warmHistory(sessionId: string): Promise<void> {
  if (getHistoryCache(sessionId)) return;
  const read = await fetchSessionHistory(sessionId, { tail: HISTORY_TAIL_LIMIT, interactive: true });
  if (read.stale || read.historyUnavailable || read.cursor === undefined || getHistoryCache(sessionId)) return;
  setHistoryCache(sessionId, {
    messages: read.messages, msgCount: read.cursor, baseOffset: Math.max(0, read.cursor - read.messages.length),
    ...(read.forkBoundaryIndex !== undefined ? { forkBoundaryIndex: read.forkBoundaryIndex } : {}), ...(read.earlierInSource ? { earlierInSource: true } : {}),
    ...(read.initialUserText !== undefined ? { initialUserText: read.initialUserText } : {}),
  });
}
