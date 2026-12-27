/**
 * A decision he answered in the last 7 days is not asked of him again, by any task, the one he answered
 * included, on any card (experiment asks_once_across_org; 2026-12-16: he chose an option on one card in
 * the evening, and overnight four other places, in other teams and in two nodes' chats, asked him the
 * same thing again).
 *
 * His answer is read from the thread records the readers already share (threads-store.ts readThreads:
 * one parse per node per version), never copied into a store of its own, and by one reader
 * (org/his-answers.ts): the message that asked keeps the question, its choices, the decision's id, what
 * he picked and when. So it counts wherever he answered (his press from a lead's view, a click on the
 * task's own Threads), and through the agent's answer, the task's next report and another question on
 * that card. What is no answer of his (asked again since, he asked back, taken back) is said there; one its
 * task asks him anew, on another of its cards or in its report, is void while that waits (stillStands).
 * Not read, because no record holds it: an answer he typed in the task's own chat.
 *
 * The task's own answered decision (HisAnswer.own; 2026-12-26: a card asked again right after his pick,
 * and a second card of the same task asked the same after it) counts at the two certain levels alone: the
 * id the task itself names again, or the question and its choices word for word. Never `alike` or
 * `meaning`, nor an id Walnut kept for it by likeness of words: a later question of a task that only
 * resembles one he answered it is its own business. A routine that asks the same each day pays one
 * refused call for each of his answers. Words of his that pick none of the choices ("wait, let me look
 * first") are not such an answer for the task he wrote them to: once it answered him, it asks again
 * unrefused (answersFor; 2026-12-27).
 *
 * How sure (RepeatLevel), the surest first:
 *  - `id`: the new ask carries the decision id his card held for certain (ask-id-words.ts
 *    holdsDecisionIdCertainly); `words`: the same question word for word, with the same choices, or
 *    with his choice among the new ones, or with none given;
 *  - `alike`: the same content words in the same order as his answered question (same-ask.ts
 *    sameAskText, the word test between tasks; the looser likeness one task's own ask is read by over
 *    time, sameDecisionWords, matched two unrelated questions that shared "wait" in a trial run);
 *  - `meaning`: other words, and the fast model says his answer there settles the new ask
 *    (same-ask-meaning.ts, only while `asks_same_by_meaning` is on too; the night this was written
 *    for, his card asked whether to restart a machine at a convenient time and the later asks were
 *    about installing an update and restarting: no shared question, one decision). The model reads
 *    the answered decisions that share the most words with the new ask, at most MEANING_LIST_MAX, in
 *    one call with that check's own budget and cache; it is not asked for an ask the task already
 *    shows, written again.
 * New choices that leave his out are never the same by the words (`words`, `alike`): the model's to judge.
 * At every level the op doors (refuseSameAsk: a report, a letter, a Board choice) refuse the
 * first write (409 `same_ask`) naming where he answered, the question that card asked and what he
 * chose (a likeness also says to read the card first), and the same write again goes through, for
 * good for that writer and that answer, as one with `same_ask_reason` does at once (a decision whose
 * conditions changed): a wrong match costs the writer one more call, a miss asks him
 * a thing he answered. The decision id reaches this check only from a report (the other doors pass
 * none), so a letter and a Board choice are read by their words and their meaning.
 * The card door (threads-store.ts, refuseAnsweredOnCard) asks for one case alone: a card put before him whose question
 * and choices are, word for word, a decision he ANSWERED, on any task's Threads. Never a likeness, never the model, never one still
 * waiting on him elsewhere: those are written (2026-12-26: a decision shown twice costs him a look, one turned away can cost him the question).
 * A decision waiting on him now in another place (ask-open.ts: a card in needs, a task's own question
 * on his Needs you; `open` on the record, nothing chosen yet) is held the same way, by the same or
 * alike words or the model's word (its own list, under the rule for open requests), never by an id:
 * the later asker is told where it is asked already and leaves it to that place. The op doors refuse
 * such a write every time, until it says how its decision differs (`same_ask_reason`, the escape of
 * every same-ask refusal): nothing is chosen yet, so two cards would be in front of him at once. The
 * one that asked first keeps its ask: an ask the task already shows, written again, is never read
 * against the open ones (ask-open.ts askedFirst). Walnut does not wake the task that gave way when
 * he answers: it is told to ask that place for his answer (a request that place owes a reply to),
 * and asking again after he answered tells it his choice.
 * A card waiting on him on the Threads above the writer (same-ask-meaning.ts treeThreadAsksOf) is an open
 * place at the turn-end door too, though it lists the writer or shares no word with the ask (2026-12-25: a
 * plain parent's card had asked him for 40 minutes and its subtask's turn ended asking the same; the card
 * was left out for listing the subtask). The op doors read those cards one step earlier
 * (same-ask-tree.ts sameDecisionByMeaning). The writer may point its ask at such a card
 * (FOR_USER_ASK_SAME, org/card-pointer.ts), so it is asked to, and is told his answer there.
 * The turn-end door (sessions/status-question.ts, a task's status answer and an org node's question in
 * its chat alike: a node's question is its status answer) cannot refuse, the session's words at its
 * turn end are its report. So a NEW ask there that repeats one is not stored at once: the session is
 * asked the status lines once more with the same line (askAgainIfRepeat, the way an ask he could not
 * read is asked again, unclear-ask.ts), and its second answer is kept: no ask when his answer covers
 * it, the same ask when it is another decision. That question is a side question for a native
 * session and never enters its conversation, so a session that left the ask out is then told in its
 * conversation where he answered, once its report is stored (a Walnut note that starts a turn while
 * its CLI is alive, else a line on its next message; never an engine asked in its own conversation):
 * it carries on with his choice. Nothing is dropped: a second answer that does not parse, or asks in
 * words he could not read on their own, keeps the first. The ask the task already shows, said
 * again, is read by id and words only. An answer given while a turn runs (a watch, or a turn started
 * meanwhile) that asks such a decision is not stored: that turn's own end is asked. What he reads in
 * the chat itself is not held back: the reply's own words were sent before the question. The summary
 * fallback of a session that cannot be asked a status question (session-hooks/builtins.ts) is not wired.
 *
 * Privacy, on the lookup's inputs before any text is built (privacyAllows): a task the private mark
 * covers (private-tasks/visibility.ts keptFromProviders: any sync_hold, or a local task in a project
 * that syncs) is never an asker that is told and never a place whose words are told (here, at the write
 * alone: a note about a card also tells the tasks of its own project, sessions/card-end.ts mayBeToldIn); words never
 * cross from a task in a project that syncs nowhere into a task in a project that syncs to an outside
 * service; and never across areas (router/same-area.ts). The writer's own Threads need none of it while the
 * writer reads the refusal; where another task does (a choice on its Board about this one, a report or card it
 * writes for it), that task is told the words by the rule of a card's words (same-ask-tree.ts toldTo), else the
 * ids and the call that reads them, and the once-only count is that task's. The marks cannot tell a task created
 * `local: true` in a local project from any other task there (private-tasks/birth.ts leaves no mark),
 * so such a task's words may still be told to another local project's task. The cards above the writer
 * come told by the rule of its team instead (treeThreadAsksOf). Two more things the
 * marks cannot say: a lead's or Main's card that retells a private subtask without listing it, and
 * his own typed words (`chose`) on a card that is not private: both are read by the task that is told.
 *
 * Cost: one read of every node's threads (shared, version-checked, READ_BATCH at a time) and a pass
 * over their cards whose result is kept per parsed list; that lookup has a deadline
 * (REPEAT_DEADLINE_MS) and, missed or failed, answers null: the ask goes as today. The model call is
 * outside that deadline, under its own budget (same-ask-meaning.ts), and is made only when an answer
 * of the last 7 days shares a content word with the new ask. Once-only counts live in memory (a restart may refuse
 * one more time: bounded, and the same write again still goes through).
 */
