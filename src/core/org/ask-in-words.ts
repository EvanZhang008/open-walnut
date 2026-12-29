/**
 * A decision whose words hold its question: marked on its message (`askSaid`) by the step that found it there
 * (thread-question-given.ts). A client is served such a card with no question beside the words, as it was before the question was
 * stored: it draws a question on a line of its own, and he would read the sentence twice (2026-12-29). An agent is served it whole.
 *
 * The mark is a key of the question and the words, so it is over by itself once a write changes either. Pure.
 */
import type { ThreadReply } from './thread-requests.js';
import { replyKeyOf } from './thread-said.js';

/** What `askSaid` holds: the question and the words it stands in, as they were when it was found there. */
export const askSaidKey = (ask: string, words: string): string => replyKeyOf(`${ask}\n${words}`);

type Said = Partial<Pick<ThreadReply, 'kind' | 'ask' | 'askId' | 'askSaid' | 'text' | 'acted'>>;
const inItsWords = (r: Said): boolean => !!r.askSaid && !!r.ask && r.askSaid === askSaidKey(r.ask, r.text ?? '');

/** `t` as a client draws it: no question beside the words that hold it, on the message, nor on the card while that message is the one asking it. The same object where none is marked. */
export function withoutSaidAsk<T extends object>(t: T): T {
  const x = t as { ask?: string; askId?: string; opener?: { replies?: unknown }; messages?: Array<{ replies?: unknown }> };
  const repliesOf = (h: { replies?: unknown } | undefined): Said[] => (Array.isArray(h?.replies) ? h.replies as Said[] : []);
  const heads = [x.opener, ...(x.messages ?? [])], said = heads.flatMap(repliesOf).filter(inItsWords);
  if (!said.length) return t;
  // An asking a later one took over (legacy) speaks for no card.
  const ofCard = said.some((r) => r.ask === x.ask && r.acted?.how !== 'legacy' && (!r.askId || !x.askId || r.askId === x.askId));
  const bare = <H extends { replies?: unknown } | undefined>(h: H): H => (repliesOf(h).some(inItsWords) ? { ...h, replies: repliesOf(h).map((r) => { if (!inItsWords(r)) return r; const { ask: _ask, askSaid: _said, ...rest } = r; return rest; }) } : h) as H;
  const { ask, ...rest } = x;
  return { ...rest, ...(ask !== undefined && !ofCard ? { ask } : {}), ...(x.opener ? { opener: bare(x.opener) } : {}), ...(x.messages ? { messages: x.messages.map(bare) } : {}) } as T;
}
