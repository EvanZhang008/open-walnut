/**
 * What a task handed to the node above it to put before the user: its recent requests (task_send
 * with a reply expected) to an Org node (Main, a VP, a lead) or to a task above it. 2026-12-01: a
 * task asked its VP to tell the user "lock the iPhone, tap approve once"; the VP told him in its
 * chat, a plain message no ask check reads, and the task's turn-end status then put the same ask on
 * his Needs you, so he was asked twice.
 *
 * Two brakes, each where the judgment can be made:
 * - The turn-end status question lists these requests; the session that wrote them knows what each
 *   asked, and names one in FOR_USER_ASK_SAME (`rq-…`) when its ask is that one. The server then
 *   stores a wait on that node in place of the Needs you (handedReport): the node has it before him.
 * - A deliberate ask (a status set with task_report_set, a decision letter, a card) whose words are
 *   nearly all in such a request's words is refused (refuseHandedAsk, 409 same_ask), with
 *   same_ask_reason for an ask the node said is the task's own to put (no words can tell that).
 */
import { tasksByIdOf } from './task-tree-index.js';
import type { Task } from './types.js';
import type { StatusReport } from './user-status.js';
import type { SessionRequest } from './session-requests.js';
import type { AskOutlet, TreeAsk } from './same-ask.js';
import { withoutCredentials } from './credential-text.js';

/** How far back a request counts: the node is still on it, or told him lately. */
export const HANDED_ASK_WINDOW_MS = 12 * 60 * 60 * 1000;
/** At most this many, newest first, in the status question. */
export const HANDED_ASKS_MAX = 5;
/** The share of the ask's content words that must be in the request's own words to be the same ask. */
export const HANDED_ASK_WORD_SHARE = 0.85;
/** An ask of fewer distinct content words is never matched by words: a few generic words are in any long request. */
export const HANDED_ASK_MIN_WORDS = 5;

export interface HandedAsk {
  id: string;
  toTaskId: string;
  toTitle: string;
  /** The node's place: an Org node, or a task above the asker. */
  toRole: 'org' | 'above';
  /** What it asked, as kept (askText, else the one-line preview). */
  text: string;
  at: string;
  status: SessionRequest['status'];
}

/** Whether `node` is above `task` (its parent chain). */
function isAbove(task: Task, node: string, byId: ReadonlyMap<string, Task>): boolean {
  let cur: Task | undefined = task;
  for (let hops = 0; cur?.parent_task_id && hops < 12; hops++) {
    if (cur.parent_task_id === node) return true;
    cur = byId.get(cur.parent_task_id);
  }
  return false;
}

/**
 * The task's handed asks among `rows`: from one of `sessionIds`, to an open Org node or a task above
 * it, within the window, never a task's start brief nor one taken back. Newest first. Pure.
 */