import { tasksByIdOf } from './task-tree-index.js';
import { log } from '../logging/index.js';
import { markerRe, wordOnAll } from './sessions/status-marker.js';
import type { ProjectRecord, Task } from './types.js';
import { THREAD_ID_RE, ThreadError, threadIdNow, type OrgThread, type ThreadWriter } from './org/threads-model.js';
import { sameDecisionExactly, threadWords } from './org/ask-alike.js';
import { writerTask } from './org/thread-named-verdict.js';
import { choiceShapes } from './org/ask-card.js';
import { answeredAsksOn, asksAnew, asksBack, askingNow, hisChoice, picksNone, type Asking } from './org/his-answers.js';
import { endedUnanswered } from './org/thread-return.js';
import { ASK_ANSWER_HOLD_MS, SAME_ASK_REASON_MIN, SameAskError, askKey, askWords, outletVerb, askByIds, readsPlace, sameAskReasonOf, sameAskText, taskNamed, type AnswerDecision, type AskOutlet, type TreeAsk } from './same-ask.js';
import type { StatusReport } from './user-status.js';
import { sameTaskArea } from './router/same-area.js';
import { keptFromProviders } from './private-tasks/visibility.js';
import { isInboxProject } from './inbox-project.js';
import { experimentCache } from './experimental-cache.js';
import { OPEN_ASK_MAX_MS, askedFirst, openKey, openOn, openStatusAsks, openWordsCount } from './ask-open.js';
import { treeAround } from './task-tree-index.js';

const flag = experimentCache('asks_once_across_org');
/** The experiment, read from the config now. */
export const asksOnceOn = flag.on;

/** The whole lookup's deadline: missed, the ask goes as today. */
export const REPEAT_DEADLINE_MS = 1500;

/** A decision he answered on a card, as its thread record holds it. */
export interface HisAnswer {
  /** The node whose Threads hold the card. */
  node: string;
  threadId: string;
  title: string;
  /** The question the card asked when he answered. */
  ask: string;
  /** The id of the decision he answered, '' for one with none (never read off a card here: ask-id-words.ts), and whether the card held it for certain. */
  decision: string;
  certain: boolean;
  /** The choices it was asked with, [] for none; absent: a record too old to say, or an open ask. */
  options?: readonly string[];
  /** The choice he picked; absent when he answered in words of his own. */
  pick?: string;
  /** Words of his that pick none of the choices, which the card's task has not answered yet (org/thread-return.ts endedUnanswered). */
  unanswered?: true;
  /** Words of his own that the agent said answer the question (his-answers.ts AnsweredAsk.marked). */
  marked?: true;
  /** On the Threads of the very task that asks now (answersFor): only the same decision for certain counts (repeatLevel). */
  own?: true;
  /** His words as filed (the pressed label, or what he typed). */
  chose: string;
  at: string;
  /** The tasks the card is about (the node, and the tasks it lists): the privacy rule reads each. */
  tasks: readonly string[];
  /** Not answered: the decision waits on him there now (ask-open.ts); `chose` is empty, `at` is since when, and `threadId` is empty for a task's own question. */
  open?: true;
  /** An open card with no question of its own, known by its title: read by the model only. */
  byTitle?: true;
  /** A task's own question waiting on him: the decision id its report holds, so another decision asked there later is known apart (ask-standing.ts placeKey). */
  statusId?: string;
  /** An open place's detail as he reads it under the question (a report's ask_more, a card's reply): it names what the question is about when the question does not. Read by the model only (sessions/standing-asks.ts). */
  more?: string;
  /** An open card he put aside for now (thread-view.ts snoozedNow): it still holds its decision against another task's ask, and is no second card of its own task in front of him (ask-standing.ts sameTaskKeepers). */
  snoozed?: true;
  /** The main agent's sign-in card (human-inbox/sign-in-card.ts), with the letters it shows: a place a mark can follow, which a letter is not, so it stands here for them. Walnut writes it: it never gives way (ask-standing.ts keepersFor). */
  signIn?: readonly string[];
}

export type RepeatLevel = 'id' | 'words' | 'alike' | 'meaning';
const RANK: Record<RepeatLevel, number> = { id: 0, words: 1, alike: 2, meaning: 3 };
export interface Repeat { level: RepeatLevel; answer: HisAnswer }

/** The ask being written, as the lookup reads it. */
export interface AskWords {
  text: string; options?: readonly string[]; decisionId?: string | null;
  /** Only the same id or the same words count (a card's summary beside its question: its words share the question's). */
  exact?: boolean;
  /** `decisionId` is the asker's own word, not an id Walnut kept for it by likeness of words (StatusReport.ask_said). */
  said?: boolean;
  /** He answers it with Yes or No (no `options` then). */
  yesNo?: boolean;
  /** A wording beside the question itself (a card's title or summary): never read against the writer's own answers. */
  beside?: boolean;
  /** Only the same decision for certain counts, whoever's answer it is, as against the writer's own (a card: refuseAnsweredOnCard). */
  certain?: boolean;
}

const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
const clip = (s: string, n: number) => s.replace(/\s+/g, ' ').trim().slice(0, n);

/** What a yes or no ask offers him, by the one reading of an ask's choices (org/ask-card.ts choiceShapes; a report's is read so in sessions/decision-twins.ts). */
const YES_NO = choiceShapes([], 'yes_no').map((o) => o.label);
/** How much of the answered card's question the line carries. */
const LINE_ASK_MAX = 160;
/** How many nodes' Threads are read at once. */
const READ_BATCH = 16;

/** Per parsed thread list (readThreads shares one per node version): the answers it holds. */
const onList = new WeakMap<readonly OrgThread[], HisAnswer[]>();

/**
 * The decisions he answered on the cards of `node`'s Threads, each as org/his-answers.ts reads it, with the card it was on.
 * None that another of these cards asks him anew (stillStands). Every age: the caller reads the window. Pure; kept per list.
 */
export function answersOn(node: string, threads: readonly OrgThread[]): HisAnswer[] {
  const kept = onList.get(threads);
  if (kept) return kept;
  const all = threads.flatMap((t) => answeredAsksOn(t).map((a): HisAnswer => ({ node, threadId: t.id, title: t.title, tasks: [...new Set([node, ...(t.tasks ?? [])])], ...a, ...(picksNone(a) && endedUnanswered(t) ? { unanswered: true as const } : {}) })));
  const out = all.length ? stillStands(all, askingNow(threads)) : all;
  onList.set(threads, out);
  return out;
}

/** The answers of one task less each it asks him anew in `asking`: void, whoever is told of it. Read before any rule of who is told: a new ask one may not be told of voids it too. Pure. */
export const stillStands = (answers: readonly HisAnswer[], asking: readonly Asking[]): HisAnswer[] => answers.filter((a) => !asking.some((x) => asksAnew(x, a)));

