/**
 * When a change ended, as the watcher saw it (ChangeSnapshot.ends). A snapshot holds a state and no
 * time for it, so a reader that asks "did this end after X" (org/thread-work-ended.ts: a thread's
 * owner is told when the work the thread is with ended) had nothing to compare. The watcher stamps
 * the read that first shows an end, in the same snapshot it stores for that state change: no write
 * and no event of its own, and the stamp is no news for the task's session (cadence.ts changeNews
 * and told.ts read the states, never this).
 *
 *   review  the read that first shows merged or closed after a read that showed another state.
 *   deploy  the read that first shows the deploy done (model.ts deployDone) after a good read that
 *           did not.
 * A stamp is set once and kept, whatever later reads show: an end read again after a flap, or a
 * review reopened and merged a second time, keeps its first time.
 * A first read that is already ended gets no stamp: when it ended is not known. Pure.
 */

import { deployDone, reviewEnded, type ChangeEnds, type ChangeSnapshot } from './model.js'

/** The stamps the next snapshot keeps: `prev` is the snapshot before this read, `next` what the read found. */
export function endsAfter(prev: ChangeSnapshot | undefined, next: Pick<ChangeSnapshot, 'review' | 'deploy'>, nowIso: string): ChangeEnds | undefined {
  // The first stamp stands, also through a read that shows the end undone: a provider's answer can
  // flap (told.ts: a merged review read as another state for one read), and a second stamp would
  // tell the thread's owner the same end again. A reader counts a stamp only while the state it is
  // for still reads ended (org/thread-work-ended.ts changeEnds).
  const out: ChangeEnds = { ...prev?.ends }
  if (!out.review && reviewEnded(next.review?.state)) {
    const was = prev?.review?.state
    if (was && !reviewEnded(was)) out.review = nowIso
  }
  // The same rule as the "deployed" news (cadence.ts): a good read before this one that was not done.
  if (!out.deploy && deployDone(next.deploy) && prev?.checkedAt && !deployDone(prev.deploy)) out.deploy = nowIso
  return out.review || out.deploy ? out : undefined
}

/** Set the stamps on the snapshot the watcher stores: Walnut's own, whatever a provider's answer held. */
export function setEnds(snap: ChangeSnapshot, ends: ChangeEnds | undefined): void {
  if (ends) snap.ends = ends
  else delete snap.ends
}
