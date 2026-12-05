/**
 * Each reply of a session as the session wrote it, for a chat that draws what Walnut hides where
 * it was written (experiment chat_hidden_parts; 2026-12-05, the user, translated: the hidden things
 * show in the right place, in a special colour, so he can test).
 *
 * A chat row carries the reply as the chat shows it and, beside it, the lines the server's parse
 * took out (`hidden`), with no word of where each stood. Where they stood is in the reply as
 * written, which one read gives: the history with `raw=1`, the session menu's "Raw input & output"
 * read (src/web/routes/raw-text-json.ts). So while the experiment is on, a chat asks that read for
 * the rows it shows and keeps the written replies by message id; the chat's own history read, its
 * deltas and its caches stay exactly as they are, and with the experiment off nothing here runs.
 * A row the read does not cover (above its window, no id) falls back to its hidden lines after its
 * words (SessionMessage), once the read has answered: never first there and then in place.
 */
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { fetchSessionHistory } from '@/api/sessions';
import { useExperimental } from '@/hooks/useExperimental';
import { log } from '@/utils/log';

/** The rows one read covers at most: a longer chat keeps its newest. */
export const WRITTEN_ROWS_MAX = 600;
/** Rows read again with the new ones: a reply that took a later message's card lines is among the last. */
const OVERLAP = 12;
const NONE: ReadonlyMap<string, string> = new Map();

/** A chat's written replies by message id, and whether its read has answered once. */
export interface WrittenReplies { byId: ReadonlyMap<string, string>; ready: boolean }
const LOADING: WrittenReplies = { byId: NONE, ready: false };

/** The written replies of the chat a row is in; null with the experiment off (or outside a session chat). */
const WrittenRepliesContext = createContext<WrittenReplies | null>(null);
export const WrittenRepliesProvider = WrittenRepliesContext.Provider;

/**
 * Whether this chat draws hidden parts in place (`on`), the reply with this id as written when the
 * read holds it, and whether the read has answered (`ready`: until then a saved row shows no hidden
 * line it could not place).
 */
export function useWrittenReply(msgId: string | undefined): { on: boolean; ready: boolean; written: string | undefined } {
  const held = useContext(WrittenRepliesContext);
  return { on: held !== null, ready: held?.ready === true, written: msgId ? held?.byId.get(msgId) : undefined };
}

/**
 * The written replies of `sessionId` for the `rowCount` rows its chat shows: read whole when the
 * experiment comes on or the session changes, then only the new rows as the chat grows. Null with
 * the experiment off.
 */
export function useWrittenReplies(sessionId: string | null | undefined, rowCount: number): WrittenReplies | null {
  const on = useExperimental('chat_hidden_parts');
  const [state, setState] = useState<WrittenReplies & { sid: string }>({ sid: '', ...LOADING });
  const covered = useRef({ sid: '', rows: 0 });
  useEffect(() => {
    if (!on || !sessionId || rowCount <= 0) return;
    if (covered.current.sid !== sessionId) covered.current = { sid: sessionId, rows: 0 };
    const fresh = rowCount - covered.current.rows;
    if (fresh <= 0) return;
    const tail = Math.min(covered.current.rows === 0 ? rowCount : fresh + OVERLAP, WRITTEN_ROWS_MAX);
    const ac = new AbortController();
    fetchSessionHistory(sessionId, { tail, raw: true, signal: ac.signal })
      .then((res) => {
        if (ac.signal.aborted) return;
        covered.current = { sid: sessionId, rows: rowCount };
        setState((prev) => {
          const next = new Map(prev.sid === sessionId ? prev.byId : NONE);
          let changed = prev.sid !== sessionId || !prev.ready;
          for (const m of res.messages) {
            if (m.role !== 'assistant' || !m.msgId || m.rawText === undefined || next.get(m.msgId) === m.rawText) continue;
            next.set(m.msgId, m.rawText);
            changed = true;
          }
          return changed ? { sid: sessionId, byId: next, ready: true } : prev;
        });
      })
      .catch((err: unknown) => {
        if (ac.signal.aborted) return;
        log.warn('session', 'written replies read failed', { sessionId, error: String(err) });
        // The rows still show what they hold: their hidden lines after their words.
        setState((prev) => (prev.sid === sessionId && prev.ready ? prev : { sid: sessionId, byId: prev.sid === sessionId ? prev.byId : NONE, ready: true }));
      });
    return () => ac.abort();
  }, [on, sessionId, rowCount]);
  if (!on) return null;
  return state.sid === sessionId ? state : LOADING;
}
