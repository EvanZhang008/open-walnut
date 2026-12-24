/**
 * A task that pointed its decision at a card (org/card-pointer.ts) is told what he wrote there:
 * his words reach only the card's own task (thread-reply.ts), and the pointing task has no clock of
 * its own. The first note is the pointer's, marked told on its report. From then on the task follows
 * the card (task.card_follows) and gets one note for his later words there, whatever the card's state
 * and whether or not it still holds the pointer, until the card asks a new decision, is closed, moves
 * or is merged, or the task completes: none of those ends is told. Each mark is written before its
 * send and taken back when the send fails, and both notes go to the task's session stopped or not.
 * Tried when the task's status changes (user-status-sync.ts, the first note) and on every pass of the
 * needs re-check clock (runCardAnswers). A fold made by words alone is not this (ask-answer.ts
 * tellFoldAnswered).
 */
import { log } from '../../logging/index.js';
import { withoutCredentials } from '../credential-text.js';
import { asksHim } from '../org/ask-alike.js';
import { goneOn, hisRepliesSince, type DecisionPointer } from '../org/card-pointer.js';
import type { OrgThread, ThreadMessage } from '../org/threads-model.js';
import type { Task } from '../types.js';
import { followedPlace } from './standing-follow.js';
import type { CardFollow } from './task-record-types.js';

