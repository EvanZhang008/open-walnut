/**
 * Thread hits of a search answer (experiment threads_search), one model for every search screen
 * that draws them: the phone search layer's Threads group and the Home task panel's Threads filter.
 * The server sends one row per request of a thread (src/core/search/thread-docs.ts ThreadHit); a
 * screen shows one row per thread, its best ranked request, as the answer orders them.
 */

/** What a search row carries for a thread (`thread` on a row of type `thread`). */
export interface ServerThreadRef {
  node: string;
  threadId: string;
  req?: number;
  messageId?: string;
  closed?: boolean;
  done?: boolean;
}

export interface ServerThreadRow {
  type: string;
  title: string;
  snippet?: string;
  thread?: ServerThreadRef;
}

export interface ThreadHitRow {
  /** The task whose Threads hold it. */
  node: string;
  threadId: string;
  /** The request's number on its node (`#57`), absent on a thread written before numbers. */
  req?: number;
  messageId?: string;
  title: string;
  snippet?: string;
  closed: boolean;
  done: boolean;
}

/** One row per thread, in the answer's order (its best request first). */
export function threadRowsOf(server: readonly ServerThreadRow[]): ThreadHitRow[] {
  const out: ThreadHitRow[] = [];
  const seen = new Set<string>();
  for (const h of server) {
    const t = h.type === 'thread' ? h.thread : undefined;
    if (!t?.node || !t.threadId) continue;
    const key = `${t.node}/${t.threadId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      node: t.node,
      threadId: t.threadId,
      ...(typeof t.req === 'number' ? { req: t.req } : {}),
      ...(t.messageId ? { messageId: t.messageId } : {}),
      title: h.title,
      ...(h.snippet ? { snippet: h.snippet } : {}),
      closed: !!t.closed,
      done: !!t.done,
    });
  }
  return out;
}

/** The one quiet state word a thread row may carry: Closed, else Done, else none. */
export function threadStateWord(row: Pick<ThreadHitRow, 'closed' | 'done'>): 'Closed' | 'Done' | undefined {
  if (row.closed) return 'Closed';
  if (row.done) return 'Done';
  return undefined;
}

/** What separates the parts of a thread row's second line. */
export const THREAD_META_SEP = ' \u00b7 ';

/**
 * A thread row's second line, in parts: `where` is `#n · agent` (either part may be missing),
 * `state` the quiet Closed or Done. Every screen draws these parts joined by THREAD_META_SEP.
 */
export function threadMetaParts(
  row: Pick<ThreadHitRow, 'req' | 'closed' | 'done'>,
  agentName?: string,
): { where: string; state?: 'Closed' | 'Done' } {
  const where = [typeof row.req === 'number' ? `#${row.req}` : '', agentName ?? ''].filter(Boolean).join(THREAD_META_SEP);
  const state = threadStateWord(row);
  return { where, ...(state ? { state } : {}) };
}

/** The second line as one text: `#n · agent · Done`, for a screen that draws it as one run of words. */
export function threadMetaLine(row: Pick<ThreadHitRow, 'req' | 'closed' | 'done'>, agentName?: string): string {
  const { where, state } = threadMetaParts(row, agentName);
  return [where, state ?? ''].filter(Boolean).join(THREAD_META_SEP);
}

/**
 * The number of threads a search found, as a screen says it: "20+" when more exist than it shows.
 * Not a node's thread count (core/org/thread-view.ts counts those).
 */
export function foundThreadsLabel(count: number, more: boolean): string {
  return more ? `${count}+` : String(count);
}

/** The same said with what it counts ("1 thread", "3 threads", "20+ threads"): Home's row tail and a Threads view's hits. */
export function foundThreadsWords(count: number, more: boolean): string {
  return `${foundThreadsLabel(count, more)} ${count === 1 && !more ? 'thread' : 'threads'}`;
}

/** What a thread row says of where the thread stands: its card's word and dot (org/ThreadState.tsx). */
export interface ThreadHitState {
  label: string;
  /** The dot's colour, as the card's (org/thread-badge.ts GROUP_DOT). */
  dot: string;
}

/** The dot of a thread at its end (Closed, Done): the card's quiet one (GROUP_DOT.done). */
export const ENDED_DOT = 'var(--fg-muted, #86868B)';

/** The state the hit itself carries, for a screen that has no card of the thread: Closed or Done, else none. */
export function hitStateOf(row: Pick<ThreadHitRow, 'closed' | 'done'>): ThreadHitState | undefined {
  const word = threadStateWord(row);
  return word ? { label: word, dot: ENDED_DOT } : undefined;
}

/** The words of a search a row marks where they appear (HighlightedTitle marks the whole phrase first). */
export function matchWordsOf(query: string): string[] {
  return [...new Set(query.trim().toLowerCase().split(/\s+/).filter((w) => w.length >= 2))];
}

/** One key per thread across agents: `<node>/<thread>`. */
export const threadHitKey = (row: Pick<ThreadHitRow, 'node' | 'threadId'>): string => `${row.node}/${row.threadId}`;
