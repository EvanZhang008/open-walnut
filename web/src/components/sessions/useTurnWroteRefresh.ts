/**
 * A chat reads its rows again when a turn of its own session marks a thread (experiment
 * reply_turn_threads; src/core/org/turn-wrote.ts turnMarkedBy): the change event names that
 * session (`wroteBy`), and the delta read that follows asks for the thread lines of the rows the chat
 * already holds (`rowLines`, src/core/org/row-lines.ts). So a reply on screen gets the line of a write
 * heard after it (a card line its turn's end applied, a write of a call that ran on) with no reload.
 * Only that read asks (`ask`, read by useSessionHistory's delta): every other delta stays as it was.
 * A hidden tab reads once when shown (runWhenVisible), a column off screen when it shows (the
 * history's own hold). One read per change, coalesced with the turn's own bumps; nothing on a timer.
 */
import { useRef, type MutableRefObject } from 'react';
import { useEvent } from '@/hooks/useWebSocket';
import { runWhenVisible } from '@/utils/page-visibility';
import type { RowLinesAsk } from '@/hooks/useSessionHistory';

/** This chat's ask for the held rows' lines, kept for its life. */
export function useRowLinesAsk(): MutableRefObject<RowLinesAsk> {
  return useRef<RowLinesAsk>({ asked: 0, served: 0 });
}

/** `key`: this mount's own (two chats of one session each read). */
export function useTurnWroteRefresh(sessionId: string | null | undefined, bump: () => void, ask: MutableRefObject<RowLinesAsk>, key: string): void {
  useEvent('org-threads:changed', (data) => {
    const by = (data as { wroteBy?: unknown } | null)?.wroteBy;
    if (!sessionId || by !== sessionId) return;
    runWhenVisible(`turn-wrote:${sessionId}#${key}`, () => { ask.current.asked += 1; bump(); });
  });
}
