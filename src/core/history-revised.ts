/**
 * "Rows of this session's history read differently now": the push that lets a history read
 * answer at once and be corrected in place afterwards.
 *
 * A read never waits for a session's host. A row whose picture is still being fetched is answered
 * with the words the agent wrote and marked `imagesPending` (session-history.ts
 * rewriteHistoryRemoteImages), which a client holds as an unsettled row. When the file comes, the
 * browsers are told here; they ask for a delta, which names their unsettled rows, and the answer
 * replaces each such row where it stands (web/src/hooks/history-anchor.ts applyRevisedMessages).
 *
 * They are told when a picture came (the row reads differently) and when the last fetch of the
 * session settled, whatever its outcome (its rows are settled now: a client that goes on holding
 * them unsettled asks about them on every delta). The first event of a session goes
 * HISTORY_REVISED_DELAY_MS after its cause, which lets the read that started the fetches reach
 * its client first; after that at most one per HISTORY_REVISED_GAP_MS: a page of a hundred
 * pictures arriving one by one is a handful of events, each of which costs every open browser a
 * delta read.
 */
import { bus, EventNames } from './event-bus.js'

export const HISTORY_REVISED_DELAY_MS = 400
export const HISTORY_REVISED_GAP_MS = 2_000

const pending = new Map<string, ReturnType<typeof setTimeout>>()
/** Per session: when its last event went (kept for one gap). */
const lastSent = new Map<string, number>()
/** Per session: an event owed at a later time (reviseHistoryLater). */
const later = new Map<string, ReturnType<typeof setTimeout>>()
/** Per session: the fetches of its rows' pictures still on their way. */
const fetching = new Map<string, number>()

/** A picture of one of the session's rows is being fetched: `fetch` settles with whether it came. */
export function trackPictureFetch(sessionId: string, fetch: Promise<boolean>): void {
  fetching.set(sessionId, (fetching.get(sessionId) ?? 0) + 1)
  const settled = (came: boolean) => {
    const left = (fetching.get(sessionId) ?? 1) - 1
    if (left > 0) fetching.set(sessionId, left)
    else fetching.delete(sessionId)
    if (came || left === 0) noteHistoryRevised(sessionId)
  }
  fetch.then(settled, () => settled(false))
}

export function noteHistoryRevised(sessionId: string): void {
  if (pending.has(sessionId)) return
  const now = Date.now()
  for (const [sid, at] of lastSent) if (now - at >= HISTORY_REVISED_GAP_MS) lastSent.delete(sid)
  const wait = Math.max(HISTORY_REVISED_DELAY_MS, (lastSent.get(sessionId) ?? -Infinity) + HISTORY_REVISED_GAP_MS - now)
  const timer = setTimeout(() => {
    pending.delete(sessionId)
    lastSent.set(sessionId, Date.now())
    bus.emit(EventNames.HISTORY_REVISED, { sessionId }, ['web-ui'], { source: 'history-revised' })
  }, wait)
  timer.unref?.()
  pending.set(sessionId, timer)
}

/**
 * The same, `ms` from now: for a row whose host did not answer and is to be asked again then. A
 * read is what asks again, and an idle session has none of its own: this event makes the browsers
 * that hold the session read it. One owed per session.
 */
export function reviseHistoryLater(sessionId: string, ms: number): void {
  if (later.has(sessionId)) return
  const timer = setTimeout(() => {
    later.delete(sessionId)
    noteHistoryRevised(sessionId)
  }, ms)
  timer.unref?.()
  later.set(sessionId, timer)
}

/** Test seam: the sessions with an event on its way. */
export function _historyRevisedPendingForTesting(): string[] {
  return [...pending.keys()]
}

/** Test seam: drop the events not yet sent and the fetches counted. */
export function _resetHistoryRevisedForTesting(): void {
  for (const timer of [...pending.values(), ...later.values()]) clearTimeout(timer)
  pending.clear()
  later.clear()
  lastSent.clear()
  fetching.clear()
}
