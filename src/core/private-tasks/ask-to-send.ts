/**
 * A task asks the user to send out tasks kept local as private: one letter, one press for all of
 * them. The mark still comes off by the person's press only (release-consent.ts); this saves them
 * a press per task when a check held a batch of ordinary work by mistake. Walnut writes the letter
 * and lists the tasks itself, so the button sends what the user reads and nothing an agent worded.
 *
 * It asks only what a press can answer: a task the user chose to keep local, one still being
 * checked, one an open letter asks about, or one whose text its service would refuse is turned
 * down here with why, and then no letter goes out at all.
 *
 * The answer is applied by sync-gate.ts onKeptLocalAnswer (an answer a task gave in the user's
 * place sends nothing). No kept task asks by itself: only a session calls this, for the user.
 */
import { log } from '../../logging/index.js';
import type { SyncHold, Task } from '../types.js';
import { heldAsPrivate } from './release-consent.js';

/** What one letter lists at most: a person can still read it through. */
export const MAX_ASKED = 100;

export type AskToSend =
  | { ok: true; letterId: string; service: string; count: number; followers: number }
  | { ok: false; code: string; refusal: string };

/** Why this task cannot be asked about, or null. Pure, but for the letter lookup its caller gives. */
function cannotAsk(task: Task, target: string | null, openLetter: string | undefined, contentError: string | undefined): string | null {
  if (task.source !== 'local') return 'it syncs already';
  if (!heldAsPrivate(task)) return 'it is not kept local as private';
  if (!target) return 'its project does not sync to an outside service';
  const hold = task.sync_hold as SyncHold;
  if (hold.target !== target) return 'its project syncs to another service now than the one it was kept out of';
  if (hold.state === 'chosen' && !hold.from_parent) return 'someone chose to keep it local, and that stands until they change it in its menu';
  if (hold.state === 'checking') return 'Walnut is still checking it';
  if (openLetter) return `an open letter asks about it already (${openLetter})`;
  if (contentError) return `its service would refuse its text: ${contentError}`;
  return null;
}

export async function askToSend(ids: readonly string[], callerSid: string): Promise<AskToSend> {
  const tm = await import('../task-manager.js');
  const { serviceName } = await import('./sync-gate.js');
  const { getLetter, sendLetter } = await import('../human-inbox/store.js');
  const wanted = [...new Set(ids)];
  if (wanted.length > MAX_ASKED) return { ok: false, code: 'bad_request', refusal: `One letter asks about ${MAX_ASKED} tasks at most (${wanted.length} given)` };
  const all = await tm.listTasks();
  const byId = new Map(all.map((t) => [t.id, t]));
  const tasks: Task[] = [];
  const refused: string[] = [];
  const targets = new Set<string>();
  for (const id of wanted) {
    const task = byId.get(id);
    if (!task) { refused.push(`${id}: no such task`); continue; }
    const target = await tm.projectSyncSourceOf(task.project);
    const letterId = task.sync_hold?.letter_id;
    const letter = letterId ? await getLetter(letterId).catch(() => null) : null;
    const open = letter && !letter.answered && !letter.settled && !letter.archived ? letterId : undefined;
    const content = target ? tm.pluginContentRefusal(target, task) : null;
    const why = cannotAsk(task, target, open, content ? `${content.field}: ${content.error}` : undefined);
    if (why) { refused.push(`${id}: ${why}`); continue; }
    targets.add(target!);
    tasks.push(task);
  }
  if (refused.length) return { ok: false, code: 'cannot_ask', refusal: `Nothing was asked. Leave these out or settle them first: ${refused.join('; ')}` };
  if (targets.size !== 1) return { ok: false, code: 'bad_request', refusal: 'One letter asks about one service: these tasks go to several, ask for each apart' };
  const [target] = targets;
  const service = await serviceName(target);

  const { SEND_KEPT_TASKS } = await import('../human-inbox/walnut-letters/send-kept-tasks.js');
  const { walnutLetterLanguage } = await import('../human-inbox/walnut-letters/languages.js');
  const { letterOpKey } = await import('../human-inbox/walnut-letters/kind.js');
  const { resolveLetterSender } = await import('../human-inbox/letter-ops.js');
  const followers = keptWithThem(all, new Set(tasks.map((t) => t.id)));
  const rendered = SEND_KEPT_TASKS.render(await walnutLetterLanguage(), {
    service, followers,
    tasks: tasks.map((t) => ({ title: t.title, project: t.project ?? '', hasCopy: t.sync_hold?.outside?.source === target })),
  });
  const letter = await sendLetter({
    subject: rendered.subject,
    type: SEND_KEPT_TASKS.type,
    markdown: rendered.markdown,
    actions: rendered.actions,
    taskRefs: tasks.map((t) => t.id),
    // The asking session: the user's answer comes back to it.
    sender: await resolveLetterSender(callerSid),
  }, { opKey: letterOpKey(SEND_KEPT_TASKS.id, Date.now().toString(36), tasks[0].id) });
  // The press sends the tasks that carry this letter's id: one decided meanwhile is left out.
  for (const t of tasks) {
    await tm.setTaskSyncHold(t.id, (now) => (now.sync_hold ? { ...now.sync_hold, letter_id: letter.id } : null), (now) => now.source === 'local' && now.sync_hold?.at === t.sync_hold?.at);
  }
  log.task.info('private tasks: the user was asked to send kept tasks', { letterId: letter.id, target, count: tasks.length, followers, callerSid });
  return { ok: true, letterId: letter.id, service, count: tasks.length, followers };
}

/** How many other tasks are local only because one of `asked` is: each is judged once it goes. */
function keptWithThem(all: readonly Task[], asked: ReadonlySet<string>): number {
  const reached = new Set(asked);
  for (let grew = true; grew;) {
    grew = false;
    for (const t of all) {
      if (reached.has(t.id) || !t.parent_task_id || !reached.has(t.parent_task_id)) continue;
      if (t.source !== 'local' || !t.sync_hold?.from_parent) continue;
      reached.add(t.id);
      grew = true;
    }
  }
  return reached.size - asked.size;
}