/** The question the report `r` asks, as an asking: since that report, as a card's answer is read against it too (same-ask-tree.ts ownAskNow). Its id only when the session named it. Pure. */
const reportAsking = (r: StatusReport): Asking => ({ at: r.at, ask: r.ask, options: (r.ask_options ?? []).map((o) => o.label), ...(r.ask_said ? { id: r.ask_id } : {}) });

/** How sure, by its id or its words, `ask` repeats the answer `a`, or null. Pure. */
export function repeatLevel(ask: AskWords, a: HisAnswer): Exclude<RepeatLevel, 'meaning'> | null {
  const sameId = !!ask.decisionId && a.certain && (ask.decisionId === a.decision || (/^ask-/i.test(a.decision) && ask.decisionId.toLowerCase() === a.decision.toLowerCase()));
  // The writer's own: an id Walnut kept for it by likeness of words (ask-decision.ts) is not its word that it asks the same.
  if (sameId && (!a.own || ask.said)) return 'id';
  // Its choices too, word for word; a yes or no ask's card shows him those two.
  const exactly = !a.open && !!a.options && sameDecisionExactly({ ask: ask.text, options: ask.options?.length ? ask.options : ask.yesNo ? YES_NO : [] }, { ask: a.ask, options: a.options });
  if (a.own || ask.certain) return exactly && !ask.beside ? 'words' : null;
  // New choices that leave his out are another decision by the words, however alike the question: the model's to judge.
  if (a.open ? !openWordsCount(ask.text, a) : !exactly && !!ask.options?.length && !ask.options.some((o) => norm(o) === norm(a.pick ?? a.chose))) return null;
  if (norm(ask.text) && norm(ask.text) === norm(a.ask)) return 'words';
  return !ask.exact && sameAskText(ask.text, a.ask) ? 'alike' : null;
}

/** An answer of the last 7 days, or a decision waiting on him for at most OPEN_ASK_MAX_MS; never one dated ahead. */
function inWindow(a: HisAnswer, nowMs: number, anyAge = false): boolean {
  const at = Date.parse(a.at);
  return Number.isFinite(at) && at <= nowMs + 60_000 && (anyAge || nowMs - at <= (a.open ? OPEN_ASK_MAX_MS : ASK_ANSWER_HOLD_MS));
}

/** The answer `ask` repeats, the surest first, then the newest; none older than ASK_ANSWER_HOLD_MS. Pure. */
export function repeatIn(ask: AskWords, answers: readonly HisAnswer[], nowMs = Date.now()): Repeat | null {
  let best: Repeat | null = null;
  for (const a of answers) {
    if (!inWindow(a, nowMs)) continue;
    const level = repeatLevel(ask, a);
    if (!level) continue;
    // The surest, then one he answered before one still waiting on him, then the newest.
    if (!best || RANK[level] < RANK[best.level] || (level === best.level && (!!best.answer.open && !a.open || (!!best.answer.open === !!a.open && a.at > best.answer.at)))) best = { level, answer: a };
  }
  return best;
}

export type Projects = Record<string, Pick<ProjectRecord, 'source'>>;

/** The project of `t` syncs to an outside service (or the task itself came from one). */
function syncsOut(t: Pick<Task, 'source' | 'project'>, projects: Projects): boolean {
  if (t.source && t.source !== 'local') return true;
  if (isInboxProject(t.project)) return false;
  const name = (t.project ?? '').trim().toLowerCase();
  const key = Object.keys(projects).find((k) => k.toLowerCase() === name);
  const source = key ? projects[key]!.source : undefined;
  return !!source && source !== 'local';
}

/**
 * Whether the words of the answer's card may be told to `writer` (see the file's comment): neither
 * side under the private mark, the same area, and no task of the card in a project that syncs
 * nowhere while the writer's syncs out. A card task gone from the store is unknown: not told. Pure.
 */
export function privacyAllows(writer: Task, a: Pick<HisAnswer, 'tasks'>, byId: ReadonlyMap<string, Task>, projects: Projects): boolean {
  if (keptFromProviders(writer, projects)) return false;
  const out = syncsOut(writer, projects);
  for (const id of a.tasks) {
    const t = byId.get(id);
    if (!t || keptFromProviders(t, projects) || !sameTaskArea(writer, t)) return false;
    if (out && !syncsOut(t, projects)) return false;
  }
  return true;
}

/**
 * The answers `writer` may be told of: each on its own Threads, marked `own` (never an open ask there: that is its own to
 * keep), and another's only where the privacy rule allows (privacyAllows). `reader`: the task that writes the ask, when it
 * writes it for `writer`. Words of his that pick none of the choices never count against the task he wrote them to when it
 * asks itself, once it answered them: what it asks after is a new ask (his-answers.ts picksNone). Pure.
 */
export function answersFor(writer: Task, answers: readonly HisAnswer[], byId: ReadonlyMap<string, Task>, projects: Projects, reader = writer.id): HisAnswer[] {
  const own = (a: HisAnswer): HisAnswer[] => (a.open || (reader === writer.id && picksNone(a) && !a.unanswered) ? [] : [{ ...a, own: true }]);
  return answers.flatMap((a): HisAnswer[] => (a.node === writer.id ? own(a) : privacyAllows(writer, a, byId, projects) ? [a] : []));
}

/** The place of `a` as a refusal names it. Pure. */
const placeOf = (a: HisAnswer, title: string): TreeAsk => ({
  taskId: a.node, title, ask: a.ask, relation: 'elsewhere', ...(a.threadId ? { where: 'thread' as const, threadId: a.threadId, threadTitle: a.title } : { where: 'status' as const }),
});

/** His words in the line: a choice with a condition under it stays whole (2026-12-27: 80 characters cut the condition off). */
const HIS_WORDS_MAX = 300;

/** The line that says where he answered, what he chose, and what to do. `inTree`: a card its status may point at. `told` false: its reader may not be told the words, so it names the place by ids and the call that reads it. Pure. */
export function repeatLine(r: Repeat & { inTree?: true }, nodeTitle: string, told = true): string {
  const a = r.answer;
  const sure = r.level === 'id' || r.level === 'words';
  const byIds = told ? '' : `${a.threadId ? `on the card ${a.threadId}` : 'on the Needs you'} of ${taskNamed('', a.node)}`;
  if (a.open) {
    const where = byIds || (a.threadId ? `on the card "${clip(a.title, 60)}" (${a.threadId}) of ${clip(nodeTitle, 40)} (${a.node})` : `on the Needs you of ${clip(nodeTitle, 40)} (${a.node})`);
    const asked = `${sure ? 'The user is already asked this' : 'The user is already asked what looks like this decision'} ${where}, since ${a.at.slice(5, 16).replace('T', ' ')} UTC${told ? `: "${clip(a.ask, LINE_ASK_MAX)}"` : ` (${readsPlace(placeOf(a, ''))} reads it)`}. `;
    if (r.inTree) {
      return `${asked}If yours is that decision, however it is worded, keep FOR_USER_ASK and write ${a.threadId} in FOR_USER_ASK_SAME: he is asked it on that card alone, and you are told his answer there. `
        + 'If yours is another decision, FOR_USER_ASK_SAME is "different", and FOR_USER_ASK says how it differs.';
    }
    return asked
      + `${sure ? '' : `Read it first (${a.threadId ? 'thread' : 'task'}_get). `}If yours is that decision, do not ask it again: his answer there is yours too. Ask that task for it (task_send: it owes you a reply once he answers) and wait on that. `
      + 'If yours is another decision, ask it and say how it differs.';
  }
  // Words of his own that pick no choice are told as what he wrote, never as a choice (2026-12-27: "wait, let me think" read as
  // `he chose`), and whole enough to keep a condition he put under a choice.
  const typed = a.pick === undefined;
  return `The user ${sure ? 'already answered this' : 'answered what looks like this decision'} ${byIds || `on the card "${clip(a.title, 60)}" of ${clip(nodeTitle, 40)} (${a.node})`} at ${a.at.slice(5, 16).replace('T', ' ')} UTC${told ? `: asked "${clip(a.ask, LINE_ASK_MAX)}", ${typed ? 'he wrote' : 'he chose'} "${clip(hisChoice(a), HIS_WORDS_MAX)}"` : ` (${readsPlace(placeOf(a, ''))} reads it)`}. `
    + `${sure ? '' : 'Read that card first (thread_get). '}${typed && told
      ? 'If that decides yours, do not ask it again: act on it, only for what that card asked; if it decides nothing (he asked to wait, or asked back), ask it. '
      : 'If yours is that decision, do not ask it again: act on his choice, only for what that card asked. '}`
    + 'If yours is another step, a later occurrence of it, or one needing his own yes (outward, in his name, spending, credentials, permissions, deleting data, no undo), ask it and say how it differs.';
}

