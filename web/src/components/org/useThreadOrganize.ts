/**
 * Organize on one node's Threads (experiment threads_organize): the hooks around the pure reducer
 * (thread-organize-run.ts) and the one call a press makes (api/org-organize.ts runOrganize).
 *
 * A press is kept per node OUTSIDE the components, so what it did stays when the menu closes or the
 * list is drawn again; it ends only when he closes its panel. The server keeps the press's id on its
 * disk before the first request leaves, so a Retry after no answer sends nothing twice.
 */
import { useMemo, useRef, useSyncExternalStore, type RefObject } from 'react';
import { organizeServerWords, organizeUnreached, runOrganize, type OrganizeAsk } from '@/api/org-organize';
import { log } from '@/utils/log';
import { randomId } from '@/utils/random-id';
import { canRetry, reduceRun, runBusy, type OrganizeRun, type RunEvent } from './thread-organize-run';

const runs = new Map<string, OrganizeRun>();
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

/** Tests: forget every press. */
export function resetOrganizeRunsForTests(): void {
  runs.clear();
  tell();
}

/** No answer came: the requests may have gone. The press's id is on the server's disk before the first of them leaves, for an hour. */
export const NO_ANSWER_WORDS = 'No answer from the server, so Walnut cannot say whether the message went. Retry is safe within the hour: what was sent is not sent again.';
export const NOT_SENT_WORDS = 'Nobody was asked. Try again.';

/** What a failed press says: the server's own sentence when it gave one. Pure. */
export function askFailureWords(err: unknown): string {
  return organizeUnreached(err) ? NO_ANSWER_WORDS : organizeServerWords(err) ?? NOT_SENT_WORDS;
}

/** The press that is on its way, sent; again by a Retry, under the same id. */
async function send(node: string): Promise<void> {
  const s = runs.get(node);
  if (!s?.ask || !runBusy(s)) return;
  const { run, ask } = s;
  try {
    dispatch(node, { type: 'done', run, result: await runOrganize(node, ask, run) });
  } catch (err) {
    log.warn('org-threads', 'organize: the agents were not asked', { taskId: node, action: ask, run, error: err instanceof Error ? err.message : String(err) });
    dispatch(node, { type: 'failed', run, why: askFailureWords(err) });
  }
}

/** A new id for one press: the server sends the requests of one id once. */
export function newRunId(): string {
  return `organize-${randomId().replace(/[^A-Za-z0-9]/g, '').slice(0, 32)}`;
}

export interface OrganizeRunHandle {
  run: OrganizeRun | null;
  /** A press is on its way: nothing else starts. */
  busy: boolean;
  /** The Organize key, which takes the focus back when the panel closes. */
  keyRef: RefObject<HTMLButtonElement | null>;
  /** Ask the agents for one action, or for all, in the place of a result still shown. */
  start: (ask: OrganizeAsk, name: string) => void;
  /** The same press again, under its id: what did not go. */
  retry: () => void;
  /** Open the node's merges. */
  review: () => void;
  /** Close the panel; the focus goes back to the key. */
  close: () => void;
}

/** The handle of one draw, built at module level (hooks/useLeanCallback.ts says why): its calls keep the node's id and the key's ref, never the render that asked for them. */
function runHandle(node: string, run: OrganizeRun | null, keyRef: OrganizeRunHandle['keyRef']): OrganizeRunHandle {
  return {
    run,
    busy: runBusy(run),
    keyRef,
    start: (ask, name) => {
      if (runBusy(runs.get(node) ?? null)) return;
      dispatch(node, { type: 'start', run: newRunId(), ask, name });
      void send(node);
    },
    retry: () => {
      const s = runs.get(node);
      if (!s || runBusy(s) || !canRetry(s)) return;
      dispatch(node, { type: 'retry' });
      void send(node);
    },
    review: () => dispatch(node, { type: 'merges' }),
    close: () => {
      const was = runs.get(node);
      dispatch(node, { type: 'close' });
      // The panel is gone and what he pressed with it: the keys go back to the key that opened it.
      if (was && !runs.has(node)) keyRef.current?.focus({ preventScroll: true });
    },
  };
}

/** The press of this node's Threads and its controls. */
export function useOrganizeRun(node: string): OrganizeRunHandle {
  const run = useSyncExternalStore(subscribe, () => runs.get(node) ?? null);
  const keyRef = useRef<HTMLButtonElement | null>(null);
  return useMemo(() => runHandle(node, run, keyRef), [run, node]);
}
