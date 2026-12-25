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
 * A window still growing (a step a frame after an open) is read for the rows it will draw, in one
 * read, and what a chat read is kept per session for the next open of it (2026-12-19, on a test
 * fixture: after an open the read followed the window a step at a time, 4 to 7 reads each
 * carrying every row below again, and read the same rows anew at every open).
 *
 * An open asks for none of it (2026-12-24): its own reads bring the replies as written with the rows
 * (cache/written-answers.ts), and a row an answer holds as the chat draws it is read by that answer.
 * While such a read is on its way none is asked here. What is left is read as above: rows no answer
 * of this open held (kept from an earlier visit), a turn's new rows, the lines after the last row.
 */
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { fetchSessionHistory, fetchSessionHistoryBefore } from '@/api/sessions';
import { useExperimental } from '@/hooks/useExperimental';
import { useHiddenPartsEngine } from '@/hooks/useHiddenPartsEngine';
import { useHiddenPartsUnseen } from '@/hooks/useHiddenPartsUnseen';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { afterPaintOrSoon } from '@/utils/after-paint';
import { log } from '@/utils/log';
import type { HistoryAside, SessionHistoryMessage } from '@/types/session';
import { forgetWrittenRead, keepWrittenRead, keptWrittenRead, touchWrittenRead, writtenReadGeneration } from '@/cache/written-replies-kept';
import { askOrder, noteChatReadsWritten, onWrittenAnswers, writtenAnswersOf, writtenReadOut, type WrittenAnswer } from '@/cache/written-answers';
import { PAGE_HOPS, changedSince, heldByAnswer, marksAfter, marksOf, pageHop, readFrom, rowsToRead, settledBy, type WrittenRead, type WrittenRow } from './written-replies-model';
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
/**
 * The text of an open's first screen waits this long at most for the whole read's rows: drawn just ahead
 * of them it held them up, and was drawn once more with them. A host that answers later than that shows
 * the first screen's cards meanwhile.
 */
const WHOLE_SOON_MS = 100;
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
  /** Whether the lines the model does not see are drawn too (the switch under that one). */
  unseen: boolean;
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
export function useHiddenAsides(): Pick<WrittenReplies, 'asides' | 'engine' | 'unseen' | 'engineName'> | null {
  const held = useContext(WrittenRepliesContext);
  return held?.inPlace ? held : null;
}

interface Held { sid: string; byId: ReadonlyMap<string, string>; asides: ReadonlyMap<string, readonly HistoryAside[]>; read: ReadonlySet<string>; ready: boolean }
const EMPTY: Held = { sid: '', byId: NONE, asides: NO_ASIDES, read: NO_IDS, ready: false };
/**
 * What a chat of the session last read (its marks, floor and replies), kept for the next chat of
 * it (cache/written-replies-kept.ts), which reads only the rows changed or new since, and draws
 * none of what was read of a row changed since (changedSince). `last`: the chat's last row then.
 * Its mark is not taken by the next chat: the lines after the last row (a turn's end, the line the
 * engine writes late) are written with no row changing, and the next chat cannot tell whether that
 * happened while no chat of the session was open, so it reads the last rows again.
 * `said`: when what is held of each row was asked (askOrder): an answer asked before that says nothing of it.
 */
interface Kept { marks: ReadonlyMap<string, string>; said: ReadonlyMap<string, number>; floor?: string; held: Held; last?: string }
/** What a kept read holds, for its bound: the characters of its replies and of its lines. */
function charsOf(held: Held): number {
  let n = 0;
  for (const text of held.byId.values()) n += text.length;
  for (const list of held.asides.values()) for (const a of list) n += a.text.length + (a.lines?.reduce((k, l) => k + l.text.length, 0) ?? 0);
  return n;
}
/** What a seed's replies keep of its rows that `rows` still hold as they were read, and the rows changed since. */
function unchangedPart(seed: Kept, rows: readonly WrittenRow[]): { held: Held; changed: ReadonlySet<string> } {
  const changed = changedSince(rows, seed.marks);
  if (changed.size === 0) return { held: seed.held, changed };
  const byId = new Map(seed.held.byId);
  const asides = new Map(seed.held.asides);
  const readIds = new Set(seed.held.read);
  for (const id of changed) { byId.delete(id); asides.delete(id); readIds.delete(id); }
  return { held: { ...seed.held, byId, asides, read: readIds }, changed };
}
/**
 * A chat coming to a session: what an earlier chat of it read (`seed`), taken once, its marks and
 * its replies together (a kept read gone by the chat's first settle took both with it), and the
 * session's generation then (cache/written-replies-kept.ts: after the session's caches were dropped,
 * a chat that came before keeps nothing more). A new one each time the chat comes to a session,
 * also back to one it showed before: what it read there then is not taken as its own again.
 */