export function handedAsksFrom(
  rows: readonly SessionRequest[], sessionIds: ReadonlySet<string>, task: Task, byId: ReadonlyMap<string, Task>, nowMs = Date.now(),
): HandedAsk[] {
  const out: HandedAsk[] = [];
  for (const r of rows) {
    if (!sessionIds.has(r.fromSessionId) || !r.toTaskId || r.toTaskId === task.id || r.opensSession) continue;
    if (r.status === 'withdrawn') continue;
    const at = Date.parse(r.createdAt);
    if (!Number.isFinite(at) || nowMs - at > HANDED_ASK_WINDOW_MS || at > nowMs + 60_000) continue;
    const node = byId.get(r.toTaskId);
    if (!node || node.phase === 'COMPLETE' || node.status === 'done') continue;
    const toRole = node.org_role ? 'org' : isAbove(task, node.id, byId) ? 'above' : null;
    if (!toRole) continue;
    out.push({ id: r.id, toTaskId: node.id, toTitle: node.title, toRole, text: withoutCredentials(r.askText || r.preview), at: r.createdAt, status: r.status });
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

/** The task's handed asks now; [] when anything cannot be read. */
export async function handedAsksOf(taskId: string, everything?: readonly Task[], nowMs = Date.now()): Promise<HandedAsk[]> {
  try {
    const { listAllSessionRequests } = await import('./session-requests.js');
    const { getSessionsForTask } = await import('./session-tracker.js');
    // The store's own rows, read only: every turn end's status question copied the whole board here (2026-12-15).
    const tasks = everything ?? await (await import('./task-manager.js')).taskStoreSnapshot();
    const byId = tasksByIdOf(tasks);
    const task = byId.get(taskId);
    if (!task || task.org_role) return [];
    const sessionIds = new Set((await getSessionsForTask(taskId)).map((s) => s.claudeSessionId).filter(Boolean) as string[]);
    if (task.session_id) sessionIds.add(task.session_id);
    if (!sessionIds.size) return [];
    return handedAsksFrom(await listAllSessionRequests(), sessionIds, task, byId, nowMs);
  } catch {
    return [];
  }
}

/** The status question's part on them: '' when none. */
export function handedAskQuestion(handed: readonly HandedAsk[]): string {
  if (!handed.length) return '';
  const lines = handed.slice(0, HANDED_ASKS_MAX).map((h) => `- ${h.id}, to [${h.toTaskId}] ${h.toTitle.replace(/\s+/g, ' ').slice(0, 80)} (${h.toRole === 'org' ? 'an Org node' : 'above you'}), at ${h.at.slice(5, 16).replace('T', ' ')} UTC, ${h.status === 'pending' ? 'not answered yet' : 'answered'}: "${h.text.replace(/\s+/g, ' ').slice(0, 200)}"`);
  return '\n\nYou handed these to the nodes above you lately (your own requests):\n' + lines.join('\n') + '\n'
    + 'If your FOR_USER_ASK is a thing you asked one of them to put before the user, or it answered that it told him, he is already asked there: '
    + 'FOR_USER_ASK_SAME: that request\'s id (rq-...), and Walnut shows you waiting on that node, not on his Needs you. '
    + 'If it answered that the ask is yours to put to him, or yours is another decision, do not name it.';
}

/**
 * The report a turn-end needs answer that named a handed ask (FOR_USER_ASK_SAME: rq-…) is stored
 * as: a wait on that node, which has it before him. A name that is no handed ask of the task is
 * dropped, and the needs stays as it was.
 */
export function handedReport(report: StatusReport, handed: readonly HandedAsk[]): StatusReport {
  if (!report.same_as_request) return report;
  const { same_as_request: id, ...rest } = report;
  const h = report.state === 'needs' ? handed.find((x) => x.id === id) : undefined;
  if (!h) return rest;
  // Every field of an ask goes: the report is a wait now, owning no decision (ask*, same_as, the owner,
  // since stamps, the kind it gave).
  const kept = Object.fromEntries(Object.entries(rest).filter(([k]) => !ASK_FIELD.test(k))) as unknown as StatusReport;
  return {
    ...kept, state: 'waiting',
    // The request says which task has it: its lead or any other.
    waiting_kind: 'task',
    waiting_on: `${h.toTitle.replace(/\s+/g, ' ').slice(0, 80)} [${h.toTaskId}] has it (${h.id})`,
    handed_ask: { request: h.id, taskId: h.toTaskId, ...(report.ask ? { ask: report.ask } : {}) },
  };
}

/** The fields of a needs report that belong to its ask (handedReport drops them). */
const ASK_FIELD = /^(?:ask|same_as|decision_owner|needs_since|kindless_ask|user_kind)/;

/** Whether nearly every content word of `ask` is in `text` (both by askWords). */
export function handedWordsCover(ask: string, text: string, words: (s: string) => string[]): boolean {
  const mine = [...new Set(words(ask))];
  if (mine.length < HANDED_ASK_MIN_WORDS) return false;
  const theirs = new Set(words(text));
  return mine.filter((w) => theirs.has(w)).length / mine.length >= HANDED_ASK_WORD_SHARE;
}

/** The refusal's words. `apart`: the task that handed it, when the reader is another one that may not be told its words: ids and the call that reads them. */
export function handedAskMessage(h: HandedAsk, verb: string, apart?: string): string {
  if (apart) {
    return `${verb}: the task ${apart} already handed this to the task ${h.toTaskId} to put before the user (request_get {"id":"${h.id}"} reads it). `
      + 'Each thing is asked of him once: leave it to that node. If yours is another ask, say so in same_ask_reason.';
  }
  return `${verb}: you already handed this to [${h.toTaskId}] ${h.toTitle.replace(/\s+/g, ' ').slice(0, 80)} to put before the user (${h.id}, at ${h.at.slice(5, 16).replace('T', ' ')} UTC): "${h.text.replace(/\s+/g, ' ').slice(0, 200)}". `
    + 'Each thing is asked of him once: wait on that node (report waiting on it) and ask it what came of it (task_send). '
    + 'If it answered that this is yours to put to him, or yours is another ask, say so in same_ask_reason.';
}

/**
 * Refuses a deliberate ask (a status, a letter, a card) the writer handed to a node above it, by its
 * words (HANDED_ASK_WORD_SHARE of them in the request's words). Never throws anything but the refusal.
 * `told`: whether the reader may be told a place's words (same-ask-tree.ts toldTo): it can be another task than the writer.
 */
export async function refuseHandedAsk(taskId: string, text: string, what: AskOutlet, everything: readonly Task[], verb: string, told: (a: Pick<TreeAsk, 'taskId' | 'lists'>) => Promise<boolean>): Promise<void> {
  if (what === 'choice') return;
  const handed = await handedAsksOf(taskId, everything);
  if (!handed.length) return;
  const { askByIds, askWords, SameAskError } = await import('./same-ask.js');
  const h = handed.find((x) => handedWordsCover(text, x.text, askWords));
  if (!h) return;
  const { log } = await import('../logging/index.js');
  log.task.info('same-ask: refused, handed to a node above', { taskId, what, request: h.id, toTaskId: h.toTaskId });
  const may = await told({ taskId, lists: [h.toTaskId] }), named: TreeAsk = { taskId: h.toTaskId, title: h.toTitle, ask: h.text, where: 'status', relation: 'ancestor' };
  throw new SameAskError(handedAskMessage(h, verb, may ? undefined : taskId), may ? named : askByIds(named));
}
