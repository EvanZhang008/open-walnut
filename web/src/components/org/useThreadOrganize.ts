/**
 * Organize on one node's Threads (experiment threads_organize): the hooks around the pure reducer
 * (thread-organize-run.ts) and the calls it stands for (api/org-organize.ts).
 *
 * A run is kept per node OUTSIDE the components, so it goes on and its result stays when the menu
 * closes or the list is drawn again; it ends only when he closes its panel. One call is out at a
 * time: when it answers the reducer says which step is next, and a Stop pressed meanwhile is read
 * then, so no call in flight is ever cut. A second Run while one is on its way starts nothing.
 *
 * Every failure is said where he pressed: a step's on its own row of the panel (the server's
 * sentence for a refusal, with Retry for anything else), an Undo's or a Reopen's on the row of that
 * change (the run's `undo` marks), a merge pair's on that pair.
 *
 * A step that got NO answer (the browser's wait ran out, the server restarted) may have run, so it
 * is not run again blind: "Refresh" reads the preview and says what is left for it. The step that
 * sends is the exception: its request id is kept on the server's disk before the first request
 * leaves, so the same id again sends nothing twice, and a Retry of it is safe.
 *
 * A close is reopened only while it is still Organize's (thread-organize-undo.ts): the node's live
 * list is read at his press (a thread it shows closed by him since is left alone with no call), and
 * the write goes through the server's own check, which refuses a close the list has not heard of
 * yet. An Undo of a compact names the record the run wrote, so a newer one is never taken off.
 */
import { useEffect, useMemo, useRef, useSyncExternalStore, type RefObject } from 'react';
import { fetchOrganizePreview, organizeRefusal, organizeReopenRefusal, organizeServerWords, organizeUnreached, reopenOrganizeClose, runOrganizeAction, type OrganizeActionId } from '@/api/org-organize';
import { compactUndoStale, undoThreadsCompact } from '@/api/org-threads-compact';
import { log } from '@/utils/log';
import { randomId } from '@/utils/random-id';
import type { OrgThreadsState } from './org-threads-state';
import { NOT_SAVED_WORDS, UNREACHED_WORDS } from './thread-write-failure';
import { previewWords, uncounted, type RequestCount } from './thread-organize-model';
import { nextStep, reduceRun, runBusy, type OrganizeRun, type RunEvent, type UndoMark } from './thread-organize-run';
import { COMPACT_AGAIN_WORDS, closeAtOf, closeKey, closeNowOf, compactKey, newlySeen, refusedWords, undoLeft, undoable, type LiveThread } from './thread-organize-undo';
import { forgetOrganizeUndone, organizeMergesNow, rereadOrganizeMerges, undoMerge } from './useThreadOrganizeMerges';

