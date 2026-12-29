/**
 * How many turn ends of each session had their card lines written (the server's `cards_read`,
 * core/org/turn-cards-read.ts), kept once per node, never on its threads.
 *
 * The server puts the one count on every thread it lists, and it moves at every turn end. Kept on the
 * rows it made every row of the node a new one, so every card and the reply field in it drew for a fact
 * no card shows (2026-12-28: 42 cards, 0.8 to 1.5 s of the page for a 3 KB answer). Only a card whose
 * live words wait for its stored card asks for it (card-stream.ts), and only that card hears it move.
 *
 * The list's reader (api/org-threads.ts) takes it off the rows and notes it beside the list it returns;
 * the node's store (useOrgThreads.ts) hears it when it takes that list, in the same step, so the words
 * and the stored card change places in one render. A list it drops says nothing.
 */
import type { OrgThread } from '@/api/org-threads';

export type CardsRead = Readonly<Record<string, number>>;
type Listed = OrgThread & { cards_read?: CardsRead };
interface ListAnswer { threads?: OrgThread[]; order?: string[]; each?: Partial<OrgThread> }

const NONE: CardsRead = {};
/** The count each list came with: by the list, so a list dropped takes its count along. */
const cameWith = new WeakMap<readonly OrgThread[], CardsRead>();
const byNode = new Map<string, CardsRead>();
const listeners = new Set<() => void>();

/**
 * An answer of the list without the count, and the count it says. A thread of a task below carries none.
 * An answer of what changed that lists no thread of the node's own says nothing: `was`, the held list's.
 * An answer with no count on it comes back as it is. Pure.
 */
export function takeCardsRead<A extends ListAnswer>(res: A, was: CardsRead = NONE): { res: A; counts: CardsRead } {
  const { cards_read: shared, ...each } = (res.each ?? {}) as Partial<Listed>;
  const own = res.threads?.filter((t) => !t.owner) as Listed[] | undefined;
  const counts = shared ?? own?.find((t) => t.cards_read)?.cards_read ?? (res.order && !own?.length ? was : NONE);
  if (!shared && !res.threads?.some((t) => 'cards_read' in t)) return { res, counts };
  const bare = (t: OrgThread): OrgThread => {
    if (!('cards_read' in t)) return t;
    const { cards_read: _count, ...row } = t as Listed;
    return row;
  };
  return { res: { ...res, ...(res.each ? { each } : {}), ...(res.threads ? { threads: res.threads.map(bare) } : {}) }, counts };
}

/** `threads` came with `counts`. */
export function noteCardsRead(threads: readonly OrgThread[], counts: CardsRead): void { cameWith.set(threads, counts); }
/** The count `threads` came with. */
export const cardsReadWith = (threads: readonly OrgThread[] | undefined): CardsRead | undefined => threads && cameWith.get(threads);

/** Node `taskId` took the list `threads`: its count is the node's now, told when it moved. */
export function hearCardsRead(taskId: string, threads: readonly OrgThread[]): void {
  const counts = cameWith.get(threads), had = byNode.get(taskId) ?? NONE;
  if (!counts || counts === had) return;
  byNode.set(taskId, counts);
  if ([...Object.keys(had), ...Object.keys(counts)].some((sid) => had[sid] !== counts[sid])) for (const told of [...listeners]) told();
}

export function subscribeCardsRead(told: () => void): () => void { listeners.add(told); return () => { listeners.delete(told); }; }

/** The count of session `sid` as card `t` reads it now: 0 when none is known, and on a card of a task below. */
export function cardsReadOf(t: Pick<OrgThread, 'owner'>, sid: string | undefined): number {
  if (!sid || t.owner) return 0;
  // One node counts a session; one that moved to another node may stand on both, and their sum moves when either does.
  // So the old node's list, first read or read again after a restart while a card on the new node waits, can end that
  // card's live words before its stored answer is on it. Taken as it is: it needs a moved session and that moment, the
  // new node's next list brings the answer, and the larger of the two would never move for the smaller one.
  let n = 0;
  for (const counts of byNode.values()) n += counts[sid] ?? 0;
  return n;
}

/** Test seam. */
export function resetCardsReadForTest(): void { byNode.clear(); }
