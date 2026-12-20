/**
 * When each chat history drew and committed, on the page's clock, for a click's `clickChatRender`
 * and `clickChatCommit` (click-latency.ts, src/core/usage-watch/client-budgets.ts CLICK_PARTS).
 *
 * React's <Profiler> would give this, but React's production build never calls its onRender (only
 * the development and profiling builds do: react-dom-client.production.js has no onRender), and the
 * Mac app runs the production build. So the history marks four moments itself:
 *   start   its own body runs (it draws before its children)
 *   drawn   its last child's body runs (depth first: every child before it has drawn by then)
 *   commit  that last child's insertion effect (React's commit has reached the chat's DOM writes)
 *   done    its own layout effect (after every child's: the chat's commit is over)
 * A draw that React threw away (a transition it started again) never reaches `done` and is
 * overwritten by the next `start`. Kept: the last few, at four numbers each.
 */

export interface ChatDraw { start: number; drawn: number; commit: number; done: number }

const KEEP = 32
const done: ChatDraw[] = [];

/** One history's draw in progress: its marks so far (one object per mounted history). */
export interface ChatDrawMarks { start: number; drawn: number; commit: number }

export function newChatDrawMarks(): ChatDrawMarks {
  return { start: -1, drawn: -1, commit: -1 };
}

/** The history's body began. */
export function chatDrawStart(m: ChatDrawMarks): void {
  m.start = performance.now();
  m.drawn = -1;
  m.commit = -1;
}

/** Its last child's body ran. */
export function chatDrawn(m: ChatDrawMarks): void {
  if (m.start >= 0) m.drawn = performance.now();
}

/** Its last child's insertion effect ran. */
export function chatCommitStart(m: ChatDrawMarks): void {
  if (m.drawn >= 0) m.commit = performance.now();
}

/** Its own layout effect ran: one draw, kept. */
export function chatDrawDone(m: ChatDrawMarks): void {
  if (m.start < 0 || m.drawn < 0 || m.commit < 0) return;
  done.push({ start: m.start, drawn: m.drawn, commit: m.commit, done: performance.now() });
  if (done.length > KEEP) done.splice(0, done.length - KEEP);
  m.start = -1;
}

/** The draws that started at or after `since` and were done by `until`: their summed render and commit, and how many. */
export function chatDrawsBetween(since: number, until: number): { n: number; renderMs: number; commitMs: number } {
  let n = 0;
  let renderMs = 0;
  let commitMs = 0;
  for (const d of done) {
    if (d.start < since || d.done > until) continue;
    n++;
    renderMs += d.drawn - d.start;
    commitMs += d.done - d.commit;
  }
  return { n, renderMs, commitMs };
}
