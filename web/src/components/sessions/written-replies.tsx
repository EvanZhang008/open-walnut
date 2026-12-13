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
 * The same read carries, on the row after them, the transcript's lines no chat draws (`asides`:
 * a note Walnut wrote for the model alone, the engine's own bookkeeping), kept here by that row's
 * id for the chat to draw beside it (hidden-asides.tsx). The lines after a turn's last row are
 * written with no row changing, so the last rows are read again when a turn ends, and once more
 * a moment later for a line the engine writes late.
 *
 * Which rows a read is for is decided by message id (rowsToRead), never by the row count: older
 * rows loaded above, a chat that got shorter, and a row whose words or hidden lines changed since
 * it was read are all rows to read (review 2026-12-05). Every row the chat holds is read, wherever
 * it came from (2026-12-11): the rows at the end by the tail read, the rows above what its answer
 * covered (a long transcript's tail is read from the end of the file only), and the rows an older
 * page brought, by the same older-page read the chat's "Load earlier turns" uses, with `raw=1`.
 * An answer settles only the rows it covered (written-replies-model.ts settledBy). Only the rows
 * the chat draws are read (its render window, `drawnFrom`, with a margin above): a long chat
 * restored with thousands of held rows reads what is on screen, and more as the window widens.
 */
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { fetchSessionHistory, fetchSessionHistoryBefore } from '@/api/sessions';
import { useExperimental } from '@/hooks/useExperimental';
import { useHiddenPartsEngine } from '@/hooks/useHiddenPartsEngine';
import { log } from '@/utils/log';
import type { HistoryAside, SessionHistoryMessage } from '@/types/session';
import { PAGE_HOPS, marksAfter, pageHop, readFrom, rowsToRead, settledBy, type WrittenRead, type WrittenRow } from './written-replies-model';
import { useChatCardsOn } from './chat-cards-mode';
import { ChatCardsThreads } from './chat-cards-threads';

/** New rows of one turn arrive in a burst: one read for them. */
const SETTLE_MS = 250;
/**
 * A tail read that failed or came back empty (the history still loading) is asked again this many
 * times, then its rows fall back. A page read is asked again PAGE_RETRIES times, each attempt
 * bounded by PAGE_DEADLINE_MS (the chat's own page read waits 90 s), then it gives up its own rows
 * only: one page costs at most (PAGE_RETRIES + 1) attempts of PAGE_DEADLINE_MS plus the waits
 * between, with PAGE_HOPS more pages when it falls in a gap. Each kind counts its own failures.
 */
const RETRIES = 3;
const PAGE_RETRIES = 1;
const PAGE_DEADLINE_MS = 30_000;
const RETRY_MS = 3000;
/** A page answer that says no page of this session can be read again (an ACP journal, the record gone): its rows fall back. */
const FINAL_UNAVAILABLE: ReadonlySet<string> = new Set(['journal', 'session-not-found']);
/** After a turn ends its last rows are read again now and once more this much later (a line the engine writes late). */
const LATE_LINES_MS = 2500;
/** Replies that streamed here, kept for their saved rows. */
const REMEMBERED_MAX = 200;
const NONE: ReadonlyMap<string, string> = new Map();
const NO_IDS: ReadonlySet<string> = new Set();
const NO_ASIDES: ReadonlyMap<string, readonly HistoryAside[]> = new Map();

/** A chat's written replies: by message id, which replies a read has answered for, and the replies that streamed here. */
export interface WrittenReplies {
  /** Hidden parts are drawn in place (chat_hidden_parts); false: the replies are read for the chat's thread cards alone (threads_chat_cards). */
  inPlace: boolean;
  byId: ReadonlyMap<string, string>;
  /** The lines no chat draws, by the id of the row they stand beside. */
  asides: ReadonlyMap<string, readonly HistoryAside[]>;
  /** Whether the engine's own lines are drawn too, or only Walnut's (Settings > Experimental). */
  engine: boolean;
  /** The session's engine as the chat names it ("Claude Code"): its hidden lines are labelled with it. */
  engineName: string;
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
/** The chat's written replies, and with them the read of the threads its cards stand on (chat-cards-threads.tsx). */
export function WrittenRepliesProvider({ value, children }: { value: WrittenReplies | null; children: ReactNode }) {
  return <WrittenRepliesContext.Provider value={value}><ChatCardsThreads />{children}</WrittenRepliesContext.Provider>;
}

/**
 * Whether this chat draws hidden parts in place (`on`), the reply with this id as written when the
 * chat holds it, and whether a read has answered for this row (`ready`: until then a saved row
 * shows no hidden line it could not place). `remember` is for a reply still streaming.
 */
export function useWrittenReply(msgId: string | undefined): { on: boolean; ready: boolean; written: string | undefined; remember?: WrittenReplies['remember'] } {
  const held = useContext(WrittenRepliesContext);
  if (!held) return { on: false, ready: false, written: undefined };
  return {
    on: held.inPlace,
    ready: msgId ? held.read.has(msgId) : held.ready,
    written: msgId ? held.byId.get(msgId) ?? held.remembered(msgId) : undefined,
    remember: held.remember,
  };
}

/** The lines no chat draws beside the rows of the chat a row is in, and whether the engine's show; null with the experiment off. */
export function useHiddenAsides(): Pick<WrittenReplies, 'asides' | 'engine' | 'engineName'> | null {
  const held = useContext(WrittenRepliesContext);
  return held?.inPlace ? held : null;
}

interface Held { sid: string; byId: ReadonlyMap<string, string>; asides: ReadonlyMap<string, readonly HistoryAside[]>; read: ReadonlySet<string>; ready: boolean }
const EMPTY: Held = { sid: '', byId: NONE, asides: NO_ASIDES, read: NO_IDS, ready: false };
/** What one read holds: the written replies, and for every row it covers its asides (none: the row has none now). */
interface ReadRows { written: ReadonlyMap<string, string>; asides: ReadonlyMap<string, readonly HistoryAside[] | null> }
const NO_ROWS: ReadRows = { written: NONE, asides: new Map() };

/**
 * The written replies of `sessionId` for the rows its chat shows: read when the experiment comes
 * on or the session changes, then for the rows that need it as the chat changes (rowsToRead).
 * `quiet`: no turn is running; when one ends the last rows are read again (the lines after them).
 * `engineName`: the session's engine as the chat names it, for the labels of its hidden lines.
 * `drawnFrom`: the id of the first row the chat's render window draws, for the session it draws
 * (undefined: no window drawn yet, nothing is read; null: read every row). Null with the experiment off.
 * `unread`: told, at every draw, whether rows the chat shows still wait for their read (a ref: the
 * answer itself draws the rows; a kept place that lands waits on it, useReadingPlace `loading`).
 */
export function useWrittenReplies(sessionId: string | null | undefined, rows: readonly WrittenRow[], engineName: string, quiet = true, drawnFrom?: { sid: string; id: string | null }, unread?: { current: boolean }): WrittenReplies | null {
  const inPlace = useExperimental('chat_hidden_parts');
  // The chat's thread cards read the replies as written too (chat-thread-card.tsx), with nothing drawn in place.
  const cards = useChatCardsOn();
  const on = inPlace || cards;
  // Read once for the chat, not by every row.
  const engine = useHiddenPartsEngine();
  // Moves when a turn ends, and once more a moment later: the last row's mark carries it.
  const [turnEnds, setTurnEnds] = useState(0);
  const wasQuiet = useRef(quiet);
  useEffect(() => {
    const ended = quiet && !wasQuiet.current;
    wasQuiet.current = quiet;
    if (!on || !ended) return;
    setTurnEnds((n) => n + 1);
    const late = setTimeout(() => setTurnEnds((n) => n + 1), LATE_LINES_MS);
    return () => clearTimeout(late);
  }, [on, quiet]);
  const [state, setState] = useState<Held>(EMPTY);
  // Each reply as last read (its mark), per session, and the oldest row a cut tail answer held (rows above it are read by older pages).
  const read = useRef<{ sid: string; marks: Map<string, string>; floor?: string }>({ sid: '', marks: new Map() });
  // The one read at a time: waiting out a burst of rows (`timer`), on its way (`ac`), and the
  // reads that failed in a row. Rows that arrive meanwhile are looked at when it ends: a read is
  // never cut short for them, or a busy turn would never see one finish.
  const work = useRef<{ timer?: ReturnType<typeof setTimeout>; ac?: AbortController; fails: Fails }>({ fails: { tail: 0, page: 0 } });
  const [again, setAgain] = useState(0);
  // Moves with every read that settled: the marks changed, though what the rows draw may not have.
  const [settled, setSettled] = useState(0);
  const live = useRef(new Map<string, string>());
  // What to read: a new array of the same rows (a delta that brought nothing) asks nothing new.
  const fromId = drawnFrom && drawnFrom.sid === sessionId ? drawnFrom.id : undefined;
  const need = useMemo(() => {
    if (!on || !sessionId || rows.length === 0 || fromId === undefined) return null;
    if (read.current.sid !== sessionId) read.current = { sid: sessionId, marks: new Map() };
    return rowsToRead(rows, read.current.marks, turnEnds ? String(turnEnds) : '', read.current.floor, readFrom(rows, fromId));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- settled: the marks ref changed with it
  }, [on, sessionId, rows, settled, turnEnds, fromId]);
  const needRef = useRef(need);
  needRef.current = need;
  if (unread) unread.current = need !== null;
  const needKey = need?.key ?? '';
  useEffect(() => {
    const w = work.current;
    if (!sessionId || !needKey || w.timer !== undefined || w.ac) return;
    // An answer settles only the rows it covered (settledBy); the others stay to be read.
    const settle = (want: WrittenRead, ids: readonly string[], got: ReadRows, floor?: string) => {
      const marks = marksAfter(read.current.marks, want, ids);
      read.current = { sid: sessionId, marks, floor: floor ?? read.current.floor };
      w.fails = { ...w.fails, [kindOf(want)]: 0 };
      setSettled((n) => n + 1);
      setState((prev) => heldAfter(prev, sessionId, marks, got));
    };
    w.timer = setTimeout(() => {
      w.timer = undefined;
      const want = needRef.current;
      if (!want) return;
      // Only rows no read can reach are unread: they fall back, no request.
      if (want.tail === 0 && !want.before) { settle(want, want.ids, NO_ROWS); return; }
      const ac = new AbortController();
      w.ac = ac;
      // Failed, or still loading (no row yet): asked again a few times, then the rows fall back
      // to what they hold (their hidden lines after their words).
      // A page gives up only its own rows: the rows above it stay for a later page.
      const kind = kindOf(want);
      const failed = () => {
        w.fails = { ...w.fails, [kind]: w.fails[kind] + 1 };
        if (w.fails[kind] > (kind === 'page' ? PAGE_RETRIES : RETRIES)) { settle(want, kind === 'page' ? want.own ?? want.ids : want.ids, NO_ROWS); return; }
        w.timer = setTimeout(() => { w.timer = undefined; setAgain((n) => n + 1); }, RETRY_MS);
      };
      readWritten(sessionId, want, ac.signal)
        .then((res) => {
          if (ac.signal.aborted) return;
          w.ac = undefined;
          // A page this session can never have (a journal, the record gone): no page reaches its rows.
          // Any other (`unreadable`: the host could not read it now) is a failed read.
          if (res.unavailable) { if (FINAL_UNAVAILABLE.has(res.unavailable)) settle(want, want.ids, NO_ROWS); else failed(); return; }
          if (res.messages.length === 0 && !want.before) { failed(); return; }
          const written = new Map<string, string>();
          const asides = new Map<string, readonly HistoryAside[] | null>();
          for (const m of res.messages) {
            if (!m.msgId) continue;
            if (m.role === 'assistant' && m.rawText !== undefined) written.set(m.msgId, m.rawText);
            asides.set(m.msgId, m.asides?.length ? m.asides : null);
          }
          const got = settledBy(want, new Set(asides.keys()), res);
          settle(want, got.ids, { written, asides }, got.floor);
        })
        .catch((err: unknown) => {
          if (ac.signal.aborted) return;
          w.ac = undefined;
          log.warn('session', 'written replies read failed', { sessionId, error: String(err), before: want.before?.at });
          failed();
        });
    }, SETTLE_MS);
  }, [sessionId, needKey, again, settled]);
  // Another session, the experiment off, or the chat gone: its read ends there.
  useEffect(() => () => {
    const w = work.current;
    clearTimeout(w.timer);
    w.ac?.abort();
    work.current = { fails: { tail: 0, page: 0 } };
  }, [sessionId, on]);
  const held = state.sid === sessionId ? state : EMPTY;
  return useMemo(() => (on ? writtenReplies(held, live.current, engine, engineName, inPlace) : null), [on, held, engine, engineName, inPlace]);
}

/**
 * One read of the replies as written, with the chat's own reads (`raw`): the tail read, which asks
 * for exactly its tail (`turns: 0`: left out, the client adds ten turns and the server takes the
 * larger window), or the older page before a row, as "Load earlier turns" reads it.
 */
async function readWritten(sessionId: string, want: WrittenRead, signal: AbortSignal): Promise<{ messages: SessionHistoryMessage[]; reachedStart?: boolean; windowed?: boolean; unavailable?: string }> {
  if (!want.before) return fetchSessionHistory(sessionId, { tail: want.tail, turns: 0, raw: true, signal });
  // A page that fell in a gap (rows the chat does not hold) moves down to the page before it, PAGE_HOPS times at most.
  let before: { at: string; id?: string } | undefined = want.before;
  for (let hop = 0; ; hop++) {
    const page = await fetchSessionHistoryBefore(sessionId, before.at, before.id, signal, { raw: true, deadlineMs: PAGE_DEADLINE_MS });
    before = page.unavailable || hop >= PAGE_HOPS ? undefined : pageHop({ ...want, before }, page);
    if (!before) return page;
  }
}

type Fails = { tail: number; page: number };
const kindOf = (want: WrittenRead): keyof Fails => (want.before ? 'page' : 'tail');

/**
 * What the chat holds after a read: the same object when the read changed nothing its rows draw
 * (the read after a turn's end mostly brings nothing new, and a new object draws every row again).
 */
function heldAfter(prev: Held, sessionId: string, marks: ReadonlyMap<string, string>, got: ReadRows): Held {
  const same = prev.sid === sessionId;
  const byId = new Map(same ? prev.byId : NONE);
  const asides = new Map(same ? prev.asides : NO_ASIDES);
  let changed = !same || !prev.ready || prev.read.size !== marks.size;
  for (const [id, text] of got.written) {
    if (byId.get(id) === text) continue;
    byId.set(id, text);
    changed = true;
  }
  // A row read again with no asides lost them (they stood after the last row, which it no longer is).
  for (const [id, list] of got.asides) {
    const before = asides.get(id);
    if (!list) { if (before) { asides.delete(id); changed = true; } continue; }
    if (before && JSON.stringify(before) === JSON.stringify(list)) continue;
    asides.set(id, list);
    changed = true;
  }
  if (!changed) for (const id of marks.keys()) if (!prev.read.has(id)) { changed = true; break; }
  return changed ? { sid: sessionId, byId, asides, read: new Set(marks.keys()), ready: true } : prev;
}

/** The value a chat's rows read: what the reads hold, and the replies that streamed here (one map for the chat's life). */
function writtenReplies(held: Held, live: Map<string, string>, engine: boolean, engineName: string, inPlace: boolean): WrittenReplies {
  return {
    inPlace,
    byId: held.byId,
    asides: held.asides,
    engine,
    engineName,
    read: held.read,
    ready: held.ready,
    remember: (msgId, written) => {
      live.delete(msgId);
      live.set(msgId, written);
      if (live.size > REMEMBERED_MAX) live.delete(live.keys().next().value!);
    },
    remembered: (msgId) => live.get(msgId),
  };
}
