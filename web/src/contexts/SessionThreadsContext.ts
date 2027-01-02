import { createContext, useContext } from 'react';
import type { SessionPinnedQuote, SessionThreadAnchor } from '@/types/session';
import type { ImageAttachment } from '@/api/chat';
import type { DraftOrigin } from '@/utils/drafts';
import { emptyThreadTree, type ThreadTree } from '@/utils/thread-tree';
import type { SessionViewMode } from '@/hooks/useSessionThreads';
import type {
  ThreadActions, ThreadDraftRow, ThreadDrawerFilter, ThreadLiveState, ThreadMetaIndex, ThreadNavVia, ThreadPendingPage,
} from '@/components/sessions/thread-ui-contract';
import type { PageLandings } from '@/utils/thread-stack-state';
import type { CardGrown } from '@/utils/thread-card';
import type { ThreadMarkState } from '@/utils/thread-mark-state';

/** One navigation, as the timeline's landing reads it (nonce'd by `seq`). */
export interface ThreadStackNav {
  seq: number;
  from: string;
  to: string;
  direction: 'push' | 'pop' | 'none';
  via: ThreadNavVia;
  /** Pages popped, deepest first: the landing lands on the passage the
   *  shallowest of them came from. */
  popped: string[];
  /** First time this page is entered (scroll to its top). */
  firstEntry: boolean;
}

/**
 * The question stack of one panel (useThreadStack). Only the page on screen is
 * rendered; its ancestors are the sliver.
 */
export interface ThreadStackApi {
  /** Root first, the page on screen last. */
  path: string[];
  currentKey: string;
  depth: number;
  pending?: ThreadPendingPage;
  nav: ThreadStackNav | null;
  /** `leftText`: words typed for the page being left where the composer probe
   *  cannot see them (the comment card's box); a pending page keeps them as a draft. */
  pushTo: (key: string, via: ThreadNavVia, opts?: { leftText?: string }) => void;
  popTo: (key: string, via: ThreadNavVia) => void;
  /** One level up (the back button, Esc). */
  back: (via: ThreadNavVia) => void;
  /** Ask on a passage: a pending page, or the question already about it.
   *  `focusComposer: false` leaves focus where it is (the comment card takes it).
   *  `onScreenKey`: the page the passage is on when the tree does not know its row
   *  yet (an answer still streaming), for a timeline that is not the stack's top
   *  page (Tree Mode's split left half). */
  ask: (target: { msgId: string; quote: SessionPinnedQuote; line?: number }, opts?: { focusComposer?: boolean; onScreenKey?: string; onScreenPath?: readonly string[] }) => void;
  /** Where each page was left (page key), shared with the timeline's landing. */
  landings: PageLandings;
  /** The timeline records the page it is leaving (scrollTop + passage top)
   *  right before a navigation changes the rows. `opens`: it is a push. */
  setCapture: (fn: ((from: string, to: string, pending?: ThreadPendingPage, opens?: boolean) => void) | null) => void;
  /** Page key showing `You already asked about this passage.` */
  samePassageKey: string | null;
  /** Pending pages left with text (`New question (draft)`). */
  drafts: ThreadDraftRow[];
  /** The same drafts with their passage (the Asked-from list places them). */
  draftPages: ThreadPendingPage[];
  /** Open a draft row's pending page again. */
  openDraft: (pageKey: string) => void;
  /** The comment card of a pending page closed: leave the page. It stays a draft
   *  only when words were typed for it (`cardText`: the open card's box, else the
   *  composer's); an Ask that was never written leaves nothing behind. False when
   *  the page on screen is not a pending one. */
  leavePending: (cardText: string | undefined, via: ThreadNavVia) => boolean;
  /** Drop an Ask not sent yet, on the path or among the drafts, with its words. */
  dropDraft: (pageKey: string, via: ThreadNavVia) => void;
  /** Write the stack (path, landings, last viewed) to sessionStorage now. */
  persist: () => void;
}

