/**
 * A task that was told the user's pick on another task's card is told again when another pick stands there: the pick
 * was changed (org/thread-repick.ts), put back, or the change was withdrawn before it went (a task acting on an
 * outdated choice does the wrong thing). Whichever way it was told: its own pointer to the card (card-answered.ts), the
 * standing pass (standing-asks.ts), a fold (ask-answer.ts), or the refusal of an ask already answered (ask-repeat.ts).
 *
 * One rule, by what stands now and never by what happened: the task keeps the user message whose pick it was told
 * last (Task.pick_follows), and is told when the card's pick is another option than that one's. So several changes at
 * once are one note, and one put back before the task heard of it is none. Marked before the send, taken back when
 * the send fails; looked at when the card changes and on the clock, in card-answered.ts's one line of runs. A task whose
 * own ask went through all the same holds another decision, and follows that pick no more (endPick).
 *
 * An answer that ended a question of the task's own (decision-twins.ts) is kept here too, from before that end, until the task is
 * told of it (PickFollow.owed): a task with no session at that moment would otherwise never be told, and the question is no
 * longer shown. It is the task's first note, by the same runs. A stopped team, a completed task and one with no session hear it once they can.
 */
import { log } from '../../logging/index.js';
import type { AnswerThere, TakenThere } from '../org/answered-there.js';
import { hisRepliesSince, isKeyOf, pointsAtCard } from '../org/card-pointer.js';
import { answeredAsksOn, hisChoice } from '../org/his-answers.js';
import { namesAnother } from '../org/same-question.js';
import { decisionNamedIn } from '../org/thread-answer-facts.js';
import { decisionNamedOn } from '../org/thread-picked.js';
import { optionOf, pickNow, type PickNow, type RepickThread } from '../org/thread-repick.js';
import type { OrgThread, ThreadMessage } from '../org/threads-model.js';
import { askedInWords, exactWords } from '../same-ask.js';
import type { Task } from '../types.js';
import { DECISION_ACK_NEXT } from '../org/decision-ack.js';
import { sendPointerNote, sessionToTell } from './card-answered.js';
import { cardFor, cardName, mayBeTold, quoted, readCard, type ThreadsOf } from './card-end.js';
import { followedPlace } from './standing-follow.js';
import type { PickFollow } from './task-record-types.js';

/** How many cards a task follows for his pick: the newest told. */
const KEPT_MAX = 10;
const LABEL_MAX = 80;
const WORDS_MAX = 400;

/**
 * The pick the task was told of there, to that decision: a card can hold several, each followed by itself (with one follow per card, the
 * answer to a second decision would replace the first one's, whose change would then never be told). With no id on either side it
 * is the card's one follow. One it is still owed is its own record.
 */
const on = (f: PickFollow, node: string, threadId: string, decision?: string): boolean =>
  !f.owed && f.node === node && f.threadId === threadId && (!decision || !f.decision || f.decision === decision);
