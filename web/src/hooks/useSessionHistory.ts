import { ROW_LINE_FIELDS } from '../../../src/core/org/row-lines';
import { storedHistoryFailure } from '../../../src/core/history-remote/stored-history-words';
import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react';
import { useShownSignal, whileShown, type ShownSource } from '@/contexts/RouteShownContext';
import { fetchSessionHistory, fetchSessionHistoryBefore, HISTORY_LOADING_JOIN_BUDGET_MS, HISTORY_LOADING_JOIN_GAP_MS, HISTORY_TAIL_LIMIT } from '@/api/sessions';
import { perf } from '@/utils/perf-logger';
import { hasReadableOpenRows, rowsChange, noteSessionOpenSource, noteSessionReadHeld, sessionOpenCurrentRecorder, sessionOpenStageRecorder, type HeldPageAsk, type OpenCurrentRecorder } from '@/utils/session-open-latency';
import { takeSessionOpenHistory } from '@/api/session-open-prime';
import { log } from '@/utils/log';
import { keepEqual } from '@/utils/keep-equal';
import { useHeldState } from './held-state';
import { useLeanCallback } from './useLeanCallback';
import { useSetOnChange } from './useSetOnChange';
import { useResetOnChange } from './useResetOnChange';
import type { SessionHistoryMessage } from '@/types/session';
import {
  trackSession,
  getHistoryCache,
  setHistoryCache,
} from '@/cache/session-cache';
import { idbGetHistory } from '@/cache/history-idb';
import { computeHistoryAnchor, collectUnsettledIds } from './history-anchor';
import { planDeltaMerge, foldFullPayload, shiftedForkBoundary, prependOlderPage, mergeHistoryBackfill, sourceCountOf, cacheBehindScreen, copyBeatsScreen, heldForkPrefixIsStale, boundaryAfterFold, boundaryAfterDelta, earlierAfterFold, earlierAfterOlderPage, earlierAfterDelta, initialTextAfter, bindHeldStart, heldStartFor, bindOlderSource, olderSourceFor, keptOverUnreadSources, type HeldFileStart, type HeldOlderSource } from './history-merge';
import { fillGap, gapIndex, liveGaps, type HistoryGap } from './history-gap';
import { isPageHidden, visibleInterval } from '@/utils/page-visibility';
import { bumpReadOf } from './turn-end-read';
import type { SessionHistoryResult } from '@/api/sessions';


/** How long a memory miss waits for IndexedDB before it also asks the server for
 *  the first screen. IndexedDB normally answers well inside this, so a fast cache
 *  costs no request; a slow open no longer holds the screen. */
const IDB_FIRST_SCREEN_GRACE_MS = 150;
/** IndexedDB that has not answered by then is given up on: the network decides. */
const IDB_GIVE_UP_MS = 3_000;


/**
 * A full fetch that rides out "still loading". The server answers a read that
 * is still arriving at its request ceiling (a few seconds) with `loading` and keeps reading; asking
 * again at once joins that read, so the content arrives the moment it is in
 * (2026-10-02: the first answer at 60s blanked the view with "No conversation
 * history found" under a "live connection unavailable" banner, and the 10s
 * retry came after the read had finished). `onLoading` sees each such answer.
 */
async function fetchJoiningLoad(
  sessionId: string,
  opts: Parameters<typeof fetchSessionHistory>[1],
  onLoading: (from: string, partial: SessionHistoryResult) => void,
  isCancelled: () => boolean,
): Promise<SessionHistoryResult> {
  const startedAt = Date.now();
  for (;;) {
    const askedAt = Date.now();
    const result = await fetchSessionHistory(sessionId, { ...opts, joinLoading: false });
    if (!result.loading || isCancelled() || Date.now() - startedAt >= HISTORY_LOADING_JOIN_BUDGET_MS) return result;
    onLoading(result.loading.from, result);
    const gap = HISTORY_LOADING_JOIN_GAP_MS - (Date.now() - askedAt);
    if (gap > 0) await new Promise((resolve) => setTimeout(resolve, gap));
    if (isCancelled()) return result;
  }
}

/** Whether a row the host answered again says something else than the one held. */
function revisedDiffer(held: readonly SessionHistoryMessage[], revised: readonly SessionHistoryMessage[] | undefined): boolean {
  // Not by its thread lines, which such an answer carries apart from the row (row-lines.ts).
  const said = (m: SessionHistoryMessage | undefined) => JSON.stringify(m, (k, v: unknown) => ((ROW_LINE_FIELDS as readonly string[]).includes(k) ? undefined : v));
  return !!revised?.some((r) => said(r) !== said(held.find((m) => m.msgId === r.msgId)));
}
/** Whether a full read brought other rows than the ones shown. */
function rowsDiffer(shown: readonly SessionHistoryMessage[], now: readonly SessionHistoryMessage[]): boolean {
  return shown.length !== now.length || now.some((r, i) => r !== shown[i] && JSON.stringify(r) !== JSON.stringify(shown[i]));
}

export interface UseSessionHistoryReturn {
  messages: SessionHistoryMessage[];
  loading: boolean;
  /** Phase 2 (SSH/full fetch) still in progress — true between Phase 1 completion and Phase 2 completion */
  phase2Pending: boolean;
  /** This session's history has not had a server answer yet: what is shown
   *  (nothing, Phase 1's streams parse, or a cached copy) may stop short of the
   *  newest turn. False from the first answer on, whatever it was (fresh rows,
   *  a degraded payload, an error), and at once for an offscreen column, which
   *  skips the server read until it is visible. */
  firstCheckPending: boolean;
  /** An older page the reader asked for ("Load earlier turns") is on its way, or waits for
   *  the open's own full read to land first. The button reads this, never phase2Pending. */
  olderLoading: boolean;
  error: string | null;
  /** Non-null when the rendered history is the server's LAST-GOOD parse (live
   *  read failed — SSH down / daemon timeout). Value = underlying reason.
   *  Content is shown; caller renders a degraded-connectivity banner. */
  stale: string | null;
  /** The same, from the first failed read on: `stale` waits a while, for its banner not to blink. */
  lastGood: boolean;
  /** Non-null while the host is still sending this history (a slow link that
   *  answers; the server's read goes on and the next request joins it). Value =
   *  the host's label. What is shown stays; the caller says it is loading. */
  loadingFrom: string | null;
  /** Index in messages[] where the fork boundary is (source messages end, forked messages start) */
  forkBoundaryIndex?: number;
  /** A fork whose earlier part is in its source and cannot be read from here (api/sessions.ts). */
  earlierInSource: boolean;
  /** A fork whose sources could not be read now: why, in the server's words, while the rows held
   *  are the fork's own alone (api/sessions.ts `earlierNotReadable`). The hook asks again by itself,
   *  and what the fork inherited (or `earlierInSource`) takes its place once they can be read. */
  earlierNotReadable: string | null;
  /** Ask for them again now, not at the hook's next try ("Try again" on that line). */
  retryEarlier: () => void;
  /** Messages that exist at the source but were NOT loaded (lazy tail load).
   *  0 = we hold the full history. */
  olderHidden: number;
  /** The payload was a BOUNDED window read (whale / cold tail-bounded read):
   *  older messages exist but their COUNT is unknown (`total` is the window
   *  length), so olderHidden stays 0 — show an uncounted "Load earlier". */
  olderWindowed: boolean;
  /** The older part of a windowed transcript cannot be paged (a fork, a journal,
   *  a rewound transcript): there is nothing to offer past the loaded tail. */
  olderUnavailable: boolean;
  /** The server's reason the older part cannot be paged (`unavailable`), when it gave one. */
  olderUnavailableWhy: string | null;
  /** Counts the older pages added above the tail, so the view can reveal the
   *  newest one and keep the reader's place. */
  olderPageSeq: number;
  /** Load what is older than the rows held: the whole history for a lazy tail, or
   *  the next page for a transcript past the full read's byte ceiling. Call when
   *  the user wants to read past what is loaded. Idempotent while in flight. */
  loadFullHistory: () => void;
  /** The session's TRUE first user message (server-computed from the full parse).
   *  With lazy tail loading, messages[0] can be mid-conversation — the pinned
   *  "Initial Prompt" bubble must use this, never the loaded window's head. */
  initialUserText?: string;
  /** Stretches missing from INSIDE `messages` (a turn bigger than one server
   *  read, history-gap.ts). Each is named by the row after it. */
  gaps: HistoryGap[];
  /** How the fill of a gap stands, by the gap's afterKey (absent = idle). */
  gapStatus: Record<string, GapFillState>;
  /** Read older pages into a gap (a few at a time). Idempotent while in flight. */
  fillHistoryGap: (afterKey: string) => void;
}

export type GapFillState = 'loading' | 'failed' | 'unavailable';

/** Pages read into a gap per round (automatic on arrival, then per click). */
const GAP_FILL_PAGES = 4;
/** No gap being filled: the one record every history starts from and goes back to, so going back to it while it is held sets nothing. */
const NO_GAP_STATUS: Record<string, GapFillState> = {};

/** Sessions whose older pages were read back to the first bytes of the transcript:
 *  a windowed tail folded over those pages is not "more above", so no button. */
const pagedToStart = new Set<string>();

/** Diagnostic: count user text messages and check if they're interleaved or bunched */
function diagnoseOrdering(phase: string, sid: string, msgs: SessionHistoryMessage[]): void {
  const userIndices: number[] = [];
  for (let i = 0; i < msgs.length; i++) {
    if (msgs[i].role === 'user' && msgs[i].text?.trim()) userIndices.push(i);
  }
  if (userIndices.length === 0) {
    console.debug(`[session-history] ${phase} ${sid}: ${msgs.length} msgs, 0 user text msgs`);
    return;
  }
  // Check: are user messages bunched at the end?
  const lastAsst = msgs.reduce((max, m, i) => m.role === 'assistant' ? i : max, -1);
  const usersAfterLastAsst = userIndices.filter(i => i > lastAsst).length;
  const bunched = usersAfterLastAsst > userIndices.length / 2;
  console.debug(
    `[session-history] ${phase} ${sid}: ${msgs.length} msgs, ${userIndices.length} user text, ` +
    `lastAsst@${lastAsst}, usersAfterLast=${usersAfterLastAsst}${bunched ? ' BUNCHED' : ' interleaved'}`
  );
}

