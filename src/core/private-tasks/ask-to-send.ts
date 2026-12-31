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
 * What the user read is kept on each task (SyncHold.asked_send), and the press (sendListed) goes by
 * it: a task moved to another project or service since stays, one whose text changed is checked like
 * any new text before it goes, and the letter's thread names what stayed. Only the person answers
 * the letter (its kind is `personOnly`). No kept task asks by itself: only a session calls this.
 */
import { createHash, randomBytes } from 'node:crypto';
import { log } from '../../logging/index.js';
import type { LetterRecord } from '../human-inbox/types.js';
import type { NotSentWhy } from '../human-inbox/walnut-letters/send-kept-tasks.js';
import { tasksByIdOf } from '../tasks-by-id.js';
import type { SyncHold, Task } from '../types.js';
import { heldAsPrivate } from './release-consent.js';

/** What one letter lists at most: its task refs hold no more (letter-check.ts), and a person can still read it through. */
export const MAX_ASKED = 50;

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

/** The text a press covers, as a hash: what the task says when the letter is written. */
const textOf = (t: Readonly<Pick<Task, 'title' | 'description' | 'note' | 'summary'>>): string =>
  createHash('sha256').update(JSON.stringify([t.title, t.description ?? '', t.note ?? '', t.summary ?? ''])).digest('hex').slice(0, 32);

let last: Promise<unknown> = Promise.resolve();

/** One at a time: two asks that share a task never both list it. */
export function askToSend(ids: readonly string[], callerSid: string): Promise<AskToSend> {
  const turn = last.then(() => askNow(ids, callerSid));
  last = turn.catch(() => undefined);
  return turn;
}

async function askNow(ids: readonly string[], callerSid: string): Promise<AskToSend> {
  const tm = await import('../task-manager.js');
  const { serviceName } = await import('./sync-gate.js');
  const { getLetter, sendLetterOnce } = await import('../human-inbox/store.js');
  const wanted = [...new Set(ids)];
  if (wanted.length > MAX_ASKED) return { ok: false, code: 'bad_request', refusal: `One letter asks about ${MAX_ASKED} tasks at most (${wanted.length} given)` };
  const all = await tm.taskStoreSnapshot();
  const byId = tasksByIdOf(all);
  // Each task as it reads now: what the letter shows and the mark is compared with.
  const asOf = new Map<string, Task>();
  const refused: string[] = [];
  const targets = new Set<string>();
  for (const id of wanted) {
    const task = byId.get(id);
    if (!task) { refused.push(`${id}: no such task`); continue; }
    const target = await tm.projectSyncSourceOf(task.project);
    const asked = task.sync_hold?.letter_id;
    const letter = asked ? await getLetter(asked).catch(() => null) : null;
    const open = letter && !letter.answered && !letter.settled && !letter.archived ? asked : undefined;
    const content = target ? tm.pluginContentRefusal(target, task) : null;
    const why = cannotAsk(task, target, open, content ? `${content.field}: ${content.error}` : undefined);
    if (why) { refused.push(`${id}: ${why}`); continue; }
    targets.add(target!);
    asOf.set(task.id, { ...task });
  }
  const tasks = [...asOf.values()];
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
  // Marked first, in one write, then sent: a press the moment it arrives finds every task it lists.
  const letterId = `lt-${Date.now().toString(36)}-${randomBytes(6).toString('hex')}`;
  const marked = await tm.setTaskSyncHolds([...asOf.keys()], (now) => ({
    ...now.sync_hold!, letter_id: letterId, asked_send: { letter: letterId, target, project: now.project ?? '', text: textOf(now) },
  }), (now) => {
    const read = asOf.get(now.id)!;
    return now.sync_hold?.at === read.sync_hold?.at && now.project === read.project && textOf(now) === textOf(read);
  });
  const unmark = () => tm.setTaskSyncHolds([...asOf.keys()], (now) => {
    const { letter_id: _letter, asked_send: _asked, ...hold } = now.sync_hold!;
    return hold;
  }, (now) => now.sync_hold?.asked_send?.letter === letterId);
  if (marked.length !== tasks.length) {
    await unmark();
    return { ok: false, code: 'cannot_ask', refusal: 'Nothing was asked: one of these tasks changed while the letter was written. Try again.' };
  }
  try {
    const sent = await sendLetterOnce({
      subject: rendered.subject,
      type: SEND_KEPT_TASKS.type,
      markdown: rendered.markdown,
      actions: rendered.actions,
      taskRefs: tasks.map((t) => t.id),
      // The asking session: the user's answer comes back to it.
      sender: await resolveLetterSender(callerSid),
    }, { id: letterId, opKey: letterOpKey(SEND_KEPT_TASKS.id, letterId) });
    if (sent.duplicate || sent.letter.id !== letterId) throw new Error(`the letter went in as ${sent.letter.id}`);
  } catch (err) {
    await unmark();
    throw err;
  }
  log.task.info('private tasks: the user was asked to send kept tasks', { letterId, target, count: tasks.length, followers, callerSid });
  return { ok: true, letterId, service, count: tasks.length, followers };
}

