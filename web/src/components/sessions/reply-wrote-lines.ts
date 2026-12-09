/**
 * The extra thread lines under a chat reply (experiment reply_turn_threads, src/core/org/turn-wrote.ts):
 * one for each thread the reply's turn wrote, except the thread whose line the row already draws
 * (the server leaves out the row's own `thread`; the client may draw another, the answer's carried
 * thread, so it is left out here too). Pure.
 */
import type { ReplyThread } from '@open-walnut/reply-thread';

export function wroteLinesBeside(wrote: readonly ReplyThread[] | undefined, drawn: ReplyThread | undefined): ReplyThread[] | undefined {
  if (!wrote?.length) return undefined;
  const out = drawn ? wrote.filter((t) => t.id !== drawn.id) : [...wrote];
  return out.length ? out : undefined;
}
