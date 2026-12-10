/**
 * A chat reads its rows again when a turn of its own session marks a thread (experiment
 * reply_turn_threads; src/core/org/turn-wrote.ts turnMarkedBy): the change event names that
 * session (`wroteBy`), and the delta read that follows carries the thread lines of the rows the chat
 * already holds (`rowLines`, src/core/org/row-lines.ts). So a reply on screen gets the line of a write
 * heard after it (a card line its turn's end applied, a write of a call that ran on) with no reload.
 * One read per change, coalesced with the turn's own bumps; nothing reads on a timer.
 */
import { useEvent } from '@/hooks/useWebSocket';

export function useTurnWroteRefresh(sessionId: string | null | undefined, bump: () => void): void {
  useEvent('org-threads:changed', (data) => {
    const by = (data as { wroteBy?: unknown } | null)?.wroteBy;
    if (sessionId && by === sessionId) bump();
  });
}
