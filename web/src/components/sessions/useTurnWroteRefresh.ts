/**
 * A chat reads its rows again when a turn of its own session marks a thread (experiment
 * reply_turn_threads; src/core/org/turn-wrote.ts turnMarkedBy): the change event names that
 * session (`wroteBy`), and the delta read that follows asks for the thread lines of the rows the chat
 * already holds (`rowLines`, src/core/org/row-lines.ts). So a reply on screen gets the line of a write
 * heard after it (a card line its turn's end applied, a write of a call that ran on) with no reload.
 * Only that read asks (`ask`, read by useSessionHistory's delta): every other delta stays as it was.
 *
 * A change of a thread's identity (a merge, a move, a split: src/lib/threads-change.ts movesLines)
 * asks the wide read, which places every held row in reach, not only the turn the chat is in: the
 * replies of earlier turns that listed a merged thread name the one it went into at once, as a reload
 * shows them (2026-12-10). It is heard from the chat's own node (`taskId` or `owner`,
 * ReplyThreadContext) and from every node a held line points at (a thread on a task below that a
 * reply lists), whoever made it, him included, as well as from a turn of this session. A close, a
 * reopen and any other write never ask it (they ride the kinds of ordinary writes).
 * A hidden tab reads once when shown (runWhenVisible), a column off screen when it shows (the
 * history's own hold). One read per change, coalesced with the turn's own bumps; nothing on a timer.
 */
import { useContext, useRef, type MutableRefObject } from 'react';
import { useEvent } from '@/hooks/useWebSocket';
import { runWhenVisible } from '@/utils/page-visibility';
import type { RowLinesAsk } from '@/hooks/useSessionHistory';
import { turnWroteAsk, type LinedRow } from '../../../../src/lib/threads-change';
import { ReplyThreadContext } from './reply-thread-line';

/** This chat's ask for the held rows' lines, kept for its life. */
export function useRowLinesAsk(): { current: RowLinesAsk } {
  return useRef<RowLinesAsk>({ asked: 0, served: 0 });
}

/** `key`: this mount's own (two chats of one session each read); `rows`: the rows the chat holds now. */
export function useTurnWroteRefresh(sessionId: string | null | undefined, bump: () => void, ask: { current: RowLinesAsk }, key: string, rows: MutableRefObject<readonly LinedRow[]>): void {
  const host = useContext(ReplyThreadContext);
  // A hidden tab keeps one job per key: a wide ask heard while hidden stays wide whatever comes after it.
  const widePending = useRef(false);
  useEvent('org-threads:changed', (data) => {
    if (!sessionId) return;
    const how = turnWroteAsk(data, sessionId, host?.chat || undefined, rows.current);
    if (how === 'none') return;
    const wide = how === 'wide';
    if (wide) widePending.current = true;
    runWhenVisible(`turn-wrote:${sessionId}#${key}`, () => {
      ask.current.asked += 1;
      if (widePending.current) ask.current.wide = ask.current.asked;
      widePending.current = false;
      bump();
    });
  });
}
