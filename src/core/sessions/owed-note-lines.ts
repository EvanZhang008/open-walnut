/**
 * A refused close makes the user no Needs you out of its task's own note lines (experiment
 * needs_his_kinds_only, with threads_card_whole; docs/reference/user-status.md "Only his own kinds").
 * 2026-12-18: a peer's close of a task was held because its note still had a "[TODO] You:" line done a
 * month before; the hold (owed-to-user.ts) put it on his Needs you, and a second close wrote it again.
 * No agent said the line is his, and a note line can be long done.
 *
 * Such a hold (`owed.fromNote`) answers its closer as a lead's does: Partial, the phase kept, never his
 * Needs you. What keeps the 2026-11-02 protection (a real "You: resubmit the form" line is never read as
 * done) is here, enforced by the server: only a task that stands above it, or the person, settles it, and
 * the first lead above it with a live session is told once, so a real line reaches someone who decides
 * whether to put it before him through a door that names its kind (card-kind-read.ts).
 */
import { log } from '../../logging/index.js';
import type { Task } from '../types.js';
import type { TaskOwed } from '../peers/structured-reply.js';

/** Every item is an open Progress line of the note that names him, or an item of such a hold again. */
export async function noteLinesOnly(items: ReadonlyArray<{ source: string }>, held: TaskOwed | undefined): Promise<boolean> {
  const ok = items.length > 0 && items.every((i) => i.source === 'progress' || (i.source === 'held' && held?.fromNote === true));
  if (!ok) return false;
  const [{ wordsReadOn }, { cardWholeOn }] = await Promise.all([import('../org/card-kind-read.js'), import('../org/card-whole.js')]);
  return (await wordsReadOn().catch(() => false)) && (await cardWholeOn().catch(() => false));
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

/** The lead a note-lines hold is told to, by name, for a refusal that says who settles it. */
export async function noteHoldLead(task: Task): Promise<Task | undefined> {
  const { listTasks } = await import('../task-manager.js');
  const { followContext, statusFollowersOf } = await import('./status-push.js');
  const { byId, vpOf, main } = await followContext(await listTasks());
  return statusFollowersOf(task, byId, vpOf, main).find((t) => t.phase !== 'COMPLETE' && t.org_role !== 'main');
}

/** Holds already told, by task and items: the same hold is told once. Bounded; a restart tells again. */
const told = new Set<string>();

/**
 * Tell the first open lead above the task with a live session (never the closer, never Main) that a close
 * of it is held by note lines naming the user, once per hold. A stopped lead is never woken for it: the
 * next one up is tried; nobody live is logged, and the task still reads Partial on the Board and Brief.
 */
export async function tellLeadOfNoteHold(task: Task, items: readonly string[], closerTaskId: string): Promise<string | null> {
  const key = `${task.id}\0${[...items].sort().join('\0')}`;
  if (told.has(key)) return null;
  if (told.size > 1_000) told.clear();
  told.add(key);
  try {
    const { listTasks } = await import('../task-manager.js');
    const { followContext, statusFollowersOf } = await import('./status-push.js');
    const { noteToLiveSession } = await import('./ask-answer.js');
    const { byId, vpOf, main } = await followContext(await listTasks());
    const body = [
      `A close of "${task.title}" (${task.id}) by ${closerTaskId === task.id ? 'its own session' : `task ${closerTaskId}`} was held: its note still names the user in open line(s) no one said are his:`,
      ...items.map((t, n) => `${n + 1}) ${t.replace(/\s+/g, ' ').slice(0, 300)}`),
      'They are not on his Needs you. You stand above it, so they are yours to settle: if a line is done or not his, settle it (task_not_done_settle with a note, or task_complete with force and a reason);',
      'if one really is his (an outward step, spending, credentials, permissions, a delete, a hard-to-reverse step, a fact only he has), put it before him as an ask that names its kind.',
    ].join('\n');
    for (const lead of statusFollowersOf(task, byId, vpOf, main)) {
      if (lead.id === closerTaskId || lead.phase === 'COMPLETE' || lead.org_role === 'main') continue;
      if (await noteToLiveSession(lead, 'a close was held by note lines naming the user', body)) {
        log.task.info('note-lines hold: its lead told', { taskId: task.id, lead: lead.id, items: items.length });
        return lead.id;
      }
    }
    log.task.info('note-lines hold: no open lead above it has a live session', { taskId: task.id });
    return null;
  } catch (err) {
    told.delete(key);
    log.task.warn('note-lines hold: telling its lead failed', { taskId: task.id, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/** Test-only. */
export function __resetNoteHoldTold(): void { told.clear(); }
