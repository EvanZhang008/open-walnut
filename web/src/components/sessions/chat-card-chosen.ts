/** What this page keeps of the decisions asked and chosen on its chat cards (chat-thread-card.tsx), while it lives. */
import type { OrgThread } from '@/api/org-threads';
import type { boxStatusOf } from '@/components/org/conversation-status';
import { replyBox } from '../../../../src/core/org/thread-requests';
import type { PartAnswer } from './chat-thread-card-model';

/**
 * The questions a card of this page asked with its choices, by thread and ask. Kept beside the cards: a row is drawn
 * anew when its turn ends (streamed, then saved), and a card he chose on meanwhile must still say so, never ask him to read it.
 */
const pageKeys = () => {
  const keys = new Set<string>(), heard = new Set<() => void>();
  return {
    subscribe: (fn: () => void) => { heard.add(fn); return () => { heard.delete(fn); }; },
    has: (key: string) => keys.has(key),
    add: (key: string) => { if (keys.has(key)) return; keys.add(key); for (const fn of [...heard]) fn(); },
  };
};
export const askedHere = pageKeys();
/** Those of them he chose on: such a card says so for good, its thread's newer cards below or not. */
export const chosenHere = pageKeys();
/**
 * How a card stood when he chose on it, by the same key: its words (the turn's end joins what its reply said on the
 * thread later), its head's word, whose room the new one takes, and its foot's status, whose room stays. A row is drawn
 * anew as its turn or a later one ends, and read from the thread then, the card came back in another size.
 */
export const chosenLook = new Map<string, { words: string; head: string | undefined; status: ReturnType<typeof boxStatusOf> | null }>();
export const CHOSEN_LOOK_MAX = 200;

type Host = { req?: number; reqNode?: string; replies?: ReadonlyArray<{ id?: string; name: string; kind?: string }> };
/** The words `answer` on the card are the question it asked and nothing more: what he picked is his answer to them, before the server has ended it. Pure. */
export function saysItsQuestion(t: Pick<OrgThread, 'opener' | 'messages'> | undefined, answer: Pick<PartAnswer, 'replies' | 'names' | 'ack'> | null): boolean {
  const named = answer?.replies?.length ? answer.replies.map((r) => r.id) : answer?.names?.length ? answer.names : [answer?.ack?.id];
  const kinds = new Map(([t?.opener, ...(t?.messages ?? [])] as Array<Host | undefined>).flatMap((m) => (m?.replies ?? []).flatMap((r) => [
    [r.id, r.kind] as const, ...(m!.req !== undefined ? [[replyBox({ req: m!.req, node: m!.reqNode, name: r.name }), r.kind] as const] : []),
  ])));
  return named.every((id) => !!id && kinds.get(id) === 'ask');
}
