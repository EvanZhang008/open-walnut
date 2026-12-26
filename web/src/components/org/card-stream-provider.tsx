/**
 * The one way a surface gives its threads' cards the words a session is writing for them
 * (card-stream.ts, experiment threads_card_stream): it wraps its Threads list, or its one card, in
 * SessionCardStream with the session that writes their replies. Every surface that draws a node's
 * Threads list or a thread's card outside it does so, or is listed with its reason in
 * tests/web/card-stream-surfaces-ratchet.test.ts (2026-12-10: the Org page's Threads list had no
 * stream, so a 60-line reply showed on its card only 1.8 s after the chat had ended).
 *
 *   SessionThreadsPane, ThreadsOnlyView   a task's Threads beside or under its chat
 *   TopThread                             the one card at the top of a chat
 *   OrgTaskRail                           a node's Threads in the Org page's side bar, beside its chat
 *
 * The store lives as long as the provider is mounted, and a provider mounted again starts a new turn
 * watch that never saw the turn: words of a turn that already ended do not come back. So a surface
 * that folds to another form (TopThread's one line) or waits behind the chat (ThreadsOnlyView) mounts it
 * around its whole self, never inside one branch, and its live words hold across the fold until
 * the stored card takes their place (2026-12-10 review). The Org rail mounts it in its Threads tab
 * only: the chat beside shows the same words, and its other tabs draw ask cards of other sessions.
 * It ends when the surface goes, or the session changes. No session, no subscription.
 */
import type { ReactNode } from 'react';
import { CardStreamContext, useCardStream } from './card-stream';

export function SessionCardStream({ sessionId, children }: {
  /** The session whose replies the cards inside show as they are written (none: the stored cards alone). */
  sessionId: string | null | undefined;
  children: ReactNode;
}) {
  const stream = useCardStream(sessionId ?? undefined);
  return <CardStreamContext.Provider value={stream}>{children}</CardStreamContext.Provider>;
}
