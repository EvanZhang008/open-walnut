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
 * Mounted only while the list is drawn, so the subscription lives exactly as long: it ends when the
 * list closes, the page leaves, or the node (its session) changes. No session, no subscription.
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
