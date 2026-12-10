/**
 * A chat reads its rows again when a turn of its own session marks a thread (experiment
 * reply_turn_threads; src/core/org/turn-wrote.ts turnMarkedBy): the change event names that
 * session (`wroteBy`), and the delta read that follows asks for the thread lines of the rows the chat
 * already holds (`rowLines`, src/core/org/row-lines.ts). So a reply on screen gets the line of a write
 * heard after it (a card line its turn's end applied, a write of a call that ran on) with no reload.
 * Only that read asks (`ask`, read by useSessionHistory's delta): every other delta stays as it was.
 *
 * A change that moves where lines point (a merge, a move, a split, a sweep, a close or a reopen of a
 * thread a held line names: src/lib/threads-change.ts movesLines) asks the wide read, which places
 * every held row in reach, not only the turn the chat is in: the replies of earlier turns that listed
 * a merged thread name the one it went into at once, as a reload shows them (2026-12-10). It is heard
 * from the chat's own node (`taskId` or `owner`, ReplyThreadContext) whoever made it, him included,
 * as well as from a turn of this session.
 * A hidden tab reads once when shown (runWhenVisible), a column off screen when it shows (the
 * history's own hold). One read per change, coalesced with the turn's own bumps; nothing on a timer.
 */
import { useContext, useRef, type MutableRefObject } from 'react';
import { useEvent } from '@/hooks/useWebSocket';
import { runWhenVisible } from '@/utils/page-visibility';
import type { RowLinesAsk } from '@/hooks/useSessionHistory';
import { movesLines } from '../../../../src/lib/threads-change';
import { ReplyThreadContext } from './reply-thread-line';

/** This chat's ask for the held rows' lines, kept for its life. */
export function useRowLinesAsk(): { current: RowLinesAsk } {
  return useRef<RowLinesAsk>({ asked: 0, served: 0 });
}

/** The thread lines a row holds, as the chat holds them. */
interface LinedRow { thread?: { id: string }; wrote?: ReadonlyArray<{ id: string }> }

/** Does a held row's line name this thread? Pure. */
export function heldLineNames(rows: readonly LinedRow[], threadId: string): boolean {
  return rows.some((r) => r.thread?.id === threadId || !!r.wrote?.some((t) => t.id === threadId));
}

/** `key`: this mount's own (two chats of one session each read); `rows`: the rows the chat holds now. */
export function useTurnWroteRefresh(sessionId: string | null | undefined, bump: () => void, ask: { current: RowLinesAsk }, key: string, rows: MutableRefObject<readonly LinedRow[]>): void {
  const host = useContext(ReplyThreadContext);
  // A hidden tab keeps one job per key: a wide ask heard while hidden stays wide whatever comes after it.
  const widePending = useRef(false);
  useEvent('org-threads:changed', (data) => {
    if (!sessionId) return;
    const d = data as { wroteBy?: unknown; taskId?: unknown; owner?: unknown } | null;
    const ours = d?.wroteBy === sessionId;
    const node = !!host?.chat && (d?.taskId === host.chat || d?.owner === host.chat);
    const wide = (ours || node) && movesLines(data, (id) => heldLineNames(rows.current, id));
    if (!ours && !wide) return;
    if (wide) widePending.current = true;
    runWhenVisible(`turn-wrote:${sessionId}#${key}`, () => {
      ask.current.asked += 1;
      if (widePending.current) ask.current.wide = ask.current.asked;
      widePending.current = false;
      bump();
    });
  });
}
