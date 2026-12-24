/**
 * A row the reader opened while the turn ran stays open when the turn's end folds it away.
 *
 * A live run of tools stands as a row of its own ("Ran 1 tool ›"), with what the session said before it above. When the
 * turn ends, its steps go into the turn's one fold, which starts closed: the run he had opened, and the words above it,
 * were gone from under his eyes (2026-12-24, codex-order-parity.spec.ts on a busy machine, where he opens the row before
 * the saved rows come). The run keeps its own state by its first call (row-disclosure.ts), but nothing told the fold.
 *
 * The timeline writes down each live row it draws outside a fold (noteLiveRow), and a fold that takes the saved twin of
 * one that is open opens with it, once: closed by him afterwards, it stays closed.
 */
import type { SessionHistoryMessage } from '@/types/session';
import type { StreamRunMember } from './SessionMessage';

/** What the last commit drew live, by each call and reasoning in it: is its row open now. */
export type LiveRows = Map<string, () => boolean>;

const callId = (toolUseId: string) => `call:${toolUseId}`;
const thoughtId = (msgId: string) => `thought:${msgId}`;

export function noteLiveRow(into: LiveRows, members: readonly StreamRunMember[], isOpen: () => boolean): void {
  for (const b of members) {
    if (b.type === 'tool_call') { if (b.toolUseId) into.set(callId(b.toolUseId), isOpen); } else if (b.msgId) into.set(thoughtId(b.msgId), isOpen);
  }
}

/** One of these saved rows was drawn live by the last commit, in a row he has open. */
export function takesOpenedRow(rows: readonly SessionHistoryMessage[], live: LiveRows): boolean {
  if (live.size === 0) return false;
  const open = (id: string) => live.get(id)?.() === true;
  return rows.some((m) => (m.tools ?? []).some((t) => !!t.toolUseId && open(callId(t.toolUseId))) || (!!m.thinking && !!m.msgId && open(thoughtId(m.msgId))));
}
