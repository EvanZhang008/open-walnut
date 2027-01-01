/**
 * The pure rules and the switch of the experiment `threads_pop_up` (thread-popup.ts reads the
 * view; threads-store.ts stamps the ask ids on every write). No store import here: the store
 * imports this.
 */
import crypto from 'node:crypto';
import { experimentalEnabled } from '../experimental.js';
import { plainLabels } from '../../lib/card-question.js';
import { switchesMoved } from '../switch-epoch.js';
import { isDecisionId, mintAskId, pointsElsewhere } from '../ask-decision.js';
import type { Decides } from './held-over.js';
import { threadAskText } from './thread-task-ask.js';
import { cardSays } from './thread-said.js';
import { sameQuestionText } from './thread-text-stands.js';
import type { OrgThread, ThreadsFile } from './threads-model.js';

let popUp = false;
/** The experiment as last read (user-status-sync.ts sets it on every config change). */
export function setThreadsPopUp(on: boolean): void { putPopUp(on); }
/** Every move of the switch moves the switch epoch (switch-epoch.ts). */
function putPopUp(on: boolean): void { if (on !== popUp) { popUp = on; switchesMoved(); } }
export function threadsPopUpNow(): boolean { return popUp; }

/** The experiment, read from the config now (a route right after Settings changed it agrees); the store's own checks read the value it leaves. */
export async function threadsPopUpOn(): Promise<boolean> {
  try {
    const { getConfig } = await import('../config-manager.js');
    putPopUp(experimentalEnabled((await getConfig({ view: true })).experimental, 'threads_pop_up'));
  } catch { /* the last value read stands */ }
  return popUp;
}

/**
 * A thread still in needs asks him another question now. The writer says so (`said`: thread_update's decision), unless the card
 * points at other links or item numbers now: what he approves is another thing then, "same" said or not. With no word, one whose
 * newer write names no `ask` is judged by its choices alone (a summary's first line is no stable question), and else it is the
 * same question only in the same words: buttons such as "Approve" and "Not now" fit any question, and his press under the old
 * one must never approve the new. In other words it is the same one only when the agent says so (`said`, or `one` below, from
 * undecided.ts oneWaiting or the id it names); likeness of words says nothing. Said to be new, it is another in the very same words
 * too (ask-id-words.ts, rule 1); the same write sent twice names the one it put before it comes here (threads-store.ts askedAgainAs).
 */
function asksAnother(prev: OrgThread, t: OrgThread, said?: 'same' | 'new'): boolean {
  const about = (x: OrgThread) => `${x.ask ?? ''}\n${cardSays(x)?.text ?? ''}`;
  if (t.ask?.trim() && pointsElsewhere(about(prev), about(t))) return true;
  if (said) return said === 'new';
  const labels = (x: OrgThread) => plainLabels((x.options ?? []).map((o) => o.label)).sort().join('\n');
  if ((!prev.ask?.trim() || !t.ask?.trim()) && prev.options?.length && t.options?.length && labels(prev) !== labels(t)) return true;
  if (!t.ask?.trim()) return false;
  return !sameQuestionText({ ask: threadAskText(prev) ?? undefined }, t);
}

/**
 * The thread is back where it was (a merge or a move taken back, a move away and home again): the same decision, by the id
 * his answer names. Only its holder changed: it enters needs on no new question.
 */
const cameBack = (prev: OrgThread | undefined): boolean => !!(prev?.mergedInto || prev?.movedTo);

/**
 * Each thread that entered needs gets a new decision id; one still in needs keeps its id while
 * its ask keeps its very words (one decision shows once), or where its writer names it (`decides`: decision="same"; `one`: the
 * card whose id this write gave already, threads-store.ts underItsId), never for words that are only alike; else another
 * question is asked and gets a new id: his press on the old one is never read as an answer to the new. Pure but for the random ids.
 */
export function stampAskIds(before: ThreadsFile, after: ThreadsFile, decides?: Decides, one?: string): ThreadsFile {
  const was = new Map(before.threads.map((t) => [t.id, t] as const));
  let changed = false;
  const threads = after.threads.map((t) => {
    if (t.closed || t.state !== 'needs') return t;
    const prev = was.get(t.id), named = t.id === one && !!t.askId;
    // The write gave it the id of a question that waits there (threads-store.ts underItsId): kept, but where its own goes on to
    // point at other links or items (asksAnother).
    if (named && (t.askId !== prev?.askId || !prev || !!prev.closed || prev.state !== 'needs')) return t;
    // The decision id of a report this write put on it (thread-report-ask.ts
    // markThreadDecision) is the decision it carries: kept.
    if (isDecisionId(t.askId) && t.askId !== prev?.askId) return t;
    if (t.askId && cameBack(prev)) return t;
    // A thread that came in with its record (a move) keeps the id it carries.
    const entered = prev ? !!prev.closed || prev.state !== 'needs' || (t.askId === prev.askId && !isDecisionId(t.askId) && asksAnother(prev, t, named ? 'same' : decides?.get(t.id))) : !t.askId;
    const id = (entered ? undefined : prev?.askId ?? t.askId) ?? `ak-${crypto.randomBytes(5).toString('hex')}`;
    if (id === t.askId) return t;
    changed = true;
    return { ...t, askId: id };
  });
  return changed ? { ...after, threads } : after;
}

/**
 * A report's decision id on a thread (OrgThread.askId, thread-report-ask.ts
 * markThreadDecision) names the decision it carries only while the thread asks that decision. Run
 * on every write of a threads file (threads-store.ts mutateThreads, the one place one is written),
 * so every writer is held to it: a thread_update, a card line, a status line, a merge, Walnut's own
 * writes.
 *  - A thread that enters needs again leaves the old id behind; the write that puts a decision up
 *    names its id again.
 *  - A thread that stays in needs and now asks another question (asksAnother)
 *    gets a new id: a teammate folded under the first decision is shown it
 *    again, and his answer to the second is never read as an answer to the first (review
 *    2026-11-25, N1: the fence height kept its id after the thread asked the gate colour).
 * Pure but for the new id.
 */
export function keepThreadDecisions(before: ThreadsFile, after: ThreadsFile, mint: () => string = mintAskId, decides?: Decides): ThreadsFile {
  const was = new Map(before.threads.map((t) => [t.id, t] as const));
  let changed = false;
  const threads = after.threads.map((t) => {
    const prev = was.get(t.id);
    if (!prev || t.closed || t.state !== 'needs' || !isDecisionId(t.askId) || t.askId !== prev.askId || cameBack(prev)) return t;
    const stayed = !prev.closed && prev.state === 'needs';
    if (stayed) {
      if (!asksAnother(prev, t, decides?.get(t.id))) return t;
      changed = true;
      return { ...t, askId: mint() };
    }
    changed = true;
    const { askId: _carried, ...rest } = t;
    return rest as OrgThread;
  });
  return changed ? { ...after, threads } : after;
}
