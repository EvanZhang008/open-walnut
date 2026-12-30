/**
 * A refused close makes the user no Needs you out of its task's own note lines
 * (docs/reference/user-status.md, "Only his own kinds").
 * 2026-12-18: a peer's close of a task was held because its note still had a "[TODO] You:" line done a
 * month before; the hold (owed-to-user.ts) put it on his Needs you, and a second close wrote it again.
 * No agent said the line is his, and a note line can be long done.
 *
 * With an open lead above the task, such a hold (`owed.fromNote`) answers its closer as a lead's does: Partial, the phase kept, never his
 * Needs you. What keeps the 2026-11-02 protection (a real "You: resubmit the form" line is never read as
 * done) is here, enforced by the server: only a task that stands above it, or the person, settles it, and
 * the first lead above it with a live session is told once, so a real line reaches someone who decides
 * whether to put it before him through a door that names its kind (org/user-kind.ts).
 */
import { log } from '../../logging/index.js';
import type { Task } from '../types.js';
import type { TaskOwed } from '../peers/structured-reply.js';
import { isLiveSessionStatus } from '../routines/session-target.js';

/** Every item is an open Progress line of the note that names him, or an item of such a hold again. */
export function noteLinesOnly(items: ReadonlyArray<{ source: string }>, held: TaskOwed | undefined): boolean {
  return items.length > 0 && items.every((i) => i.source === 'progress' || (i.source === 'held' && held?.fromNote === true));
}

/**
 * Whether `callerTaskId` may settle the task's open note-lines hold: a task standing above it (the rule
 * answers_ask and a lead's close use, ask-answer.ts standsAbove). Its own session and a peer may not:
 * they misread a line as done, and only the lead decides that it is (2026-12-18 review).
 */
export async function maySettleNoteHold(task: Task, callerTaskId: string): Promise<boolean> {
  if (callerTaskId === task.id) return false;
  const { listTasks } = await import('../task-manager.js');
  const { standsAbove } = await import('./ask-answer.js');
  const all = await listTasks();
  const caller = all.find((t) => t.id === callerTaskId);
  return !!caller && standsAbove(caller, task, all);
}

/** The lead a note-lines hold is told to, by name, for a refusal that says who settles it: one maySettleNoteHold lets through, never a follower it then refuses. */
export async function noteHoldLead(task: Task): Promise<Task | undefined> {
  const { listTasks } = await import('../task-manager.js');
  const { followContext, statusFollowersOf } = await import('./status-push.js');
  const { standsAbove } = await import('./ask-answer.js');
  const all = await listTasks();
  const { byId, vpOf, main } = await followContext(all);
  return statusFollowersOf(task, byId, vpOf, main).find((t) => t.phase !== 'COMPLETE' && t.org_role !== 'main' && standsAbove(t, task, all));
}

/** Tasks whose lead is being told now, and the close that came meanwhile: its lines are looked at after. */
const telling = new Map<string, (() => Promise<string | null>) | undefined>();

/**
 * Tell the first open lead above the task with a live session (never the closer, never Main) that a close
 * of it is held by note lines naming the user. It is woken once for the same lines: who was told, which
 * lines and in which session stands on the hold itself (TaskOwed.lead_told), so neither another close nor
 * a restart of Walnut wakes it again. A line that is new wakes it with that line alone, and a lead whose
 * session is gone has not read them. A stopped lead is never woken for it: the next one up is tried;
 * nobody live is logged, and the task still reads Partial on the Board and Brief.
 */
export async function tellLeadOfNoteHold(task: Task, items: readonly string[], closerTaskId: string): Promise<string | null> {
  const tell = () => tellOnce(task, items, closerTaskId);
  if (telling.has(task.id)) {
    telling.set(task.id, tell);
    return null;
  }
  telling.set(task.id, undefined);
  try {
    let told = await tell();
    for (let next = telling.get(task.id); next; next = telling.get(task.id)) {
      telling.set(task.id, undefined);
      told = await next() ?? told;
    }
    return told;
  } catch (err) {
    log.task.warn('note-lines hold: telling its lead failed', { taskId: task.id, error: err instanceof Error ? err.message : String(err) });
    return null;
  } finally {
    telling.delete(task.id);
  }
}

async function tellOnce(task: Task, items: readonly string[], closerTaskId: string): Promise<string | null> {
  const { getTask, listTasks, updateTaskRaw } = await import('../task-manager.js');
  const { openOwed } = await import('../peers/structured-reply.js');
  const hold = openOwed((await getTask(task.id)).result_report);
  if (!hold?.fromNote) return null;
  const { followContext, statusFollowersOf } = await import('./status-push.js');
  const { noteToLiveSession, standsAbove } = await import('./ask-answer.js');
  const { getSessionsForTask } = await import('../session-tracker.js');
  const { mayShareTaskContext } = await import('../router/context-sharing.js');
  const all = await listTasks();
  const { byId, vpOf, main } = await followContext(all);
  for (const lead of statusFollowersOf(task, byId, vpOf, main)) {
    if (lead.id === closerTaskId || lead.phase === 'COMPLETE' || lead.org_role === 'main' || !standsAbove(lead, task, all)) continue;
    if (!await mayShareTaskContext(task.id, lead.id)) continue;
    const before = hold.lead_told?.id === lead.id ? hold.lead_told : undefined;
    // Read by a session that is still the lead's: only then is a line known to it.
    const read = before && (await getSessionsForTask(lead.id).catch(() => []))
      .some((s) => !s.archived && isLiveSessionStatus(s.process_status) && s.claudeSessionId === before.sid);
    const fresh = read ? items.filter((t) => !before!.items.includes(t)) : items;
    if (!fresh.length) return null;
    const body = [
      `A close of "${task.title}" (${task.id}) by ${closerTaskId === task.id ? 'its own session' : `task ${closerTaskId}`} was held: its note ${read ? 'names the user in open line(s) you were not told of yet' : 'still names the user in open line(s)'}, which no one said are his:`,
      ...fresh.map((t, n) => `${n + 1}) ${t.replace(/\s+/g, ' ').slice(0, 300)}`),
      'They are not on his Needs you. You stand above it, so they are yours to settle: if a line is done or not his, settle it (task_not_done_settle with a note, or task_complete with force and a reason);',
      'if one really is his (an outward step, spending, credentials, permissions, a delete, a hard-to-reverse step, a fact only he has), put it before him as an ask that names its kind.',
    ].join('\n');
    // The session it went to, not the one a status line would pick: those lines are known there alone.
    const sid = await noteToLiveSession(lead, 'a close was held by note lines naming the user', body);
    if (!sid) continue;
    await updateTaskRaw(task.id, (cur) => {
      const r = cur.result_report;
      return r && openOwed(r)?.fromNote ? { result_report: { ...r, owed: { ...r.owed!, lead_told: { id: lead.id, sid, items: [...items] } } } } : null;
    }, { source: 'result-report', push: false });
    log.task.info('note-lines hold: its lead told', { taskId: task.id, lead: lead.id, items: fresh.length });
    return lead.id;
  }
  log.task.info('note-lines hold: no open lead above it has a live session', { taskId: task.id });
  return null;
}
