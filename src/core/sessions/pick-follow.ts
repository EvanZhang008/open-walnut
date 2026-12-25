/**
 * A task that was told what he picked on another task's card is told again when another pick stands there: he
 * changed it (org/thread-repick.ts), put it back, or took the change back before it went (2026-12-26: a task acting
 * on his old choice does the wrong thing). Whichever way it was told: its own pointer to the card (card-answered.ts), the
 * standing pass (standing-asks.ts), a fold (ask-answer.ts), or the refusal of an ask he answered already (ask-repeat.ts).
 *
 * One rule, by what stands now and never by what happened: the task keeps the message of his whose pick it was told
 * last (Task.pick_follows), and is told when the card's pick is another option than that one's. So several changes at
 * once are one note, and one put back before the task heard of it is none. Marked before the send, taken back when
 * the send fails; looked at when the card changes and on the clock, in card-answered.ts's one line of runs. A task whose
 * own ask went through all the same holds another decision, and follows that pick no more (endPick).
 */
import { log } from '../../logging/index.js';
import { hisRepliesSince, pointsAtCard } from '../org/card-pointer.js';
import { optionOf, pickNow, type PickNow, type RepickThread } from '../org/thread-repick.js';
import type { OrgThread } from '../org/threads-model.js';
import { askKey } from '../same-ask.js';
import { tasksByIdOf } from '../tasks-by-id.js';
import type { Task } from '../types.js';
import { sendPointerNote, sessionToTell } from './card-answered.js';
import { cardName, quoted, type ThreadsOf } from './card-end.js';
import { followedPlace } from './standing-follow.js';
import type { PickFollow } from './task-record-types.js';

/** How many cards a task follows for his pick: the newest told. */
const KEPT_MAX = 10;
const LABEL_MAX = 80;
const WORDS_MAX = 400;

