/**
 * The Request a chat card's words answer, for the head of the lighter card (threads_light_card; chat-card-lighter.tsx): the one
 * of his message their stored reply stands under, by the Threads page's own numbers and titles (org/request-runs.ts
 * cardHeads); the one a reply opened or names, before the one it is stored under. None while the thread is not read, for words no
 * reply of it records, and on a thread with no Request. Pure.
 */
import type { OrgThread } from '@/api/org-threads';
import { cardHeads, type RequestHead } from '@/components/org/request-runs';
import { sameWords } from '@/components/org/thread-tldr';
import { decisionUnder } from '../org/thread-card-boxes-model';

type Kept = { id?: string; kind?: string; ask?: string };
const heads = new WeakMap<OrgThread, ReadonlyMap<string, RequestHead>>();
/** Read once for a thread as it stands, whichever of its cards asks. */
function headsOf(t: OrgThread): ReadonlyMap<string, RequestHead> {
  const known = heads.get(t);
  if (known) return known;
  const read = cardHeads(t);
  heads.set(t, read);
  return read;
}

export interface CardWords {
  /** The reply the card is (PartStanding.of), and the box of the thread's card it is. */
  reply?: string | undefined; box?: string | undefined;
  /** What it asks him, and whether the thread asks that now. */
  ask?: string | undefined; asks: boolean;
}

export function requestOfCard(t: OrgThread, c: CardWords): RequestHead | undefined {
  const of = (is: (r: Kept) => boolean): string | undefined => [...t.messages].reverse().find((m) => (m as { replies?: Kept[] }).replies?.some(is))?.id;
  const under = (c.asks ? decisionUnder(t, t) : undefined)
    ?? (c.reply ? of((r) => r.id === c.reply) : undefined)
    ?? (c.ask ? of((r) => r.kind === 'ask' && sameWords(r.ask, c.ask)) : undefined)
    ?? c.box;
  const h = (c.reply ? headsOf(t).get(c.reply) : undefined) ?? (under ? headsOf(t).get(under) : undefined);
  return h?.n ? h : undefined;
}

/** What it is called after its number: nothing where that is the thread's own name, a question mark or not. Pure. */
export function requestTitle(h: RequestHead, thread: string): string {
  const bare = (s: string) => s.trim().replace(/[?\uff1f]$/u, '');
  return h.title && !sameWords(bare(h.title), bare(thread)) ? h.title : '';
}
