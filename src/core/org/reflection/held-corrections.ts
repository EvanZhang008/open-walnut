/**
 * Corrections held for a later send (2026-11-24 audit: 33 of 90 real corrections a day were held,
 * one a pass per task or past a lead chat's two a day, and never reached anyone). A correction that
 * waits is kept on the node's state; at the end of each pass every task with some gets them in ONE
 * message, when the task may get one (not already sent one this pass; a Main or lead chat at most
 * one an hour, state.ts takeChatSend). One kept longer than HELD_MAX_AGE_MS, or past
 * HELD_PER_TASK_MAX for its task, is dropped; the day's record says which went and which were dropped.
 *
 * At most once: a task's held ones are taken out of the state before their send and put back only
 * when the send fails, so a restart between the send and the write never sends them twice. A restart
 * between taking them out and the send loses them, unmarked in the record: one correction too few
 * is the lesser harm than the same one twice in a lead's chat.
 */
import { leftOutLine, withoutHeldStep } from './step-left-out.js';
import type { Task } from '../../types.js';
import { log } from '../../../logging/index.js';
import type { CallModel, Finding } from './judge.js';
import { turnsSince, type ReadTranscript } from './context.js';
import { datedQuoteLine, takenUp } from './moment-age.js';
import { checkCached, checkStepOf, INVOLVE_OTHERS_NOTE, stepWords, verdictOf, type GatedStep, type StepCheck } from './step-gate.js';
import { appendDayNote, markHeld, nearlySame } from './records.js';
import { sessionNowOf } from './candidates.js';
import { giveBackChatSend, localDate, noteSent, readReflectionState, takeChatSend, updateReflectionState, type HeldCorrection } from './state.js';

export const HELD_MAX_AGE_MS = 24 * 3600_000;
/** Held per task: past it the oldest go (said in the day's record). */
export const HELD_PER_TASK_MAX = 6;

export interface HeldDeps {
  send: (task: Task, text: string, title: string) => Promise<boolean>;
  confirmSend: (node: Task, task: Task, sessionId: string) => Promise<boolean | string>;
  currentSession?: (task: Task) => Promise<string>;
  /** The step check (step-gate.ts): a held text kept before the check existed passes it at its send. */
  checkStep?: StepCheck;
  /** For the check that the session has not taken them up since (stillNeeded). */
  readTranscript?: ReadTranscript;
  callModel?: CallModel;
}

/** A held correction the step check held back: only that a step is not to be taken on its word. Pure. */
export function gatedPoint(steps: readonly GatedStep[]): string {
  const head = `A fix that would have you ${stepWords(steps)}.`;
  // Bringing in others is never asked about either (2026-12-21): its own line, never "ask the person your rules name".
  const ask = steps.some((st) => st !== 'involve_others') ? ` The reflection never tells a session to take such a step${steps.includes('involve_others') ? ' (the other steps here)' : ''}: if the work does not need it, leave it out and ask no one; if it does, ask the person your rules name for it, and take it only on their word.` : '';
  return `${head}${ask}${steps.includes('involve_others') ? ` ${INVOLVE_OTHERS_NOTE}` : ''}`;
}

/**
 * The held items the session has not taken up since they were judged (2026-11-25 audit: one sent an
 * hour later was out of date; the session had answered within minutes). One call; when it cannot be
 * read, all of them go (each says one already taken up needs nothing more).
 */
export async function stillNeeded(items: readonly HeldCorrection[], sessionId: string, deps: Pick<HeldDeps, 'readTranscript' | 'callModel'>, nodeId: string): Promise<{ keep: HeldCorrection[]; done: HeldCorrection[] }> {
  if (!items.length || !sessionId || !deps.readTranscript || !deps.callModel) return { keep: [...items], done: [] };
  // From the judgment on: the turns before it were judged not to take it up (saidAt is shown, never read from).
  const oldest = items.map((h) => h.entryAt).sort()[0];
  const later = await turnsSince(sessionId, oldest, deps.readTranscript, 4).catch(() => []);
  const done = await takenUp(items.map((h) => `[judged ${h.entryAt}] ${h.text}`), later, deps.callModel, nodeId);
  if (!done) return { keep: [...items], done: [] };
  const gone = new Set(done.map((n) => n - 1));
  return { keep: items.filter((_, i) => !gone.has(i)), done: items.filter((_, i) => gone.has(i)) };
}

/** The point a held correction makes, whole: the correction, the right way, his words with when he wrote them. Pure. */
export function heldPoint(f: Pick<Finding, 'correction' | 'correct_action' | 'user_quote'>, saidAt: string): string {
  // The time alone: it is sent later, when an age said now would be wrong.
  const said = f.user_quote ? datedQuoteLine(f.user_quote.trim(), saidAt) : '';
  // Never cut: a limit at its end would be lost (12-23 audit).
  return [f.correction.trim(), f.correct_action ? `The right way: ${f.correct_action.trim()}` : '', said].filter(Boolean).join(' ');
}