/** How long a failing live read stays out of sight before the cached-history banner shows. */
export const STALE_BANNER_GRACE_MS = 8_000;
/** Quick re-reads in a failing read's first seconds, before the steady retry. */
const STALE_EARLY_RETRY_MS = [1_500, 3_000, 4_500, 6_000, 7_500];

/**
 * A chat's ask that its next delta carry the thread lines of the rows it holds (experiment
 * reply_turn_threads, web/src/components/sessions/useTurnWroteRefresh.ts): asked when a turn of its
 * session wrote a thread, served when a delta that carried the ask came back. `wide`: the last ask
 * that wanted every held row's lines (a change moved where lines point, lib/threads-change.ts
 * LINE_KINDS); asked wide until a delta that carried it came back.
 */
export interface RowLinesAsk { asked: number; served: number; wide?: number }

/**
 * Where the rows held begin in the file, from each session's last older page (history-merge.ts
 * HeldFileStart). Kept for the tab, as `pagedToStart` is: a switch away and back, or a panel drawn
 * again, keeps it, and it is sent only while the rows it is bound to are still the oldest held.
 */
const heldStarts = new Map<string, HeldFileStart>();
/** Keep a session's bound start (none: forget it); the few sessions paged in this tab at most. */
function keepHeldStart(sessionId: string, bound: HeldFileStart | null): void {
  heldStarts.delete(sessionId);
  if (!bound) return;
  heldStarts.set(sessionId, bound);
  if (heldStarts.size > 32) heldStarts.delete(heldStarts.keys().next().value!);
}

/**
 * Two reasons a fork's sources could not be read are one reason when they say the same sentence of
 * the history storage: the raw detail after it can differ at every try, and a reason that only
 * words itself anew must not start the early retries again (each is a full read).
 */
const sameUnreadReason = (a: string | null | undefined, b: string | null | undefined): boolean => {
  if ((a ?? null) === (b ?? null)) return true;
  const said = a ? storedHistoryFailure(a)?.words : undefined;
  return !!said && !!b && said === storedHistoryFailure(b)?.words;
};

/**
 * The fork's source that holds what is above the rows held, from each session's last answer that
 * named one (history-merge.ts HeldOlderSource). Kept for the tab as `heldStarts` is, and used only
 * while the row it is bound to is still the oldest held.
 */
const olderSources = new Map<string, HeldOlderSource>();
function keepOlderSource(sessionId: string, bound: HeldOlderSource | null): void {
  olderSources.delete(sessionId);
  if (!bound) return;
  olderSources.set(sessionId, bound);
  if (olderSources.size > 32) olderSources.delete(olderSources.keys().next().value!);
}

/**
 * Two-phase session history loading:
 * Phase 1: Read local streams file (~1ms) — instant display
 * Phase 2: Async fetch source of truth (may SSH, 3-5s) — silent update
 *
 * When version > 0 (re-fetch after batch-completed), skip Phase 1 — go directly to Phase 2.
 * Phase 1 reads local streams for fast initial display; on re-fetch the client
 * already has messages rendered, so the fast-path just adds latency for no benefit.
 *
 * `enabled` (default true) gates the EXPENSIVE Phase 2 SSH fetch only. Pass
 * false for offscreen/restored-but-not-visible session columns so they render
 * instantly from the local streams/cache (Phase 1) without each firing a 20-30s
 * remote SSH history pull that would saturate the browser's ~5 HTTP/1.1 lanes
 * during the home fan-out. Flip it true when the column becomes visible to
 * trigger the full fetch. Default true preserves existing callers unchanged.
 * Or pass the page's RouteShownSignal: the hook watches it, and its caller draws nothing for a
 * flip (the chat history, whose draw rebuilds every row: 108 ms a return to Home on a big chat).
 * The flip never restarts the open: the read it held back runs then, on its own
 * (a column opened from another route mounts while the route still names that
 * page, shown false, and shows a moment later: 2026-11-17, a restarted open sent
 * its first-screen read twice and its full history landed late).
 */
