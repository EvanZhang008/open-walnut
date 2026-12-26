/**
 * A decision he made ends the thread's one line (`latest`) that stood while he decided: it asks what he has decided
 * (2026-12-26: "Pick a day for the van" stayed under the title of a card where he had picked the day). One rule for the
 * page, which says what he chose in its place until the node writes the next (web thread-tldr.ts headTldrOf), and for the
 * store, which lets that line go with the node's next words (threads-model.ts setReply). A line whose time is not known
 * stands as it did. Pure.
 */
import { answeredByHim, type ThreadReply } from './thread-requests.js';

interface Asked { opener?: { text?: string; replies?: unknown }; messages?: readonly { text?: string; replies?: unknown }[] }

/** The question of the thread he answered last, by a choice or in his words. */
export const lastDecided = (t: Asked): ThreadReply | undefined => [t.opener, ...(t.messages ?? [])]
  .flatMap((m) => (Array.isArray(m?.replies) ? (m.replies as ThreadReply[]) : []))
  .reduce<ThreadReply | undefined>((last, r) => (r.kind === 'ask' && r.acted && answeredByHim(r) && !(last && last.acted!.at >= r.acted.at) ? r : last), undefined);

/** The thread's line is from before he decided. */
export function lineOver(t: Asked & { latest?: string; latest_at?: string }): boolean {
  if (!t.latest || !t.latest_at) return false;
  const at = lastDecided(t)?.acted?.at;
  return !!at && t.latest_at <= at;
}
