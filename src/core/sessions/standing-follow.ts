/**
 * Where the card a standing mark follows is now (standing-asks.ts, standing-pointer.ts): one that
 * moved is read on the node its pointer names, a merged one as the card it went into. The mark keeps
 * what its task was told; whoever reads the place reads it here (2026-12-23: a followed card that
 * moved or was merged left the task that gave way to it waiting for ever).
 */
import { shownAskId } from '../org/ask-id-words.js';
import { threadAskText } from '../org/thread-view.js';
import { movedAway, threadIdNow, type OrgThread } from '../org/threads-model.js';
import { askingCard } from '../org/kept-served.js';
import type { StandingAsk } from './task-record-types.js';
import { cardSays } from '../org/thread-said.js';

/** What a place asks him under another id in other words; `more`: what he reads under them; `card`: a card filed instead of the marked one (org/card-pointer.ts filedInstead). */
export interface AskedNow { now: string; id?: string; more?: string; card?: string }

/** What `card` asks him, for a mark on `marked`. */
export function askedNowOf(of: OrgThread, marked: OrgThread): AskedNow {
  const card = askingCard(of) ?? of;
  const id = shownAskId(card), says = cardSays(card)?.text;
  return { now: threadAskText(card)?.trim() || card.title, ...(id ? { id } : {}), ...(says?.trim() ? { more: says } : {}), ...(card.id === marked.id ? {} : { card: card.id }) };
}

/** More moves and merges than a card makes; a circle ends here too. */
const HOPS = 8;

/** `mark`: the mark with `node` and `threadId` as they are now. `threads`: that node's, when they could be read. */
export interface FollowedPlace { mark: StandingAsk; threads?: readonly OrgThread[] }

/** A status place is where it was; a card no trail leads to is left missing on the last node read. */
export async function followedPlace(m: StandingAsk, threadsOf: (node: string) => Promise<readonly OrgThread[] | undefined>): Promise<FollowedPlace> {
  let { node, threadId } = m;
  if (!node || !threadId) return { mark: m };
  let threads: readonly OrgThread[] | undefined;
  for (let hop = 0; hop < HOPS; hop++) {
    threads = await threadsOf(node);
    if (!threads) break;
    threadId = threadIdNow({ threads: threads as OrgThread[] }, threadId);
    const card = threads.find((t) => t.id === threadId);
    if (card && movedAway(card) && card.movedTo!.task !== node) node = card.movedTo!.task;
    else if (card?.mergedInto && card.mergedInto.id !== threadId) threadId = card.mergedInto.id;
    else break;
  }
  return { mark: { ...m, node, threadId }, ...(threads ? { threads } : {}) };
}