const on = (f: PickFollow, node: string, threadId: string): boolean => f.node === node && f.threadId === threadId;
const pickOn = (card: OrgThread, decision?: string, until?: string): PickNow | undefined => pickNow(card as unknown as RepickThread, decision, until);
const flat = (s: string | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();
/** He wrote more there than the option itself. */
const moreThan = (p: PickNow): boolean => flat(p.by.text).toLowerCase() !== flat(p.label).toLowerCase();

async function write(taskId: string, change: (cur: Task) => Partial<Task> | null): Promise<boolean> {
  const { updateTaskRaw } = await import('../task-manager.js');
  return (await updateTaskRaw(taskId, change, { push: false, source: 'pick-follow' })).changed;
}

/**
 * The task was just told what he picked, as of his word at `at`, on card `threadId` of `node`; neither given: the
 * card there that holds his answer to `decision`, or to the question of the key `ask`. No pick there: nothing he can change. Never throws.
 */
export async function followPick(taskId: string, told: { node: string; threadId?: string; at?: string; decision?: string; ask: string }): Promise<void> {
  try {
    const { readThreads } = await import('../org/threads-store.js');
    const { threads } = await readThreads(told.node);
    let { threadId, at, decision } = told;
    if (!threadId) {
      const { answersOn } = await import('../ask-repeat.js');
      const his = answersOn(told.node, threads).filter((a) => (!!decision && a.decision === decision) || askKey(a.ask) === told.ask).sort((a, b) => a.at.localeCompare(b.at)).at(-1);
      if (!his) return;
      ({ threadId, at, decision } = his);
    }
    const card = threads.find((t) => t.id === threadId);
    const pick = card && pickOn(card, decision, at);
    if (!card || !pick) return;
    decision ??= pick.decision;
    const to: PickFollow = { node: told.node, threadId: card.id, ...(decision ? { decision } : {}), pick: pick.by.id };
    await write(taskId, (cur) => ({ pick_follows: [...(cur.pick_follows ?? []).filter((f) => !on(f, to.node, to.threadId)), to].slice(-KEPT_MAX) }));
    // What he changed while the task was being told.
    if (pickOn(card, decision)?.by.id !== pick.by.id) void (await import('./card-answered.js')).tellCardFollowers(to.node, to.threadId).catch(() => {});
  } catch (err) {
    log.task.warn('pick follow: the pick a task was told of is not followed', { taskId, holder: told.node, threadId: told.threadId ?? null, error: err instanceof Error ? err.message : String(err) });
  }
}

/** The task's own ask went through though he had answered one like it there: its decision is another one. Never throws. */
export async function endPick(taskId: string, node: string, threadId: string): Promise<void> {
  await write(taskId, (cur) => (cur.pick_follows?.some((f) => on(f, node, threadId)) ? { pick_follows: cur.pick_follows.filter((f) => !on(f, node, threadId)) } : null))
    .catch((err: unknown) => log.task.warn('pick follow: not ended', { taskId, threadId, error: err instanceof Error ? err.message : String(err) }));
}

/** Whether the words of `card` may be told to `task` (the privacy rule, ask-repeat.ts). */
async function mayTell(task: Task, node: string, card: OrgThread, all: readonly Task[]): Promise<boolean> {
  const [{ privacyAllows }, { getStoreProjects }] = await Promise.all([import('../ask-repeat.js'), import('../task-manager.js')]);
  return privacyAllows(task, { tasks: [...new Set([node, ...(card.tasks ?? [])])] }, tasksByIdOf(all), await getStoreProjects());
}

/** The note. `was`: what the task was told; none: that message is gone. `said`: his whole words, when they are more than the option. `hidden`: the card's words may not be told to it. Pure. */
export function pickNote(card: OrgThread, node: string, all: readonly Task[], was: string | undefined, now: string | undefined, hidden: boolean, said?: string): { from: string; note: string; body: string } {
  const read = `thread_get {"id":"${card.id}","task":"${node}"} reads it`;
  if (!now) return {
    from: 'Walnut: his decision was changed', note: 'he took back his pick on a card you were told of',
    body: [
      hidden ? `He took back his pick on the card ${card.id} of the task ${node}, which you were told of: ${read}. That card asks him again.`
        : `He took back his pick on the ${cardName(card, node, all)}, which you were told of${was ? `: it was "${quoted(was, LABEL_MAX)}"` : ''}. That card asks him again.`,
      'If your work went by that pick, stop what you do on it: none stands now. You are told when he picks again.',
    ].join('\n'),
  };
  if (was === now) return {
    from: 'Walnut: his decision was changed', note: 'he wrote more under his pick on a card you were told of',
    body: [
      hidden ? `He wrote more under his pick on the card ${card.id} of the task ${node}, which you were told of: ${read}.`
        : `He wrote more under his pick on the ${cardName(card, node, all)}, which you were told of: it is still "${quoted(now, LABEL_MAX)}".${said ? ` He wrote: "${quoted(said, WORDS_MAX)}"` : ''}`,
      'If your work goes by that pick, go by these words too.',
    ].join('\n'),
  };
  return {
    from: 'Walnut: his decision was changed', note: 'another pick of his stands on a card you were told of',
    body: [
      hidden ? `Another pick of his stands now on the card ${card.id} of the task ${node} than the one you were told of: ${read}.`
        : `Another pick of his stands now on the ${cardName(card, node, all)}, which you were told of: ${was ? `it was "${quoted(was, LABEL_MAX)}", ` : ''}it is now "${quoted(now, LABEL_MAX)}".${said ? ` He wrote: "${quoted(said, WORDS_MAX)}"` : ''}`,
      'If your work went by the earlier pick, go by this one now: what you did on the earlier one no longer stands. A decision of your own that is another one stays as it is, and so does your ask for it.',
    ].join('\n'),
  };
}

/** One card `task` was told his pick on, read where it is now: told when another pick stands there. */
export async function tellPick(task: Task, f: PickFollow, all: readonly Task[], threadsOf: ThreadsOf): Promise<boolean> {
  if (task.phase === 'COMPLETE' || task.status === 'done' || task.plugin_only) return false;
  const { mark: { node = f.node, threadId }, threads } = await followedPlace({ ask: '', with: '', at: '', node: f.node, threadId: f.threadId }, threadsOf);
  const card = threads?.find((t) => t.id === threadId);
  const last = card?.messages.find((m) => m.id === f.pick);
  const now = card && pickOn(card, f.decision);
  // He took his only pick back before it went, and the card asks him again: none stands.
  const pick = now?.by.id ?? (last?.delivery?.withdrawn && card?.state === 'needs' ? '' : undefined);
  // On its own card by now, his pick reaches it as his reply there.
  if (!card || pick === undefined || pick === f.pick || node === task.id) return false;
  // Its pointer to this card is still to be told, with these words.
  const ref = task.status_report?.decision_owner;
  if (ref && !ref.told_at && pointsAtCard(ref, node, card.id, threads ?? []) && hisRepliesSince(card, ref).length) return false;
  const was = last && (now ? optionOf(last.text, now.options) : last.text);
  // The pick it was told is no choice of this question, and neither has an id: another decision.
  if (!f.decision && now && last && !was) return false;
  // The same option, with nothing more under it than the task heard: what it was told stands.
  const same = !!now && was === now.label && (!moreThan(now) || flat(now.by.text) === flat(last?.text));
  const to = same ? null : await sessionToTell(task, all);
  if (!same && !to) return false;
  const move = (from: string, next: string) => write(task.id, (cur) => (cur.pick_follows?.some((x) => on(x, f.node, f.threadId) && x.pick === from)
    ? { pick_follows: cur.pick_follows.map((x) => (on(x, f.node, f.threadId) ? { ...x, pick: next } : x)) } : null));
  // Marked first: two passes never send two notes.
  if (!(await move(f.pick, pick)) || !to) return false;
  const hidden = !(await mayTell(task, node, card, all));
  if (!(await sendPointerNote(task, to.sid, pickNote(card, node, all, was, now?.label, hidden, now && moreThan(now) ? now.by.text : undefined), { holder: node, threadId: card.id, pick: true }))) {
    await move(pick, f.pick);
    return false;
  }
  // The mark that says what he chose there, for an ask made again, says this one (standing-ended-mark.ts).
  if (!hidden && now) await write(task.id, (cur) => {
    const old = (m: NonNullable<Task['standing_asks']>[number]) => !!m.chose && m.node === f.node && m.threadId === f.threadId;
    return cur.standing_asks?.some(old) ? { standing_asks: cur.standing_asks.map((m) => (old(m) ? { ...m, chose: quoted(now.label, LABEL_MAX) } : m)) } : null;
  });
  return true;
}