/** The once-only key of a writer and an answer: one he gave later to the same question is told anew. */
const spentKey = (writer: string, a: HisAnswer) => `${writer}:${a.threadId || a.node}:${a.open ? openKey(a) : `${a.decision}:${a.at}`}`;
/** Writer and answer pairs already refused (in memory: see the file's comment). */
const spent = new Map<string, number>();
const SPENT_MAX = 2000;
function spend(key: string): void {
  spent.set(key, Date.now());
  while (spent.size > SPENT_MAX) spent.delete(spent.keys().next().value as string);
}

async function withDeadline<T>(p: Promise<T>, ms: number): Promise<T | null> {
  if (ms <= 0) { p.catch(() => {}); return null; }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); timer.unref?.(); });
  try { return await Promise.race([p, late]); } finally { if (timer) clearTimeout(timer); }
}

/** What the lookup found, with what the line needs. `inTree`: a card on the Threads above the writer. */
export interface RepeatFound extends Repeat { nodeTitle: string; writer: Task; inTree?: true }

/** A place among the tree's cards (Lookup.tree). */
const treeKey = (node: string, threadId: string | undefined) => `${node}|${threadId ?? ''}`;

/** The writer, the answers it may be told of and its own open asks, as the store and the thread records hold them now. */
interface Lookup {
  writer: Task; answers: HisAnswer[]; own: HisAnswer[]; byId: ReadonlyMap<string, Task>;
  /** The cards waiting on him on the Threads above the writer, the nearest task's first (treeKey to its place in that order); none at the op doors. */
  tree: ReadonlyMap<string, number>;
}

/**
 * The decision he answered in the last 7 days that `ask` from `writerId` repeats, or null: the
 * experiment off, a private writer, nothing found, or the deadline (REPEAT_DEADLINE_MS) missed.
 * `everything`: the store's rows the caller holds. `standing`: the ask the task already shows, written
 * again, or a card's: his answers by id and words only, and never an open ask of another place. `tree`: the cards on
 * the Threads above the writer are read too, whatever they list. Never throws.
 */