const owedOf = (f: PickFollow, node: string, threadId: string, at: string): boolean => f.owed?.at === at && f.node === node && f.threadId === threadId;
/** The newest told, and every one still owed. */
const newest = (list: readonly PickFollow[]): PickFollow[] => { const old = new Set(list.filter((f) => !f.owed).slice(0, -KEPT_MAX)); return list.filter((f) => !old.has(f)); };
const pickOn = (card: OrgThread, decision?: string, until?: string): PickNow | undefined => pickNow(card as unknown as RepickThread, decision, until);
const flat = (s: string | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();
/** He wrote more there than the option itself. */
const moreThan = (p: PickNow): boolean => flat(p.by.text).toLowerCase() !== flat(p.label).toLowerCase();

/** His answer that stands on a card: the message of his it is, and the pick it is, or none for words of his own the agent said answer it. */
interface Stands { id: string; at: string; text: string; decision?: string; pick?: PickNow }
/** What stands on `card` to `decision` (any of the card, with none), as of his word at `until`: his pick, or such words. One answer stands for a question, the newest. */
function standsOn(card: OrgThread, decision?: string, until?: string): Stands | undefined {
  const pick = pickOn(card, decision, until);
  const said = answeredAsksOn(card).filter((a) => a.marked && (!decision || a.decision === decision) && (!until || a.at <= until)).at(-1);
  const m = said && card.messages.find((x) => x.at === said.at && !!x.quoted);
  // No id says which decision: the newer of the two is the card's answer.
  if (pick && !(m && !decision && m.at > pick.by.at)) return { id: pick.by.id, at: pick.by.at, text: pick.by.text ?? '', ...(pick.decision ? { decision: pick.decision } : {}), pick };
  return m ? { id: m.id, at: m.at, text: m.text, ...(said.decision ? { decision: said.decision } : {}) } : undefined;
}

async function write(taskId: string, change: (cur: Task) => Partial<Task> | null): Promise<boolean> {
  const { updateTaskRaw } = await import('../task-manager.js');
  return (await updateTaskRaw(taskId, change, { push: false, source: 'pick-follow' })).changed;
}

/**
 * The task was just told what he picked, as of his word at `at`, on card `threadId` of `node`; neither given: the
 * card there that holds his answer to `decision`, or to the question of the key `ask`. Neither a pick nor words the agent said
 * answer it there: nothing he can change. Never throws.
 */
export async function followPick(taskId: string, told: { node: string; threadId?: string; at?: string; decision?: string; ask: string }): Promise<void> {
  try {
    const { readThreads } = await import('../org/threads-store.js');
    const { threads } = await readThreads(told.node);
    let { threadId, at, decision } = told;
    if (!threadId) {
      const { answersOn } = await import('../ask-repeat.js');
      const his = answersOn(told.node, threads).filter((a) => (!!decision && !!a.decision ? a.decision === decision : isKeyOf(told.ask, a.ask))).sort((a, b) => a.at.localeCompare(b.at)).at(-1);
      if (!his) return;
      ({ threadId, at, decision } = his);
    }
    const card = threads.find((t) => t.id === threadId);
    const pick = card && standsOn(card, decision, at);
    if (!card || !pick) return;
    decision ??= pick.decision;
    const to: PickFollow = { node: told.node, threadId: card.id, ...(decision ? { decision } : {}), pick: pick.id };
    // Told of that answer, however it was, it is owed it no more.
    const heard = (f: PickFollow): boolean => on(f, to.node, to.threadId, to.decision) || (at !== undefined && owedOf(f, to.node, to.threadId, at));
    await write(taskId, (cur) => ({ pick_follows: newest([...(cur.pick_follows ?? []).filter((f) => !heard(f)), to]) }));
    // What he changed while the task was being told.
    if (standsOn(card, decision)?.id !== pick.id) void (await import('./card-answered.js')).tellCardFollowers(to.node, to.threadId).catch(() => {});
  } catch (err) {
    log.task.warn('pick follow: the pick a task was told of is not followed', { taskId, holder: told.node, threadId: told.threadId ?? null, error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * A choice whose message says neither its question nor the one its box holds (ThreadMessage.boxAsk: an older Walnut stored it), on a card where the
 * task was told his pick on another question: this rule took it for an answer to that one, and nobody was told it. It stays so, since its task may have
 * gone on without it: it is told by hand alone (card-answered.ts tellMergedAnswer). Pure.
 */
export function leftUntold(task: Pick<Task, 'pick_follows'>, node: string, threadId: string, card: OrgThread, m: ThreadMessage): boolean {
  const named = decisionNamedIn(m) || m.boxAsk || m.onQuestion?.named ? undefined : decisionNamedOn(card, m)?.toLowerCase();
  return !!named && !!task.pick_follows?.some((p) => !p.owed && p.node === node && p.threadId === threadId && !!p.decision && p.decision.toLowerCase() !== named);
}

/**
 * Whether an answer of his on a card (`m`: a choice, or words the agent said answer a decision) is this rule's to tell `task`: the task
 * follows his answer to the decision `m` names there. One to another decision of that card (the same question asked again holds a new
 * id) is told as his new words there (card-answered.ts): this rule reads the followed decision alone and would never tell it. The
 * question of the box he answered counts as named: taken for an answer to the followed decision, such a choice would be told by nobody. Pure.
 */
export function followsAnswerOf(task: Pick<Task, 'pick_follows'>, node: string, threadId: string, m: Pick<ThreadMessage, 'answers' | 'repick' | 'boxAsk' | 'onQuestion'>): boolean {
  // The decision it names: as his answer (a choice pressed, words the agent marked), else as the question he wrote it on.
  const named = (decisionNamedIn(m) ?? m.boxAsk)?.toLowerCase();
  const its = (decision: string): boolean => (named ? decision.toLowerCase() === named : !namesAnother(m, decision));
  return !!task.pick_follows?.some((p) => !p.owed && p.node === node && p.threadId === threadId && (!p.decision || its(p.decision)));
}

/** The task is to be told those answers of his (PickFollow.owed), whatever happens next. */
export async function oweAnswer(taskId: string, owed: readonly PickFollow[]): Promise<void> {
  if (!owed.length) return;
  await write(taskId, (cur) => ({ pick_follows: newest([...(cur.pick_follows ?? []).filter((f) => !owed.some((o) => owedOf(f, o.node, o.threadId, o.owed!.at))), ...owed]) }));
}

/** What is still owed of the cards of `node` follows his answer there: one of `said` took its place, or he took it back (`gone`). */
export async function moveOwed(taskId: string, node: string, said: readonly AnswerThere[], gone: readonly TakenThere[] = []): Promise<void> {
  const next = (f: PickFollow): PickFollow | undefined => {
    if (!f.owed || f.node !== node) return f;
    if (gone.some((g) => owedOf(f, node, g.thread, g.at))) return undefined;
    const now = said.find((a) => !!a.was && owedOf(f, node, a.thread, a.was));
    return now ? { ...f, owed: { ...f.owed, at: now.said.at } } : f;
  };
  await write(taskId, (cur) => { const was = cur.pick_follows ?? [], now = was.flatMap((f) => next(f) ?? []); return now.length === was.length && now.every((f, i) => f === was[i]) ? null : { pick_follows: now }; });
}

/** The task's own ask went through though he had answered one like it there: its decision is another one. Never throws. */
export async function endPick(taskId: string, node: string, threadId: string, decision?: string): Promise<void> {
  await write(taskId, (cur) => (cur.pick_follows?.some((f) => on(f, node, threadId, decision)) ? { pick_follows: cur.pick_follows.filter((f) => !on(f, node, threadId, decision)) } : null))
    .catch((err: unknown) => log.task.warn('pick follow: not ended', { taskId, threadId, error: err instanceof Error ? err.message : String(err) }));
}

/** The note. `was`: what the task was told; none: that message is gone. `said`: his whole words, when they are more than the option. `words`: no pick stands now but words of his own the agent said answer it. `hidden`: the card's words may not be told to it. Pure. */
export function pickNote(card: OrgThread, node: string, all: readonly Task[], was: string | undefined, now: string | undefined, hidden: boolean, said?: string, words?: string): { from: string; note: string; body: string } {
  const read = `${readCard(card.id, node)} reads it`;
  if (!now && !words) return {
    from: 'Walnut: his decision was changed', note: 'he took back his pick on a card you were told of',
    body: [
      hidden ? `He took back his pick on the card ${card.id} of the task ${node}, which you were told of: ${read}. That card asks him again.`
        : `He took back his pick on the ${cardName(card, node, all)}, which you were told of${was ? `: it was "${quoted(was, LABEL_MAX)}"` : ''}. That card asks him again.`,
      'If your work went by that pick, stop what you do on it: none stands now. You are told when he picks again.',
    ].join('\n'),
  };
  if (!now) return {
    from: 'Walnut: his decision was changed', note: 'another answer of his stands on a card you were told of',
    body: [
      hidden ? `Another answer of his stands now on the card ${card.id} of the task ${node} than the one you were told of: ${read}.`
        : `Another answer of his stands now on the ${cardName(card, node, all)}, which you were told of: ${was ? `it was "${quoted(was, LABEL_MAX)}", ` : ''}now he wrote: "${quoted(words!, WORDS_MAX)}"`,
      'If your work went by the earlier answer, go by this one now: what you did on the earlier one no longer stands. A decision of your own that is another one stays as it is, and so does your ask for it.',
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

/**
 * The first note of an answer that ended a question of the task's own: what he answered there, as it stands now, and which question
 * that ends. By ids alone where the task may not be told it, or no such answer is on the card any more. Owed until the send went: a restart
 * right after it tells it twice, never not at all.
 */
async function tellOwed(task: Task, f: PickFollow, owed: NonNullable<PickFollow['owed']>, all: readonly Task[], threadsOf: ThreadsOf): Promise<boolean> {
  const to = await sessionToTell(task, all);
  if (!to) return false;
  const { mark: { node = f.node, threadId = f.threadId }, threads } = await followedPlace({ ask: '', with: '', at: '', node: f.node, threadId: f.threadId }, threadsOf);
  const card = threads?.find((t) => t.id === threadId);
  const answers = card ? answeredAsksOn(card).filter((a) => a.at === owed.at || (f.decision ? a.decision === f.decision : askedInWords(a.ask, owed.key))) : [];
  const his = answers.find((a) => a.at === owed.at) ?? answers.at(-1), told = !!his && await mayBeTold(task, node, card?.tasks, all);
  // Taken back, or told, since this run read the tasks.
  const { getTask } = await import('../task-manager.js');
  if (!(await getTask(task.id).catch(() => null))?.pick_follows?.some((x) => owedOf(x, f.node, f.threadId, owed.at))) return false;
  const { cards } = owed, asks = cards.length ? `your card${cards.length > 1 ? 's' : ''} ${cards.join(', ')} asked him too` : 'you asked him too';
  const body = [
    `He answered on ${cardFor({ id: threadId, title: card?.title ?? '' }, node, all, told)} what ${asks}: "${owed.ask}".`,
    his && told && his.acked ? `He acknowledged it there and closed it without choosing. ${DECISION_ACK_NEXT}` : his && told ? `He ${his.pick === undefined ? 'wrote' : 'chose'}: "${quoted(hisChoice(his), WORDS_MAX)}". Act on it and do not ask him again.` : `Read his answer (${readCard(threadId, node)}), act on it, and do not ask him again.`,
  ].join('\n');
  if (!(await sendPointerNote(task, to.sid, { from: 'Walnut: your decision was answered', note: 'he answered it on another card', body }, { holder: node, threadId, ended: cards.length || 1 }))) return false;
  await write(task.id, (cur) => ({ pick_follows: (cur.pick_follows ?? []).filter((x) => !owedOf(x, f.node, f.threadId, owed.at)) }));
  // Another pick of his there, or this one taken back, is told by the one rule for a pick a task was told of.
  if (his) await followPick(task.id, { node, threadId, at: his.at, ...(his.decision ? { decision: his.decision } : {}), ask: exactWords(his.ask) });
  return true;
}

/** One card `task` was told his pick on, read where it is now: told when another pick stands there; or one it is still owed the first note of. */
export async function tellPick(task: Task, f: PickFollow, all: readonly Task[], threadsOf: ThreadsOf): Promise<boolean> {
  if (task.phase === 'COMPLETE' || task.status === 'done' || task.plugin_only) return false;
  if (f.owed) return tellOwed(task, f, f.owed, all, threadsOf);
  const { mark: { node = f.node, threadId }, threads } = await followedPlace({ ask: '', with: '', at: '', node: f.node, threadId: f.threadId }, threadsOf);
  const card = threads?.find((t) => t.id === threadId);
  const last = card?.messages.find((m) => m.id === f.pick);
  const stands = card && standsOn(card, f.decision), now = stands?.pick;
  // He took his only pick back before it went, and the card asks him again: none stands.
  const pick = stands?.id ?? (last?.delivery?.withdrawn && card?.state === 'needs' ? '' : undefined);
  // On its own card by now, his pick reaches it as his reply there.
  if (!card || pick === undefined || pick === f.pick || node === task.id) return false;
  // Its pointer to this card is still to be told, with these words.
  const ref = task.status_report?.decision_owner;
  if (ref && !ref.told_at && pointsAtCard(ref, node, card.id, threads ?? []) && hisRepliesSince(card, ref).length) return false;
  // What it was told: the choice, or his own words where those were the answer.
  const was = last && (now ? optionOf(last, now.options, undefined) ?? (last.quoted ? last.text : undefined) : last.text);
  // The pick it was told is no choice of this question, and neither has an id: another decision.
  if (!f.decision && now && last && !was) return false;
  // The same option, with nothing more under it than the task heard: what it was told stands.
  const same = !!now && was === now.label && (!moreThan(now) || flat(now.by.text) === flat(last?.text));
  // Its follow of that card told it these very words as his newest there (card-answered.ts): his chat words reach the card a moment
  // before the agent's word that they answer it, and one message of his is told once.
  // Only an answer newer than the one this rule told it: an older one that stands again (he took the change back) is news.
  const heard = !!stands && !!last && last.at < stands.at && !!task.card_follows?.some((c) => c.node === f.node && c.threadId === f.threadId && c.at === stands.at);
  const to = same || heard ? null : await sessionToTell(task, all);
  if (!same && !heard && !to) return false;
  const mine = (x: PickFollow): boolean => on(x, f.node, f.threadId, f.decision) && x.decision === f.decision;
  const move = (from: string, next: string) => write(task.id, (cur) => (cur.pick_follows?.some((x) => mine(x) && x.pick === from)
    ? { pick_follows: cur.pick_follows.map((x) => (mine(x) ? { ...x, pick: next } : x)) } : null));
  // Marked first: two passes never send two notes.
  if (!(await move(f.pick, pick)) || !to) return false;
  const hidden = !(await mayBeTold(task, node, card.tasks, all));
  if (!(await sendPointerNote(task, to.sid, pickNote(card, node, all, was, now?.label, hidden, now && moreThan(now) ? now.by.text : undefined, stands && !now ? stands.text : undefined), { holder: node, threadId: card.id, pick: true }))) {
    await move(pick, f.pick);
    return false;
  }
  return true;
}

/** Whether the task was told before of his answer that stands at `at` on that card (a pick, or words the agent said answer it): its own record, which a restart keeps (ask-repeat.ts). */
export async function heardPick(taskId: string, told: { node: string; threadId: string; at: string; decision?: string }): Promise<boolean> {
  const [{ readThreads }, { getTask }] = await Promise.all([import('../org/threads-store.js'), import('../task-manager.js')]);
  const card = (await readThreads(told.node)).threads.find((t) => t.id === told.threadId);
  const stands = card && standsOn(card, told.decision, told.at);
  return !!stands && !!(await getTask(taskId)).pick_follows?.some((f) => on(f, told.node, told.threadId, told.decision) && f.pick === stands.id);
}
