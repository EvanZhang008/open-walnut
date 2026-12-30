/**
 * What the Card view shows (OneCardView.tsx), as one line of things in the order he meets them: the List's
 * order of threads, what one thread has beside each other with the older question first. card-queue.ts
 * puts those of a thread that waits on a decision of his before those he only reads. What is his at all is
 * the one rule of the list's red dots (time-needs.ts needsHimIn), less what is snoozed. Pure.
 */
import { snoozedNow } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import type { CardWay } from './thread-cards-tree';
import { boxesIn, type Conversation } from './thread-time-model';
import { needsHimIn } from './time-needs';

/** One thing he can be shown: a Request (`c`), or a thread with every Request of it that needs him. */
export interface Shown { id: string; t: OrgThread; c: Conversation; decides: boolean; /** The question is in it, not beside it. */ asks: boolean; needs: boolean; name: string; /** The Request's own title, where it is another. */ part?: string; /** What an agent said on it, by box and time: another one is news. */ said: string }

const asksToDecide = (c: Conversation): boolean => c.b?.kind === 'decision' || boxesIn(c).some((b) => b.kind === 'decision') || (!c.b && c.t.state === 'needs');
const saidOn = (cs: readonly Conversation[]): string => cs.flatMap((c) => boxesIn(c).flatMap((b) => (b.text ? [`${b.key}@${b.at}`] : []))).join(' ');
/** In the order he asked: the older Request first, as the thread reads. */
const byAsked = (a: Conversation, b: Conversation): number => (boxesIn(a)[0]?.asked ?? a.at).localeCompare(boxesIn(b)[0]?.asked ?? b.at);

/** Everything on the threads as one line of things to show, a thread's own beside each other. `greyed`: his press here took it. Pure. */
export function thingsOf(all: readonly Conversation[], threads: readonly OrgThread[], way: CardWay, greyed: (c: Conversation) => boolean, now: number): Shown[] {
  const of = new Map<string, Conversation[]>();
  for (const c of all) { const k = threadKey(c.t); of.set(k, [...(of.get(k) ?? []), c]); }
  return threads.flatMap((t): Shown[] => {
    const own = [...(of.get(threadKey(t)) ?? [])].sort(byAsked), his = (c: Conversation) => !snoozedNow(c.t, now) && needsHimIn(c, greyed(c));
    const asks = own.some((c) => his(c) && asksToDecide(c));
    if (way === 'thread') return own.length ? [{ id: threadKey(t), t, c: own.find(his) ?? own[0]!, decides: asks, asks, needs: own.some(his), name: t.title, said: saidOn(own) }] : [];
    // A thread that asks a decision comes with all it has: what he reads there is what he decides by.
    return own.map((c) => ({ id: c.id, t: c.t, c, decides: asks, asks: asksToDecide(c), needs: his(c), name: t.title, ...(c.title && c.title !== t.title ? { part: c.title } : {}), said: saidOn([c]) }));
  });
}
export const threadKey = (t: OrgThread): string => `${t.owner?.task_id ?? ''}/${t.id}`;

/**
 * `next` with an open question under the name it was first shown by (`was`: the things as last made; `names`: those kept so far).
 * One that stands alone on its thread is named by the decision, and by the thread's first words once an agent adds a line: the card
 * he was on went for a handled one, greyed, and the same question came back at the end of the line.
 */
export function keepNames(next: Shown[], was: readonly Shown[], names: Map<string, string>): Shown[] {
  const ids = new Set(next.map((x) => x.id)), had = new Set(was.map((x) => x.id));
  for (const [id, as] of names) if (!ids.has(id) || ids.has(as)) names.delete(id);
  const shown = new Set(next.map((x) => names.get(x.id) ?? x.id));
  for (const p of was) {
    if (!p.asks || !p.needs || shown.has(p.id)) continue;
    const n = next.find((x) => x.asks && x.needs && !names.has(x.id) && !had.has(x.id) && threadKey(x.t) === threadKey(p.t) && x.t.needsAt === p.t.needsAt);
    if (n) { names.set(n.id, p.id); shown.add(p.id); }
  }
  return names.size ? next.map((x) => (names.has(x.id) ? { ...x, id: names.get(x.id)! } : x)) : next;
}
