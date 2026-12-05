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
 * words (SessionMessage), once a read has answered for it: never first there and then in place.
 * A reply that streamed in this chat hands its written text to its saved row (`remember`), so the
 * lines keep their place at the handover without waiting for a read.
 *
 * Which rows a read is for is decided by message id (rowsToRead), never by the row count: older
 * rows loaded above, a chat that got shorter, and a row whose words or hidden lines changed since
 * it was read are all rows to read (review 2026-12-05). The read asks for exactly its tail
 * (`turns: 0`): left out, the client adds ten turns and the server takes the larger window.
 */
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { fetchSessionHistory } from '@/api/sessions';
import { useExperimental } from '@/hooks/useExperimental';
import { log } from '@/utils/log';
import { rowsToRead, type WrittenRow } from './written-replies-model';

/** New rows of one turn arrive in a burst: one read for them. */
const SETTLE_MS = 250;
/** A read that came back empty (the history still loading) is asked again this many times, then its rows fall back. */
const EMPTY_RETRIES = 3;
const EMPTY_RETRY_MS = 3000;
/** Replies that streamed here, kept for their saved rows. */
const REMEMBERED_MAX = 200;
const NONE: ReadonlyMap<string, string> = new Map();
const NO_IDS: ReadonlySet<string> = new Set();

/** A chat's written replies: by message id, which replies a read has answered for, and the replies that streamed here. */
export interface WrittenReplies {
  byId: ReadonlyMap<string, string>;
  /** The replies a read has answered for (with or without a written text). */
  read: ReadonlySet<string>;
  /** A read has answered once (a row with no id waits for that). */
  ready: boolean;
  /** A reply still streaming hands over its text as written, for its saved row. */
  remember: (msgId: string, written: string) => void;
  remembered: (msgId: string) => string | undefined;
}

/** The written replies of the chat a row is in; null with the experiment off (or outside a session chat). */
const WrittenRepliesContext = createContext<WrittenReplies | null>(null);
export const WrittenRepliesProvider = WrittenRepliesContext.Provider;

/**
 * Whether this chat draws hidden parts in place (`on`), the reply with this id as written when the
 * chat holds it, and whether a read has answered for this row (`ready`: until then a saved row
 * shows no hidden line it could not place). `remember` is for a reply still streaming.
 */
export function useWrittenReply(msgId: string | undefined): { on: boolean; ready: boolean; written: string | undefined; remember?: WrittenReplies['remember'] } {
  const held = useContext(WrittenRepliesContext);
  if (!held) return { on: false, ready: false, written: undefined };
  return {
    on: true,
    ready: msgId ? held.read.has(msgId) : held.ready,
    written: msgId ? held.byId.get(msgId) ?? held.remembered(msgId) : undefined,
    remember: held.remember,
  };
}

interface Held { sid: string; byId: ReadonlyMap<string, string>; read: ReadonlySet<string>; ready: boolean }
const EMPTY: Held = { sid: '', byId: NONE, read: NO_IDS, ready: false };

/**
 * The written replies of `sessionId` for the rows its chat shows: read when the experiment comes
 * on or the session changes, then for the rows that need it as the chat changes (rowsToRead).
 * Null with the experiment off.
 */
export function useWrittenReplies(sessionId: string | null | undefined, rows: readonly WrittenRow[]): WrittenReplies | null {
  const on = useExperimental('chat_hidden_parts');
  const [state, setState] = useState<Held>(EMPTY);
  // Each reply as last read (its mark), and the empty answers in a row, per session.
  const read = useRef({ sid: '', marks: new Map<string, string>(), empty: 0 });
  const [again, setAgain] = useState(0);
  const live = useRef(new Map<string, string>());
  // What to read, as a key: a new array of the same rows (a delta that brought nothing) starts no
  // second read and leaves one on its way alone. `state` and `again` re-run it after an answer.
  const need = useMemo(() => {
    if (!on || !sessionId || rows.length === 0) return null;
    if (read.current.sid !== sessionId) read.current = { sid: sessionId, marks: new Map(), empty: 0 };
    return rowsToRead(rows, read.current.marks);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- state: the marks ref changed with it
  }, [on, sessionId, rows, state, again]);
  const needKey = need ? `${need.tail}|${[...need.marks].map(([id, mark]) => `${id}=${mark}`).join(',')}` : '';
  const needRef = useRef(need);
  needRef.current = need;
  useEffect(() => {
    const need = needRef.current;
    if (!sessionId || !need) return;
    const ac = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    const settle = (written: ReadonlyMap<string, string>) => {
      read.current.marks = need.marks;
      read.current.empty = 0;
      setState((prev) => {
        const byId = new Map(prev.sid === sessionId ? prev.byId : NONE);
        for (const [id, text] of written) byId.set(id, text);
        return { sid: sessionId, byId, read: new Set(need.marks.keys()), ready: true };
      });
    };
    const timer = setTimeout(() => {
      fetchSessionHistory(sessionId, { tail: need.tail, turns: 0, raw: true, signal: ac.signal })
        .then((res) => {
          if (ac.signal.aborted) return;
          // Still loading (no row yet): not an answer for these rows. Asked again a few times.
          if (res.messages.length === 0 && read.current.empty < EMPTY_RETRIES) {
            read.current.empty++;
            retry = setTimeout(() => setAgain((n) => n + 1), EMPTY_RETRY_MS);
            return;
          }
          const written = new Map<string, string>();
          for (const m of res.messages) if (m.role === 'assistant' && m.msgId && m.rawText !== undefined) written.set(m.msgId, m.rawText);
          settle(written);
        })
        .catch((err: unknown) => {
          if (ac.signal.aborted) return;
          log.warn('session', 'written replies read failed', { sessionId, error: String(err) });
          // The rows still show what they hold: their hidden lines after their words.
          settle(NONE);
        });
    }, SETTLE_MS);
    return () => { clearTimeout(timer); clearTimeout(retry); ac.abort(); };
  }, [sessionId, needKey, again]);
  const held = state.sid === sessionId ? state : EMPTY;
  return useMemo(() => (on ? {
    byId: held.byId,
    read: held.read,
    ready: held.ready,
    remember: (msgId: string, written: string) => {
      const map = live.current;
      map.delete(msgId);
      map.set(msgId, written);
      if (map.size > REMEMBERED_MAX) map.delete(map.keys().next().value!);
    },
    remembered: (msgId: string) => live.current.get(msgId),
  } : null), [on, held]);
}
