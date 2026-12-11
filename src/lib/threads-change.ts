/**
 * The quiet kind of `org-threads:changed` (experiment reply_turn_threads): a write that only put a
 * turn's marks on threads its card lines named (core/org/turn-wrote.ts markTurnLines). Nothing a card
 * shows changed, so a listener that reads no mark skips it; the event still names the session
 * (`wroteBy`), so its open chat reads its rows again (web useTurnWroteRefresh). Every listener of
 * the event is classified: tests/core/org/org-threads-changed-readers-guard.test.ts. Pure, import-free: the
 * server and the web read it.
 */
export const THREADS_MARKED = 'marked' as const;

/** Is this change event a mark-only write (THREADS_MARKED)? Pure. */
export function marksOnly(data: unknown): boolean {
  return (data as { kind?: unknown } | null | undefined)?.kind === THREADS_MARKED;
}

/**
 * Which kinds of `org-threads:changed` move where a chat's thread lines point (experiment
 * reply_turn_threads, src/web/routes/reply-threads-json.ts): only a change of a thread's identity, a
 * merge, a move or a split, which gives a thread another id or node. A chat that hears one asks the
 * wide read, which places the lines of every row it holds within reach (LINE_REACH_ROWS), not only
 * those of the turn it is in (web useTurnWroteRefresh). A write that makes one of these under another
 * kind tells it as its own event too (threads-store.ts mutateThreads, org/thread-identity-change.ts).
 *
 * A close, a reopen and an expiry are NOT followed live: they come as `updated`, `filed` or `swept`,
 * kinds that also ride ordinary writes (a summary, an acknowledge, a status line, an entry stamp),
 * and a wide read on each would cost every acknowledge in every open column of the node. The line of
 * a closed thread still opens it, and a reload shows its state.
 * tests/core/org/threads-change-lines-guard.test.ts fails on a kind of the event's type not listed here.
 */
export const LINE_KINDS: Readonly<Record<string, string>> = {
  merged: 'a thread went into another: a line naming it names the one it went into',
  moved: 'a thread went to another node: a line naming it names it on that node',
  split: 'messages went out to another thread: a reply among them names that thread',
};

/** The kinds that never ask the wide read, and why. */
export const LINE_KEEPING_KINDS: Readonly<Record<string, string>> = {
  opened: 'a new thread: no held line names it yet',
  answered: 'an answer is filed: the thread keeps its id, node and state',
  'cards-read': 'a turn end read its card lines: a merge, move or split they made comes as its own kind',
  below: 'a change on a task below, named by no thread and frequent for a lead: a merge or a move from this node comes as its own kind here',
  updated: 'any write of one thread or several (a summary, an acknowledge, a status line): a close or a reopen rides it too, not followed live',
  filed: 'his message filed on a thread: a reopen it makes is not followed live, the line still opens the thread',
  swept: 'a list read storing entry stamps, a placement, or a sweep that closes or drops threads: not followed live',
  [THREADS_MARKED]: 'only marks moved: the turn they name is the one the chat is in',
};

/** Does this change move where a held line points (LINE_KINDS)? Only its kind decides. Pure. */
export function movesLines(data: unknown): boolean {
  const kind = (data as { kind?: unknown } | null | undefined)?.kind;
  return typeof kind === 'string' && Object.prototype.hasOwnProperty.call(LINE_KINDS, kind);
}

/** The thread lines a row holds, as the chat holds them (`node`: the node that holds a thread elsewhere). */
export interface LinedRow { thread?: { id: string; node?: string }; wrote?: ReadonlyArray<{ id: string; node?: string }> }

/** Does a held row's line point at a thread on this node (a line with no `node` is on the chat's own)? Pure. */
export function heldLineNode(rows: readonly LinedRow[], node: string): boolean {
  return rows.some((r) => r.thread?.node === node || !!r.wrote?.some((t) => t.node === node));
}

/**
 * What a chat reads on this change (pure): `wide` for a merge, a move or a split heard from its own
 * node, a node a held line points at, or a turn of its session; `narrow` for any other change a turn
 * of its session made; `none` otherwise. `chat`: the chat's node (ReplyThreadContext). The page's
 * rule (web useTurnWroteRefresh), here so a server test judges the events a real write emits with it.
 */
export function turnWroteAsk(data: unknown, sessionId: string, chat: string | undefined, rows: readonly LinedRow[]): 'none' | 'narrow' | 'wide' {
  const d = data as { wroteBy?: unknown; taskId?: unknown; owner?: unknown } | null;
  const ours = d?.wroteBy === sessionId;
  const at = (n: unknown): boolean => typeof n === 'string' && (n === chat || heldLineNode(rows, n));
  if (movesLines(data) && (ours || at(d?.taskId) || at(d?.owner))) return 'wide';
  return ours ? 'narrow' : 'none';
}
