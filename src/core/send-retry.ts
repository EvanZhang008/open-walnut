/**
 * Whether two sends are one send tried twice: the one place that asks it.
 *
 * A send that carries its client's own id is told by the id, whatever its words (an id an agent picks itself
 * may name two messages: peer-throttle.ts looks at the words too). Where neither side
 * has one (an older client, a script), the very same bytes from the same sender to the same target
 * within RETRY_WINDOW_MS are one retry: a person or an agent does not write the same thing twice in
 * ten seconds and mean two. Nothing longer and nothing alike: the same words later are a new message.
 */
export const RETRY_WINDOW_MS = 10_000;

export interface Sent { id?: string; text: string; at: number }

/** The caller has made sure both are of one sender and for one target. */
export function isRetryOf(again: Sent, first: Sent): boolean {
  if (again.id || first.id) return again.id === first.id;
  return again.text === first.text && Math.abs(again.at - first.at) <= RETRY_WINDOW_MS;
}