/** Whether `letter` is one askToSend wrote. */
export async function isAskToSend(letter: LetterRecord): Promise<boolean> {
  const { kindOfLetter } = await import('../human-inbox/walnut-letters/registry.js');
  const { SEND_KEPT_TASKS } = await import('../human-inbox/walnut-letters/send-kept-tasks.js');
  return kindOfLetter(letter)?.id === SEND_KEPT_TASKS.id;
}

/** The person pressed Sync on `letter` (the caller checked that): send what it listed, as it was listed. */
export async function sendListed(letter: LetterRecord): Promise<void> {
  const tm = await import('../task-manager.js');
  const stayed: Array<{ title: string; why: NotSentWhy; detail?: string }> = [];
  let target: string | undefined;
  for (const id of letter.taskRefs ?? []) {
    const task = await tm.getTask(id).catch(() => null);
    if (!task || task.source !== 'local') continue;
    const asked = task.sync_hold?.asked_send;
    if (asked) target ??= asked.target;
    const out = await sendOne(task, letter.id).catch((err) => ({ why: 'refused' as const, detail: err instanceof Error ? err.message : String(err) }));
    log.task.info('private tasks: the user sent a listed task', { taskId: id, letterId: letter.id, sent: !out, ...(out ?? {}) });
    if (out) stayed.push({ title: task.title, ...out });
  }
  if (!stayed.length) return;
  const { serviceName } = await import('./sync-gate.js');
  const { notSentText } = await import('../human-inbox/walnut-letters/send-kept-tasks.js');
  const { walnutLetterLanguage } = await import('../human-inbox/walnut-letters/languages.js');
  const { agentReply } = await import('../human-inbox/store.js');
  const text = notSentText(await walnutLetterLanguage(), target ? await serviceName(target) : 'its service', stayed);
  await agentReply(letter.id, { text }, { sender: { sessionId: 'external', host: 'local' } });
}

/** Send one listed task; null when it went, else why it stayed. */
async function sendOne(task: Task, letterId: string): Promise<{ why: NotSentWhy; detail?: string } | null> {
  const tm = await import('../task-manager.js');
  const asked = task.sync_hold?.asked_send;
  if (asked?.letter !== letterId) return { why: 'decided' };
  const listed = (t: Readonly<Task>) => t.source === 'local' && t.sync_hold?.asked_send?.letter === letterId
    && (t.project ?? '') === asked.project && t.sync_hold.target === asked.target;
  if (!listed(task) || (await tm.projectSyncSourceOf(task.project)) !== asked.target) return { why: 'moved' };
  const out = await tm.releaseSyncHold(task.id, (t) => listed(t) && textOf(t) === asked.text, 'user');
  if (out.released || out.reason === 'already_synced') return null;
  if (out.reason !== 'hold_moved') return { why: 'refused', detail: out.detail ?? out.reason };
  // Its text is not the one the user read about: it goes only if it passes the check, as an edit of a synced task does.
  const { asChecking } = await import('./hold-tending.js');
  const { runSyncGate } = await import('./sync-gate.js');
  if (!(await tm.setTaskSyncHold(task.id, (t) => asChecking(t.sync_hold!), listed))) return { why: 'moved' };
  await runSyncGate(task.id);
  const now = await tm.getTask(task.id).catch(() => null);
  if (!now || now.source !== 'local') return null;
  const hold = now.sync_hold;
  if (hold?.state === 'checking' || (hold?.state === 'unjudged' && hold.no_answer)) return { why: 'waits' };
  return { why: 'check', ...(now.sync_hold?.reason ? { detail: now.sync_hold.reason } : {}) };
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