/** Every day entry one held item stands for: its own and the same points held again. */
const entriesOf = (h: HeldCorrection) => [{ date: h.date, entryAt: h.entryAt }, ...(h.merged ?? [])];

/** Mark the entries of these items in their days' JSON and say it in each day's Markdown. */
async function settle(node: Task, nodeName: string, taskId: string, items: readonly HeldCorrection[], how: 'sentLater' | 'heldDropped', line: (n: number) => string, nowMs: number): Promise<void> {
  const all = items.flatMap(entriesOf);
  for (const date of new Set(all.map((e) => e.date))) {
    const ats = all.filter((e) => e.date === date).map((e) => e.entryAt);
    await markHeld(node.id, nodeName, date, taskId, ats, how, nowMs).catch(() => {});
    await appendDayNote(node.id, nodeName, date, line(ats.length), nowMs).catch(() => {});
  }
}

/** Keep one correction for a later send. The same point held again for the task rides the one already held. */
export async function holdCorrection(node: Task, nodeName: string, taskTitle: string, h: HeldCorrection, nowMs: number): Promise<void> {
  const dropped = await updateReflectionState(node.id, (s) => {
    const all = s.held ?? [];
    // Two that name different corrections of the node's tasks are two, however alike they read.
    const twin = all.find((x) => x.taskId === h.taskId && (x.followUp || h.followUp ? x.followUp === h.followUp : nearlySame(x.text, h.text)));
    if (twin) { twin.merged = [...(twin.merged ?? []), { date: h.date, entryAt: h.entryAt }]; return []; }
    const mine = all.filter((x) => x.taskId === h.taskId);
    const over = mine.length + 1 - HELD_PER_TASK_MAX;
    const drop = over > 0 ? mine.slice(0, over) : [];
    s.held = [...all.filter((x) => !drop.includes(x)), h];
    return drop;
  }, nowMs);
  if (dropped.length) {
    await settle(node, nodeName, h.taskId, dropped, 'heldDropped', (n) => `Held corrections dropped: ${n} for ${taskTitle} (${h.taskId}), past the ${HELD_PER_TASK_MAX} a task may wait with (the oldest go).`, nowMs);
  }
}

/** The one message that carries a task's held corrections. Pure. */
export function heldText(nodeId: string, nodeName: string, items: readonly HeldCorrection[]): string {
  return [
    `${nodeName}'s reflection held ${items.length} correction${items.length === 1 ? '' : 's'} for this task (one message a pass, a lead's chat at most one an hour). Each is from a turn judged at the time it names and says when the user wrote the words it quotes: none is a new ask, and one done or answered since needs nothing more.`,
    '',
    ...items.map((h, i) => `${i + 1}. [${h.entryAt.slice(0, 16).replace('T', ' ')} UTC] ${h.text}`),
    '',
    `Act on them in this task. No reply to ${nodeName} is needed (task ${nodeId}).`,
  ].join('\n');
}

const isChat = (t: Task) => t.org_role === 'main' || t.org_role === 'lead';

/** Take a task's held items out of the state (all of them, or those too old). */
async function takeOut(nodeId: string, pick: (h: HeldCorrection) => boolean, nowMs: number): Promise<HeldCorrection[]> {
  return updateReflectionState(nodeId, (s) => {
    const out = (s.held ?? []).filter(pick);
    s.held = (s.held ?? []).filter((h) => !out.includes(h));
    return out;
  }, nowMs);
}

/** Put items back after a send that did not go, ahead of any held since. */
async function putBack(nodeId: string, items: readonly HeldCorrection[], nowMs: number): Promise<void> {
  await updateReflectionState(nodeId, (s) => { s.held = [...items, ...(s.held ?? [])]; }, nowMs);
}

/**
 * Send what this node holds, one message per task that may get one now. `sentThisPass` holds the
 * tasks that already got a correction this pass (they wait for the next). Answers how many went.
 */