/** Derived from the loaded transcript by the timeline, published up. */
export interface ThreadDerived {
  live: ReadonlyMap<string, ThreadLiveState>;
  /** Thread key to when its newest answer landed (ms). */
  answeredAt: ReadonlyMap<string, number>;
  /** Thread key to its newest answer's markdown (the fallback takeaway). */
  lastAnswer: ReadonlyMap<string, string>;
  /** Thread key to its newest question's text (Retry sends it again). */
  lastQuestion: ReadonlyMap<string, string>;
  /** Keys whose answer is streaming right now. */
  answering: ReadonlySet<string>;
  /** Keys whose live turn already has answer text (the mark turns from waiting to answering). */
  spoke?: ReadonlySet<string>;
  /** When this tab saw each question's answer land (its own clock, utils/thread-answer-dating.ts). */
  datedAt?: ReadonlyMap<string, number>;
  /** Questions with a send of this tab on its way (queued or delivered). */
  sentKeys?: ReadonlySet<string>;
  /** Questions with a send of this tab still waiting in the queue. */
  queuedKeys?: ReadonlySet<string>;
  /** Questions whose newest send of this tab failed to deliver. */
  unsentKeys?: ReadonlySet<string>;
  /** Questions whose newest question has no answer yet and did not fail (a
   *  strict question waiting for its tag): they read waiting, never Answered. */
  awaiting?: ReadonlySet<string>;
}

type Keyed = ReadonlyMap<string, unknown> | ReadonlySet<string> | undefined;

function sameKeyed(a: Keyed, b: Keyed): boolean {
  if (a === b) return true;
  const sa = a?.size ?? 0;
  if (sa !== (b?.size ?? 0)) return false;
  if (sa === 0) return true;
  if (a instanceof Map && b instanceof Map) {
    for (const [k, v] of a) if (!b.has(k) || b.get(k) !== v) return false;
    return true;
  }
  if (a instanceof Set && b instanceof Set) {
    for (const k of a) if (!b.has(k)) return false;
    return true;
  }
  return false;
}

/** Every field of ThreadDerived, each a map or a set: a new field fails the type check here until
 *  it is listed, and one that is neither has no `true` to give, so sameThreadDerived never skips one. */
const DERIVED_KEYED: { [K in keyof ThreadDerived]-?: ThreadDerived[K] extends Keyed ? true : never } = {
  live: true, answeredAt: true, lastAnswer: true, lastQuestion: true, answering: true, spoke: true,
  datedAt: true, sentKeys: true, queuedKeys: true, unsentKeys: true, awaiting: true,
};
const DERIVED_FIELDS = Object.keys(DERIVED_KEYED) as Array<keyof ThreadDerived>;

/**
 * The same marks to draw. The timeline rebuilds these maps whenever a send, a stream edge or a
 * queue change moves its inputs, mostly to the same contents (a send in the main thread changes
 * none of them); published anyway, each one handed every reader of the threads context a new
 * value and redrew the chat history twice a send (2026-11-16).
 */
export function sameThreadDerived(a: ThreadDerived, b: ThreadDerived): boolean {
  if (a === b) return true;
  return DERIVED_FIELDS.every((f) => sameKeyed(a[f] as Keyed, b[f] as Keyed));
}

/** Where a comment card sits inside its host box (left/top relative to the host). */
export interface ThreadCardPlace {
  top: number;
  /** Set, the card hangs over its passage: its bottom edge this far above the
   *  host's bottom, growing upward (`top` is where it would reach at maxHeight). */
  bottom?: number;
  left: number;
  width: number;
  maxHeight: number;
  /** Where the card reaches when the reader expands it (same top, or same bottom). */
  grown?: CardGrown;
  /** Its passage is out of the view (scrolled past an edge): the card is not drawn until
   *  the passage comes back, whatever the card's state (utils/file-thread.ts). */
  away?: boolean;
}

/**
 * The Files tab lends the comment card a place beside a FILE passage: the file
 * view registers the box the card draws into and keeps `place` measured; the
 * timeline (which owns the card: its turns, live blocks and composer) portals
 * the card there while the open question is about `path`.
 */
export interface FileCardHost {
  path: string;
  el: HTMLElement;
  place: ThreadCardPlace | null;
}

/** "Open (or close, key null) a question's card": what the Files tab, a mark in
 *  a file and the sidebar ask of the timeline, which owns the card. */