const runs = new Map<string, OrganizeRun>();
const driving = new Set<string>();
const listeners = new Set<() => void>();
const subscribe = (fn: () => void): (() => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
const tell = (): void => { for (const fn of [...listeners]) fn(); };

function dispatch(node: string, e: RunEvent): void {
  const was = runs.get(node) ?? null;
  const now = reduceRun(was, e);
  if (now === was) return;
  if (now) runs.set(node, now);
  else runs.delete(node);
  tell();
}

/** Tests: forget every run. */
export function resetOrganizeRunsForTests(): void {
  runs.clear();
  driving.clear();
  tell();
}

/** No answer came: the step may have run on the server, so nothing is claimed either way and nothing is run again blind. */
export const STEP_NO_ANSWER_WORDS = 'No answer from the server, so Walnut cannot say whether this step ran. What it changed may not be listed here.';
/** The same for the step that sends: its request id is on the server's disk before the first request leaves, for an hour. */
export const SEND_NO_ANSWER_WORDS = 'No answer from the server, so Walnut cannot say whether the request went. Retry is safe within the hour: a request already sent is not sent again.';
export const STEP_FAILED_WORDS = 'This step did not finish. Nothing else was run.';

/** What a failed step says: the server's own sentence when it gave one. Pure. */
export function stepFailureWords(err: unknown, id?: OrganizeActionId): string {
  if (organizeUnreached(err)) return id === 'stale' ? SEND_NO_ANSWER_WORDS : STEP_NO_ANSWER_WORDS;
  return organizeServerWords(err) ?? STEP_FAILED_WORDS;
}

/** One call at a time, in the order the reducer gives, until it gives none. */
async function drive(node: string): Promise<void> {
  if (driving.has(node)) return;
  driving.add(node);
  try {
    for (;;) {
      const s = runs.get(node) ?? null;
      const id = nextStep(s);
      if (!s || !id) return;
      dispatch(node, { type: 'began', id });
      try {
        const result = await runOrganizeAction(node, id, s.run);
        dispatch(node, { type: 'done', id, result });
      } catch (err) {
        const refusal = organizeRefusal(err);
        log.warn('org-threads', refusal ? 'organize step refused' : 'organize step failed', { taskId: node, action: id, run: s.run, error: err instanceof Error ? err.message : String(err) });
        if (refusal) dispatch(node, { type: 'refused', id, why: refusal.why, rule: refusal.rule });
        else dispatch(node, { type: 'failed', id, why: stepFailureWords(err, id), ...(organizeUnreached(err) ? { unsure: true } : {}) });
      }
    }
  } finally {
    driving.delete(node);
  }
}

/** "Refresh" on a step that gave no answer: read what is left for it. Nothing is run. */
async function refresh(node: string): Promise<void> {
  const step = runs.get(node)?.steps.find((x) => x.status === 'failed' && x.unsure);
  if (!step || step.checking) return;
  dispatch(node, { type: 'checking', id: step.id });
  try {
    const preview = await fetchOrganizePreview(node);
    // A count the server's deadline cut is 0 without meaning "nothing left": the step stays unknown.
    if (uncounted(step.id, preview)) dispatch(node, { type: 'checked', id: step.id, uncounted: true });
    else dispatch(node, { type: 'checked', id: step.id, left: previewWords(step.id, preview) });
    // The merges are the node's list, read again when the page holds it.
    rereadOrganizeMerges(node);
  } catch (err) {
    log.warn('org-threads', 'organize step not read again', { taskId: node, action: step.id, error: err instanceof Error ? err.message : String(err) });
    dispatch(node, { type: 'checked', id: step.id });
  }
}

/** A new id for one press of Run: the server sends the request of one id once. */
export function newRunId(): string {
  return `organize-${randomId().replace(/[^A-Za-z0-9]/g, '').slice(0, 32)}`;
}

/** The node's thread store, as the result needs it: the live list a close is read against. */
type Store = Pick<OrgThreadsState, 'threads'>;

/**
 * The run one take-back reads and marks. A row's own key: the run shown. "Undo all": the run as it was
 * at his press (`held`) once the panel no longer shows it. Sequence that must not happen: he presses
 * Undo all on two compacts and closes the panel while the first write goes; the second is never sent
 * and its replies stay combined, with nothing saying so. So the writes of one press all go, each
 * naming what THAT run wrote (never what a run started since wrote), and only the rows are gone.
 */
function runOf(node: string, held?: OrganizeRun): { s: OrganizeRun | undefined; mark: (key: string, mark: UndoMark) => void } {
  const now = runs.get(node);
  const shown = !held || now?.run === held.run;
  return {
    s: shown ? now : held,
    // A panel closed, or another run's panel: no row of this change is left to mark.
    mark: (key, mark) => { if (!held || runs.get(node)?.run === held.run) dispatch(node, { type: 'undo', key, mark }); },
  };
}

async function undoCompact(node: string, thread: string, held?: OrganizeRun): Promise<void> {
  const key = compactKey(thread);
  const { s, mark: say } = runOf(node, held);
  const mark = s?.undo[key];
  if (!s || mark === 'busy' || mark === 'done' || refusedWords(mark) !== null) return;
  // The record this run wrote on the thread: the Undo names it, so a newer one is never taken off.
  const at = undoable(s).compacts.find((c) => c.thread === thread)?.at;
  say(key, 'busy');
  try {
    // `undone` false: it is no longer combined (he undid it on the card), which is what was asked for.
    await undoThreadsCompact(node, thread, at);
    say(key, 'done');
  } catch (err) {
    log.warn('org-threads', 'organize compact not undone', { taskId: node, threadId: thread, error: err instanceof Error ? err.message : String(err) });
    // The replies were combined again since (by him, or by Walnut): that newer record stays, for good.
    if (compactUndoStale(err)) say(key, { refused: COMPACT_AGAIN_WORDS });
    else say(key, { failed: organizeUnreached(err) ? UNREACHED_WORDS : organizeServerWords(err) ?? 'Not undone. Try again.' });
  }
}

/**
 * Reopen through the server's own check (reopenOrganizeClose), and only while the close is still
 * Organize's. The page's list is read first, which saves the call when it already shows otherwise;
 * a close the list has not heard of yet is refused by the server, and the row says its sentence.
 */
async function reopen(node: string, thread: string, state: Store, held?: OrganizeRun): Promise<void> {
  const key = closeKey(thread);
  const { s, mark: say } = runOf(node, held);
  const mark = s?.undo[key];
  if (!s || mark === 'busy' || mark === 'done' || refusedWords(mark) !== null) return;
  // He reopened it, or closed it himself, since: its row says so and nothing is written.
  if (closeNowOf(s, thread, state.threads) !== 'organize') return;
  // The close's time, as the run's result holds it; from a server before that, as the list shows it.
  const at = closeAtOf(s, thread) ?? state.threads?.find((t) => t.id === thread)?.closed?.at;
  if (!at) { say(key, { failed: NOT_SAVED_WORDS }); return; }
  say(key, 'busy');
  try {
    await reopenOrganizeClose(node, thread, at);
    say(key, 'done');
  } catch (err) {
    log.warn('org-threads', 'organize close not reopened', { taskId: node, threadId: thread, error: err instanceof Error ? err.message : String(err) });
    const refused = organizeReopenRefusal(err);
    if (refused) say(key, { refused });
    else say(key, { failed: organizeUnreached(err) ? UNREACHED_WORDS : organizeServerWords(err) ?? NOT_SAVED_WORDS });
  }
}

/**
 * Everything that can be taken back, one write at a time; each failure stays on its own row. `store`:
 * the list as it is at each write. What is taken back is fixed at his press: closing the panel while
 * the writes go takes the rows away, never a write he asked for (runOf).
 */
async function undoAll(node: string, store: RefObject<Store>): Promise<void> {
  const s = runs.get(node);
  if (!s || runBusy(s)) return;
  const left = undoLeft(s, store.current.threads, organizeMergesNow(node));
  // The last step first: a merge he undoes gives back the thread as it was, a close or a compact of it included.
  for (const key of left.merges) await undoMerge(node, key);
  for (const thread of left.compacts) await undoCompact(node, thread, s);
  for (const thread of left.closes) await reopen(node, thread, store.current, s);
}

export interface OrganizeRunHandle {
  run: OrganizeRun | null;
  /** A run is on its way: nothing else starts. */
  busy: boolean;
  /** The node's threads as the list holds them now: whether a close of the run is still Organize's is read from here. */
  threads: readonly LiveThread[] | null;
  /** The Organize key, which takes the focus back when the panel closes. */
  keyRef: RefObject<HTMLButtonElement | null>;
  /** Start a run of these steps (all the actions, or one), in the place of a result still shown. `skip`: a step the run leaves out, with what its row says. False: one already runs. */
  start: (kind: 'all' | 'one', steps: ReadonlyArray<{ id: OrganizeActionId; name: string; skip?: string }>, request?: RequestCount) => boolean;
  stop: () => void;
  /** Go on after a stop or a failure, with the same run id. */
  resume: () => void;
  /** Read what is left for a step that gave no answer; nothing is run. */
  refresh: () => void;
  /** The request again for the agents it was not delivered to, under the same run id. */
  resend: () => void;
  /** Open the node's merges with no run. */
  review: () => void;
  /** Close the panel; the focus goes back to the key. */
  close: () => void;
  show: (what: 'changes' | 'closed' | 'merges', open: boolean) => void;
  undoCompact: (thread: string) => void;
  reopen: (thread: string) => void;
  undoAll: () => void;
}

/**
 * The handle of one draw, built at module level (hooks/useLeanCallback.ts says why): its calls keep
 * the node's id and the two refs, never the render that asked for them. `store`: the list as it is
 * at his press.
 */
function runHandle(node: string, run: OrganizeRun | null, threads: OrganizeRunHandle['threads'], keyRef: OrganizeRunHandle['keyRef'], store: RefObject<Store>): OrganizeRunHandle {
  return {
    run,
    busy: runBusy(run),
    threads,
    keyRef,
    start: (kind, steps, request) => {
      if (runBusy(runs.get(node) ?? null)) return false;
      dispatch(node, { type: 'start', run: newRunId(), kind, steps, ...(request ? { request } : {}) });
      forgetOrganizeUndone(node);
      void drive(node);
      return true;
    },
    stop: () => dispatch(node, { type: 'stop' }),
    resume: () => { dispatch(node, { type: 'continue' }); void drive(node); },
    refresh: () => void refresh(node),
    resend: () => { dispatch(node, { type: 'resend' }); void drive(node); },
    review: () => dispatch(node, { type: 'review' }),
    close: () => {
      const was = runs.get(node);
      dispatch(node, { type: 'close' });
      // The panel is gone and what he pressed with it: the keys go back to the key that opened it.
      if (was && !runs.has(node)) keyRef.current?.focus({ preventScroll: true });
    },
    show: (what, open) => dispatch(node, { type: 'show', what, open }),
    undoCompact: (thread) => void undoCompact(node, thread),
    reopen: (thread) => void reopen(node, thread, store.current),
    undoAll: () => void undoAll(node, store),
  };
}

/** The run of this node's Threads and its controls. `state`: the node's thread store, whose list a close is read against. */
export function useOrganizeRun(node: string, state: Store): OrganizeRunHandle {
  const run = useSyncExternalStore(subscribe, () => runs.get(node) ?? null);
  // The store as it is at his press: the list hands a new object on every draw.
  const store = useRef(state);
  store.current = state;
  const keyRef = useRef<HTMLButtonElement | null>(null);
  const threads = state.threads;
  // The closes of this run the list now shows as Organize's: one seen closed and open later was reopened.
  useEffect(() => {
    const s = runs.get(node);
    const seen = s ? newlySeen(s, threads) : null;
    if (seen) dispatch(node, { type: 'saw', closed: seen });
  }, [node, run, threads]);
  // The same identity rule as before: a new handle when the run, the node or the list changes (the refs never do).
  return useMemo(() => runHandle(node, run, threads, keyRef, store), [run, node, threads]);
}