interface Entry { sid: string; seed?: Kept; generation: string }
const NO_MARKS: ReadonlyMap<string, string> = new Map();
const NEVER_SAID: ReadonlyMap<string, number> = new Map();
/** Tests only: every kept read forgotten. */
export function __resetWrittenRepliesForTesting(): void { forgetWrittenRead(); }
/** What one read holds: the written replies, and for every row it covers its asides (none: the row has none now). */
interface ReadRows { written: ReadonlyMap<string, string>; asides: ReadonlyMap<string, readonly HistoryAside[] | null> }
const NO_ROWS: ReadRows = { written: NONE, asides: new Map() };

/**
 * The written replies of `sessionId` for the rows its chat shows: read when the experiment comes
 * on or the session changes, then for the rows that need it as the chat changes (rowsToRead).
 * `quiet`: no turn is running; when one ends the last rows are read again (the lines after them).
 * `engineName`: the session's engine as the chat names it, for the labels of its hidden lines.
 * `drawnFrom`: the id of the first row the chat's render window draws once it has grown, for the
 * session it draws (undefined: no window drawn yet, nothing is read; null: read every row): a
 * window still growing (a step a frame after an open) is read once, for every row it will draw.
 * `cards`: the chat draws thread cards (chat-cards-mode.ts useChatCardsOn, read once by the chat):
 * they read the replies as written too (chat-thread-card.tsx), with nothing drawn in place. Undefined
 * while its task is not known: read as no cards, and never taken for a plain chat.
 * Null with the experiment off and no cards.
 * `unread`: told, at every draw, whether rows the chat shows still wait for their read (a ref: the
 * answer itself draws the rows; a kept place that lands waits on it, useReadingPlace `loading`).
 */