export interface ThreadCardRequest {
  key: string | null;
  via: string;
  seq: number;
}

/**
 * Questions for the open session: the anchors, the tree derived from them, the
 * stack on screen, meta and the actions.
 *
 * Context rather than props for the same reason `SessionPinsContext` exists: the
 * surfaces that read this (the timeline, the outline rail, the Asked-from rows)
 * sit on opposite sides of a memoized message tree.
 *
 * The TREE is computed where the loaded transcript lives (SessionChatHistory)
 * and published back up through `setTree`, because the anchors live on the
 * session record (SessionPanel) while the rows they point at live in the
 * history hook. One owner for the state, one owner for the computation.
 */
export interface SessionThreadsApi {
  anchors: SessionThreadAnchor[];
  /** Record (or replace) the anchor for one user message. */
  add: (anchor: SessionThreadAnchor) => void;
  /** Drop one user message's anchor. */
  remove: (msgId: string) => void;
  /** Derived structure. Empty until the timeline publishes one. */
  tree: ThreadTree;
  /** `complete`: the tree was built from the WHOLE transcript (not phase 1 or a
   *  windowed tail), so a page head it lacks is really gone. */
  setTree: (tree: ThreadTree, complete?: boolean) => void;
  viewMode: SessionViewMode;
  setViewMode: (mode: SessionViewMode) => void;
  /** The page on screen ('' = the main conversation). */
  currentThreadKey: string;
  stack: ThreadStackApi;
  metaIndex: ThreadMetaIndex;
  hiddenKeys: ReadonlySet<string>;
  actions: ThreadActions | null;
  derived: ThreadDerived;
  publishDerived: (d: ThreadDerived) => void;
  /** Questions answered since their page was last viewed. */
  unreadKeys: ReadonlySet<string>;
  /** What each question's passage mark paints in Conversation Mode and in files. */
  markStates: ReadonlyMap<string, ThreadMarkState>;
  openDrawer: (filter?: ThreadDrawerFilter) => void;
  /** `Show in tree`: open the drawer on the current row, ancestors expanded. */
  revealInTree: () => void;
  /** Resend the unanswered question of `key` under the same anchor. */
  retry: (key: string) => void;
  /** A pin jump waiting for its page (drawer pin row, off-page rail pin), and
   *  when it was asked: a page that shows the pin only later never replays it. */
  pinJump: { pinKey: string; seq: number; at?: number } | null;
  /** Go to the pin's page (through the stack), then land on the pin + flash. */
  requestPinJump: (pinKey: string, threadKey: string) => void;
  /** Conversation Mode: a question picked outside the timeline (the drawer). The
   *  timeline lands on the question's first turn; the stack already holds it as
   *  the composer's target. */
  headJump: { threadKey: string; seq: number } | null;
  requestHeadJump: (threadKey: string) => void;
  /** Send into the open card's question (the card's own box): the same anchored
   *  path the panel's composer takes. False when nothing was sent. */
  sendToTarget: (text: string, images?: ImageAttachment[], origin?: DraftOrigin) => Promise<boolean>;
  /** Send into one question by its key (a fullscreen review card's box). */
  sendToQuestion: (key: string, text: string, images?: ImageAttachment[], origin?: DraftOrigin) => Promise<boolean>;
  /** Conversation Mode: the question the chat's composer writes to, set only by
   *  an explicit Quote in chat (utils/composer-quote.ts); null = main. */
  quotedKey: string | null;
  quoteInChat: (key: string, via: string) => void;
  /** Let go of the quoted question; its typed words go to the main draft
   *  (`keepDraft`: they stay the question's). */
  clearQuote: (via: string, opts?: { keepDraft?: boolean }) => void;
  /** The reader looked at this question's answer (a review card picked). */
  markViewed: (key: string) => void;
  /** The comment card open in Conversation Mode (its question's key, a pending
   *  page key for a draft), published by the timeline; null when closed. */
  openCardKey: string | null;
  publishOpenCardKey: (key: string | null) => void;
  cardRequest: ThreadCardRequest | null;
  requestCard: (key: string | null, via: string) => void;
  fileCardHost: FileCardHost | null;
  setFileCardHost: (host: FileCardHost | null) => void;
  /**
   * Is a real store behind this api? FALSE for the stub, and the gate for every
   * Ask affordance: a timeline mounted without a session record to PATCH (the
   * side-question drawer) must not offer an Ask that silently records nothing.
   */
  canAsk: boolean;
  /** The chat had a question map when it was loaded last, and its questions are still to come (they are in its record). */
  mapToCome: boolean;
  /** The same for its review column, open when it was loaded last (hooks/useReviewSidebar.ts). */
  reviewToCome: boolean;
}