export function useSessionHistory(sessionId: string | null, version = 0, enabled: ShownSource = true, linesAsk?: { current: RowLinesAsk }): UseSessionHistoryReturn {
  // What a read's answer writes and the next read builds on (the rows, the fork boundary, the
  // window flag, the open's full read pending) is held state: its ref is written by its setter,
  // never mirrored at render (held-state.ts, the 2026-12-17 delta that named the cursor after rows
  // its anchor had not seen yet).
  // Every read parses its rows anew, so a read that changed nothing (the cache's check against the
  // server, a refresh) handed every row a new object and the whole chat drew again: 2026-12-09, on
  // Home to /org the node's chat drew all its rows a second time when the check of the cached copy
  // came back the same. Rows equal to the ones held keep their objects, and an answer equal to what
  // is held keeps the array itself, so nothing draws (keep-equal.ts).
  //
  // The copy the memory cache holds is in the chat's FIRST draw. The load below used to hand it over
  // after the mount, so every chat a page switch brought back was drawn empty and then drawn again
  // with all its rows, in one piece before the first frame, and nothing above a row could tell its
  // first draw from a second one. The load still adopts it (its cursor, its refs, its check against
  // the server): rows equal to the ones held change nothing. tests/web/history-first-draw.test.ts.
  //
  // What the first draw says is what the load says once it adopted the copy, all of it: the rows, what
  // is above them (the count and the ref the older read asks), their gaps, and that their check with
  // the server is still to come. Rows drawn as if their load were over are taken for the whole answer
  // by what decides once per mount, in that commit's layout effects: a kept place above them was given
  // up, and a phone landed on the last turn of an old copy. A new state of this hook that the load
  // writes from the copy starts from it here too (tests/web/history-first-draw-load.test.ts).
  // One read for all of them, in the render that mounts the chat, kept for the load's first run: the
  // chats mounted beside this one can push the copy out of the cache before its own effect runs.
  const [first] = useState(() => ({ copy: sessionId ? getHistoryCache(sessionId) : undefined }));
  const atMount = () => first.copy;
  const [messages, messagesRef, setMessages] = useHeldState<SessionHistoryMessage[]>(() => atMount()?.messages ?? [], keepEqual);
  // The commit that put an open's full read on screen (session-open-latency.ts chatCurrent: the
  // open is current at the frame after it, drawn). A read that left the rows as they were (keepEqual
  // kept the array) commits nothing: drawn as it is. The rows a commit drew are the held ones then
  // (nothing sets them between a render and its commit).
  const committedRowsRef = useRef(messagesRef.current);
  const commitWaitRef = useRef<Array<() => void>>([]);
  useLayoutEffect(() => {
    committedRowsRef.current = messagesRef.current;
    const waiting = commitWaitRef.current;
    commitWaitRef.current = [];
    for (const then of waiting) then();
  }, [messages]);
  const afterRowsCommit = useRef((then: () => void) => {
    if (messagesRef.current === committedRowsRef.current) then();
    else commitWaitRef.current.push(then);
  }).current;
  const [loading, setLoading] = useState(false);
  const [phase2Pending, phase2PendingRef, setPhase2Pending] = useHeldState(() => !!atMount());
  const [olderLoading, setOlderLoading] = useSetOnChange(false);
  /** "Load earlier turns" clicked while the open's full read was still on its way. */
  const olderQueuedRef = useRef(false);
  const [firstCheckPending, setFirstCheckPending] = useSetOnChange(sessionId !== null);
  const [error, setError] = useSetOnChange<string | null>(null);
  // Server served its last-good parse because the live read failed (SSH down /
  // daemon timeout). Content renders; caller shows a degraded banner. Distinct
  // from `error` (which blanks the view when there's nothing to show).
  const [stale, setStale] = useSetOnChange<string | null>(null);
  // What the banner shows: `stale` once it has lasted STALE_BANNER_GRACE_MS. A
  // deploy restarts the server, and its first dial to a remote host leaves the
  // live read failing for a few seconds while the session runs on untouched
  // (2026-11-03: every clouddev session flashed "Reconnecting" for about 10 s
  // on a deploy that changed nothing there). The content shown is the same.
  const [staleBanner, setStaleBanner] = useSetOnChange<string | null>(null);
  const staleSinceRef = useRef(0);
  const [loadingFrom, setLoadingFrom] = useSetOnChange<string | null>(null);
  const [forkBoundaryIndex, forkBoundaryRef, setForkBoundaryIndex] = useHeldState<number | undefined>(() => atMount()?.forkBoundaryIndex);
  const [earlierInSource, earlierInSourceRef, setEarlierInSource] = useHeldState(() => !!atMount()?.earlierInSource);
  // The rows held are a fork's own alone because its sources could not be read now: the answer's
  // words for it. Set and cleared by the full answer that became the rows held (noteOlderSource).
  const [earlierNotReadable, earlierNotReadableRef, setEarlierNotReadable] = useHeldState<string | null>(null);
  /** The retry below, while it runs: "Try again" asks through it at once. */
  const retryNowRef = useRef<(() => void) | null>(null);

  // Cursor = combined-message count the client has synced to. Advances on every
  // successful full/delta fetch; reset on session switch. Held in a ref so a
  // `version` bump (turn boundary) reuses it without re-running the initial load.
  const cursorRef = useRef(0);
  // Whether a read answered the cursor (or a kept copy carried it): a known 0 is an empty session,
  // read as a delta at its turn's end; an unknown 0 is a first load still on its way (turn-end-read.ts).
  const cursorKnownRef = useRef(false);
  /** The cursor a read answered or a kept copy carried. Every answer site goes through here. */
  const adoptCursor = (at: number) => { cursorRef.current = at; cursorKnownRef.current = true; };
  // `enabled` as the page shows it, read by the load when it decides (not one of its deps).
  const shownSignal = useShownSignal(enabled);
  /** The read the load held back while not shown; run once it is (the effect after the load). */
  const heldReadRef = useRef<(() => void) | null>(null);
  /** A held delta is the load run again, once shown: its first screen is already in. */
  const [heldDeltaRun, setHeldDeltaRun] = useState(0);
  /** The open's line while it waits for what its host says after a held page: told by the read that reaches the host. */
  const heldPageRef = useRef<HeldPageAsk | null>(null);
  const heldPageRead = (changed: boolean) => { heldPageRef.current?.read(changed, afterRowsCommit); heldPageRef.current = null; };
  // Lazy tail load: how many messages exist BEFORE messages[0] at the source
  // (`?tail=` slice). cursor space includes them; planDeltaMerge gets this as
  // baseOffset so its length guard still adds up.
  const [olderHidden, setOlderHidden] = useSetOnChange<number>(() => atMount()?.baseOffset ?? 0);
  const baseOffsetRef = useRef(olderHidden);
  const [olderWindowed, olderWindowedRef, setOlderWindowed] = useHeldState(false);
  const [olderUnavailable, setOlderUnavailable] = useSetOnChange(false);
  const [olderUnavailableWhy, setOlderUnavailableWhy] = useSetOnChange<string | null>(null);
  const [olderPageSeq, olderPageSeqRef, setOlderPageSeq] = useHeldState(0);
  const pagedSessionRef = useRef<string | null>(null);
  // Gaps inside the held rows (history-gap.ts). The ref is what folds read, so a
  // fold in the same tick as the previous one sees its gaps.
  const [gaps, gapsRef, setGaps] = useHeldState<HistoryGap[]>(() => { const kept = atMount(); return kept ? liveGaps(kept.messages, kept.gaps) : []; }, keepEqual);
  const [gapStatus, gapStatusRef, setGapStatus] = useHeldState<Record<string, GapFillState>>(NO_GAP_STATUS);
  // afterKeys already filled automatically once: a shrunk gap is not new work.
  const gapAutoFilledRef = useRef(new Set<string>());
  const gapFillingRef = useRef(new Set<string>());
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;
  // True first user message (server-computed). Sticky for the session's life —
  // deltas and degraded payloads don't carry it, so only adopt, never clear, except on
  // session switch and when an answer says the fork's earlier part is in its source
  // (history-merge.ts initialTextAfter). Ref mirror for cache writes inside callbacks.
  const [initialUserText, setInitialUserText] = useSetOnChange<string | undefined>(() => atMount()?.initialUserText);
  const initialUserTextRef = useRef<string | undefined>(initialUserText);
  const adoptInitialUserText = (result: { initialUserText?: string; earlierInSource?: boolean }) => {
    const next = initialTextAfter(result, initialUserTextRef.current);
    if (next !== initialUserTextRef.current) {
      initialUserTextRef.current = next;
      setInitialUserText(next);
    }
  };
  // A REFRESH must never come back with fewer rows than we already show. Every
  // full payload REPLACES messages[], so a fixed 400-row tail silently drops
  // rows off the HEAD once deltas have pushed the held array past 400 (held
  // 425, refetch 400 → 25 rows vanish above the reader, scrollHeight collapses
  // by thousands of px) and it undoes a "Load earlier" full load outright. Ask
  // for at least what we hold; the initial load, which holds nothing, keeps the
  // plain lazy tail. `held` is passed per call site: the rows its own request
  // replaces.
  const refreshTail = (held: number) => Math.max(HISTORY_TAIL_LIMIT, held);

  // Adopt a full (possibly tail-sliced) payload's offset bookkeeping.
  // `windowed` = bounded window read: cursor === messages.length even though
  // older messages exist, so olderHidden computes to 0 — track the flag
  // separately so the UI still offers "Load earlier".
  // `keptOlder` = rows of already-loaded older pages that stayed above a windowed
  // tail (foldFullPayload); if they were dropped the start is no longer in hand.
  const adoptOffset = (msgCount: number, cursor: number, windowed?: boolean, keptOlder = 0) => {
    const offset = Math.max(0, cursor - msgCount);
    baseOffsetRef.current = offset;
    setOlderHidden(offset);
    const sid = sessionIdRef.current;
    if (windowed && keptOlder === 0 && sid) pagedToStart.delete(sid);
    setOlderWindowed(!!windowed && !(keptOlder > 0 && !!sid && pagedToStart.has(sid)));
  };
  // What every full-payload fold passes: hold on across a gap, and the gaps held.
  const foldOpts = () => ({ acrossGap: true, gaps: gapsRef.current, heldBoundary: forkBoundaryRef.current });
  // Why a fork's sources could not be read for an answer, or that they could. The words held stay
  // while an answer says the same sentence (sameUnreadReason).
  const adoptEarlierNotReadable = (result: { earlierNotReadable?: string }) => {
    const next = result.earlierNotReadable ?? null;
    if (!sameUnreadReason(next, earlierNotReadableRef.current)) setEarlierNotReadable(next);
  };
  // A full answer that became the top of the rows held says which transcript holds what is above them
  // (`olderFrom`), or that none but the session's own does. Rows kept above it keep what was said of them.
  // It also says whether the fork's sources could be read for it (`earlierNotReadable`): the next one
  // that could ends the line.
  const noteOlderSource = (result: SessionHistoryResult, folded: { messages: SessionHistoryMessage[]; kept: number }) => {
    const sid = sessionIdRef.current;
    if (sid && folded.kept === 0) {
      keepOlderSource(sid, bindOlderSource(folded.messages, result));
    } else if (sid && result.olderFrom && !olderSourceFor(folded.messages, olderSources.get(sid) ?? null)) {
      // Rows kept above an answer that begins in a fork's source are older rows of that source's line.
      // When nothing is known of them (a reload: what the tab knew is gone), the page above them is
      // asked of the source the answer names, never of the fork's own transcript, whose start is
      // joined with rows newer than they are.
      keepOlderSource(sid, bindOlderSource(folded.messages, { messages: folded.messages, olderFrom: result.olderFrom }));
    }
    adoptEarlierNotReadable(result);
  };
  // Every full answer goes through here before it is folded in: one that could not read a fork's
  // sources never replaces rows of an answer that did, it only adds the fork's new rows below them
  // (history-merge.ts keptOverUnreadSources; `whole`: for the reader that takes the whole list).
  // Applied as the first line of the answer's own handler, never as a `.then` of its own: that runs
  // the handler one step later, and a read that starts in between asks again for the rows this
  // answer brought (tests/web/history-read-before-render.test.ts).
  const keptOverUnread = (result: SessionHistoryResult, whole = false): SessionHistoryResult => keptOverUnreadSources(result, {
    messages: messagesRef.current,
    forkBoundaryIndex: forkBoundaryRef.current,
    earlierInSource: earlierInSourceRef.current,
    initialUserText: initialUserTextRef.current,
  }, whole);
  // The fork's sources still cannot be read, for the same reason, and its own rows are the ones held.
  const unreadAsHeld = (result: SessionHistoryResult): boolean => !!result.earlierNotReadable
    && sameUnreadReason(result.earlierNotReadable, earlierNotReadableRef.current)
    && keepEqual(messagesRef.current, result.messages) === messagesRef.current;
  // Held rows of an older server's [ancestors][window] fork answer never stay above a fresh one.
  const heldFor = (result: SessionHistoryResult): SessionHistoryMessage[] => {
    const sid = sessionIdRef.current;
    return heldForkPrefixIsStale(result, forkBoundaryRef.current, !!sid && pagedToStart.has(sid)) ? [] : messagesRef.current;
  };
  const foldedBoundary = (result: { forkBoundaryIndex?: number }, folded: { kept: number }): number | undefined =>
    boundaryAfterFold(result.forkBoundaryIndex, folded.kept, forkBoundaryRef.current);
  const foldedEarlier = (result: SessionHistoryResult, folded: { kept: number }): boolean =>
    earlierAfterFold(result, folded.kept, earlierInSourceRef.current);
  // Before adoptOffset: rows held from the transcript's start that a window was
  // laid after (a gap fold) still start there, so no "Load earlier" above them.
  const noteGapFold = (folded: { kept: number; gaps: HistoryGap[] }, heldLen: number) => {
    const sid = sessionIdRef.current;
    // kept === heldLen only for a gap fold (a stitch keeps the rows above the head).
    if (sid && heldLen > 0 && folded.kept === heldLen
      && baseOffsetRef.current === 0 && !olderWindowedRef.current) pagedToStart.add(sid);
    setGaps(folded.gaps);
  };

  useEffect(() => {
    if (!sessionId) {
      setMessages([]);
      setLoading(false);
      setPhase2Pending(false);
      setFirstCheckPending(false);
      setError(null);
      setStale(null);
      setLoadingFrom(null);
      setForkBoundaryIndex(undefined);
      setEarlierInSource(false);
      setEarlierNotReadable(null);
      cursorRef.current = 0;
      cursorKnownRef.current = false;
      baseOffsetRef.current = 0;
      setOlderHidden(0);
      setOlderWindowed(false);
      setOlderUnavailable(false);
      setOlderUnavailableWhy(null);
      setOlderPageSeq(0);
      setGaps([]);
      setGapStatus(NO_GAP_STATUS);
      initialUserTextRef.current = undefined;
      setInitialUserText(undefined);
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    const shown = () => shownSignal.shown;
    /** Hold `read` back until the page shows this chat; dropped with this load. */
    let held: (() => void) | null = null;
    // A full read this load holds (`full`): on its way for an open of the chat until the load sends
    // one (sentFor) or ends (session-open-latency.ts noteSessionReadHeld).
    let owed: (() => void) | null = null;
    const paid = () => { owed?.(); owed = null; };
    const holdUntilShown = (read: () => void, full = true) => {
      if (full) owed ??= noteSessionReadHeld(sessionId);
      held = () => { if (!cancelled) read(); };
      heldReadRef.current = held;
    };
    // A full read the server could not do (5xx) or that timed out is a live read that
    // failed, not a broken session: keep what is shown and take the stale banner,
    // whose retry replaces it once the read works (the delta path's rule). Only a
    // 4xx is an error to show (2026-11-16: a deploy-time tail failure left "Failed to
    // load history" up with no retry).
    const failFullRead = (e: Error) => {
      const status = (e as { status?: unknown }).status;
      if (e.name === 'TimeoutError' || (typeof status === 'number' && status >= 500)) {
        setStale(e.name === 'TimeoutError' ? 'history read timed out' : (e.message || 'live read failed'));
      } else setError(e.message);
    };
    setError(null);
    setStale(null);
    setLoadingFrom(null);
    // Paging state belongs to one session; a version bump (turn boundary) keeps it.
    if (pagedSessionRef.current !== sessionId) {
      pagedSessionRef.current = sessionId;
      // Another session's cursor says nothing of this one's: a bump in the render that switches
      // (the version is reset after it) is this session's first load, never a delta at the old
      // session's cursor and anchor (tests/web/turn-end-read-hook.test.ts).
      cursorRef.current = 0;
      cursorKnownRef.current = false;
      // Once per session, never again when an offscreen column comes back into
      // view: what it already showed must not leave the screen while it re-checks.
      setFirstCheckPending(true);
      setOlderUnavailable(false);
      setOlderUnavailableWhy(null);
      setOlderPageSeq(0);
      setGapStatus(NO_GAP_STATUS);
      gapAutoFilledRef.current = new Set();
    }
    const sid = sessionId.substring(0, 8);

    // Track session so global cache accumulates its events in background
    trackSession(sessionId);

    // What a delta's answer does to the rows held: a turn end's (below), and the question after a held page (`landed`).
    // A full read replaces what we hold (tail-sliced, never shorter). It joins a
    // read the host is still sending (fetchJoiningLoad), which a delta cannot.
    // Its answer, not the delta's, is the first check (`firstCheckPending`).
    let rebuilding = false;
    const rebuildFull = () => {
      rebuilding = true;
      fetchJoiningLoad(sessionId, { tail: refreshTail(messagesRef.current.length), signal: controller.signal, rowsHeld: messagesRef.current.length > 0 },
        (from) => { if (!cancelled) setLoadingFrom(from); }, () => cancelled)
        .then((full) => {
          full = keptOverUnread(full);
          if (cancelled) return;
          setLoadingFrom(null);
          // A stale rebuild would replace a fresher local view with the
          // server's old parse AND corrupt the cursor: skip it, the next
          // healthy turn retries the rebuild.
          if (full.stale) { heldPageRef.current?.asked('failed'); setStale(full.staleReason ?? 'live read failed'); return; }
          setStale(null);
          const heldLen = messagesRef.current.length;
          const before = messagesRef.current;
          // The rows held here came from this chat's own reads: none are dropped (heldFor is for an open).
          const folded = foldFullPayload(before, full, foldOpts());
          noteOlderSource(full, folded);
          setMessages(folded.messages);
          if (heldPageRef.current) heldPageRead(rowsDiffer(before, folded.messages));
          setForkBoundaryIndex(foldedBoundary(full, folded));
          setEarlierInSource(foldedEarlier(full, folded));
          adoptInitialUserText(full);
          adoptCursor(folded.cursor);
          noteGapFold(folded, heldLen);
          adoptOffset(folded.messages.length, folded.cursor, full.windowed, folded.kept);
          setHistoryCache(sessionId, {
            messages: folded.messages,
            forkBoundaryIndex: foldedBoundary(full, folded),
            earlierInSource: foldedEarlier(full, folded),
            msgCount: folded.cursor,
            baseOffset: Math.max(0, folded.cursor - folded.messages.length),
            initialUserText: full.initialUserText ?? initialUserTextRef.current,
            gaps: folded.gaps,
          });
        })
        .catch(() => { if (!cancelled) { heldPageRef.current?.asked('failed'); setLoadingFrom(null); } /* keep current view; next turn retries */ })
        .finally(() => { if (!cancelled) setFirstCheckPending(false); });
    };
    /** Lays a delta's answer on the rows held; `linesServed`: it carried their thread lines too. */
    const takeDelta = (result: SessionHistoryResult, linesServed?: () => void) => {
      if (result.stale) heldPageRef.current?.asked('failed');
      // A fetch that SUCCEEDED clears any previous failure. Without this the
      // error was only reset on session switch / version bump, so a single
      // transient answer (notably the startup-window "history unavailable")
      // stuck on screen for the life of the session even though every later
      // fetch was healthy.
      setError(null);
      // The host still sends (the delta was cut at its request ceiling): say so, not that
      // the link is down, and join the full read that goes on server-side.
      if (result.stale && result.loading) {
        setLoadingFrom(result.loading.from);
        rebuildFull();
        return;
      }
      // The host is not reachable now: nothing new is known. Keep the timeline and
      // cursor; the stale banner's quick full re-reads catch up once it is back.
      if (result.stale) {
        setStale(result.staleReason ?? 'live read failed');
        return;
      }
      if (result.delta) {
        linesServed?.();
        // Fold the delta via the SHARED merge planner (history-merge.ts) —
        // session-cache uses the same function, so the two mirrors can't
        // drift apart again (drifted guards are how the sliding-window bug
        // survived undetected; inc-1785993576822).
        const plan = planDeltaMerge(messagesRef.current, result, cursorRef.current,
          { baseOffset: baseOffsetRef.current });
        if (plan.kind === 'rebuild') {
          log.warn('session-history', `delta merge inconsistent — rebuilding (${plan.reason}, had=${messagesRef.current.length} +delta=${result.messages.length})`, { sessionId });
          rebuildFull();
          return;
        }
        const earlier = earlierAfterDelta(result, earlierInSourceRef.current);
        setEarlierInSource(earlier);
        adoptInitialUserText(result);
        if (plan.kind === 'merged') {
          const boundary = boundaryAfterDelta(result, plan.messages.length, forkBoundaryRef.current);
          setMessages(plan.messages);
          setForkBoundaryIndex(boundary);
          setHistoryCache(sessionId, {
            messages: plan.messages,
            forkBoundaryIndex: boundary,
            earlierInSource: earlier,
            msgCount: plan.cursor,
            baseOffset: baseOffsetRef.current,
            initialUserText: initialUserTextRef.current,
            gaps: liveGaps(plan.messages, gapsRef.current),
          });
        }
        // Advance cursor even on an empty delta (nothing new yet — archive lagging).
        adoptCursor(plan.cursor);
        heldPageRead(plan.kind === 'merged');
      } else {
        // Server rebuilt (since out of range) → full replace (tail-sliced).
        diagnoseOrdering('refetch-full', sid, result.messages);
        const heldLen = messagesRef.current.length;
        const before = messagesRef.current;
        const folded = foldFullPayload(before, result, foldOpts());
        noteOlderSource(result, folded);
        setMessages(folded.messages);
        if (heldPageRef.current) heldPageRead(rowsDiffer(before, folded.messages));
        setForkBoundaryIndex(foldedBoundary(result, folded));
        setEarlierInSource(foldedEarlier(result, folded));
        adoptInitialUserText(result);
        adoptCursor(folded.cursor);
        noteGapFold(folded, heldLen);
        adoptOffset(folded.messages.length, folded.cursor, result.windowed, folded.kept);
        setHistoryCache(sessionId, {
          messages: folded.messages,
          forkBoundaryIndex: foldedBoundary(result, folded),
          earlierInSource: foldedEarlier(result, folded),
          msgCount: folded.cursor,
          baseOffset: Math.max(0, folded.cursor - folded.messages.length),
          initialUserText: result.initialUserText ?? initialUserTextRef.current,
          gaps: folded.gaps,
        });
      }
    };
    /**
     * A delta that brought nothing: what is held stays, under the loading line or the stale banner. `opening`:
     * the question after a held page, whose rows are on the screen: one the network lost is no failed load either.
     */
    const deltaFailed = (e: Error, opening = false) => {
      heldPageRef.current?.asked('failed');
      // A 5xx or timed-out delta means the live read failed (daemon or SSH not
      // answering). Keep the timeline we hold and show the stale banner, whose
      // full-fetch retry replaces it once the read works again.
      const status = (e as { status?: unknown }).status;
      const timedOut = e.name === 'TimeoutError';
      // The host is still sending (a slow link that answers): say so, not that
      // the link is down, and join the full read that goes on server-side.
      const loadingBody = (e as { body?: { loading?: { from?: unknown } } }).body?.loading;
      if (typeof loadingBody?.from === 'string') {
        setLoadingFrom(loadingBody.from);
        rebuildFull();
        return;
      }
      if (timedOut || (typeof status === 'number' ? status >= 500 : opening)) {
        setStale(timedOut ? 'history read timed out' : (e.message || 'live read failed'));
      } else setError(e.message);
    };

    // Re-fetch (version > 0): turn boundary. DELTA path — fetch only messages after
    // our cursor (a few KB, not the full 6.4MB), APPEND them (don't replace), and
    // publish the delta so the consumer promotes matching streaming blocks by
    // evidence. Skip Phase 1 (already have content). Offscreen columns skip entirely.
    //
    // A bump that lands before the first load put anything here has no cursor to
    // read after: it is still the first load, and goes through the caches like one.
    // 2026-11-12: a running session's stream reached the panel before its history,
    // the turn-prompt refetch bumped with 0 rows held, and the cancelled first load
    // was replaced by a `since=0` read: a cache adopted at 114-226 ms stayed off
    // screen until the network answered 1.6 s to 30 s later.
    // A cursor a read answered is the mark, 0 included (an empty session reads its
    // turn end as a delta; turn-end-read.ts): Phase 1's rows carry none, so a bump
    // between Phase 1 and Phase 2 (a turn end, an error) is still the first load too.
    if (bumpReadOf(version, { at: cursorRef.current, known: cursorKnownRef.current }) === 'delta') {
      if (!shown()) {
        setFirstCheckPending(false);
        holdUntilShown(() => setHeldDeltaRun((n) => n + 1), false);
        return () => { cancelled = true; if (heldReadRef.current === held) heldReadRef.current = null; controller.abort(); };
      }
      setLoading(true);
      setPhase2Pending(true);
      const endP2 = perf.start(`session:delta:${sid}`);
      const since = cursorRef.current;
      // Identity anchor: `since` alone is not a safe split point — the server's
      // parsed array can shrink or slide (compact rewrite, subagent regrouping,
      // whale-session bounded tail), and slicing by a stale count drops the NEWEST
      // messages (inc-1785993576822). The anchor lets the server slice after a
      // specific message instead, and rebuild when it can't find it.
      const anchor = computeHistoryAnchor(messagesRef.current);
      // Re-ask for the rows we hold an unsettled copy of. The server can't infer these
      // (its own copy is already settled by now), so the client must name them.
      const reviseIds = collectUnsettledIds(messagesRef.current);
      // The held rows' thread lines, only when a turn's write asked for them (useTurnWroteRefresh.ts).
      const ask = linesAsk?.current;
      const linesAsked = ask && ask.asked > ask.served ? ask.asked : 0;
      const linesWide = !!linesAsked && (ask?.wide ?? 0) > (ask?.served ?? 0);
      fetchSessionHistory(sessionId, {
        since,
        anchorMsgId: anchor.anchorMsgId,
        anchorTail: anchor.anchorTail,
        reviseIds,
        ...(linesAsked ? { rowLines: linesWide ? 'wide' as const : true } : {}),
        // Bounds the fall-through only: an honored delta ignores tail; a DECLINED
        // delta (anchor lost) returns a full payload, which must not be multi-MB
        // — but must not be SHORTER than what we hold either (refreshTail).
        tail: refreshTail(messagesRef.current.length),
        signal: controller.signal,
      })
        .then((result) => {
          result = keptOverUnread(result);
          if (cancelled) return;
          endP2(`+${result.messages.length} msgs (delta=${result.delta})`);
          takeDelta(result, () => { if (ask && linesAsked) ask.served = Math.max(ask.served, linesAsked); });
        })
        .catch((e: Error) => {
          if (cancelled) return;
          endP2('error');
          deltaFailed(e);
        })
        .finally(() => {
          if (!cancelled) { setLoading(false); setPhase2Pending(false); if (!rebuilding) setFirstCheckPending(false); }
        });
      return () => { cancelled = true; controller.abort(); };
    }

    // A first load says where the fork starts. A turn's delta keeps the held boundary: cleared at every
    // turn's end, the fork divider left the chat until a reload (2026-12-23).
    // The memory cache's copy says it itself (adoptCachedRows): cleared here first, a chat already drawn
    // from that copy would draw once more for a value that ends where it began.
    const cached = getHistoryCache(sessionId) ?? first.copy;
    first.copy = undefined;
    if (!cached) {
      setForkBoundaryIndex(undefined);
      setEarlierInSource(false);
      setGaps([]);
    }
    setEarlierNotReadable(null);

    const stage = sessionOpenStageRecorder(sessionId);
    // Each full read speaks for the open waiting when it is SENT (a read held until Home shows goes
    // later, for the open of that moment): never a later reopen or another surface's open.
    const recorders: OpenCurrentRecorder[] = [];
    heldPageRef.current = null;
    // The person waits on both of its full reads (`interactive`): the open is current only when they
    // are drawn. What a page load brings back goes in the load's own order until its chats show
    // (press-served.ts personWaits, asked where the read is sent: api/sessions.ts historyLane).
    const sentFor = () => { const r = sessionOpenCurrentRecorder(sessionId); recorders.push(r); paid(); return r; };
    /**
     * A whole answer the server held from before the click (`held`) was proven to be the host's still, by
     * what the server heard and a look at the file moments before. What came since is asked of the host at
     * once, from the rows just handed over (the server asked it ahead, under the mark `heldAsk`). Nothing
     * new: nothing on the page moves. Else the answer itself is laid on them, as a turn end's is: what a
     * held page lacked comes one trip to the host after the click, as without one. Its page is on the
     * screen, so a slow answer is said as for any chat that has its rows: once the server answers
     * "still loading" at its request ceiling (takeDelta), and never before.
     * The open's line is written once the host said it, and says a page that was short.
     */
    const landed = (current: OpenCurrentRecorder, result: SessionHistoryResult, before: readonly SessionHistoryMessage[], folded: { messages: SessionHistoryMessage[]; cursor: number }) => {
      const change = rowsChange(before, folded.messages, 'current');
      if (!result.held) { current(change, afterRowsCommit); return; }
      const ask = heldPageRef.current = current.held(change, afterRowsCommit);
      const rows = folded.messages;
      const anchor = computeHistoryAnchor(rows);
      fetchSessionHistory(sessionId, {
        since: folded.cursor, anchorMsgId: anchor.anchorMsgId, anchorTail: anchor.anchorTail,
        reviseIds: collectUnsettledIds(rows), tail: refreshTail(rows.length), signal: controller.signal, fromHost: true, ahead: result.heldAsk,
      }).then((now) => {
        if (cancelled) return;
        if (!now.stale) {
          const same = now.delta && now.messages.length === 0 && !revisedDiffer(rows, now.revisedMessages);
          ask?.asked(same ? 'same' : 'short');
          if (same) return;
          log.info('session-open', 'held page was short', { sessionId, rows: now.messages.length, revised: now.revisedMessages?.length ?? 0, delta: !!now.delta });
        }
        takeDelta(keptOverUnread(now));
      }).catch((e: Error) => { if (!cancelled) deltaFailed(e, true); });
    };
    const dropRecorders = () => { for (const r of recorders) r.drop(); heldPageRef.current?.drop(); };
    stage('historyEffect');
    const noteReady = (rows: SessionHistoryMessage[], source?: Parameters<typeof noteSessionOpenSource>[1]) => {
      const readable = hasReadableOpenRows(rows);
      if (readable) {
        stage('historyReady');
        if (source) noteSessionOpenSource(sessionId, source);
      } else stage('historyUnreadable'); // answered with nothing to read (empty, or only tool runs)
      return readable;
    };

    // The first-screen read (Phase 1), started at most once per open: the click's
    // own read when it began one, else a fresh one.
    let firstScreenRead: Promise<SessionHistoryResult> | null = takeSessionOpenHistory(sessionId);
    const startFirstScreen = () => firstScreenRead
      ??= fetchSessionHistory(sessionId, { source: 'streams', tail: HISTORY_TAIL_LIMIT, signal: controller.signal, interactive: shown() });

    // Adopt a cached entry (memory or IndexedDB) for instant display, then
    // background-verify against the server. One body for both tiers so their
    // semantics can't drift.
    const adoptCachedRows = (cached: NonNullable<ReturnType<typeof getHistoryCache>>) => {
      const readable = noteReady(cached.messages);
      setMessages(cached.messages);
      setForkBoundaryIndex(cached.forkBoundaryIndex);
      setEarlierInSource(!!cached.earlierInSource);
      adoptCursor(cached.msgCount);
      setGaps(liveGaps(cached.messages, cached.gaps));
      baseOffsetRef.current = cached.baseOffset ?? 0;
      setOlderHidden(cached.baseOffset ?? 0);
      // Hard adopt (not sticky): this branch also runs on session SWITCH, where
      // the previous session's initial prompt must not leak through.
      initialUserTextRef.current = cached.initialUserText;
      setInitialUserText(cached.initialUserText);
      setLoading(false);
      // State handed to React, not a commit or paint milestone.
      if (readable) stage('historyAdopted');
    };
    const adoptCachedAndVerify = (cached: NonNullable<ReturnType<typeof getHistoryCache>>) => {
      adoptCachedRows(cached);
      // Offscreen column: show cache, skip the background SSH re-verify until visible.
      if (!shown()) { setPhase2Pending(false); setFirstCheckPending(false); holdUntilShown(() => verifyCached(cached)); return; }
      verifyCached(cached);
    };
    const verifyCached = (cached: NonNullable<ReturnType<typeof getHistoryCache>>) => {
      setPhase2Pending(true);
      const current = sentFor();

      const endP2 = perf.start(`session:full:${sid}`);
      // The cache stays on screen while the host is still sending (fetchJoiningLoad).
      fetchJoiningLoad(sessionId, { tail: refreshTail(cached.messages.length), signal: controller.signal, interactive: true, heldOk: true, rowsHeld: cached.messages.length > 0 },
        (from) => { if (!cancelled) setLoadingFrom(from); }, () => cancelled)
        .then((result) => {
          result = keptOverUnread(result);
          if (cancelled) return;
          endP2(`${result.messages.length} msgs`);
          if (hasReadableOpenRows(result.messages)) noteSessionOpenSource(sessionId, 'network');
          setLoadingFrom(null);
          setError(null); // successful fetch clears a previous failure (see above)
          // Degraded payload (live read failed, server sent its last-good
          // parse): our local cache is at least as fresh — keep it, surface
          // the banner, and leave cursor/cache untouched so recovery comes
          // from the next healthy fetch, not from stale data.
          if (result.stale) {
            setStale(result.staleReason ?? 'live read failed');
            const held = messagesRef.current.length;
            current({ rowsBefore: held, rowsAfter: held, keptRows: held, outcome: 'stale' }, afterRowsCommit);
            return;
          }
          setStale(null);
          diagnoseOrdering('cache-verify', sid, result.messages);
          adoptInitialUserText(result);
          const heldLen = messagesRef.current.length;
          const folded = foldFullPayload(heldFor(result), result, foldOpts());
          noteOlderSource(result, folded);
          const readable = noteReady(folded.messages);
          setHistoryCache(sessionId, {
            messages: folded.messages,
            forkBoundaryIndex: foldedBoundary(result, folded),
            earlierInSource: foldedEarlier(result, folded),
            msgCount: folded.cursor,
            baseOffset: Math.max(0, folded.cursor - folded.messages.length),
            initialUserText: result.initialUserText ?? initialUserTextRef.current,
            gaps: folded.gaps,
          });
          adoptCursor(folded.cursor);
          noteGapFold(folded, heldLen);
          adoptOffset(folded.messages.length, folded.cursor, result.windowed, folded.kept);
          const before = messagesRef.current;
          setMessages(folded.messages);
          landed(current, result, before, folded);
          setForkBoundaryIndex(foldedBoundary(result, folded));
          setEarlierInSource(foldedEarlier(result, folded));
          if (readable) stage('historyAdopted');
          // NOTE: turn-boundary block cleanup is driven by the version-bump delta
          // path (evidence-based), not here. A plain cache re-verify only refreshes
          // persisted content; streaming blocks are governed by session:result +
          // the next delta's promotion.
        })
        .catch((e: Error) => {
          if (!cancelled) {
            endP2('error'); failFullRead(e);
            const held = messagesRef.current.length;
            current({ rowsBefore: held, rowsAfter: held, keptRows: held, outcome: 'error' }, afterRowsCommit);
          }
        })
        .finally(() => {
          if (!cancelled) { setPhase2Pending(false); setFirstCheckPending(false); }
        });
    };

    // IndexedDB's copy when it answered after the first screen had already won
    // the race below. Phase 2 normally supersedes it; when Phase 2 fails or is
    // degraded (an offline host), the cached transcript, with its cursor and
    // older rows, is still the best this page can show.
    let lateCache: NonNullable<ReturnType<typeof getHistoryCache>> | null = null;
    // Phase 2 already failed while IndexedDB was still reading: the rows shown then.
    let cacheWanted: number | null = null;
    const fallBackToLateCache = (shownRows: number) => {
      const held = lateCache;
      lateCache = null;
      if (!held) { cacheWanted = shownRows; return; }
      // Never a copy older than what is shown (it lacks the newest row on screen), however long.
      if (cancelled || held.messages.length <= shownRows || cacheBehindScreen(held.messages, messagesRef.current)) return;
      setHistoryCache(sessionId, held);
      adoptCachedRows(held);
    };

    // The network load drew rows the server sent (Phase 1's screen, a loading answer, Phase 2).
    let networkDrew = false;
    // The network load gave way to IndexedDB's copy (a late copy that came while the server had
    // drawn nothing, below): what it still brings is dropped, as when the open ends.
    let networkDropped = false;
    const dropped = () => cancelled || networkDropped;

    // Network load (both caches missed): Phase 1 (streams) → Phase 2 (full).
    // `firstScreen` is a Phase 1 read already on its way (the IndexedDB race below).
    const startNetworkLoad = (firstScreen?: Promise<SessionHistoryResult>) => {
      // Session switch without a cache entry: drop the previous session's prompt.
      initialUserTextRef.current = undefined;
      setInitialUserText(undefined);

      // Phase 1: Fast local read (streams file, ~1ms). Tail-sliced too — the
      // response has no cursor, so no offset bookkeeping; Phase 2 replaces it.
      const endP1 = perf.start(`session:streams:${sid}`);
      // What Phase 1 put on screen — Phase 2 must not ask for a shorter window
      // than that (it would re-window the array under the reader). Tracked in a
      // local: the count this open's Phase 1 drew.
      let p1Count = 0;
      // Phase 1's rows themselves, for the same reason: a copy that lacks the newest of them is
      // older than the screen (cacheBehindScreen).
      let p1Rows: readonly SessionHistoryMessage[] = [];
      (firstScreen ?? startFirstScreen())
        .then((result) => {
          if (dropped()) return;
          endP1(`${result.messages.length} msgs`);
          const readable = noteReady(result.messages, result.firstPaintSource ?? (result.snapshot ? 'snapshot' : 'preview'));
          diagnoseOrdering('P1:streams', sid, result.messages);
          if (readable) networkDrew = true;
          if (result.messages.length > 0) {
            p1Count = result.messages.length;
            p1Rows = result.messages;
            setMessages(result.messages);
          }
          if (result.forkBoundaryIndex != null) setForkBoundaryIndex(result.forkBoundaryIndex);
          if (result.earlierInSource !== undefined) setEarlierInSource(result.earlierInSource);
          adoptInitialUserText(result);
          // Phase 1 carries no cursor, but it DOES know the source count — so
          // seed the older-message bookkeeping from it. Otherwise the pinned
          // initial prompt and the "Load N earlier" button first appear when
          // Phase 2 lands a second later, and since the container is
          // overflow-anchor:none they insert ~250px ABOVE a reader who already
          // scrolled up, shoving the conversation down under their eyes.
          // Phase 2 re-derives both from cursor immediately after.
          setOlderWindowed(!!result.windowed);
          const sourceCount = sourceCountOf(result);
          if (sourceCount != null && sourceCount > result.messages.length) {
            const offset = sourceCount - result.messages.length;
            baseOffsetRef.current = offset;
            setOlderHidden(offset);
          }
          setLoading(false); // Always clear loading, even if empty: do not block on Phase 2.
          if (readable) stage('historyAdopted');
        })
        .catch(() => {
          endP1('error');
          if (!dropped()) stage('firstScreenFailed');
        })
        .finally(() => {
          if (dropped()) return;
          // Offscreen column: Phase 1 (local streams) already gave instant
          // content; skip the expensive Phase 2 SSH fetch until visible.
          if (!shown()) {
            setLoading(false); setPhase2Pending(false); setFirstCheckPending(false);
            holdUntilShown(() => { if (dropped()) return; setPhase2Pending(true); fullRead(); });
            return;
          }
          fullRead();
        });
      // Phase 2: Full fetch (source of truth, may SSH for remote sessions).
      const fullRead = () => {
          // Lazy: only the last HISTORY_TAIL_LIMIT messages — a whale session used
          // to pin one of the browser's 6 connections for 35-150s here.
          const endP2 = perf.start(`session:full:${sid}`);
          // What is on screen is never replaced by less: a degraded payload
          // (the server's last-good parse, often empty) only fills a view that
          // holds fewer rows. Phase 1's rows count before React commits them.
          const shown = () => Math.max(p1Count, messagesRef.current.length);
          // A copy the server holds while its host is asked (a loading answer, a degraded payload)
          // replaces the screen only when it is not older than it (history-merge.ts copyBeatsScreen).
          const beatsScreen = (rows: readonly SessionHistoryMessage[]) => copyBeatsScreen(rows, shown(), p1Rows, messagesRef.current);
          const current = sentFor();
          // copyOk: this open shows a loading answer's rows (below) when they beat Phase 1's, so a copy the
          // server holds comes at once; a Phase 1 that filled the window gains nothing from one.
          fetchJoiningLoad(sessionId, { tail: refreshTail(p1Count), signal: controller.signal, interactive: true, heldOk: true, copyOk: p1Count < HISTORY_TAIL_LIMIT }, (from, partial) => {
            if (dropped()) return;
            setLoadingFrom(from);
            if (beatsScreen(partial.messages)) {
              const readable = noteReady(partial.messages, 'network');
              setMessages(partial.messages);
              if (readable) stage('historyAdopted');
              if (readable) networkDrew = true;
            }
          }, dropped)
            .then((result) => {
              result = keptOverUnread(result);
              if (!dropped()) {
                networkDrew = true;
                endP2(`${result.messages.length} msgs`);
                setLoadingFrom(null);
                setError(null); // successful fetch clears a previous failure (see above)
                diagnoseOrdering('P2:full', sid, result.messages);
                if (hasReadableOpenRows(result.messages)) noteSessionOpenSource(sessionId, 'network');
                // Degraded payload: render it when it beats what is shown, but do
                // NOT seed cursor/cache from it: its total is the server's stale
                // count and would corrupt the next ?since= delta.
                if (result.stale) {
                  if (beatsScreen(result.messages)) {
                    const readable = noteReady(result.messages, 'network');
                    setMessages(result.messages);
                    setForkBoundaryIndex(result.forkBoundaryIndex);
                    setEarlierInSource(!!result.earlierInSource);
                    if (readable) stage('historyAdopted');
                  }
                  fallBackToLateCache(shown());
                  setStale(result.staleReason ?? 'live read failed');
                  current({ rowsBefore: shown(), rowsAfter: shown(), keptRows: shown(), outcome: 'stale' }, afterRowsCommit);
                  return;
                }
                setStale(null);
                // Held here is Phase 1's streams-file parse, not the transcript's:
                // never lay a window after it across a gap.
                const before = messagesRef.current;
                const folded = foldFullPayload(heldFor(result), result, { heldBoundary: forkBoundaryRef.current });
                noteOlderSource(result, folded);
                const readable = noteReady(folded.messages, 'network');
                setMessages(folded.messages);
                landed(current, result, before, folded);
                if (readable) stage('historyAdopted');
                setForkBoundaryIndex(foldedBoundary(result, folded));
                setEarlierInSource(foldedEarlier(result, folded));
                adoptInitialUserText(result);
                adoptCursor(folded.cursor);
                setGaps(folded.gaps);
                adoptOffset(folded.messages.length, folded.cursor, result.windowed, folded.kept);
                // Write to cache for next visit
                setHistoryCache(sessionId, {
                  messages: folded.messages,
                  forkBoundaryIndex: foldedBoundary(result, folded),
                  earlierInSource: foldedEarlier(result, folded),
                  msgCount: folded.cursor,
                  baseOffset: Math.max(0, folded.cursor - folded.messages.length),
                  initialUserText: result.initialUserText ?? initialUserTextRef.current,
                  gaps: folded.gaps,
                });
              }
            })
            .catch((e: Error) => {
              if (!dropped()) {
                endP2('error'); fallBackToLateCache(shown()); failFullRead(e);
                current({ rowsBefore: shown(), rowsAfter: shown(), keptRows: shown(), outcome: 'error' }, afterRowsCommit);
              }
            })
            .finally(() => {
              // Given way to IndexedDB's copy (or the open ended): this read speaks for no open.
              if (dropped()) { current.drop(); return; }
              setLoading(false); setPhase2Pending(false); setFirstCheckPending(false);
            });
      };
    };

    // Initial load (version === 0): memory cache → persistent tier → network.
    if (cached) {
      // Memory hit → 0ms instant display, then background Phase 2 verification.
      if (hasReadableOpenRows(cached.messages)) noteSessionOpenSource(sessionId, 'memory');
      adoptCachedAndVerify(cached);
      return () => { cancelled = true; dropRecorders(); paid(); if (heldReadRef.current === held) heldReadRef.current = null; controller.abort(); };
    }

    // Memory miss → the reload-surviving tier (IndexedDB), raced against the
    // server's first screen. IndexedDB usually answers in a few ms and wins
    // without a request; but its open can take over a second while the page
    // boots (2026-11-12, the Mac app restoring two columns: 1275 ms, with the
    // server's screen ready in 6-39 ms), and a first screen must not wait on it.
    // So the screen read starts once IndexedDB is late (or at once, when the
    // click already started it), and whichever brings readable rows first is
    // adopted; the other is dropped. A cache that loses is not needed: Phase 2
    // follows the screen and brings the same rows with a real cursor.
    setLoading(true);
    setPhase2Pending(true);
    let chosen: 'cache' | 'network' | null = null;
    const choose = (path: 'cache' | 'network') => {
      if (chosen || cancelled) return false;
      chosen = path;
      clearTimeout(graceTimer);
      clearTimeout(deadline);
      return true;
    };
    const raceScreen = () => {
      const screen = startFirstScreen();
      screen.then((result) => {
        // An empty or unreadable screen leaves the choice to IndexedDB.
        if (hasReadableOpenRows(result.messages) && choose('network')) startNetworkLoad(screen);
      }, () => { /* IndexedDB, or its deadline, decides */ });
    };
    // Even a click's own read waits out the grace: it often lands before a fast
    // IndexedDB, and a short screen would then beat the whole cached transcript.
    // An offscreen column keeps the plain wait: it reads no server until visible.
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const armGrace = () => { if (!chosen && !cancelled) graceTimer = setTimeout(raceScreen, IDB_FIRST_SCREEN_GRACE_MS); };
    if (shown()) armGrace(); else holdUntilShown(armGrace);
    // A storage open that never answers must not hold the panel empty forever.
    // Given up on is not turned down: a copy that answers later still draws while the server has
    // drawn nothing (below).
    let gaveUp = false;
    const deadline = setTimeout(() => { if (choose('network')) { gaveUp = true; startNetworkLoad(firstScreenRead ?? undefined); } }, IDB_GIVE_UP_MS);
    // The click's own screen, once it answered: a copy that lacks its newest row is behind it.
    let clickScreen: SessionHistoryResult | null = null;
    firstScreenRead?.then((r) => { clickScreen = r; }, () => {});
    stage('idbStart');
    idbGetHistory(sessionId)
      .then((persisted) => {
        if (cancelled) return;
        stage('idbReady');
        const screen: SessionHistoryResult | null = clickScreen;
        if (persisted && persisted.messages.length > 0 && screen && hasReadableOpenRows(screen.messages)
          && cacheBehindScreen(persisted.messages, screen.messages)) {
          // Older than what the click already read: show that, not the copy. This also turns down a
          // whole copy for a short screen (the grace below is for a screen not answered yet); the
          // copy stays as the fallback, which never replaces newer rows on screen.
          if (choose('network')) startNetworkLoad(firstScreenRead ?? undefined);
          if (chosen === 'network') {
            lateCache = persisted;
            if (cacheWanted !== null) fallBackToLateCache(cacheWanted);
          }
          return;
        }
        if (persisted && persisted.messages.length > 0) {
          // Later than the give-up, with nothing from the server on screen yet: a slow server
          // (8 s, 30 s) must not keep the stored rows off screen, so the copy takes over and the
          // network load gives way (2026-12-12: WebKit's first open at boot took 3.06 s, the
          // server answered 8 s in, and the stored chat waited for the server).
          // Rows held from a run before a version bump count as drawn too. A copy another surface
          // of this chat read meanwhile (the memory tier) is newer than IndexedDB's: that one goes.
          if (gaveUp && chosen === 'network' && !networkDrew && !hasReadableOpenRows(messagesRef.current)
            && hasReadableOpenRows(persisted.messages)) {
            networkDropped = true;
            // Its full read (sent, still out) speaks for no open from now: dropped now, not when the
            // slow server answers.
            dropRecorders();
            chosen = 'cache';
            const memory = getHistoryCache(sessionId);
            if (!memory) setHistoryCache(sessionId, persisted);
            noteSessionOpenSource(sessionId, memory ? 'memory' : 'idb');
            adoptCachedAndVerify(memory ?? persisted);
            return;
          }
          if (!choose('cache')) {
            if (chosen === 'network') {
              lateCache = persisted;
              if (cacheWanted !== null) fallBackToLateCache(cacheWanted);
            }
            return;
          }
          // Seed the memory tier so switches within this page-load are sync.
          setHistoryCache(sessionId, persisted);
          if (hasReadableOpenRows(persisted.messages)) noteSessionOpenSource(sessionId, 'idb');
          adoptCachedAndVerify(persisted);
        } else if (choose('network')) {
          startNetworkLoad(firstScreenRead ?? undefined);
        }
      })
      .catch(() => { if (choose('network')) startNetworkLoad(firstScreenRead ?? undefined); });

    return () => { cancelled = true; dropRecorders(); paid(); if (heldReadRef.current === held) heldReadRef.current = null; clearTimeout(graceTimer); clearTimeout(deadline); controller.abort(); };
    // `enabled` is read through shownSignal: its flip runs the held read (below), never the open again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, version, heldDeltaRun]);

  // The page shows this chat now: the read its load held back goes, once.
  useEffect(() => whileShown(shownSignal, () => {
    const read = heldReadRef.current;
    heldReadRef.current = null;
    read?.();
  }, { afterCommit: true }), [shownSignal]);

  useEffect(() => {
    if (!stale) { staleSinceRef.current = 0; setStaleBanner(null); return; }
    if (!staleSinceRef.current) staleSinceRef.current = Date.now();
    // Tests may set window.__staleBannerGraceMs (0: at once).
    const override = typeof window !== 'undefined' ? (window as unknown as { __staleBannerGraceMs?: number }).__staleBannerGraceMs : undefined;
    const grace = typeof override === 'number' ? override : STALE_BANNER_GRACE_MS;
    const left = grace - (Date.now() - staleSinceRef.current);
    if (left <= 0) { setStaleBanner(stale); return; }
    const t = setTimeout(() => setStaleBanner(stale), left);
    return () => clearTimeout(t);
  }, [stale]);

  // Self-heal the "Showing cached history — Reconnecting…" banner.
  //
  // `stale` is set when a full fetch failed the live read (SSH/daemon down) and
  // the server served its last-good parse. It is otherwise ONLY cleared by the
  // next successful full fetch — but nothing triggers one for an IDLE remote
  // session: no turn boundary (no batch-completed), the browser WS never dropped
  // (so no `_ws:reconnected`), and the user hasn't switched sessions. So once the
  // host recovered in the background, the banner froze forever (it even keeps
  // showing the stale "Ns ago" from the last failed read).
  //
  // The banner literally says "Reconnecting…", so make it true: while stale,
  // retry a FULL fetch (never `?since=` — a delta read failure 502s and would
  // corrupt the cursor) on an interval. A healthy fetch adopts the fresh history
  // and clears the banner; a still-failing fetch degrades to stale again and we
  // keep waiting. Effect re-arms only when `stale` flips non-null → null → …,
  // so a persistent failure (e.g. bad SSH key) simply keeps polling every 10s.
  //
  // A fork whose sources could not be read now (`earlierNotReadable`) waits the same way, on the
  // same retry: the rows shown are its own, with the line that says so above them, and the first
  // full read that reads the sources brings what it inherited (or says that its earlier part is in
  // its source). "Try again" on that line asks at once (retryEarlier).
  useEffect(() => {
    if (!sessionId || (!stale && !earlierNotReadable)) return;
    return whileShown(shownSignal, () => {
      let cancelled = false;
      const controller = new AbortController();
      // 10s in prod; tests may shorten via window.__staleRetryMs to avoid a 10s wait.
      const retryMs = (typeof window !== 'undefined' && (window as unknown as { __staleRetryMs?: number }).__staleRetryMs) || 10_000;
      // visibleInterval: a hidden tab must not retry full history fetches every
      // 10s for hours (stale remote sessions are exactly the expensive fetch).
      // One retry at a time: a retry that is joining a read still arriving can
      // outlast the interval.
      let busy = false;
      const tick = () => {
        if (busy) return;
        busy = true;
        fetchJoiningLoad(sessionId, { tail: refreshTail(messagesRef.current.length), signal: controller.signal, rowsHeld: messagesRef.current.length > 0 },
          (from) => { if (!cancelled) setLoadingFrom(from); }, () => cancelled)
          .then((result) => {
            result = keptOverUnread(result);
            if (!cancelled) setLoadingFrom(null);
            if (cancelled) return;
            // Asked for a fork's unread sources, and the read as a whole failed: told as at any other read.
            if (result.stale && !stale) { setStale(result.staleReason ?? 'live read failed'); return; }
            // Still down: keep the banner, retry next tick. Only another cause of a storage failure is
            // another sentence: a reason that merely words itself anew would restart the early retries.
            if (result.stale) {
              // Nothing on screen (the open itself failed): the server's copy is drawn, as an open draws it.
              if (messagesRef.current.length === 0 && result.messages.length > 0) {
                setMessages(result.messages);
                setForkBoundaryIndex(result.forkBoundaryIndex);
                setEarlierInSource(!!result.earlierInSource);
              }
              const now = result.staleReason ?? 'live read failed';
              if (storedHistoryFailure(now)?.words !== storedHistoryFailure(stale)?.words) setStale(now);
              return;
            }
            // The fork's sources still cannot be read and it has nothing new: what is shown stands.
            if (!stale && unreadAsHeld(result)) return;
            // Live read recovered → adopt the fresh parse and drop the banner.
            setStale(null);
            const heldLen = messagesRef.current.length;
            const before = messagesRef.current;
            const folded = foldFullPayload(heldFor(result), result, foldOpts());
            noteOlderSource(result, folded);
            setMessages(folded.messages);
            if (heldPageRef.current) heldPageRead(rowsDiffer(before, folded.messages));
            setForkBoundaryIndex(foldedBoundary(result, folded));
            setEarlierInSource(foldedEarlier(result, folded));
            adoptInitialUserText(result);
            adoptCursor(folded.cursor);
            noteGapFold(folded, heldLen);
            adoptOffset(folded.messages.length, folded.cursor, result.windowed, folded.kept);
            setHistoryCache(sessionId, {
              messages: folded.messages,
              forkBoundaryIndex: foldedBoundary(result, folded),
              earlierInSource: foldedEarlier(result, folded),
              msgCount: folded.cursor,
              baseOffset: Math.max(0, folded.cursor - folded.messages.length),
              initialUserText: result.initialUserText ?? initialUserTextRef.current,
              gaps: folded.gaps,
            });
          })
          .catch(() => { if (!cancelled) setLoadingFrom(null); /* transient: keep the banner, retry next tick */ })
          .finally(() => { busy = false; });
      };
      // The first seconds of a failing read are most often a server restart or a
      // daemon swap that is about to end: ask again quickly then, so the content
      // catches up (and the banner never shows) as soon as the host is back.
      const early = STALE_EARLY_RETRY_MS.filter((t) => t < retryMs)
        .map((t) => setTimeout(() => { if (!isPageHidden()) tick(); }, t));
      const cancel = visibleInterval(tick, retryMs);
      retryNowRef.current = tick;
      return () => { cancelled = true; controller.abort(); cancel(); early.forEach(clearTimeout); if (retryNowRef.current === tick) retryNowRef.current = null; };
    }, { afterCommit: true });
  }, [sessionId, stale, earlierNotReadable, shownSignal]);
  const retryEarlier = useLeanCallback(() => { retryNowRef.current?.(); }, []);

  // History past the lazy tail is fetched only when the reader asks for it.
  // The one deliberately unbounded fetch — user-initiated, so pinning a browser
  // connection for it is the user's explicit choice, not a background tax.
  const loadingFullRef = useRef(false);
  // olderWindowedRef holds the state for the guard below (a windowed payload
  // has baseOffset 0 — the count is unknown — yet older messages DO exist).
  const loadFullHistory = useCallback(() => {
    if (!sessionId || loadingFullRef.current) return;
    // The open's full read first: what it brings decides where "older" starts. The click is
    // kept and runs when that read lands (the effect below), so the button never waits disabled.
    if (phase2PendingRef.current) { olderQueuedRef.current = true; setOlderLoading(true); return; }
    if (baseOffsetRef.current === 0 && !olderWindowedRef.current) { setOlderLoading(false); return; }
    loadingFullRef.current = true;
    setOlderLoading(true);
    setPhase2Pending(true);
    const settle = () => {
      loadingFullRef.current = false;
      if (sessionIdRef.current === sessionId) { setPhase2Pending(false); setFirstCheckPending(false); setOlderLoading(false); }
    };
    // A transcript past the full read's byte ceiling has no "whole history" to
    // fetch: the server only ever serves its tail. Its older part comes a page at
    // a time, each page starting where the oldest row held ends.
    if (baseOffsetRef.current === 0 && olderWindowedRef.current) {
      const headRow = messagesRef.current.find((m) => m.timestamp);
      const head = headRow?.timestamp;
      if (!head) { settle(); return; }
      // Asked of the transcript that holds what is above the row: the source an answer named for it
      // (`olderFrom`), else the session's own. Named either way: the server then reads a fork's sources
      // at the fork point when the page reaches a transcript's start.
      const from = olderSourceFor(messagesRef.current, olderSources.get(sessionId) ?? null) ?? sessionId;
      fetchSessionHistoryBefore(sessionId, head, headRow?.msgId, undefined, { held: heldStartFor(messagesRef.current, heldStarts.get(sessionId) ?? null), from })
        .then((page) => {
          if (sessionIdRef.current !== sessionId) return;
          if (page.unavailable) {
            heldStarts.delete(sessionId);
            setOlderWindowed(false);
            setOlderUnavailable(true);
            setOlderUnavailableWhy(page.unavailable);
            log.info('session-history', `older history cannot be paged (${page.unavailable})`, { sessionId });
            return;
          }
          const held = messagesRef.current;
          // A refetch replaced the array while the page was in flight: the page no
          // longer touches its head, and placing it anyway would leave a hole.
          if (held.find((m) => m.timestamp)?.timestamp !== head) return;
          const merged = prependOlderPage(held, page.messages);
          const added = merged.length - held.length;
          keepHeldStart(sessionId, bindHeldStart(merged, page));
          // The page names the transcript that holds what is above its own first row, or none.
          keepOlderSource(sessionId, bindOlderSource(merged, page));
          const cursor = cursorRef.current + added;
          adoptCursor(cursor);
          setMessages(merged);
          // A fork's page that reached its start carries the ancestors: mark where the fork begins.
          // A page of rows the fork inherited (its source's) moves the place held down by its rows.
          const forkRow = page.forkBoundaryIndex != null ? page.messages[page.forkBoundaryIndex] : undefined;
          const forkAt = forkRow ? merged.indexOf(forkRow) : -1;
          const boundary = forkAt >= 0 ? forkAt : shiftedForkBoundary(forkBoundaryRef.current, added);
          setForkBoundaryIndex(boundary);
          const earlier = earlierAfterOlderPage(page, earlierInSourceRef.current, added);
          setEarlierInSource(earlier);
          adoptInitialUserText({ earlierInSource: earlier });
          if (page.reachedStart) pagedToStart.add(sessionId); else pagedToStart.delete(sessionId);
          setOlderWindowed(!page.reachedStart);
          setOlderPageSeq(olderPageSeqRef.current + 1);
          setHistoryCache(sessionId, {
            messages: merged,
            forkBoundaryIndex: boundary,
            earlierInSource: earlier,
            msgCount: cursor,
            baseOffset: 0,
            initialUserText: initialUserTextRef.current,
            gaps: liveGaps(merged, gapsRef.current),
          });
          log.info('session-history', `older page +${merged.length - held.length} rows (reachedStart=${page.reachedStart})`, { sessionId });
        })
        .catch((e: Error) => {
          // Keep what is held; the button stays, so the user can retry.
          log.warn('session-history', `older page failed: ${e.message}`, { sessionId });
        })
        .finally(settle);
      return;
    }
    const heldAtStart = messagesRef.current;
    fetchSessionHistory(sessionId)
      .then((result) => {
        // The whole list is not to be had while the fork's sources cannot be read: the rows held stay.
        result = keptOverUnread(result, true);
        if (sessionIdRef.current !== sessionId || result.stale) return;
        const current = messagesRef.current;
        const merged = current !== heldAtStart
          ? mergeHistoryBackfill(current, result.messages)
          : result.messages;
        if (merged === current) return;
        setMessages(merged);
        setOlderPageSeq(olderPageSeqRef.current + 1);
        const mergedGaps = merged === result.messages ? [] : liveGaps(merged, gapsRef.current);
        setGaps(mergedGaps);
        // The whole list: its first row is the first held, and what is above it is where the answer says.
        keepOlderSource(sessionId, bindOlderSource(merged, result));
        adoptEarlierNotReadable(result);
        setForkBoundaryIndex(shiftedForkBoundary(result.forkBoundaryIndex, merged.length - result.messages.length));
        setEarlierInSource(!!result.earlierInSource);
        adoptInitialUserText(result);
        const fullCursor = (result.cursor ?? result.messages.length) + merged.length - result.messages.length;
        adoptCursor(fullCursor);
        adoptOffset(merged.length, fullCursor, result.windowed);
        setHistoryCache(sessionId, {
          messages: merged,
          forkBoundaryIndex: shiftedForkBoundary(result.forkBoundaryIndex, merged.length - result.messages.length),
          earlierInSource: !!result.earlierInSource,
          msgCount: fullCursor,
          baseOffset: Math.max(0, fullCursor - merged.length),
          gaps: mergedGaps,
          initialUserText: result.initialUserText ?? initialUserTextRef.current,
        });
      })
      .catch(() => { /* keep the tail view; user can retry */ })
      .finally(settle);
  }, [sessionId]);

  // Fill a gap from the side of the row after it, one older page at a time. Each
  // page is placed where it provably belongs (fillGap): a row already held, or
  // one at or before the row before the gap, closes it. A refetch that replaced
  // the array while a page was in flight leaves the gap gone, and the page unused.
  const fillHistoryGap = useCallback((afterKey: string) => {
    const sid0 = sessionId;
    if (!sid0 || gapFillingRef.current.has(afterKey)) return;
    if (!gapsRef.current.some((g) => g.afterKey === afterKey)) return;
    gapFillingRef.current.add(afterKey);
    const setState = (key: string, state: GapFillState | null) => {
      const next = { ...gapStatusRef.current };
      if (state) next[key] = state; else delete next[key];
      setGapStatus(next);
    };
    setState(afterKey, 'loading');
    let key = afterKey;
    const run = async (): Promise<GapFillState | null> => {
      for (let page = 0; page < GAP_FILL_PAGES; page++) {
        const gap = gapsRef.current.find((g) => g.afterKey === key);
        if (!gap?.afterTs) return null;
        const afterRow = messagesRef.current[gapIndex(messagesRef.current, gap)];
        const older = await fetchSessionHistoryBefore(sid0, gap.afterTs,
          afterRow?.timestamp === gap.afterTs ? afterRow.msgId : undefined);
        if (sessionIdRef.current !== sid0) return null;
        if (older.unavailable) return 'unavailable';
        const held = messagesRef.current;
        if (gapIndex(held, gap) < 0) return null;
        const filled = fillGap(held, gap, older.messages, older.reachedStart);
        const nextGaps = liveGaps(filled.messages, [
          ...gapsRef.current.filter((g) => g.afterKey !== gap.afterKey),
          ...(filled.gap ? [filled.gap] : []),
        ]);
        cursorRef.current += filled.inserted;
        setMessages(filled.messages);
        setGaps(nextGaps);
        setHistoryCache(sid0, {
          messages: filled.messages,
          forkBoundaryIndex: undefined,
          earlierInSource: earlierInSourceRef.current,
          msgCount: cursorRef.current,
          baseOffset: baseOffsetRef.current,
          initialUserText: initialUserTextRef.current,
          gaps: nextGaps,
        });
        log.info('session-history', `gap fill +${filled.inserted} rows (closed=${!filled.gap})`, { sessionId: sid0 });
        if (!filled.gap) return null;
        // The gap shrank to before the oldest row the page added: that is the same
        // gap, so the automatic round does not start over for it.
        gapAutoFilledRef.current.add(filled.gap.afterKey);
        setState(key, null);
        gapFillingRef.current.delete(key);
        key = filled.gap.afterKey;
        gapFillingRef.current.add(key);
        setState(key, 'loading');
      }
      return null;
    };
    run()
      .then((state) => { if (sessionIdRef.current === sid0) setState(key, state); })
      .catch((e: Error) => {
        log.warn('session-history', `gap fill failed: ${e.message}`, { sessionId: sid0 });
        if (sessionIdRef.current === sid0) setState(key, 'failed');
      })
      .finally(() => gapFillingRef.current.delete(key));
  }, [sessionId]);

  // A new gap fills itself once (GAP_FILL_PAGES pages); the divider offers the rest.
  useEffect(() => whileShown(shownSignal, () => {
    for (const gap of gaps) {
      if (gapAutoFilledRef.current.has(gap.afterKey)) continue;
      gapAutoFilledRef.current.add(gap.afterKey);
      fillHistoryGap(gap.afterKey);
    }
  }, { afterCommit: true }), [gaps, shownSignal, fillHistoryGap]);

  // Only the gaps still inside the rows, with their sides read from them.
  const shownGaps = useMemo(() => liveGaps(messages, gaps), [messages, gaps]);

  // Another session's press is not this one's. Not at a mount: what the first draw's landing asked waits here.
  useResetOnChange(sessionId, () => { olderQueuedRef.current = false; setOlderLoading(false); });
  useEffect(() => {
    if (phase2Pending || !olderQueuedRef.current) return;
    olderQueuedRef.current = false;
    loadFullHistory();
  }, [phase2Pending, loadFullHistory]);

  // The storage said why it cannot be read: no blip to wait out, so its words show at once.
  const storedNow = stale && storedHistoryFailure(stale) ? stale : null;
  return { messages, loading, phase2Pending, firstCheckPending, olderLoading, error, stale: storedNow ?? staleBanner, lastGood: !!stale, forkBoundaryIndex, earlierInSource, earlierNotReadable, retryEarlier, olderHidden, olderWindowed, olderUnavailable, olderUnavailableWhy, olderPageSeq, loadFullHistory, initialUserText, gaps: shownGaps, gapStatus, fillHistoryGap, loadingFrom };
}