export function useWrittenReplies(sessionId: string | null | undefined, rows: readonly WrittenRow[], engineName: string, quiet = true, drawnFrom?: { sid: string; id: string | null }, unread?: { current: boolean }, cards?: boolean): WrittenReplies | null {
  const inPlace = useExperimental('chat_hidden_parts');
  const on = inPlace || cards === true;
  // Before the chat's own reads go out (they are asked after the commit), so that they bring what it reads.
  // Nothing is said while its task is not known: a chat not known to be plain brings them.
  const reads = on ? true : cards;
  useLayoutEffect(() => { if (sessionId && reads !== undefined) noteChatReadsWritten(sessionId, reads); }, [sessionId, reads]);
  // Read once for the chat, not by every row.
  const engine = useHiddenPartsEngine();
  const unseen = useHiddenPartsUnseen();
  // Moves when a turn ends, and once more a moment later: the last row's mark carries it.
  const [turnEnds, setTurnEnds] = useState(0);
  const wasQuiet = useRef(quiet);
  /** When the last row was last said to be read again (askOrder): an answer asked before that has the row, not the lines after it. */
  const endAt = useRef(0);
  useEffect(() => {
    const ended = quiet && !wasQuiet.current;
    wasQuiet.current = quiet;
    if (!on || !ended) return;
    const readLast = () => { endAt.current = askOrder(); setTurnEnds((n) => n + 1); };
    readLast();
    const late = setTimeout(readLast, LATE_LINES_MS);
    return () => clearTimeout(late);
  }, [on, quiet]);
  // The chat's coming to its session (Entry), as state: set during the draw that shows the new
  // session (React draws again at once), so nothing is written outside React while it draws.
  const [entered, setEntered] = useState<Entry | null>(null);
  let entry = entered;
  if (on && sessionId && entered?.sid !== sessionId) {
    entry = { sid: sessionId, seed: keptWrittenRead<Kept>(sessionId), generation: writtenReadGeneration(sessionId) };
    setEntered(entry);
  }
  if (entry?.sid !== sessionId) entry = null;
  // The kept read it took is the newest again (the store's own order), after the commit.
  useEffect(() => { if (entered?.seed) touchWrittenRead(entered.sid); }, [entered]);
  // What this chat's own reads hold, for the entry they were read in: the state it drew, and its
  // last settle's (before React draws it).
  const [state, setState] = useState<{ entry: Entry | null; held: Held }>({ entry: null, held: EMPTY });
  const own = useRef<{ entry: Entry | null; held: Held }>({ entry: null, held: EMPTY });
  // Each reply as last read by this chat (its mark), and the oldest row a cut tail answer held (rows
  // above it are read by older pages), for the entry they were read in. Written by its settles only.
  const read = useRef<{ entry: Entry | null; marks: ReadonlyMap<string, string>; said: ReadonlyMap<string, number>; floor?: string }>({ entry: null, marks: NO_MARKS, said: NEVER_SAID });
  const seed = entry?.seed;
  // Until the chat's own first read settles: what it shows of the seed (the rows changed since it
  // was read show none of it), and the marks it reads by (the seed's, less its last row, whose
  // lines may have been written while no chat was open, and less the rows changed since).
  const seedPart = useMemo(() => (seed ? unchangedPart(seed, rows) : null), [seed, rows]);
  const seeded = seedPart?.held ?? EMPTY;
  const seedMarks = useMemo(() => {
    if (!seed) return NO_MARKS;
    const marks = new Map(seed.marks);
    if (seed.last) marks.delete(seed.last);
    for (const id of seedPart!.changed) marks.delete(id);
    return marks;
  }, [seed, seedPart]);
  const ownRead = entry && read.current.entry === entry ? read.current : null;
  const marksNow = ownRead ? ownRead.marks : seedMarks;
  const floorNow = ownRead ? ownRead.floor : seed?.floor;
  // What a settle starts from, as the last commit drew it.
  const drawn = useRef({ entry, seeded, seedMarks, rows });
  useLayoutEffect(() => { drawn.current = { entry, seeded, seedMarks, rows }; });
  // The one read at a time: waiting out a burst of rows (`timer`), on its way (`ac`), and the
  // reads that failed in a row. Rows that arrive meanwhile are looked at when it ends: a read is
  // never cut short for them, or a busy turn would never see one finish.
  // `gaveUp`: rows settled with no answer (failed, unreachable): not kept for the next chat, which asks again.
  // `taking`: what the open brought is to be taken, two frames on (takeLater; the last call that counted from new rows).
  const work = useRef<{ timer?: ReturnType<typeof setTimeout>; ac?: AbortController; taking?: object; fails: Fails; gaveUp: Set<string> }>({ fails: { tail: 0, page: 0 }, gaveUp: new Set() });
  const [again, setAgain] = useState(0);
  // Moves with every read that settled: the marks changed, though what the rows draw may not have.
  const [settled, setSettled] = useState(0);
  const live = useRef(new Map<string, string>());
  // What to read: a new array of the same rows (a delta that brought nothing) asks nothing new.
  const fromId = drawnFrom && drawnFrom.sid === sessionId ? drawnFrom.id : undefined;
  const need = useMemo(() => {
    if (!on || !sessionId || rows.length === 0 || fromId === undefined) return null;
    return rowsToRead(rows, marksNow, turnEnds ? String(turnEnds) : '', floorNow, readFrom(rows, fromId));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- settled: the marks changed with it
  }, [on, sessionId, rows, settled, turnEnds, fromId, marksNow, floorNow]);
  const needRef = useRef(need);
  needRef.current = need;
  if (unread) unread.current = need !== null;
  const needKey = need?.key ?? '';
  // An answer settles only the rows it covered (settledBy); the others stay to be read.
  // `sid`: the session it was asked for (this function always runs the latest commit's, which may draw another).
  // `asked`: when each row's answer was asked. A row held from an answer asked later (`said`) stays as it is.
  const settle = useLeanCallback((sid: string, want: Pick<WrittenRead, 'before' | 'marks'>, answered: readonly string[], brought: ReadRows, asked: (id: string) => number, floor?: string) => {
    const w = work.current;
    const at = drawn.current;
    // The chat drew another session since this read was asked (its cleanup, which aborts it, runs
    // after that commit: a switch inside a transition leaves a few ms between them): it settles
    // nothing, never this read's rows under the other session's entry, nor its generation.
    if (!at.entry || at.entry.sid !== sid) return;
    const before = read.current.entry === at.entry ? read.current : { marks: at.seedMarks, said: at.entry.seed?.said ?? NEVER_SAID, floor: at.entry.seed?.floor };
    const speaks = (id: string) => (before.said.get(id) ?? -1) <= asked(id);
    const ids = answered.filter(speaks);
    const got = brought === NO_ROWS ? NO_ROWS : { written: onlyOf(brought.written, speaks), asides: onlyOf(brought.asides, speaks) };
    // The rows drawn now, not those of the ask: an answer asked later may have brought more since.
    const here = new Set(at.rows.map((r) => r.msgId));
    const marks = marksAfter(before.marks, want, ids, here);
    const said = onlyOf(before.said, (id) => here.has(id));
    if (got !== NO_ROWS) for (const id of ids) said.set(id, asked(id));
    read.current = { entry: at.entry, marks, said, floor: floor ?? before.floor };
    w.fails = { ...w.fails, [kindOf(want)]: 0 };
    for (const id of ids) { if (got === NO_ROWS) w.gaveUp.add(id); else w.gaveUp.delete(id); }
    const next = heldAfter(own.current.entry === at.entry ? own.current.held : at.seeded, sid, marks, got);
    own.current = { entry: at.entry, held: next };
    // A row given up shows its fallback here; the next chat asks again first, and draws it in place.
    const keptMarks = new Map(marks);
    for (const id of w.gaveUp) keptMarks.delete(id);
    const keptHeld = w.gaveUp.size ? { ...next, read: new Set(keptMarks.keys()) } : next;
    keepWrittenRead<Kept>(sid, { marks: keptMarks, said, floor: read.current.floor, held: keptHeld, last: lastIdOf(at.rows) }, charsOf(keptHeld), at.entry.generation);
    // Until the draw this asks for, what is still to be read is not known: that draw asks (`settled`).
    needRef.current = null;
    setSettled((n) => n + 1);
    setState(own.current);
  }, []);
  // What the chat's own open brought, for the rows the last commit drew: those the reader itself would read
  // (the window's and its margin), or `all` of them.
  const take = useLeanCallback((all: boolean) => {
    const list = entry ? writtenAnswersOf(entry.sid).list : [];
    if (!entry || list.length === 0) return;
    const marks = marksOf(rows, turnEnds ? String(turnEnds) : '');
    const last = lastIdOf(rows);
    const mine = all ? marks : new Set(rows.slice(readFrom(rows, fromId ?? null)).map((m) => m.msgId));
    // An answer speaks for a row only when it was asked after what is held of it: neither the marks nor
    // the row show the lines beside it (a turn's closing lines), which a later read may have brought.
    const said = new Map(read.current.entry === entry ? read.current.said : entry.seed?.said);
    const now = new Map<string, number>();
    const got = { written: new Map<string, string>(), asides: new Map<string, readonly HistoryAside[] | null>() };
    // The rows as they stand once these answers are taken: the last one without the turn's stamp when its answer was
    // asked before the turn ended. What it was written as shows at once; the lines after it are still to be read.
    const asTaken = new Map(marks);
    // The whole answer reaches at least as far as a tail read of the reader's own: the rows above it (a copy of
    // before, from the browser) are for an older page at once.
    const whole = list[list.length - 1]!;
    const floor = whole.asked > 0 ? whole.rows.find((m) => m.msgId && marks.has(m.msgId))?.msgId : undefined;
    for (const answer of [...list].reverse()) {
      const fresh = new Set(heldByAnswer(marks, marksOf(answer.rows))
        .filter((id) => mine.has(id) && answer.asked > (said.get(id) ?? -1)));
      if (fresh.size === 0) continue;
      const part = rowsRead(answer.rows.filter((m) => m.msgId && fresh.has(m.msgId)));
      for (const [id, text] of part.written) got.written.set(id, text);
      for (const [id, lines] of part.asides) got.asides.set(id, lines);
      for (const id of fresh) { said.set(id, answer.asked); now.set(id, answer.asked); }
      if (last && fresh.has(last) && answer.asked < endAt.current) asTaken.set(last, marksOf(rows).get(last)!);
    }
    if (now.size) settle(entry.sid, { marks: asTaken }, [...now.keys()], got, (id) => now.get(id)!, floor);
  }, []);
  // The rows an open brings are drawn first, and what their replies hold as written after that paint. Taken
  // as the answer came in, it drew the rows of before once more, with every card, ahead of the new ones
  // (seen in a profile of an open, 2026-12-24).
  // Two frames on: the page notes an open's first screen in the second one (session-open-latency.ts), and a draw
  // between the two would hold that frame up. New rows count anew (`fresh`), and so does the whole read's
  // answer: its rows are drawn some moments after it is in.
  const takeLater = useLeanCallback((sessionId: string, fresh: boolean) => {
    const w = work.current;
    if (w.taking && !fresh) return;
    w.taking = undefined;
    if (writtenAnswersOf(sessionId).list.length === 0) return;
    const mine = {};
    w.taking = mine;
    // The rows the window draws, then those above it: their text shows nothing yet, and would hold up the draw that does.
    const go = (all: boolean) => {
      // Another session's work now, or newer rows count.
      if (work.current !== w || w.taking !== mine) return;
      take(all);
      if (!all) { afterPaintOrSoon(() => go(true)); return; }
      w.taking = undefined;
      ask(sessionId);
    };
    afterPaintOrSoon(() => afterPaintOrSoon(() => { if (rowsToCome(sessionId, drawn.current.rows)) setTimeout(() => go(false), WHOLE_SOON_MS); else go(false); }));
  }, []);
  // A wait that began before these rows ends as they are committed: over between the commit and the effect below,
  // it took their text in the frame that first drew them (seen in recorded opens, 2026-12-24).
  useLayoutEffect(() => { const w = work.current; if (w.taking) w.taking = {}; }, [rows]);
  // Asks for what is still to be read, after a moment; nothing while one of the open's own reads is on its way,
  // unless a turn ended since one still out was asked: it has none of that turn's lines, and the one asked after it is later still.
  const ask = useLeanCallback((sessionId: string) => {
    const w = work.current;
    const held = () => writtenReadOut(sessionId) > endAt.current;
    if (!needRef.current || w.timer !== undefined || w.ac || held()) return;
    w.timer = setTimeout(() => {
      w.timer = undefined;
      // What the open brought comes before any read of its own: what that leaves is asked after it.
      if (w.taking) return;
      const want = needRef.current;
      // The open's own read went out meanwhile: what it does not bring is asked when it is in.
      if (!want || held()) return;
      // Only rows no read can reach are unread: they fall back, no request.
      if (want.tail === 0 && !want.before) { settle(sessionId, want, want.ids, NO_ROWS, askOrder); return; }
      const ac = new AbortController();
      w.ac = ac;
      const asked = askOrder();
      // Failed, or still loading (no row yet): asked again a few times, then the rows fall back
      // to what they hold (their hidden lines after their words).
      // A page gives up only its own rows: the rows above it stay for a later page.
      const kind = kindOf(want);
      const failed = () => {
        w.fails = { ...w.fails, [kind]: w.fails[kind] + 1 };
        if (w.fails[kind] > (kind === 'page' ? PAGE_RETRIES : RETRIES)) { settle(sessionId, want, kind === 'page' ? want.own ?? want.ids : want.ids, NO_ROWS, () => asked); return; }
        w.timer = setTimeout(() => { w.timer = undefined; setAgain((n) => n + 1); }, RETRY_MS);
      };
      readWritten(sessionId, want, ac.signal)
        .then((res) => {
          if (ac.signal.aborted) return;
          w.ac = undefined;
          // A page this session can never have (a journal, the record gone): no page reaches its rows.
          // Any other (`unreadable`: the host could not read it now) is a failed read.
          if (res.unavailable) { if (FINAL_UNAVAILABLE.has(res.unavailable)) settle(sessionId, want, want.ids, NO_ROWS, () => asked); else failed(); return; }
          if (res.messages.length === 0 && !want.before) { failed(); return; }
          const rowsGot = rowsRead(res.messages);
          const got = settledBy(want, new Set(rowsGot.asides.keys()), res);
          settle(sessionId, want, got.ids, rowsGot, () => asked, got.floor);
        })
        .catch((err: unknown) => {
          if (ac.signal.aborted) return;
          w.ac = undefined;
          log.warn('session', 'written replies read failed', { sessionId, error: String(err), before: want.before?.at });
          failed();
        });
    }, SETTLE_MS);
  }, []);
  useEffect(() => { if (sessionId && needKey) ask(sessionId); }, [sessionId, needKey, again, settled, ask]);
  // Another session, the experiment off, or the chat gone: its read ends there.
  useEffect(() => () => {
    const w = work.current;
    clearTimeout(w.timer);
    w.ac?.abort();
    work.current = { fails: { tail: 0, page: 0 }, gaveUp: new Set() };
  }, [sessionId, on]);
  // Rows drawn, or an answer of the open in (or failed) with no row changed: what it brought is taken, and what it left is asked for.
  // After the effect above: its cleanup starts the next session's work anew.
  useEffect(() => { if (on && sessionId) takeLater(sessionId, true); }, [on, sessionId, entry, rows, turnEnds, takeLater]);
  useEffect(() => {
    if (!on || !sessionId) return;
    return onWrittenAnswers(sessionId, () => { takeLater(sessionId, wholeIn(sessionId) !== undefined || !writtenAnswersOf(sessionId).waiting); ask(sessionId); });
  }, [on, sessionId, takeLater, ask]);
  // A chat of a session another chat read shows that read at once, until its own reads add to it.
  const held = entry && state.entry === entry ? state.held : seeded;
  return useMemo(() => (on ? writtenReplies(held, live.current, { engine, unseen }, engineName, inPlace) : null), [on, held, engine, unseen, engineName, inPlace]);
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
const kindOf = (want: Pick<WrittenRead, 'before'>): keyof Fails => (want.before ? 'page' : 'tail');

/** What an answer's rows say of each id: the reply as written, and the lines beside it. */
function rowsRead(messages: readonly SessionHistoryMessage[]): ReadRows {
  const written = new Map<string, string>();
  const asides = new Map<string, readonly HistoryAside[] | null>();
  for (const m of messages) {
    if (!m.msgId) continue;
    if (m.role === 'assistant' && m.rawText !== undefined) written.set(m.msgId, m.rawText);
    asides.set(m.msgId, m.asides?.length ? m.asides : null);
  }
  return { written, asides };
}

/** The answer of the open's whole read, once it is in. */
function wholeIn(sessionId: string): WrittenAnswer | undefined {
  const last = writtenAnswersOf(sessionId).list.at(-1);
  return last && last.asked > 0 ? last : undefined;
}

/**
 * Whether an open's read still has rows to bring to the chat that draws `rows`: the whole read is on its
 * way, or in and holding a row the chat has not drawn. Not asked of the open's own clock
 * (session-open-latency.ts): that one measures, and its read ends as the rows are handed over, before they are drawn.
 */
function rowsToCome(sessionId: string, rows: readonly WrittenRow[]): boolean {
  const whole = wholeIn(sessionId);
  if (!whole) return writtenAnswersOf(sessionId).waiting;
  const drawn = new Set(rows.map((m) => m.msgId));
  return whole.rows.some((m) => m.msgId && !drawn.has(m.msgId));
}

/** The entries of the ids that pass. */
function onlyOf<T>(map: ReadonlyMap<string, T>, keep: (id: string) => boolean): Map<string, T> {
  return new Map([...map].filter(([id]) => keep(id)));
}

/** The id of the chat's last row that has one. */
function lastIdOf(rows: readonly WrittenRow[]): string | undefined {
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i]!.msgId) return rows[i]!.msgId;
  return undefined;
}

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
function writtenReplies(held: Held, live: Map<string, string>, shown: { engine: boolean; unseen: boolean }, engineName: string, inPlace: boolean): WrittenReplies {
  return {
    inPlace,
    byId: held.byId,
    asides: held.asides,
    ...shown,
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
