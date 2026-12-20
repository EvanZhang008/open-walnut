/**
 * When each chat history drew and committed, on the page's clock, for a click's `clickChatRender`
 * and `clickChatCommit` (click-latency.ts, src/core/usage-watch/client-budgets.ts CLICK_PARTS).
 *
 * React's <Profiler> would give this, but React's production build never calls its onRender (only
 * the development and profiling builds do: react-dom-client.production.js has no onRender), and the
 * Mac app runs the production build. So the history marks six moments itself
 * (components/sessions/ChatDrawMarks.tsx):
 *   start     its own body runs (it draws before its children)
 *   drawn     its last child's body runs (depth first: every child before it has drawn by then)
 *   mutStart  its first child's insertion effect: React's DOM writes have reached the chat
 *   mutEnd    its last child's insertion effect: they are past every child of it
 *   layStart  its first child's layout effect: React's layout effects have reached the chat
 *   done      its own layout effect (after every child's): the chat's commit is over
 * React writes the whole page's DOM first and runs its layout effects after, so a chat's commit is
 * the two stretches inside it, mutStart to mutEnd and layStart to done: never another component's
 * work, and two chats in one commit never overlap.
 *
 * What it does not see: work below the history that its own body did not run for (a row's own state
 * set, a Suspense boundary inside it showing its content); the history's own placement in the page
 * when it mounts (React inserts its DOM after its children's DOM writes, before any layout
 * effect); and its passive effects (useEffect), which React runs after the whole commit (in the
 * click's dispatch, clickInput, for a synchronous one). A render that yields (a transition) is
 * wall clock with whatever ran in its gaps. A draw React threw away never reaches `done` and is
 * overwritten by the next `start`. Kept: the last KEEP draws, in fixed slots.
 */

export interface ChatDrawMarks { start: number; drawn: number; mutStart: number; mutEnd: number; layStart: number }

interface Slot { start: number; renderMs: number; commitMs: number; done: number }

const KEEP = 64
const slots: Slot[] = Array.from({ length: KEEP }, () => ({ start: 0, renderMs: 0, commitMs: 0, done: -1 }));
let next = 0;

export function newChatDrawMarks(): ChatDrawMarks {
  return { start: -1, drawn: -1, mutStart: -1, mutEnd: -1, layStart: -1 };
}

/** The history's body began. */
export function chatDrawStart(m: ChatDrawMarks): void {
  m.start = performance.now();
  m.drawn = -1;
  m.mutStart = -1;
  m.mutEnd = -1;
  m.layStart = -1;
}

/** Its last child's body ran. */
export function chatDrawn(m: ChatDrawMarks): void {
  if (m.start >= 0) m.drawn = performance.now();
}

/** Its first child's insertion effect ran. */
export function chatMutationStart(m: ChatDrawMarks): void {
  if (m.drawn >= 0) m.mutStart = performance.now();
}

/** Its last child's insertion effect ran. */
export function chatMutationEnd(m: ChatDrawMarks): void {
  if (m.mutStart >= 0) m.mutEnd = performance.now();
}

/** Its first child's layout effect ran. */
export function chatLayoutStart(m: ChatDrawMarks): void {
  if (m.mutEnd >= 0) m.layStart = performance.now();
}

/** Its own layout effect ran: one draw, kept. */
export function chatDrawDone(m: ChatDrawMarks): void {
  if (m.start < 0 || m.layStart < 0) return;
  const done = performance.now();
  const s = slots[next]!;
  next = (next + 1) % KEEP;
  s.start = m.start;
  s.renderMs = m.drawn - m.start;
  s.commitMs = (m.mutEnd - m.mutStart) + (done - m.layStart);
  s.done = done;
  m.start = -1;
}

/** The draws that started at or after `since` and were done by `until`: their summed render and commit, and how many. */
export function chatDrawsBetween(since: number, until: number): { n: number; renderMs: number; commitMs: number } {
  let n = 0;
  let renderMs = 0;
  let commitMs = 0;
  for (const s of slots) {
    if (s.done < 0 || s.start < since || s.done > until) continue;
    n++;
    renderMs += s.renderMs;
    commitMs += s.commitMs;
  }
  return { n, renderMs, commitMs };
}
