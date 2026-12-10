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
 * Which kinds of `org-threads:changed` may move where a chat's thread lines point (experiment
 * reply_turn_threads, src/web/routes/reply-threads-json.ts): a merge, a move or a split gives a
 * thread another id or node, a sweep closes threads, and a close or a reopen comes as `updated` of
 * that thread, or as `filed` when his message reopens it. A chat that hears one asks the wide read,
 * which places the lines of every row it holds within reach (LINE_REACH_ROWS), not only those of the
 * turn it is in (web useTurnWroteRefresh). A change on a task below (`below`) names no thread: a line
 * on a thread there that closes later shows it at the next wide read or a reload.
 * `always`: every such change; `named`: only when the change names a thread a held line names, or
 * names none (a write of several threads). Every other kind keeps the narrow read, and says why.
 * tests/core/org/threads-change-lines-guard.test.ts fails on a kind of the event's type not listed here.
 */
export const LINE_KINDS: Readonly<Record<string, 'always' | 'named'>> = {
  merged: 'always',
  moved: 'always',
  split: 'always',
  swept: 'always',
  updated: 'named',
  filed: 'named',
};

/** The kinds that never move a line's target, and why. */
export const LINE_KEEPING_KINDS: Readonly<Record<string, string>> = {
  opened: 'a new thread: no held line names it yet',
  answered: 'an answer is filed: the thread keeps its id, node and state',
  'cards-read': 'a turn end read its card lines: what they changed comes as its own kind',
  below: 'a change on a task below, named by no thread and frequent for a lead: a merge or a move from this node comes as its own kind here',
  [THREADS_MARKED]: 'only marks moved: the turn they name is the one the chat is in',
};

/**
 * Does this change move where a held line points (LINE_KINDS)? `names`: does a held line name this
 * thread. Pure.
 */
export function movesLines(data: unknown, names: (threadId: string) => boolean): boolean {
  const d = data as { kind?: unknown; threadId?: unknown } | null | undefined;
  const how = typeof d?.kind === 'string' ? LINE_KINDS[d.kind] : undefined;
  if (how === 'always') return true;
  if (how !== 'named') return false;
  return typeof d?.threadId === 'string' ? names(d.threadId) : true;
}