export async function repeatOf(
  writerId: string, ask: AskWords | readonly AskWords[], opts: { everything?: readonly Task[]; deadlineMs?: number; nowMs?: number; standing?: boolean; tree?: boolean; /** The task that writes the ask, when it is not `writerId`. */ reader?: string } = {},
): Promise<RepeatFound | null> {
  const list: readonly AskWords[] = Array.isArray(ask) ? (ask as readonly AskWords[]) : [ask as AskWords];
  const asks = list.filter((a) => !!a.text?.trim());
  if (!asks.length) return null;
  try {
    if (!(await asksOnceOn())) return null;
    const started = Date.now();
    const ms = opts.deadlineMs ?? REPEAT_DEADLINE_MS;
    const read = await withDeadline(lookup(writerId, opts), ms);
    if (!read) {
      if (Date.now() - started >= ms) log.task.warn('ask-repeat: degraded, the lookup missed its deadline', { taskId: writerId, ms: Date.now() - started });
      return null;
    }
    // The surest over every wording the write carries (a card's title and its question), the first wording on a tie.
    // The one that asked first keeps its ask: no open ask of another place is held against it.
    const texts = asks.map((a) => a.text);
    const ids = asks.map((a) => a.decisionId).filter((id): id is string => !!id);
    const answers = read.answers.filter((a) => !a.open || (!opts.standing && !askedFirst(texts, read.own, a, ids)));
    let hit: Repeat | null = null;
    for (const a of asks) {
      const r = repeatIn(a, answers, opts.nowMs);
      if (r && (!hit || RANK[r.level] < RANK[hit.level])) hit = r;
    }
    if (!hit && !opts.standing) hit = await repeatByMeaning({ ...read, answers }, asks, opts.nowMs);
    if (!hit) return null;
    const inTree = !!hit.answer.open && read.tree.has(treeKey(hit.answer.node, hit.answer.threadId));
    return { ...hit, nodeTitle: read.byId.get(hit.answer.node)?.title ?? hit.answer.node, writer: read.writer, ...(inTree ? { inTree } : {}) };
  } catch (err) {
    log.task.warn('ask-repeat: degraded, the lookup failed', { taskId: writerId, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/**
 * Every decision he answered on a card and every decision waiting on him now, as the thread records
 * of every node and the store hold them: the one read both the lookup of a write and the pass over
 * the asks already in front of him (ask-standing.ts) take, so a new kind of place joins both at once.
 */
async function readPlaces(everything: readonly Task[]): Promise<HisAnswer[]> {
  const { threadTaskIds, readThreads } = await import('./org/threads-store.js');
  const nodes = await threadTaskIds();
  const found: HisAnswer[] = [];
  const { asksOwn } = await import('./org/card-decision.js');
  const { askThreadsServed } = await import('./org/ask-threads.js');
  const byId = tasksByIdOf(everything);
  // A few nodes at a time: a cold read of every node's file never opens them all at once.
  // A card waits on him only where he is shown it: a task that keeps no Threads of its own shows its ask threads alone
  // (2026-12-27: a hidden card of the task above turned the question of the task below away, and nobody asked him).
  for (let i = 0; i < nodes.length; i += READ_BATCH) {
    const part = await Promise.all(nodes.slice(i, i + READ_BATCH).map((n) => readThreads(n).then((f) => [...answersOn(n, f.threads), ...openOn(n, askThreadsServed(byId.get(n), f.threads))]).catch(() => [] as HisAnswer[])));
    found.push(...part.flat());
  }
  // One its own report asks him anew is void too, also in the turn that wrote it, before his Needs you shows it.
  const standing = found.filter((a) => { const r = byId.get(a.node)?.status_report; return !!a.open || !asksOwn(r) || stillStands([a], [reportAsking(r)]).length > 0; });
  return [...standing, ...openStatusAsks(everything)];
}

/** An open ask counts while its task is at work. */
const atWorkIn = (byId: ReadonlyMap<string, Task>) => (id: string): boolean => { const t = byId.get(id); return !!t && t.phase !== 'COMPLETE' && t.status !== 'done'; };

async function lookup(writerId: string, opts: { everything?: readonly Task[]; tree?: boolean; reader?: string }): Promise<Lookup | null> {
  const { taskStoreSnapshot, getStoreProjects } = await import('./task-manager.js');
  const everything = opts.everything ?? await taskStoreSnapshot();
  const byId = tasksByIdOf(everything);
  const writer = byId.get(writerId);
  if (!writer) return null;
  const projects = await getStoreProjects();
  // Told by the one rule of a card's words already (sessions/card-end.ts mayBeToldIn): a team reads its own cards, whatever private mark they or it carry.
  const cards = opts.tree ? await (await import('./same-ask-meaning.js')).treeThreadAsksOf(writerId, everything) : [];
  // A writer under the private mark reads its own answers and those cards alone: answersFor lets nothing else through.
  const found = await readPlaces(everything);
  const own: HisAnswer[] = [];
  for (const a of found) if (a.open && a.node === writerId) own.push(a);
  const tree = new Map(cards.map((c, i) => [treeKey(c.taskId, c.threadId), i] as const));
  // An open ask counts while its task is at work; never a card about the writer itself (its ask, retold
  // above it: the pass of ask-standing.ts has that card give way), but for the ones on the Threads above it
  // that asked before it does; and a status question of the writer's
  // own tree is same-ask-tree.ts's to refuse and fold.
  const near = new Set(treeAround(writerId, everything).map((r) => r.task.id));
  const atWork = atWorkIn(byId);
  const counts = (a: HisAnswer) => !a.open || (atWork(a.node) && (!a.tasks.includes(writerId) || tree.has(treeKey(a.node, a.threadId))) && (!!a.threadId || !near.has(a.node)));
  const inTree = (a: HisAnswer) => !!a.open && tree.has(treeKey(a.node, a.threadId)) && counts(a);
  const told = answersFor(writer, found.filter(counts), byId, projects, opts.reader), has = new Set(told);
  return { writer, answers: [...told, ...found.filter((a) => inTree(a) && !has.has(a))], own, byId, tree };
}

/** The decisions waiting on him now, everywhere, with what the pass over them reads (ask-standing.ts). */
export interface OpenNow { open: HisAnswer[]; byId: ReadonlyMap<string, Task>; projects: Projects; everything: readonly Task[] }

/**
 * Every decision waiting on him now, of a task at work, or null while the experiment is off. Of any
 * age: a card that has waited longer than OPEN_ASK_MAX_MS holds nothing against a new write, but he
 * still sees it. No deadline: nothing waits on it (a pass on a clock, never a write).
 */
export async function openAsksNow(nowMs = Date.now()): Promise<OpenNow | null> {
  if (!(await asksOnceOn())) return null;
  const { taskStoreSnapshot, getStoreProjects } = await import('./task-manager.js');
  const everything = await taskStoreSnapshot();
  const byId = tasksByIdOf(everything);
  const atWork = atWorkIn(byId);
  const open = (await readPlaces(everything)).filter((a) => a.open && inWindow(a, nowMs, true) && atWork(a.node));
  return { open, byId, projects: await getStoreProjects(), everything };
}

/**
 * The answers the model reads for `asks`: those of the last 7 days that share the most content words
 * with them (same-ask.ts askWords: CJK by pairs), then the newest, at most `max`. Pure.
 * `anyAge`: of any age (the asks in front of him now, ask-standing.ts: an old card is still shown).
 */
export function meaningCandidates(asks: readonly AskWords[], answers: readonly HisAnswer[], max: number, nowMs = Date.now(), anyAge = false): HisAnswer[] {
  const words = new Set(asks.flatMap((a) => askWords(a.text)));
  return answers
    .filter((a) => inWindow(a, nowMs, anyAge))
    .map((a) => ({ a, shared: new Set(askWords(`${a.title}\n${a.ask}\n${a.chose}`).filter((w) => words.has(w))).size }))
    // No word in common: not listed, so an ask about something he answered nothing on costs no model call.
    .filter((x) => x.shared > 0)
    .sort((x, y) => y.shared - x.shared || (x.a.at < y.a.at ? 1 : x.a.at > y.a.at ? -1 : 0))
    .slice(0, max).map((x) => x.a);
}

/**
 * The decision the fast model says `asks` asks again in other words (same-ask-meaning.ts), or null:
 * one he answered first (its list and rule), then one waiting on him now (the rule for open requests).
 */
async function repeatByMeaning(all: Lookup, asks: readonly AskWords[], nowMs?: number): Promise<Repeat | null> {
  // Never one of the writer's own: a later question of a task that only resembles one he answered it is its own business.
  const read = { ...all, answers: all.answers.filter((a) => !a.own) };
  const { meaningCheckOn, sameAskByMeaning, MEANING_LIST_MAX } = await import('./same-ask-meaning.js');
  if (!read.answers.length || !(await meaningCheckOn())) return null;
  const choices = asks.find((a) => a.options?.length)?.options;
  // The new ask as he would see it: its wordings, then its choices (new choices can make it another decision).
  const words = [...asks.map((a) => a.text), ...(choices?.length ? [`Choices: ${choices.join('; ')}`] : [])].join('\n');
  for (const open of [false, true]) {
    // The cards above it first, of any age and with no word in common (as the op doors list them); then the rest by words.
    const rank = (a: HisAnswer) => (open ? read.tree.get(treeKey(a.node, a.threadId)) : undefined);
    const above = read.answers.filter((a) => !!a.open === open && rank(a) !== undefined).sort((x, y) => rank(x)! - rank(y)!).slice(0, MEANING_LIST_MAX);
    const cands = [...above, ...meaningCandidates(asks, read.answers.filter((a) => !!a.open === open && !above.includes(a)), MEANING_LIST_MAX, nowMs)];
    // Neither takes the other's place: past what one call lists, the rest is read in a second one.
    for (let i = 0; i < cands.length; i += MEANING_LIST_MAX) {
      const listed = cands.slice(i, i + MEANING_LIST_MAX);
      const list: TreeAsk[] = listed.map((a) => ({
        taskId: a.node, title: read.byId.get(a.node)?.title ?? a.node, ask: a.ask, ...(a.threadId ? { where: 'thread' as const, threadId: a.threadId, threadTitle: a.title } : { where: 'status' as const }), at: a.at, relation: 'elsewhere',
        ...(open ? {} : { answered: a.chose }),
        // What he reads under an open question names what it is about when its headline does not.
        ...(a.more ? { detail: a.more } : {}),
      }));
      const hit = await sameAskByMeaning(read.writer.id, words, list);
      const answer = hit && listed.find((a) => a.node === hit.taskId && (a.threadId || undefined) === hit.threadId);
      if (answer) return { level: 'meaning', answer };
    }
  }
  return null;
}

/**
 * The op doors' part (same-ask-tree.ts refuseSameAsk, after its other checks): a decision he answered
 * asked again is refused once, naming where he answered and what he chose; the same write again goes
 * through. `standing`: the ask the task already shows, written again, is never sent to the model.
 * Throws only the SameAskError.
 */
export async function refuseRepeat(
  taskId: string, text: string, what: AskOutlet, decision: AnswerDecision | null | undefined, everything: readonly Task[],
  /** The other wordings of the write (a letter's items, a card's title, question and summary), one per line. */
  more: readonly string[] = [],
  standing = false,
  /** The task that reads the refusal, when it is not `taskId` (refuseSameAsk). */
  readerId = taskId,
): Promise<void> {
  const options = (decision?.card?.options ?? decision?.options ?? []).map((o) => (typeof o === 'string' ? o : (o as { label?: unknown })?.label)).filter((o): o is string => typeof o === 'string');
  // The question itself: `text`, or the one of the card `text` is the title of.
  const question = decision?.card?.ask?.trim() || text.trim();
  const texts = [...new Set([text, question, ...more.flatMap((m) => m.split('\n'))].map((x) => x.trim()).filter(Boolean))].slice(0, 6);
  // The write's own ask, and each other wording that is a question, by any level; any other wording
  // (a summary, a reply) by the same words only: a summary shares most words of the question it explains.
  const found = await repeatOf(taskId, texts.map((t, i) => ({
    text: t, ...(options.length ? { options } : {}), ...(decision?.kind === 'yes_no' ? { yesNo: true } : {}), ...(t === question ? {} : { beside: true }),
    decisionId: i === 0 ? decision?.id ?? null : null, ...(decision?.said ? { said: true } : {}), ...(i > 0 && !asksBack(t) ? { exact: true } : {}),
  })), { everything, standing, reader: readerId });
  if (!found) return refuseAfterEnd(taskId, texts, what, everything, readerId);
  await refuseFound(taskId, found, outletVerb(what), what, everything, readerId);
}

/** The refusal of `found`, once per reader and answer. `verb`: how it starts. Throws only the SameAskError. */
async function refuseFound(taskId: string, found: RepeatFound, verb: string, what: AskOutlet | 'card', everything: readonly Task[], readerId: string): Promise<void> {
  const key = spentKey(readerId, found.answer);
  // An answer of his is told once. A decision still in front of him is refused each time, whatever the
  // turn-end door spent, until the write says how it differs (same_ask_reason: refuseSameAsk never comes here with one).
  const open = !!found.answer.open;
  if (!open && spent.has(key)) { log.task.info('ask-repeat: asked again after it was refused, let through', { taskId, threadId: found.answer.threadId, what }); await followHisPick(taskId, found.answer, false); return; }
  if (!open) { spend(key); await followHisPick(taskId, found.answer, true); }
  // Told to leave the decision to that place: told again when that place stops asking it (sessions/standing-asks.ts).
  else await followPlace(taskId, found.answer);
  log.task.info(open ? 'ask-repeat: refused, it waits on him elsewhere already' : 'ask-repeat: refused once, he answered it already', { taskId, node: found.answer.node, threadId: found.answer.threadId, level: found.level, what });
  const tail = open ? `To ask it all the same, send it again with same_ask_reason: one line (at least ${SAME_ASK_REASON_MIN} characters) saying how your decision differs from that one.` : 'Sent again as it is, it goes through.';
  // The lookup asked what `taskId` may be told; another task that reads this is asked for itself.
  const told = readerId === taskId || await (await import('./same-ask-tree.js')).toldTo(readerId, everything)({ taskId: found.answer.node, lists: found.answer.tasks });
  const place: TreeAsk = { ...placeOf(found.answer, found.nodeTitle), ...(found.level === 'meaning' ? { byMeaning: true } : {}) };
  throw new SameAskError(`${verb}: ${repeatLine(found, found.nodeTitle, told)} ${tail}`, told ? place : askByIds(place));
}

/** The once-only key each card refusal spent (refusalUnread). */
const spentBy = new WeakMap<object, string>();
/** Nobody read the refusal `err` of a card (a held reply's line is tried early, then again at its turn's end, which tells it: org/reply-held-decision.ts): it is not the one told. */
export function refusalUnread(err: unknown): void {
  const key = err instanceof Error ? spentBy.get(err) : undefined;
  if (key) spent.delete(key);
}

/**
 * The card door's part (see the file's comment): `card`, as a write of `by` puts it before him on `taskId`'s Threads, asks word
 * for word, choices too, what he answered: refused once (409 `same_ask`), the same write again goes through, as one with
 * `same_ask_reason` does at once. Throws only that ThreadError.
 */
// `input`: what a new card's caller sent (OpenThreadInput.same_ask_reason); a card's update takes no reason and hands none.
export async function refuseAnsweredOnCard(taskId: string, card: OrgThread, by: ThreadWriter, input: { same_ask_reason?: unknown } = {}, waiting?: OrgThread): Promise<void> {
  if (by === 'human' || sameAskReasonOf(input)) return;
  const asks = threadWords(card);
  // `waiting`: the card as it already waits on him. New words under the question it has put nothing new before him.
  if (waiting && sameDecisionExactly(threadWords(waiting), asks)) return;
  // The task that writes reads it, which is not always the one these Threads are of.
  const readerId = writerTask(by) ?? taskId;
  // The open route takes no `ask`, so a new card's question is often its title.
  const found = await repeatOf(taskId, { text: asks.ask?.trim() || card.title, options: asks.options, certain: true }, { standing: true, reader: readerId });
  if (!found) return;
  const { taskStoreSnapshot } = await import('./task-manager.js');
  await refuseFound(taskId, found, 'Not handed to the user', 'card', await taskStoreSnapshot(), readerId).catch((err) => {
    if (!(err instanceof SameAskError)) throw err;
    const refused = new ThreadError('same_ask', 409, err.message);
    spentBy.set(refused, spentKey(readerId, found.answer));
    throw refused;
  });
}

/**
 * No place holds the decision now, but the place this writer left it to ended with words of his (his
 * choice, or words typed there or in that task's chat: sessions/standing-asks.ts): refused once,
 * naming where to read; the same write again goes through. Throws only the SameAskError.
 * The mark says what `taskId` may be told, and not which tasks that place lists: another reader (`readerId`) is told its
 * ids alone, unless the place is its own.
 */
async function refuseAfterEnd(taskId: string, texts: readonly string[], what: AskOutlet, everything: readonly Task[], readerId: string): Promise<void> {
  const self = everything.find((t) => t.id === taskId);
  if (!self?.standing_asks?.length) return;
  let hit: { line: string; ask: TreeAsk } | null = null;
  try {
    const m = await import('./sessions/standing-ended-mark.js');
    const ended = m.endedMarkFor(self, texts);
    if (!ended?.node) return;
    const { chose: _his, ...ids } = ended, mark = readerId === taskId || readerId === ended.node ? ended : { ...ids, quiet: true as const };
    await m.markAskedAgain(taskId, mark);
    const title = everything.find((t) => t.id === ended.node)?.title ?? ended.node;
    hit = {
      line: m.endedMarkLine(mark, title),
      ask: {
        taskId: ended.node, title: mark.quiet ? ended.node : title, ask: mark.quiet ? '' : mark.said ?? '', relation: 'elsewhere',
        ...(mark.threadId ? { where: 'thread' as const, threadId: mark.threadId, threadTitle: '' } : { where: 'status' as const }),
      },
    };
    log.task.info('ask-repeat: refused once, the place it left the decision to ended with his words', { taskId, node: mark.node, threadId: mark.threadId ?? null, how: mark.how, what });
  } catch (err) {
    log.task.debug('ask-repeat: the ended marks were not read', { taskId, error: err instanceof Error ? err.message : String(err) });
    return;
  }
  throw new SameAskError(`${outletVerb(what)}: ${hit.line} Sent again as it is, it goes through.`, hit.ask);
}

/** The writer was told what he chose on that card (`holds`), and hears another pick of his there (sessions/pick-follow.ts); or its ask went through all the same: its decision is another one. Never throws. */
async function followHisPick(taskId: string, a: HisAnswer, holds: boolean): Promise<void> {
  // On its own card another pick of his reaches it as his message.
  if (a.own) return;
  const m = await import('./sessions/pick-follow.js');
  await (holds ? m.followPick(taskId, { node: a.node, threadId: a.threadId, at: a.at, decision: a.decision, ask: askKey(a.ask) }) : m.endPick(taskId, a.node, a.threadId, a.decision));
}

/**
 * Whether the writer was told before of that place, which asks him still, or of that answer of his: by the
 * task's own record (the place it follows, the pick it was told), which a restart keeps and `spent` does not.
 * A session that wakes on a clock asks the same at each turn end: after every restart it was told again of a
 * card it already waits on. Never throws.
 */
async function heardBefore(taskId: string, a: HisAnswer): Promise<boolean> {
  try {
    if (a.open) {
      const [{ getTask }, { placeKey }] = await Promise.all([import('./task-manager.js'), import('./ask-standing.js')]);
      return !!(await getTask(taskId)).standing_asks?.some((m) => m.with === placeKey(a) && !m.ended);
    }
    return !a.own && !!a.threadId && await (await import('./sessions/pick-follow.js')).heardPick(taskId, { node: a.node, threadId: a.threadId, at: a.at, decision: a.decision });
  } catch (err) {
    log.task.debug('ask-repeat: what the writer was told before is not read', { taskId, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

/** The writer follows the place it was told asks its decision already (sessions/standing-asks.ts followed). Never throws. */
async function followPlace(taskId: string, a: HisAnswer): Promise<void> {
  try {
    await (await import('./sessions/standing-asks.js')).followed(taskId, a);
  } catch (err) {
    log.task.debug('ask-repeat: the place the writer gave way to is not followed', { taskId, error: err instanceof Error ? err.message : String(err) });
  }
}

/** The status question asked again after a new ask that repeats a decision he answered. `byName`: `line` says what to write in each case (repeatLine `inTree`), so nothing else is said to do with the ask. */
export function repeatAskRetry(prompt: string, line: string, firstLines = '', byName = false): string {
  const lines = firstLines.split('\n').filter((l) => /^\s*FOR_USER_[A-Z_]+:/.test(l)).join('\n').slice(0, 4_000);
  return `${prompt}\n\nYour FOR_USER_ASK is not shown to the user yet. ${line} Answer every line again, the same as before except `
    + `${byName ? 'these two' : 'the ask: leave it out (with the state that is true without it) when that covers it, or keep it when it is another decision (kept, it is shown)'}.${lines ? `\nYour answer was:\n${lines}` : ''}`;
}

/**
 * What an answer to repeatAskRetry says in FOR_USER_ASK_SAME though it left its question out or cut it short
 * (`read` then holds no ask, so no place): the one of `cards` it names, or `apart`, its word that it is none
 * of them (wordOnAll). Neither when it asks one. Pure.
 */
export function sameWordAlone(answer: string, read: Pick<StatusReport, 'ask'> | null, cards: readonly string[]): { card?: string; apart?: 'different' | 'none' } {
  const line = read?.ask ? '' : markerRe('FOR_USER_ASK_SAME', 'm').exec(answer)?.[1]?.toLowerCase() ?? '';
  const apart = wordOnAll(line);
  const card = apart ? undefined : cards.find((id) => line.includes(id));
  return { ...(card ? { card } : {}), ...(apart ? { apart } : {}) };
}

/** The answer still asks him, but its question is not there to read: left out, or its kind cut short. Pure. */
export const unsaidAsk = (read: Pick<StatusReport, 'state' | 'ask' | 'kindless_ask'> | null): boolean =>
  !!read && !read.ask?.trim() && (read.state === 'needs' || read.kindless_ask === true);

/**
 * The session hears, in its conversation, where he answered the ask it left out when asked again: a
 * status question to a native session is a side question, which never enters its conversation, so
 * without this it would not know his choice nor act on it. A Walnut note that starts a turn while its
 * CLI is alive (sessions/ask-answer.ts noteToLiveSession); else a line on its next message. Never throws.
 */
async function tellAnswered(taskId: string, sessionId: string, ask: string, line: string, key: string, open = false): Promise<'sent' | 'riding' | 'none'> {
  const body = `At the end of your last turn you asked the user: "${clip(ask, 200)}". It is not on him: asked your status again, you left it out. ${line}`;
  try {
    const [{ getTask }, { noteToLiveSession }] = await Promise.all([import('./task-manager.js'), import('./sessions/ask-answer.js')]);
    const self = await getTask(taskId).catch(() => null);
    if (self && await noteToLiveSession(self, open ? 'the user is already asked what your turn asked' : 'the user already answered what your turn asked', body)) return 'sent';
    const { rideLine } = await import('./sessions/status-riding.js');
    return rideLine(sessionId, `ask-repeat:${key}`, `- ${body}`) ? 'riding' : 'none';
  } catch (err) {
    log.session.warn('ask-repeat: the session was not told where he answered', { taskId, sessionId, error: err instanceof Error ? err.message : String(err) });
    return 'none';
  }
}

/** Where its ask waits, for a session that pointed it at a card in a side question: a line on its next message, while the stored report points there (sessions/waits-on-card.ts). */
async function tellPointed(taskId: string, sessionId: string, ask: string, found: RepeatFound): Promise<void> {
  const { rideWaitsOn } = await import('./sessions/waits-on-card.js');
  await rideWaitsOn(sessionId, taskId, found.answer.threadId, `- Your ask to the user "${clip(ask, 160)}" waits on the card "${clip(found.answer.title, 60)}" (${found.answer.threadId}) of ${clip(found.nodeTitle, 40)} (${found.answer.node}), which you named as the same decision: he answers it there, and you are told his answer.`);
}

/** Whether `card` is one of the task's own cards, by the id it has now; undefined: its Threads could not be read. */
export async function isOwnCard(taskId: string, card: string): Promise<boolean | undefined> {
  const { readThreads } = await import('./org/threads-store.js');
  const mine = await readThreads(taskId).catch(() => null);
  return mine ? mine.threads.some((t) => t.id === threadIdNow(mine, card)) : undefined;
}

/**
 * The turn-end door's part (see the file's comment): the report to keep, with the second answer's
 * own text (`lines`) when that one is kept; or null: the answer is not stored (it was asked for while a turn
 * runs, or a turn started meanwhile, and its ask repeats a decision he answered: that turn's own end
 * is asked, and checked). `prev`: the report the task holds; its ask said again is read by id and
 * words only, as at the op doors (he may have answered elsewhere since it was put up). One more
 * question at most, once per writer and answer (the key the op doors spend too: the session heard
 * it in its conversation, or its ask is shown); never throws.
 */
export async function askAgainIfRepeat<R extends StatusReport>(opts: {
  sessionId: string; taskId: string; report: R;
  /** The lines of the answer `report` was read from (a rewrite's own, when one was kept). */
  answer: string; prompt: string; prev?: Pick<StatusReport, 'state' | 'ask' | 'ask_id' | 'decision_owner'> | null;
  ask: (prompt: string) => Promise<string>; read: (answer: string) => R | null;
  /** The answer was asked for while a turn runs (a watch). */
  midTurn?: boolean;
  /** A new turn started meanwhile. */
  turnRunning?: () => boolean;
  /** The status question is asked in the session's own conversation (an ACP engine): it heard the line there. */
  inConversation?: boolean;
}): Promise<{ report: R; lines?: string; /** Run once the report is stored: tells the session what the side question could not. */ after?: () => Promise<void> } | null> {
  const r = opts.report;
  const keep = { report: r };
  try {
    if (r.state !== 'needs' || !r.ask?.trim()) return keep;
    // One it left to a card is not one he is shown: said again with no card named, it is read against the open places as a new one.
    const left = !!opts.prev?.decision_owner?.thread && !opts.prev.decision_owner.apart;
    // Nor is one that names a card of another task now: he may have answered that card since it asked.
    const standing = opts.prev?.state === 'needs' && askKey(opts.prev.ask) === askKey(r.ask) && !left
      && (!THREAD_ID_RE.test(r.same_as ?? '') || !!await isOwnCard(opts.taskId, r.same_as!.toLowerCase()));
    const options = (r.ask_options ?? []).map((o) => o.label).filter((o): o is string => typeof o === 'string' && !!o.trim());
    const found = await repeatOf(opts.taskId, [
      // Read off the session's lines, not stamped yet: an id here is the session's own word (ask-decision.ts).
      { text: r.ask, ...(options.length ? { options } : {}), ...(r.ask_kind === 'yes_no' ? { yesNo: true } : {}), decisionId: r.ask_id ?? null, said: true },
      ...(r.ask_more?.trim() ? [{ text: r.ask_more, exact: true as const, beside: true }] : []),
    ], { standing, tree: !r.same_as });
    // It names that very place already, which asks him still: nothing to ask it about. One he answered there meanwhile is told like any other.
    if (!found || (found.answer.open && r.same_as && [found.answer.threadId, found.answer.node].includes(r.same_as))) return keep;
    const key = spentKey(opts.taskId, found.answer);
    if (spent.has(key)) { if (!found.answer.open) await followHisPick(opts.taskId, found.answer, false); return keep; }
    if (opts.midTurn || opts.turnRunning?.()) {
      log.session.info('ask-repeat: a status answer given while a turn runs asks a decision he answered, not stored', { taskId: opts.taskId, sessionId: opts.sessionId, node: found.answer.node, threadId: found.answer.threadId, level: found.level });
      return null;
    }
    spend(key);
    const line = repeatLine(found, found.nodeTitle);
    const again = (await opts.ask(repeatAskRetry(opts.prompt, line, opts.answer, !!found.inTree)).catch(() => '')).trim();
    // A turn started while it was asked: nothing is stored and nothing is spent, that turn's own end is asked.
    if (opts.turnRunning?.()) {
      spent.delete(key);
      log.session.info('ask-repeat: a turn started while the status was asked again, not stored', { taskId: opts.taskId, sessionId: opts.sessionId });
      return null;
    }
    const said = again ? opts.read(again) : null;
    const card = found.inTree ? found.answer.threadId : '';
    const word = sameWordAlone(again, said, card ? [card] : []);
    const pointed = !!card && (said?.same_as === card || word.card === card);
    // It says it is another decision, its question left out or cut short: the one it asked first stands.
    const apart = !pointed && !!word.apart && unsaidAsk(said);
    // It asks it still, only its kind cannot be read, and says nothing of the card: nobody read the two as one, so the one it asked first stands too.
    // Beside a card above it, so with its question left out: only told of an answer of his is it asked to leave that out.
    const unread = !pointed && (!!said?.kindless_ask || (!!found.inTree && unsaidAsk(said)));
    // Its word on the card counts though its answer left the question out: that is then the one it asked first.
    const reread: R | null = pointed && !said?.ask ? { ...r, same_as: card } : said;
    const stillAsks = !!reread && reread.state === 'needs' && !!reread.ask?.trim();
    // The second answer leaves the ask out, keeps it, or asks it in words that say how it differs.
    const adopted = apart || unread ? null : reread;
    log.session.info('ask-repeat: the status answer asks a decision he answered, asked once more', {
      taskId: opts.taskId, sessionId: opts.sessionId, node: found.answer.node, threadId: found.answer.threadId, level: found.level, standing, kept: pointed ? 'the card it points at' : adopted ? (stillAsks ? 'the ask' : 'no ask') : 'the first answer',
    });
    if (!adopted) return apart && word.apart === 'different' && !r.same_as ? { report: { ...r, ask_distinct: true } } : keep;
    if (pointed) {
      // One decision, not an ask kept beside the card: said again later with no card named, it is asked about again.
      spent.delete(key);
      const after = async () => { await tellPointed(opts.taskId, opts.sessionId, r.ask!, found); };
      return { report: adopted, ...(said?.ask ? { lines: again } : {}), ...(opts.inConversation ? {} : { after }) };
    }
    // It left the ask out: a native session heard that only in a side question, so it is told in its
    // conversation, once the report is stored (the turn that note starts reads the stored status).
    // Its status is put right each time; told once of that place or answer, it hears it no second time.
    const tells = !stillAsks && !opts.inConversation && !(await heardBefore(opts.taskId, found.answer));
    if (!stillAsks && !opts.inConversation && !tells) log.session.info('ask-repeat: the task was told of that place or answer before, not told again', { taskId: opts.taskId, sessionId: opts.sessionId, node: found.answer.node, threadId: found.answer.threadId, open: !!found.answer.open });
    // Said there, it fills in no status line: what to do about a card above is what is done about any other place.
    const there = found.inTree ? repeatLine({ ...found, inTree: undefined }, found.nodeTitle) : line;
    if (!stillAsks && !found.answer.open) await followHisPick(opts.taskId, found.answer, true);
    // It left its ask to a place that asks it now: told again when that place stops asking it.
    if (!stillAsks && found.answer.open) await followPlace(opts.taskId, found.answer);
    // Told where he answered it, it left it out: the question the task's report asked before is over for that (open-ask-kept.ts).
    const same = opts.prev?.state === 'needs' && (askKey(opts.prev.ask) === askKey(r.ask) || (!!opts.prev.ask_id && opts.prev.ask_id === r.ask_id));
    const over = !stillAsks && same && !adopted.close_why ? { close_why: `${found.answer.open ? 'It is asked on the card' : 'You answered it on the card'} "${clip(found.answer.title, 60)}".` } : {};
    return { report: { ...adopted, ...over }, lines: again, ...(tells ? { after: async () => { await tellAnswered(opts.taskId, opts.sessionId, r.ask!, there, key, !!found.answer.open); } } : {}) };
  } catch (err) {
    log.session.debug('ask-repeat: the turn-end check failed, the answer is kept', { taskId: opts.taskId, error: err instanceof Error ? err.message : String(err) });
    return keep;
  }
}

/** Tests: forget what was refused. */
export function __resetAskRepeat(): void {
  spent.clear();
}
