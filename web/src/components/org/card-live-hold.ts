/**
 * Live words wait for one fresh threads read of their node (threads_card_stream; 2026-12-11). When
 * the first words of a turn reach the page before the read that holds his follow-up, the card cannot
 * know which message they answer: drawn at once as the node's own update, they moved 20 to 25 px under
 * his follow-up's entry when the row came (card-stream-onscreen.spec.ts rule 1). The page never guesses
 * where words go, so it draws them only once it holds a read of the node that LEFT THE PAGE after they
 * came to it, or one that already holds a filed message of his they are
 * filed under (card-live-thread.ts liveAnswers; his words laid on the card before the server filed them,
 * thread-drawn-now.ts heardOn, are the page's own guess and do not count). Until then the card is the
 * picture before the turn: no live row, its head as stored. So the words show at most one read later
 * and never move.
 *
 * Both moments happen on this page, so they are ordered on its own clock (page-clock.ts), never on
 * serverNow(): that estimate is reset by every host-status frame and carries its delivery delay, so
 * under load it swung by hundreds of ms and a read sent before his send was taken for one begun after
 * the words (2026-12-11 reserve report). A read sent after the words came reached the server after the
 * session began writing, so it holds his message, or waits for its reserved filing
 * (core/org/thread-filings.ts reserveFiling). The words' moment is when the page first put them
 * (LiveStore.put, its stream timer): after a hidden tab's throttled timer or a reconnect's snapshot,
 * that is the first frame the page drew, never earlier than their arrival, so a read sent between the
 * two waits for one more, never the other way round. LiveFor.at stays the server time it was, for the
 * answer's time against stored times (card-live-thread.ts liveAnswers).
 *
 *   live words come (LiveFor.seen) --> held: the card draws `t` as stored
 *        |  one read is asked (useOrgThreads.ts readThreadsAfter), joined to the one on its way
 *        v
 *   a read sent after them is drawn --> the words, filed where the store files them
 *
 * A read that fails (the node's rows cannot be read now), or a card drawn from no node's store, draws
 * the words at once, as before this rule: they are never hidden for good.
 */
import { useEffect, useSyncExternalStore } from 'react';
import type { OrgThread } from '@/api/org-threads';
import type { LiveFor } from './card-stream';
import { liveAnswers } from './card-live-thread';
import { isLocalWords } from './thread-drawn-now';
import { useOnQueue } from './queued-now';
import { readThreadsAfter, subscribeOrgThreads, threadsReadKey } from './useOrgThreads';
import { isAfter } from './page-clock';

/** What the page holds of a node's reads: when the read drawn now left the page (page clock, null none), and whether the last read failed. */
export interface HeldRead { seen: number | null; failed: boolean }

/** The key useOrgThreads.ts threadsReadKey gives, read back; null: no node store. Pure. */
export const heldReadOf = (key: string | null): HeldRead | null => (key === null ? null : { failed: key.startsWith('1'), seen: key.length > 1 ? Number(key.slice(1)) : null });

/**
 * Whether the live words of thread `t` wait for a fresh read (the header): the read drawn now left the
 * page before they came (page clock), holds no filed message of his they are filed under, and did not
 * fail. False with nothing written, with no node store, or with no time of their beginning known (as
 * before). Pure.
 */
export function liveHeld(t: Pick<OrgThread, 'messages' | 'replyAt' | 'reply' | 'reply_by' | 'replyIs' | 'queued' | 'state'>, live: Pick<LiveFor, 'at' | 'seen' | 'ends'> | null, read: HeldRead | null, sid: string | undefined): boolean {
  if (!live?.at || !Number.isFinite(live.seen) || !read || read.failed) return false;
  if (isAfter(read.seen, live.seen)) return false;
  return !liveAnswers(t, sid, live.at, !!live.ends).some((m) => !isLocalWords(m));
}

/**
 * The live state card `t` draws: `live`, or null while its words wait for a fresh read of node
 * `node`, which it asks for once (a read on its way or asked already serves it).
 */
export function useLiveShown(t: OrgThread, live: LiveFor | null, sid: string | undefined, node: string | undefined): LiveFor | null {
  // The node's read key only while it has words to hold: every read moves that key, and every card
  // subscribed to it drew again for every thread's change (thread-item-same.ts).
  const key = useSyncExternalStore(subscribeOrgThreads, () => (live ? threadsReadKey(node) : null));
  const held = liveHeld(useOnQueue(t, !!live), live, heldReadOf(key), sid);
  const since = held ? live!.seen : null;
  useEffect(() => { if (since !== null && node) readThreadsAfter(node, since); }, [since, node]);
  return held ? null : live;
}