const NOOP = () => {};
const EMPTY_MAP: ReadonlyMap<string, never> = new Map<string, never>();
const EMPTY_SET: ReadonlySet<string> = new Set<string>();

export const EMPTY_DERIVED: ThreadDerived = {
  live: EMPTY_MAP, answeredAt: EMPTY_MAP, lastAnswer: EMPTY_MAP, lastQuestion: EMPTY_MAP, answering: EMPTY_SET,
};

export const NO_STACK: ThreadStackApi = {
  path: [''],
  currentKey: '',
  depth: 0,
  nav: null,
  pushTo: NOOP,
  popTo: NOOP,
  back: NOOP,
  ask: NOOP,
  landings: new Map(),
  setCapture: NOOP,
  samePassageKey: null,
  drafts: [],
  draftPages: [],
  leavePending: () => false,
  dropDraft: NOOP,
  openDraft: NOOP,
  persist: NOOP,
};

const EMPTY: SessionThreadsApi = {
  anchors: [],
  add: NOOP,
  remove: NOOP,
  tree: emptyThreadTree(),
  setTree: NOOP,
  viewMode: 'linear',
  setViewMode: NOOP,
  currentThreadKey: '',
  stack: NO_STACK,
  metaIndex: new Map(),
  hiddenKeys: EMPTY_SET,
  actions: null,
  derived: EMPTY_DERIVED,
  publishDerived: NOOP,
  unreadKeys: EMPTY_SET,
  markStates: EMPTY_MAP,
  openDrawer: NOOP,
  revealInTree: NOOP,
  retry: NOOP,
  pinJump: null,
  requestPinJump: NOOP,
  headJump: null,
  requestHeadJump: NOOP,
  sendToTarget: async () => false,
  sendToQuestion: async () => false,
  quotedKey: null,
  quoteInChat: NOOP,
  clearQuote: NOOP,
  markViewed: NOOP,
  openCardKey: null,
  publishOpenCardKey: NOOP,
  cardRequest: null,
  requestCard: NOOP,
  fileCardHost: null,
  setFileCardHost: NOOP,
  canAsk: false,
  mapToCome: false,
  reviewToCome: false,
};

/**
 * The panel's question api for a second, passive timeline (a Tree Mode page
 * beside the panel's own, the chat's reading pane): it reads the panel's pages
 * and records nothing panel-wide (the tree, the derived states, the open card,
 * the Files card host stay the panel timeline's). `stack` is the caller's
 * read-only stack; a caller adds what its page does differently after it.
 */
export function passiveThreadsApi(base: SessionThreadsApi, stack: ThreadStackApi): SessionThreadsApi {
  const noop = () => {};
  return {
    ...base,
    stack,
    setTree: noop,
    publishDerived: noop,
    publishOpenCardKey: noop,
    cardRequest: null,
    pinJump: null,
    headJump: null,
    fileCardHost: null,
    setFileCardHost: noop,
  };
}

export const SessionThreadsContext = createContext<SessionThreadsApi>(EMPTY);

/**
 * The inert api, for a timeline mounted INSIDE a panel that owns a different
 * session's questions (the side-question drawer). Without it that timeline would
 * read the parent's anchors, publish its own tree over the parent's, and filter
 * its rows by the parent's page. Same role as `SessionPinsContext`'s stub.
 */
export const NO_THREADS: SessionThreadsApi = EMPTY;

export function useSessionThreadsApi(): SessionThreadsApi {
  return useContext(SessionThreadsContext);
}