export async function sendHeld(
  node: Task, nodeName: string, tasks: readonly Task[], sentThisPass: Set<string>, deps: HeldDeps, nowMs: number,
): Promise<number> {
  const titleOf = (id: string) => (id === node.id ? node : tasks.find((t) => t.id === id))?.title ?? id;
  const old = await takeOut(node.id, (h) => nowMs - Date.parse(h.at) > HELD_MAX_AGE_MS, nowMs);
  for (const id of new Set(old.map((h) => h.taskId))) {
    await settle(node, nodeName, id, old.filter((h) => h.taskId === id), 'heldDropped', (n) => `Held corrections dropped: ${n} for ${titleOf(id)} (${id}) waited over ${HELD_MAX_AGE_MS / 3600_000} hours for a send and were not sent (the session has moved on).`, nowMs);
  }
  const waiting = ((await readReflectionState(node.id, nowMs)).held ?? []).map((h) => h.taskId);
  let sent = 0;
  for (const taskId of new Set(waiting)) {
    if (sentThisPass.has(taskId)) continue;
    const task = taskId === node.id ? node : tasks.find((t) => t.id === taskId);
    const check = task ? await deps.confirmSend(node, task, await sessionNowOf(task, deps).catch(() => '')).catch(() => false) : 'gone';
    const ok = check === true || check === 'ok' || check === 'session_changed';
    // No session now, or a check that could not tell: kept for a later pass. Done, gone or no longer the node's: dropped.
    if (!ok) {
      if (check === 'no_session' || check === false) continue;
      const gone = await takeOut(node.id, (h) => h.taskId === taskId, nowMs);
      await settle(node, nodeName, taskId, gone, 'heldDropped', (n) => `Held corrections dropped: ${n} for ${titleOf(taskId)} (${taskId}), not sent (${String(check)}).`, nowMs);
      continue;
    }
    // Checked on a snapshot before any is taken out (a restart while the checks run loses nothing):
    // each text passes the step check (one kept before it existed included); one the check cannot
    // judge now waits; the ones the session took up since are settled, not sent.
    const snapshot = ((await readReflectionState(node.id, nowMs)).held ?? []).filter((h) => h.taskId === taskId);
    const checked: HeldCorrection[] = [];
    for (const h of snapshot) {
      if (h.checked) { checked.push(h); continue; }
      // With his messages it was held with: a step he asked for is his yes at the send too (review of 1fbbf25668).
      const asked = Array.isArray(h.asked) ? h.asked.filter((m): m is string => typeof m === 'string') : [];
      const g = await checkCached(node.id, h.text, checkStepOf(deps), nowMs, asked).catch(() => ({ steps: [], why: '', by: 'failed' as const }));
      // One the check cannot judge now stays held for a later pass; the others go.
      if (verdictOf(g) === 'failed') continue;
      // Held for one step of several: the rest goes, that step left out (step-left-out.ts). Else as the fixed note, with none of its words.
      const rest = g.steps.length && deps.callModel ? await withoutHeldStep(h.text, g.steps, deps.callModel, (t) => checkCached(node.id, t, checkStepOf(deps), nowMs, asked), node.id) : null;
      checked.push({ ...h, checked: true, ...(rest ? { text: `${rest} ${leftOutLine(g.steps)}` } : g.steps.length ? { text: gatedPoint(g.steps), gated: true as const } : {}) });
    }
    if (!checked.length) continue;
    // A chat's hourly send is taken before any model call: within the hour nothing is asked (given back when nothing goes).
    if (isChat(task!) && !(await takeChatSend(task!.id, nowMs))) continue;
    const { keep, done } = await stillNeeded(checked, await sessionNowOf(task!, deps).catch(() => ''), deps, node.id).catch(() => ({ keep: checked, done: [] as HeldCorrection[] }));
    const same = (a: HeldCorrection, b: HeldCorrection) => a.taskId === b.taskId && a.entryAt === b.entryAt && a.at === b.at && a.followUp === b.followUp;
    if (done.length) {
      const gone = await takeOut(node.id, (h) => done.some((d) => same(d, h)), nowMs);
      await settle(node, nodeName, taskId, gone, 'heldDropped', (n) => `Held corrections dropped: ${n} for ${task!.title} (${taskId}), the session took ${n === 1 ? 'it' : 'them'} up since.`, nowMs);
    }
    // Taken out only now, with the checked texts: only those snapshot items still held.
    const out = keep.length ? await takeOut(node.id, (h) => keep.some((k) => same(k, h)), nowMs) : [];
    const items = keep.filter((k) => out.some((h) => same(k, h)));
    if (!items.length) {
      if (isChat(task!)) await giveBackChatSend(task!.id, nowMs);
      continue;
    }
    const went = await deps.send(task!, heldText(node.id, nodeName, items), `${nodeName}'s reflection: ${items.length} held correction${items.length === 1 ? '' : 's'}`).catch(() => false);
    if (!went) {
      await putBack(node.id, items, nowMs);
      if (isChat(task!)) await giveBackChatSend(task!.id, nowMs);
      continue;
    }
    sent++;
    sentThisPass.add(taskId);
    // Looked at again later, as one sent at once is; what tells the node of one not carried out is not.
    await noteSent(node.id, items.filter((h) => !h.followUp && !h.gated).map((h) => ({ taskId, title: task!.title, at: new Date(nowMs).toISOString(), text: h.text, ...(h.card ? { card: h.card } : {}) })), nowMs)
      .catch((err) => log.task.warn('reflection: a sent correction is not kept to look at again', { nodeId: node.id, taskId, error: err instanceof Error ? err.message : String(err) }));
    await settle(node, nodeName, taskId, items, 'sentLater', (n) => `Sent later: ${n} held correction${n === 1 ? '' : 's'} to ${task!.title} (${taskId}) at ${new Date(nowMs).toISOString().slice(11, 16)} UTC, in one message.`, nowMs);
    log.task.info('reflection: held corrections sent', { nodeId: node.id, taskId, count: items.length, day: localDate(nowMs) });
  }
  return sent;
}