/** His words on the card, at most this many characters. */
const WORDS_MAX = 400;
/** How many cards a task follows: the newest told. */
const KEPT_MAX = 10;
const q = (s: string, max: number) => {
  const chars = Array.from(s.replace(/\s+/g, ' ').trim());
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}\u2026` : chars.join('');
};

const isOn = (f: CardFollow, node: string, threadId: string): boolean => f.node === node && f.threadId === threadId;
const newestAt = (replies: readonly ThreadMessage[]): string => replies.reduce((at, m) => (m.at > at ? m.at : at), '');
/** The pointer a follow reads its card by: the decision it was told of, from the newest word it was told. */
const pointerOf = (f: CardFollow): DecisionPointer => ({
  taskId: f.node, thread: f.threadId, ...(f.decision ? { decisionId: f.decision } : {}), askKey: f.key, at: f.at,
});

/** The card was put before him again since the task was last told, or asks him another question now. */
const asksAnew = (card: OrgThread, f: CardFollow): boolean =>
  (card.needsAt ?? '') > f.at || (asksHim(card) && goneOn(card, pointerOf(f)));

/** His words on a followed card the task was not told: to that decision, none after a new ask there. */
function untold(card: OrgThread, f: CardFollow): ThreadMessage[] {
  const before = card.needsAt && card.needsAt > f.at ? card.needsAt : undefined;
  return hisRepliesSince(card, pointerOf(f)).filter((m) => m.at > f.at && (!before || m.at < before));
}

/** The session a note to `task` goes into, or null: none yet, a team he stopped (team_stop), an Org node while the org is off. */
async function sessionToTell(task: Task, all: readonly Task[]): Promise<string | null> {
  if (all.some((t) => t.team_stop?.members?.some((m) => m.id === task.id))) return null;
  const { isOrgEnabled, isOrgNode } = await import('../org/org-enabled.js');
  if (isOrgNode(task) && !(await isOrgEnabled())) return null;
  const { getSessionsForTask } = await import('../session-tracker.js');
  const { pickDeliverySession } = await import('../routines/session-target.js');
  return pickDeliverySession(await getSessionsForTask(task.id).catch(() => []))?.claudeSessionId ?? null;
}

/** The one send of his words on a card into the session of a task that pointed at it. False: not delivered. */
async function sendWords(
  task: Task, sid: string, card: OrgThread, node: string, all: readonly Task[], replies: readonly ThreadMessage[], again: boolean,
): Promise<boolean> {
  const holder = all.find((t) => t.id === node);
  // Masked before the cut, so no part of a value survives it.
  const words = q(withoutCredentials(replies.map((m) => m.text.replace(/\s+/g, ' ').trim()).join(' / ')), WORDS_MAX);
  const body = [
    `He ${again ? 'wrote again' : 'replied'} on card ${card.id} "${q(card.title, 80)}" of "${q(holder?.title ?? node, 80)}" (${node}), which you said asks your decision.`,
    `${again ? 'Only his new words' : 'He wrote there'}: "${words}"`,
    // Why a new ask: any reply of his ends the decision a card asked (his words, 2026-12-23).
    again
      ? 'If they decide yours, act on them and do not ask him again.'
      : 'His reply ended that decision there. If it decides yours, act on it and do not ask him again; if you still need him after the card\'s task answered him, ask it as a new decision.',
  ].join('\n');
  const { buildWalnutMessage } = await import('../peers/walnut-message-tag.js');
  const { sendMessageToSession } = await import('../session-message-queue.js');
  const { WAIT_UNTIL_SEND_SOURCE } = await import('../task-wait-until.js');
  try {
    await sendMessageToSession(sid, buildWalnutMessage({
      kind: 'trigger',
      attrs: { from: 'Walnut: your decision was answered', note: `he ${again ? 'wrote again' : 'answered'} on the card you pointed at` },
      body,
    }), { source: WAIT_UNTIL_SEND_SOURCE, taskId: task.id });
  } catch (err) {
    log.task.warn('card answered: note not delivered', { taskId: task.id, threadId: card.id, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
  log.task.info('card answered: the task that pointed at it told', { taskId: task.id, holder: node, threadId: card.id, again });
  return true;
}

/**
 * Put `to` where the task's follow of that card was told up to `from` (undefined: it has none; `to`
 * undefined: it follows no more), under the task's lock. False when the follow moved meanwhile.
 */
async function swapFollow(taskId: string, node: string, threadId: string, from: string | undefined, to: CardFollow | undefined): Promise<boolean> {
  const { updateTaskRaw } = await import('../task-manager.js');
  const swapped = await updateTaskRaw(taskId, (cur) => {
    const kept = cur.card_follows ?? [];
    if (kept.find((f) => isOn(f, node, threadId))?.at !== from) return null;
    return { card_follows: [...kept.filter((f) => !isOn(f, node, threadId)), ...(to ? [to] : [])] };
  }, { push: false, source: 'card-answered' });
  return swapped.changed;
}

/**
 * The task follows the card from the words it was just told: its older follow of it ends, and so does
 * every open standing mark there (standing-asks.ts), whose end note would tell him the same words.
 */
async function follow(taskId: string, to: CardFollow): Promise<void> {
  const { updateTaskRaw } = await import('../task-manager.js');
  const ended = new Date().toISOString();
  await updateTaskRaw(taskId, (cur) => {
    const marks = cur.standing_asks ?? [];
    const there = (m: (typeof marks)[number]) => !m.ended && m.node === to.node && m.threadId === to.threadId;
    return {
      card_follows: [...(cur.card_follows ?? []).filter((f) => !isOn(f, to.node, to.threadId)), to].slice(-KEPT_MAX),
      ...(marks.some(there) ? { standing_asks: marks.map((m) => (there(m) ? { ...m, ended } : m)) } : {}),
    };
  }, { push: false, source: 'card-answered' });
}

export async function tellCardAnswered(taskId: string): Promise<boolean> {
  const { getTask, taskStoreSnapshot } = await import('../task-manager.js');
  const task = await getTask(taskId).catch(() => null);
  const ref = task?.status_report?.decision_owner;
  if (!task || !ref?.thread || ref.told_at || task.phase === 'COMPLETE' || task.status === 'done' || task.plugin_only) return false;
  const { readThreads } = await import('../org/threads-store.js');
  const card = (await readThreads(ref.taskId)).threads.find((t) => t.id === ref.thread);
  if (!card) return false;
  // It may follow this card from an earlier pointer: nothing told then is told again, and what is
  // still owed of that decision goes in this one note.
  const before = task.card_follows?.find((f) => isOn(f, ref.taskId, card.id));
  const answers = hisRepliesSince(card, ref).filter((m) => !before || m.at > before.at);
  if (!answers.length) return false;
  const owed = before ? untold(card, before).filter((m) => !answers.includes(m)) : [];
  const replies = [...owed, ...answers];
  const all = await taskStoreSnapshot();
  const sid = await sessionToTell(task, all);
  if (!sid) return false;
  // Marked first: two passes never send two notes.
  const { markCardAnswerTold } = await import('./report-set.js');
  const toldAt = new Date().toISOString();
  if (!(await markCardAnswerTold(taskId, ref.thread, toldAt))) return false;
  if (!(await sendWords(task, sid, card, ref.taskId, all, replies, false))) {
    await markCardAnswerTold(taskId, ref.thread, toldAt, true);
    return false;
  }
  await follow(taskId, {
    node: ref.taskId, threadId: card.id, at: newestAt(replies), ...(ref.decisionId ? { decision: ref.decisionId } : {}), key: ref.askKey,
  }).catch((err) => log.task.warn('card answered: the card is not followed', { taskId, threadId: card.id, error: err instanceof Error ? err.message : String(err) }));
  return true;
}

/** His new words on one card `task` follows, told once; an ended follow with none goes without a note. */
async function tellFollowed(
  task: Task, f: CardFollow, all: readonly Task[], threadsOf: (node: string) => Promise<readonly OrgThread[] | undefined>,
): Promise<boolean> {
  const drop = () => swapFollow(task.id, f.node, f.threadId, f.at, undefined);
  if (task.phase === 'COMPLETE' || task.status === 'done') { await drop(); return false; }
  if (task.plugin_only) return false;
  // A card moved or merged is read where it is now: what he wrote before that is still told.
  const { mark: there, threads } = await followedPlace({ ask: '', with: '', at: f.at, node: f.node, threadId: f.threadId }, threadsOf);
  if (!threads) return false;
  const card = threads.find((t) => t.id === there.threadId);
  // An empty list may be a failed read (utils/fs.ts): nothing is known of a card missing from it.
  if (!card) {
    if (threads.length || !all.some((t) => t.id === there.node)) await drop();
    return false;
  }
  const over = there.node !== f.node || there.threadId !== f.threadId || !!card.closed || asksAnew(card, f);
  const replies = untold(card, f);
  if (!replies.length) {
    if (over) await drop();
    return false;
  }
  // A pointer of it to this card whose own note is still to go carries these words.
  const held = task.status_report?.decision_owner;
  if (held?.thread === f.threadId && held.taskId === f.node && !held.told_at && hisRepliesSince(card, held).some((m) => m.at > f.at)) return false;
  const sid = await sessionToTell(task, all);
  if (!sid) return false;
  const next = over ? undefined : { ...f, at: newestAt(replies) };
  // Marked first: two passes never send two notes.
  if (!(await swapFollow(task.id, f.node, f.threadId, f.at, next))) return false;
  if (await sendWords(task, sid, card, there.node!, all, replies, true)) return true;
  await swapFollow(task.id, f.node, f.threadId, next?.at, f);
  return false;
}

/**
 * The clock's pass: every task whose pointer to a card reads answered and was not told (a send that
 * failed, a session that was not there, or a restart between the status and the mark), then his later
 * words on the cards tasks follow. The tasks told now. Exported for the clock and tests.
 */
export async function runCardAnswers(): Promise<string[]> {
  const { taskStoreSnapshot } = await import('../task-manager.js');
  const due = (await taskStoreSnapshot()).filter((t) => {
    const ref = t.status_report?.decision_owner;
    return !!ref?.thread && !ref.told_at && !!t.user_status?.sameAsk?.answered && t.user_status.sameAsk.id === ref.taskId;
  });
  const told: string[] = [];
  for (const task of due) if (await tellCardAnswered(task.id)) told.push(task.id);
  const all = await taskStoreSnapshot();
  const { readThreads } = await import('../org/threads-store.js');
  const read = new Map<string, Promise<readonly OrgThread[] | undefined>>();
  const threadsOf = (node: string) => read.get(node) ?? read.set(node, readThreads(node).then((file) => file.threads, () => undefined)).get(node)!;
  for (const task of all) {
    for (const f of task.card_follows ?? []) {
      try {
        if (await tellFollowed(task, f, all, threadsOf)) told.push(task.id);
      } catch (err) {
        log.task.warn('card answered: a followed card was not read', { taskId: task.id, threadId: f.threadId, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }
  return told;
}
