/**
 * One press of Organize on a node's Threads (experiment threads_organize), as a pure reducer: one call
 * to the server, which asks the agents that keep the cards (useThreadOrganize.ts drives it).
 *
 *   start    a press of a row or of Run all. Ignored while one is on its way. It carries the id of that
 *            press (`run`), which every try of it sends again, so nobody is asked twice;
 *   done     whom the server asked (`result`). A new press takes its place;
 *   failed   the call did not go, or got no answer: said with a Retry, which is safe (the same id);
 *   retry    the same press again: after a failure, or for the agents it was not delivered to;
 *   merges   the node's merges opened under it, or alone with no press (the menu's "Merges" row).
 */
import type { OrganizeAsk, OrganizeResult } from '@/api/org-organize';
import { askSaid, notDeliveredWords, type AskSaid } from './thread-organize-model';

export interface OrganizeRun {
  /** The id of the press: '' when the panel holds the merges alone. */
  run: string;
  ask?: OrganizeAsk;
  /** What was pressed, by its row's name. */
  name: string;
  phase: 'running' | 'failed' | 'done';
  /** What the server answered; kept while a Retry for the agents it failed for is out. */
  result?: OrganizeResult;
  /** What went wrong (failed). */
  why?: string;
  /** The merges are open. */
  merges: boolean;
}

export type RunEvent =
  | { type: 'start'; run: string; ask: OrganizeAsk; name: string }
  | { type: 'done'; run: string; result: OrganizeResult }
  | { type: 'failed'; run: string; why: string }
  | { type: 'retry' }
  | { type: 'merges' }
  | { type: 'close' };

/** A press is on its way: no second one starts and the panel cannot be closed. Pure. */
export function runBusy(s: OrganizeRun | null): boolean {
  return s?.phase === 'running';
}

/** The run after one event. Returns the same object when the event changes nothing. Pure. */
export function reduceRun(s: OrganizeRun | null, e: RunEvent): OrganizeRun | null {
  switch (e.type) {
    case 'start':
      return runBusy(s) ? s : { run: e.run, ask: e.ask, name: e.name, phase: 'running', merges: false };
    case 'merges':
      if (s) return s.merges ? s : { ...s, merges: true };
      return { run: '', name: 'Merges', phase: 'done', merges: true };
    case 'done':
      return s?.run === e.run && runBusy(s) ? { ...s, phase: 'done', result: e.result, why: undefined } : s;
    case 'failed':
      return s?.run === e.run && runBusy(s) ? { ...s, phase: 'failed', why: e.why } : s;
    case 'retry':
      return s && !runBusy(s) && canRetry(s) ? { ...s, phase: 'running', why: undefined } : s;
    case 'close':
      return runBusy(s) ? s : null;
  }
}

/** Something of this press did not go: it failed, or some agents did not get it. Pure. */
export function canRetry(s: OrganizeRun): boolean {
  return s.phase === 'failed' || (s.phase === 'done' && !!notDeliveredWords(s.result));
}

/** The panel's head and the lines under it. `whole`: it ended with nothing left for him to see to (a check mark). Pure. */
export function runSaid(s: OrganizeRun): AskSaid & { note: string; whole?: true } {
  if (!s.ask) return { words: s.name, note: '', details: [] };
  if (s.phase === 'running') return { words: 'Asking the agents', note: s.name, details: [] };
  if (s.phase === 'failed') return { words: 'The message did not go', note: s.name, details: [] };
  const said = s.result ? askSaid(s.result) : { words: '', details: [] };
  const r = s.result;
  const whole = !!r && !('off' in r) && r.sent.length > 0 && !r.failed.length && !r.unsure?.length;
  return { ...said, note: s.name, ...(whole ? { whole: true as const } : {}) };
}
