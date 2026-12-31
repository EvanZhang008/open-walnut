/**
 * A write that asks a decision he answered in the last 7 days is told so, whoever
 * writes it and wherever he answered (experiment asks_once_across_org): an
 * option chosen on one card must keep other places from asking the same thing again. What he pressed, and words of his the task
 * marked as the answer, stand, and so does his close of the card that asked it: that question is refused every time, unless the write says which term of it changed (answerStands).
 *
 * Only the id counts, and only when both hold it for certain: the writer named it itself
 * (StatusReport.ask_said, or the FOR_USER_ASK_ID line of its status answer) and his card held it for certain
 * (ask-id-words.ts). Between two tasks words are never compared, by code or by a model: equal or similar
 * words can belong to different decisions, so a comparison refuses questions that were never answered,
 * and extra rules for missed cases only add more such refusals. A question that says word for word what he answered on another task's card, with no id, is written: he may be asked twice.
 * A task's own question with no id is the one he answered only in the very same words (same-ask.ts askedInWords), other choices or
 * not. What helps a task not to ask
 * again is its status question, which lists what he is asked already (same-ask-tree.ts sameAskQuestionFor)
 * and, once, what he answered (recent-answers.ts).
 *
 * His answer is read from the thread records the readers already share (threads-store.ts readThreads:
 * one parse per node per version), never copied into a store of its own, and by one reader
 * (org/his-answers.ts): the message that asked keeps the question, its choices, the decision's id, what
 * he picked and when. So it counts wherever he answered (his press from a lead's view, a click on the
 * task's own Threads), and through the agent's answer, the task's next report and another question on
 * that card. What is no answer of his (asked again since, he asked back, taken back) is said there; one its
 * task asks him anew, on another of its cards or in its report, is void while that waits (stillStands).
 * Not read, because no record holds it: an answer he typed in the task's own chat. A reply in free words that
 * picks none of the choices settles nothing: the task it was written to is told those words once, and the same
 * write again goes through (answersFor).
 *
 * The op doors (refuseSameAsk: a report, a letter, a Board choice) refuse such a write (409
 * `same_ask`) naming where he answered, the question that card asked and what he chose. One with `same_ask_reason`
 * goes through at once (a decision whose terms changed). For an answer that stands that is the only way: let through when
 * sent again, what he had answered would wait on him once more. Words of his that neither pick a choice nor
 * were marked are told once, and the same write again goes through, for good for that writer and that answer. Only a report carries an id or words to this check.
 * The turn-end door (sessions/status-question.ts, a task's status answer and an org node's question in
 * its chat alike) cannot refuse, the session's words at its turn end are its report. So the session is
 * asked the status lines once more with the same line (askAgainIfRepeat), and its second answer is kept: no ask when his answer covers
 * it, an ask when it is another decision. The question whose answer stands is taken off that answer unless it says what is new about it (FOR_USER_ASK_NEW). That question is a side question for a native
 * session and never enters its conversation, so a session that left the ask out is then told in its
 * conversation where he answered, once its report is stored (a Walnut note that starts a turn while
 * its CLI is alive, else a line on its next message; never an engine asked in its own conversation):
 * it carries on with his choice. No question he has not answered is dropped: a second answer that does not parse, or asks in
 * words he could not read on their own, keeps the first. An answer given while a turn runs (a watch, or a turn started
 * meanwhile) that names such a decision is not stored: that turn's own end is asked. The summary
 * fallback of a session that cannot be asked a status question (session-hooks/builtins.ts) is not wired.
 *
 * Privacy, on the lookup's inputs before any text is built (privacyAllows): a task the private mark
 * covers (private-tasks/visibility.ts keptFromProviders: any sync_hold, or a local task in a project
 * that syncs) is never an asker that is told and never a place whose words are told (here, at the write
 * alone: a note about a card also tells the tasks of its own project, sessions/card-end.ts mayBeToldIn); words never
 * cross from a task in a project that syncs nowhere into a task in a project that syncs to an outside
 * service; and never across areas (router/same-area.ts). The writer's own Threads need none of it while the
 * writer reads the refusal; where another task does (a choice on its Board about this one, a report it
 * writes for it), that task is told the words by the rule of a card's words (same-ask-tree.ts toldTo), else the
 * ids and the call that reads them, and the once-only count is that task's. The marks cannot tell a task created
 * `local: true` in a local project before 2026-12-30 from any other task there (private-tasks/birth.ts marks one made since),
 * so such an old task's words may still be told to another local project's task. Two more things the
 * marks cannot say: a lead's or Main's card that retells a private subtask without listing it, and
 * his own typed words (`chose`) on a card that is not private: both are read by the task that is told.
 *
 * Cost: for a write that names no id, the writer's own threads. Else, as for each status question, one read of every node's threads (shared, version-checked,
 * READ_BATCH at a time) and a pass over their cards whose result is kept per parsed list; that lookup has a deadline
 * (REPEAT_DEADLINE_MS) and, missed or failed, answers null: the ask goes as today. Once-only counts live in memory (a restart may tell
 * one more time: bounded); that an answer stands is read from the thread records each time, so a restart changes nothing of it.
 */
import { tasksByIdOf } from './task-tree-index.js';
import { log } from '../logging/index.js';
import { markerRe, wordOnAll } from './sessions/status-marker.js';
import type { ProjectRecord, Task } from './types.js';
import { THREAD_ID_RE, threadIdNow, type OrgThread } from './org/threads-model.js';
import { asksHim } from './org/ask-alike.js';
import { withoutOwnAsk } from './org/ask-taken-report.js';
import { hisOwnMessage } from './org/thread-answer-facts.js';
import { threadAskText } from './org/thread-task-ask.js';
import { asksItAgain, openQuestion } from './open-ask-kept.js';
import { answeredAsksOn, asksAnew, askingNow, closedAsksOn, hisChoice, picksNone, type AnsweredAsk, type Asking } from './org/his-answers.js';
import { endedUnanswered } from './org/thread-return.js';
import { ASK_ANSWER_HOLD_MS, SameAskError, askKey, askedInWords, outletVerb, askByIds, readsPlace, taskNamed, type AnswerDecision, type AskOutlet, type TreeAsk } from './same-ask.js';
import type { StatusReport } from './user-status.js';
import { ASK_OVER, memoryOf, readDeclared } from './ask-decision.js';
import { sameTaskArea } from './router/same-area.js';
import { keptFromProviders } from './private-tasks/visibility.js';
import { isInboxProject } from './inbox-project.js';
import { experimentCache } from './experimental-cache.js';
import { clause } from '../utils/format.js';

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
  /** The choices it was asked with, [] for none; absent: a record too old to say. */
  options?: readonly string[];
  /** The choice he picked; absent when he answered in words of his own. */
  pick?: string;
  /** A reply in free words that picks none of the choices, which the card's task has not answered yet (org/thread-return.ts endedUnanswered). */
  unanswered?: true;
  /** He acknowledged the question and said nothing on it (his-answers.ts picksNone). */
  acked?: true;
  /** Words of his own that the agent said answer the question (his-answers.ts AnsweredAsk.marked). */
  marked?: true;
  /** He closed the card and answered nothing (his-answers.ts closedAsksOn): the question is over, and there is no choice to act on. Read for a write that asks it alone. */
  closed?: true;
  /** On the Threads of the very task that asks now (answersFor). */
  own?: true;
  /** His words as filed (the pressed label, or what he typed). */
  chose: string;
  at: string;
  /** The tasks the card is about (the node, and the tasks it lists): the privacy rule reads each. */
  tasks: readonly string[];
}

/** The decision a write names. `said`: by the writer's own word, not an id Walnut kept for it (StatusReport.ask_said). `words`: the question of a write that names no id. */
export interface NamedDecision { id?: string | null; said?: boolean; words?: string | null }

/** His answer to that very question, which stands until a term of it changes: a choice of its own, words of his the task marked as the answer, or his close of its card. Never words it did not mark, nor his Acknowledge. Pure. */
export const answerStands = (a: Pick<HisAnswer, 'pick' | 'marked' | 'closed'>): boolean => a.pick !== undefined || !!a.marked || !!a.closed;

const clip = (s: string, n: number) => s.replace(/\s+/g, ' ').trim().slice(0, n);

/** How much of the answered card's question the line carries. */
const LINE_ASK_MAX = 160;
/** How many nodes' Threads are read at once. */
const READ_BATCH = 16;

/** Per parsed thread list (readThreads shares one per node version): the answers it holds. */
const onList = new WeakMap<readonly OrgThread[], HisAnswer[]>();

/** The answer `a` with the card of `node` it was on. */
const onCardOf = (node: string, t: OrgThread, a: AnsweredAsk): HisAnswer => ({ node, threadId: t.id, title: t.title, tasks: [...new Set([node, ...(t.tasks ?? [])])], ...a });
/** The decisions of `node` he closed the card on and answered nothing, but for one its task asks him anew. */
const closedOn = (node: string, threads: readonly OrgThread[]): HisAnswer[] => stillStands(threads.flatMap((t) => closedAsksOn(t).map((a) => onCardOf(node, t, a))), askingNow(threads));

/**
 * The decisions he answered on the cards of `node`'s Threads, each as org/his-answers.ts reads it, with the card it was on.
 * None that another of these cards asks him anew (stillStands). Every age: the caller reads the window. Pure; kept per list.
 */
export function answersOn(node: string, threads: readonly OrgThread[]): HisAnswer[] {
  const kept = onList.get(threads);
  if (kept) return kept;
  const all = threads.flatMap((t) => answeredAsksOn(t).map((a): HisAnswer => ({ ...onCardOf(node, t, a), ...(picksNone(a) && endedUnanswered(t) ? { unanswered: true as const } : {}) })));
  const out = all.length ? stillStands(all, askingNow(threads)) : all;
  onList.set(threads, out);
  return out;
}

/** The answers of one task less each it asks him anew in `asking`: void, whoever is told of it. Read before any rule of who is told: a new ask one may not be told of voids it too. Pure. */
export const stillStands = (answers: readonly HisAnswer[], asking: readonly Asking[]): HisAnswer[] => answers.filter((a) => !asking.some((x) => asksAnew(x, a)));

/** The question the report `r` asks, as an asking: since that report, as a card's answer is read against it too (same-ask-tree.ts ownAskNow). Its id only when the session named it. Pure. */
const reportAsking = (r: StatusReport): Asking => ({ at: r.at, ask: r.ask, options: (r.ask_options ?? []).map((o) => o.label), ...(r.ask_said ? { id: r.ask_id } : {}) });

export type Projects = Record<string, Pick<ProjectRecord, 'source'>>;

/** The project of `t` syncs to an outside service (or the task itself came from one). */
export function syncsOut(t: Pick<Task, 'source' | 'project'>, projects: Projects): boolean {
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
 * The answers `writer` may be told of: each on its own Threads, marked `own`, and another's only where the
 * privacy rule allows (privacyAllows). `reader`: the task that writes the ask, when it
 * writes it for `writer`. Words of his that pick none of the choices are told to the task he wrote them to as well, once, also after it answered
 * them: else the question stands before him again under his own words, as if he had said nothing. Whether they decide it is the task's to judge.
 * His Acknowledge of a question says nothing on it, so the task that asked is told none. Pure.
 */
export function answersFor(writer: Task, answers: readonly HisAnswer[], byId: ReadonlyMap<string, Task>, projects: Projects, reader = writer.id): HisAnswer[] {
  const own = (a: HisAnswer): HisAnswer[] => (reader === writer.id && a.acked ? [] : [{ ...a, own: true }]);
  return answers.flatMap((a): HisAnswer[] => (a.node === writer.id ? own(a) : privacyAllows(writer, a, byId, projects) ? [a] : []));
}

/**
 * `d` names for certain the decision he answered in `a`: its writer's own word, and an id the card held for certain. With no id, the
 * writer's own question in the very same words, which he answered or wrote back to. Pure.
 */
export function namesAnswered(d: NamedDecision, a: Pick<HisAnswer, 'decision' | 'certain' | 'ask' | 'own' | 'acked'>): boolean {
  if (d.words) return !!a.own && !a.acked && askedInWords(a.ask, d.words);
  if (!d.id || !d.said || !a.certain || !a.decision) return false;
  return d.id === a.decision || (/^ask-/i.test(a.decision) && d.id.toLowerCase() === a.decision.toLowerCase());
}

/** An answer of the last 7 days (ASK_ANSWER_HOLD_MS); never one dated ahead. Pure. */
export function inWindow(a: Pick<HisAnswer, 'at'>, nowMs = Date.now()): boolean {
  const at = Date.parse(a.at);
  return Number.isFinite(at) && at <= nowMs + 60_000 && nowMs - at <= ASK_ANSWER_HOLD_MS;
}

/** The newest answer of his in the window to the decision `d` names, or null. Pure. */
export function answerNamed(d: NamedDecision, answers: readonly HisAnswer[], nowMs = Date.now()): HisAnswer | null {
  let best: HisAnswer | null = null;
  for (const a of answers) if (inWindow(a, nowMs) && namesAnswered(d, a) && (!best || a.at > best.at)) best = a;
  return best;
}

/** The place of `a` as a refusal names it. Pure. */
const placeOf = (a: HisAnswer, title: string): TreeAsk => ({ taskId: a.node, title, ask: a.ask, relation: 'elsewhere', where: 'thread', threadId: a.threadId, threadTitle: a.title });

/** His words in the line: a choice with a condition under it stays whole (a short limit such as 80 characters can cut the condition off). */
const HIS_WORDS_MAX = 300;

/** What a write is told of a question whose answer stands: refused each time, and the two ways on. */
const STANDS = 'Asked again, it is refused each time. A term of it changed since: send it with same_ask_reason, saying which. Another question (another step, a later occurrence, one needing his own yes): ask_id "new".';
/** The same for the lines of a turn's end. */
const STANDS_AT_END = 'Kept as it is, it is not shown. A term of it changed since: keep it with FOR_USER_ASK_NEW, saying which. Another question (another step, a later occurrence, one needing his own yes): FOR_USER_ASK_ID: new.';

/**
 * The line that says where he answered, what he chose, and what to do. `told` false: its reader may not be told the words, so it names the
 * place by ids and the call that reads it. `sent`: the question of the write that is told; `goes`: how it goes through all the same. `ways`: his answer stands (answerStands), and how the writer goes on. Pure.
 */
export function repeatLine(a: HisAnswer, nodeTitle: string, told = true, ways?: string, sent?: string | null, goes?: string): string {
  const card = told ? `the card "${clip(a.title, 60)}" of ${clip(nodeTitle, 40)} (${a.node})` : `the card ${a.threadId} of ${taskNamed('', a.node)}`, where = `on ${card}`;
  // Words of his own that pick no choice are told as what he wrote, never as a choice (a reply that only postpones
  // the decision must not read as `he chose`), and whole enough to keep a condition put under a choice.
  const typed = a.pick === undefined;
  // Closed on words of his: they may answer it too, or ask something, so its reader is told them and judges.
  if (a.closed && a.chose) return `The user asked to close ${card} at ${a.at.slice(5, 16).replace('T', ' ')} UTC${told ? `, which asked "${clip(a.ask, LINE_ASK_MAX)}". He wrote: "${clip(a.chose, HIS_WORDS_MAX)}"` : ` in words of his own (${readsPlace(placeOf(a, ''))} reads them)`}. That ends the question: act on what his words say of it, and on nothing they do not say. ${ways ?? ''}`.trim();
  if (a.closed) return `The user closed ${card} at ${a.at.slice(5, 16).replace('T', ' ')} UTC without answering${told ? ` its question "${clip(a.ask, LINE_ASK_MAX)}"` : ` (${readsPlace(placeOf(a, ''))} reads it)`}. That ends it: go on without his answer. ${ways ?? ''}`.trim();
  // Words of his that nobody marked as the answer may put the question off, or ask something: quoted, with no word on what they decide. The
  // card's question is named only where the write asks it in other words (`sent`).
  if (typed && !ways) {
    const his = hisChoice(a).replace(/\s+/g, ' ').trim(), at = `${a.at.slice(5, 16).replace('T', ' ')} UTC`, reads = readsPlace(placeOf(a, '')), as = told && !(sent && askedInWords(a.ask, sent)) ? `"${clip(a.ask, LINE_ASK_MAX)}"` : 'this';
    return `The user was asked ${as} on card ${a.threadId} of ${a.node} at ${at} and ${a.acked ? 'acknowledged it with no choice' : `wrote${told ? `: "${his.length > HIS_WORDS_MAX ? `${his.slice(0, HIS_WORDS_MAX)}..." (whole: ${reads})` : `${his}"`}` : ` back (${reads} reads it)`}`}. Act on that, or ask again if it still needs them${goes ? `: ${goes}` : ''}.`;
  }
  return `The user already answered this ${where} at ${a.at.slice(5, 16).replace('T', ' ')} UTC${told ? `: asked "${clip(a.ask, LINE_ASK_MAX)}", ${typed ? 'he wrote' : 'he chose'} "${clip(hisChoice(a), HIS_WORDS_MAX)}"` : ` (${readsPlace(placeOf(a, ''))} reads it)`}. `
    + (ways ? `Act on it, only for what that card asked. ${ways}` : 'If yours is that decision, do not ask it again: act on his choice, only for what that card asked. '
    + 'If yours is another step, a later occurrence of it, or one needing his own yes (outward, in his name, spending, credentials, permissions, deleting data, no undo), ask it and say how it differs.' + (goes ? ` ${goes[0]!.toUpperCase()}${goes.slice(1)}.` : ''));
}

/** The once-only key of a writer and an answer: one he gave later to the same question is told anew. */
const spentKey = (writer: string, a: HisAnswer) => `${writer}:${a.threadId}:${a.decision}:${a.at}`;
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

/** What the lookup found, with what the line needs. */
export interface AnsweredFound { answer: HisAnswer; nodeTitle: string }

/**
 * The decision he answered in the last 7 days that `writerId` names again, by its id, or asks again in the same words with none (its own
 * cards alone are read for that), or null: neither, the experiment off, nothing found, or the deadline (REPEAT_DEADLINE_MS) missed.
 * `everything`: the store's rows the caller holds. Never throws.
 */
export async function answeredAlready(
  writerId: string, named: NamedDecision, opts: { everything?: readonly Task[]; deadlineMs?: number; nowMs?: number; /** The task that writes the ask, when it is not `writerId`. */ reader?: string } = {},
): Promise<AnsweredFound | null> {
  if (!named.words && !(named.id && named.said)) return null;
  const read = await toldOf(writerId, { ...opts, closed: true, ...(named.words ? { nodes: [writerId] } : {}) });
  const answer = read && answerNamed(named, read.answers, opts.nowMs);
  return answer ? { answer, nodeTitle: read!.byId.get(answer.node)?.title ?? answer.node } : null;
}

/** Those answers, with the rows and the projects they were judged by. */
interface AnswersTold { answers: HisAnswer[]; byId: ReadonlyMap<string, Task>; projects: Projects }

/**
 * The answers of his that `writerId` may be told of (answersFor), of every age, or null: the experiment off, a task
 * gone, or the deadline missed. Also what its status question lists (recent-answers.ts). Never throws.
 */
export async function answersToldTo(writerId: string, opts: { everything?: readonly Task[]; deadlineMs?: number; reader?: string } = {}): Promise<AnswersTold | null> {
  return toldOf(writerId, opts);
}

/** What a lookup reads: only the cards of `nodes`, and with `closed` the questions he closed the card on too. */
interface Read { everything?: readonly Task[]; reader?: string; nodes?: readonly string[]; closed?: true }

/** answersToldTo, of what `opts` reads. */
async function toldOf(writerId: string, opts: Read & { deadlineMs?: number }): Promise<AnswersTold | null> {
  try {
    if (!(await asksOnceOn())) return null;
    const started = Date.now();
    const ms = opts.deadlineMs ?? REPEAT_DEADLINE_MS;
    const read = await withDeadline(lookup(writerId, opts), ms);
    if (!read && Date.now() - started >= ms) log.task.warn('ask-repeat: degraded, the lookup missed its deadline', { taskId: writerId, ms: Date.now() - started });
    return read;
  } catch (err) {
    log.task.warn('ask-repeat: degraded, the lookup failed', { taskId: writerId, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/** Every decision he answered on a card, as the thread records of every node (or of `nodes`) hold them, less those their task asks him anew. `closed`: the ones he closed the card on too. */
export async function hisAnswersNow(everything: readonly Task[], { nodes: only, closed }: Pick<Read, 'nodes' | 'closed'> = {}): Promise<HisAnswer[]> {
  const { threadTaskIds, readThreads } = await import('./org/threads-store.js');
  const nodes = only ?? await threadTaskIds();
  const all: HisAnswer[] = [];
  const { asksOwn } = await import('./org/card-decision.js');
  const byId = tasksByIdOf(everything);
  // A few nodes at a time: a cold read of every node's file never opens them all at once.
  for (let i = 0; i < nodes.length; i += READ_BATCH) {
    const part = await Promise.all(nodes.slice(i, i + READ_BATCH).map((n) => readThreads(n).then((f) => [...answersOn(n, f.threads), ...(closed ? closedOn(n, f.threads) : [])]).catch(() => [] as HisAnswer[])));
    all.push(...part.flat());
  }
  // One its own report asks him anew is void too, also in the turn that wrote it, before his Needs you shows it.
  return all.filter((a) => { const r = byId.get(a.node)?.status_report; return !asksOwn(r) || stillStands([a], [reportAsking(r)]).length > 0; });
}

/** The answers `writerId` may be told of, as the store and the thread records hold them now. */
async function lookup(writerId: string, opts: Read): Promise<AnswersTold | null> {
  const { taskStoreSnapshot, getStoreProjects } = await import('./task-manager.js');
  const everything = opts.everything ?? await taskStoreSnapshot();
  const byId = tasksByIdOf(everything);
  const writer = byId.get(writerId);
  if (!writer) return null;
  const answers = await hisAnswersNow(everything, opts), projects = await getStoreProjects();
  return { answers: answersFor(writer, answers, byId, projects, opts.reader), byId, projects };
}

/** What an op door is asked: the decision as it will be stored, and a report's question (`words`), for one that names no id. */
type DoorDecision = (AnswerDecision & { words?: string }) | null | undefined;
/** The decision a write to an op door asks: the id it says, else what the report says it is, else its own words. Pure. */
const askedAtDoor = (decision: DoorDecision): NamedDecision =>
  decision?.names ? { id: decision.names, said: true } : decision?.id && decision.said ? { id: decision.id, said: true } : { words: decision?.words };

/**
 * The op doors' part (same-ask-tree.ts refuseSameAsk, after its other checks): a write that asks a decision he answered
 * is refused, naming where he answered and what he chose: every time when that answer stands (answerStands), else once, and the same write again goes through.
 * Throws only the SameAskError. True: let through though he answered it (StatusReport.ask_heard).
 */
export async function refuseRepeat(
  taskId: string, what: AskOutlet, decision: DoorDecision, everything: readonly Task[],
  /** The task that reads the refusal, when it is not `taskId` (refuseSameAsk). */
  readerId = taskId,
): Promise<boolean> {
  const found = await answeredAlready(taskId, askedAtDoor(decision), { everything, reader: readerId });
  if (!found) return false;
  const { answer } = found, key = spentKey(readerId, answer), stands = answerStands(answer);
  if (!stands && spent.has(key)) { log.task.info('ask-repeat: asked again after it was refused, let through', { taskId, threadId: answer.threadId, what }); await followHisPick(taskId, answer, false); return true; }
  spend(key);
  await followHisPick(taskId, answer, true);
  log.task.info('ask-repeat: refused, he answered it already', { taskId, node: answer.node, threadId: answer.threadId, what, stands });
  // The lookup asked what `taskId` may be told; another task that reads this is asked for itself.
  throw await repeatRefusal(found, what, readerId, everything, stands ? null : 'sent again as it is, it goes through', decision?.words, readerId === taskId);
}

/** The write says which term changed (`same_ask_reason`) and goes through: its decision is another one than he answered, so another pick of his there is none of its news. Never throws. */
export async function askedOnPurpose(taskId: string, decision: DoorDecision, everything: readonly Task[]): Promise<boolean> {
  const found = await answeredAlready(taskId, askedAtDoor(decision), { everything });
  if (found) await followHisPick(taskId, found.answer, false);
  return !!found;
}

/** The refusal that says where he answered, with his words only where `readerId` may be told them (`told`: that is known already); `goes`: how the write goes through all the same, null when his answer stands; `sent`: the question it asks. */
async function repeatRefusal({ answer, nodeTitle }: AnsweredFound, what: AskOutlet, readerId: string | undefined, everything: readonly Task[], goes: string | null, sent: string | null | undefined, told = false): Promise<SameAskError> {
  const may = told || await (await import('./same-ask-tree.js')).toldTo(readerId, everything)({ taskId: answer.node, lists: answer.tasks }), place = placeOf(answer, nodeTitle);
  return new SameAskError(`${outletVerb(what)}: ${repeatLine(answer, nodeTitle, may, goes === null ? STANDS : undefined, sent, goes ?? undefined)}`, may ? place : askByIds(place));
}

/** The writer was told what he chose on that card (`holds`), and hears another pick of his there (sessions/pick-follow.ts); or its ask went through all the same: its decision is another one. Never throws. */
async function followHisPick(taskId: string, a: HisAnswer, holds: boolean): Promise<void> {
  // On its own card another pick of his reaches it as his message; a card he closed holds none.
  if (a.own || a.closed) return;
  const m = await import('./sessions/pick-follow.js');
  await (holds ? m.followPick(taskId, { node: a.node, threadId: a.threadId, at: a.at, decision: a.decision, ask: askKey(a.ask) }) : m.endPick(taskId, a.node, a.threadId, a.decision));
}

/**
 * Whether the writer was told before of that answer of his: by the task's own record (the pick it was told),
 * which a restart keeps and `spent` does not. A session that wakes on a clock asks the same at each turn end:
 * after every restart it was told again. Never throws.
 */
async function heardBefore(taskId: string, a: HisAnswer): Promise<boolean> {
  try {
    return !a.own && await (await import('./sessions/pick-follow.js')).heardPick(taskId, { node: a.node, threadId: a.threadId, at: a.at, decision: a.decision });
  } catch (err) {
    log.task.debug('ask-repeat: what the writer was told before is not read', { taskId, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

/** The status question asked again after a new ask that is not stored yet. */
function repeatAskRetry(prompt: string, line: string, firstLines: string, stands: boolean): string {
  const lines = firstLines.split('\n').filter((l) => /^\s*FOR_USER_[A-Z_]+:/.test(l)).join('\n').slice(0, 4_000);
  return `${prompt}\n\nYour FOR_USER_ASK is not shown to the user yet. ${line} Answer every line again, the same as before except `
    + `the ask: leave it out (with the state that is true without it) when that covers it${stands ? '' : ', or keep it (kept, it is shown)'}.${lines ? `\nYour answer was:\n${lines}` : ''}`;
}

/**
 * What an answer to repeatAskRetry says in FOR_USER_ASK_SAME though it left its question out or cut it short
 * (`read` then holds no ask, so no place): its word that the ask is none of those it was told of (wordOnAll). None when it asks one. Pure.
 */
const sameWordAlone = (answer: string, read: Pick<StatusReport, 'ask'> | null): 'different' | 'none' | null =>
  wordOnAll(read?.ask ? '' : markerRe('FOR_USER_ASK_SAME', 'm').exec(answer)?.[1]?.toLowerCase() ?? '');

/** The answer still asks him, but its question is not there to read: left out, or its kind cut short. Pure. */
const unsaidAsk = (read: Pick<StatusReport, 'state' | 'ask' | 'kindless_ask'> | null): boolean =>
  !!read && !read.ask?.trim() && (read.state === 'needs' || read.kindless_ask === true);

/** What the session is told of the question `ask` of its second answer that reached nobody. */
const kindlessLost = (ask: string): string => `Your status answer then asked the user another question: "${clip(ask, 200)}". It had no kind, so it is not on him either: ask it again, with its kind.`;

/**
 * The session hears, in its conversation, where he answered the ask it left out when asked again: a
 * status question to a native session is a side question, which never enters its conversation, so
 * without this it would not know his choice nor act on it. A Walnut note that starts a turn while its
 * CLI is alive (sessions/ask-answer.ts noteToLiveSession); else a line on its next message. Never throws.
 */
async function tellAnswered(taskId: string, sessionId: string, ask: string, line: string, key: string, why: string): Promise<'sent' | 'riding' | 'none'> {
  const body = `At the end of your last turn you asked the user: "${clip(ask, 200)}". It is not on him: ${clause(why)}. ${line}`;
  try {
    return await tellInConversation({ taskId, sessionId, note: 'the user already answered what your turn asked', body, key: `ask-repeat:${key}`, wakes: true });
  } catch (err) {
    log.session.warn('ask-repeat: the session was not told where he answered', { taskId, sessionId, error: err instanceof Error ? err.message : String(err) });
    return 'none';
  }
}

/** `body` in the session's conversation: `wakes`, as a Walnut note that starts a turn while its CLI is alive; else, or with none alive, as a line on its next message (one per `key`). */
export async function tellInConversation(o: { taskId: string; sessionId: string; note: string; body: string; key: string; wakes: boolean }): Promise<'sent' | 'riding' | 'none'> {
  const [{ getTask }, { noteToLiveSession }, { rideLine }] = await Promise.all([import('./task-manager.js'), import('./sessions/ask-answer.js'), import('./sessions/status-riding.js')]);
  const self = o.wakes ? await getTask(o.taskId).catch(() => null) : null;
  if (self && await noteToLiveSession(self, o.note, o.body)) return 'sent';
  return rideLine(o.sessionId, o.key, `- ${o.body}`) ? 'riding' : 'none';
}

/**
 * The report `r` names a card of its own (`same_as`) as the place that asks its question, and what that card asked last is
 * already answered there. Asked again, it could take the place of another question that is still open. Only the task can say
 * whether what it asks now is that question, so it is told the answer and says (askAgainIfRepeat, refuseAnsweredOnNamed).
 * `unread`: the reply there is on its way to the task. Null: the card asks now, or asked nothing answered lately; the
 * reply picked no choice and the task answered it, so it may ask again (his-answers.ts picksNone); or `r` puts
 * the question `prev` asks, which is not that card's. "new" as its decision id says only that it is not the question of the report before.
 */
export async function answeredOnNamed(taskId: string, r: StatusReport, prev: StatusReport | null | undefined): Promise<(AnsweredFound & { unread: boolean }) | null> {
  const named = r.same_as?.toLowerCase();
  if (r.state !== 'needs' || !r.ask?.trim() || !named || !THREAD_ID_RE.test(named)) return null;
  const [{ readThreads }, { getTask }] = await Promise.all([import('./org/threads-store.js'), import('./task-manager.js')]);
  const file = await readThreads(taskId).catch(() => null), id = file && threadIdNow(file, named), card = file?.threads.find((t) => t.id === id);
  if (!file || !card || asksHim(card) || (openQuestion(prev) && asksItAgain(r, prev))) return null;
  const unread = endedUnanswered(card, true), his = unread ? card.messages.filter(hisOwnMessage).at(-1) : undefined;
  const kept = answersOn(taskId, file.threads).filter((a) => a.threadId === card.id && inWindow(a) && !(Date.parse(card.needsAt ?? '') > Date.parse(a.at)) && (a.unanswered || !picksNone(a)))
    .reduce<HisAnswer | undefined>((best, a) => (best && best.at >= a.at ? best : a), undefined);
  // Words of his that are no answer on record (he asked back) reach the task all the same: told as what he wrote.
  const answer = kept ?? (his && { node: taskId, threadId: card.id, title: card.title, ask: his.took?.ask ?? threadAskText(card) ?? card.title, decision: '', certain: false, chose: his.text, at: his.at, tasks: [...new Set([taskId, ...(card.tasks ?? [])])] });
  return answer ? { answer: { ...answer, own: true }, nodeTitle: (await getTask(taskId).catch(() => null))?.title ?? taskId, unread } : null;
}

/** The report door's word on a question that names a card he answered (answeredOnNamed), to the task that writes the report. Throws the SameAskError. */
export async function refuseAnsweredOnNamed(found: AnsweredFound, readerId: string | undefined): Promise<never> {
  throw await repeatRefusal(found, 'report', readerId, await (await import('./task-manager.js')).taskStoreSnapshot(), 'to ask it all the same, leave out same_as', null);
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
 * runs, or a turn started meanwhile, and it names a decision he answered: that turn's own end
 * is asked, and checked). `prev`: the report the task holds. One more question at most, once per writer and answer (the
 * key the op doors spend too: the session heard it in its conversation, or its ask is shown); never throws.
 */
export async function askAgainIfRepeat<R extends StatusReport>(opts: {
  sessionId: string; taskId: string; report: R;
  /** The lines of the answer `report` was read from (a rewrite's own, when one was kept). */
  answer: string; prompt: string; prev?: StatusReport | null;
  /** Its questions stand on cards of its own (status-threads.ts placesAskOnThread): one that names a card he answered is asked about too (answeredOnNamed). */
  holdsAsk?: boolean;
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
    // Read off the session's lines, not stamped yet: an id here is the session's own word (ask-decision.ts).
    // So is its own question of before, word for word (open-ask-kept.ts asksItAgain).
    const named = opts.holdsAsk ? await answeredOnNamed(opts.taskId, r, opts.prev) : null;
    const saidId = r.ask_id ?? (asksItAgain(r, opts.prev) ? memoryOf(opts.prev)?.id : undefined);
    const found = named ?? await answeredAlready(opts.taskId, saidId ? { id: saidId, said: true } : { words: r.ask });
    if (!found) return keep;
    const stands = answerStands(found.answer);
    /** The question kept though he wrote to it: asked knowing those words. */
    const knowing = <T extends StatusReport>(x: T): T => ({ ...x, ask_heard: true as const });
    /** `x` asks the question whose answer stands, and says nothing new about it, nor that it is another decision: he is not asked it again. */
    const repeats = (x: StatusReport): boolean => stands && !!x.ask?.trim() && !x.ask_distinct && !readDeclared(undefined, x.ask_new).newFact
      && (x.ask_id ? namesAnswered({ id: x.ask_id, said: true }, found.answer) : askedInWords(x.ask, found.answer.ask));
    // One that names the card is told of per question: each other one is asked about anew.
    const { answer } = found, key = `${spentKey(opts.taskId, answer)}${named ? `:${JSON.stringify([r.ask, r.ask_options?.map((o) => o.label)])}` : ''}`, ids = { taskId: opts.taskId, sessionId: opts.sessionId, node: answer.node, threadId: answer.threadId };
    // Told of it, and it says once more that the very question is that card's: he answered it there.
    if (named && spent.has(key)) return { report: withoutOwnAsk(r) as R };
    // Told of an answer that stands, and it says nothing new about the question: it is off this report too.
    if (stands && spent.has(key) && repeats(r)) return { report: withoutOwnAsk(r) as R };
    if (spent.has(key)) { await followHisPick(opts.taskId, answer, false); return { report: knowing(r) }; }
    // It says at once what is new about it: asked anew.
    if (stands && !named && !repeats(r)) { await followHisPick(opts.taskId, answer, false); return { report: knowing(r) }; }
    if (opts.midTurn || opts.turnRunning?.()) {
      log.session.info('ask-repeat: a status answer given while a turn runs asks a decision he answered, not stored', ids);
      return null;
    }
    spend(key);
    const line = repeatLine(answer, found.nodeTitle, true, stands ? STANDS_AT_END : undefined, r.ask);
    const again = (await opts.ask(repeatAskRetry(opts.prompt, line, opts.answer, stands)).catch(() => '')).trim();
    // A turn started while it was asked: nothing is stored and nothing is spent, that turn's own end is asked.
    if (opts.turnRunning?.()) {
      spent.delete(key);
      log.session.info('ask-repeat: a turn started while the status was asked again, not stored', ids);
      return null;
    }
    // Not heard: whether it is that card's question is not known, and it is asked at the next check.
    if (named && !again) { spent.delete(key); return null; }
    /** The ask kept as another decision than the card's: that card is no place of it. */
    const apartFromCard = <T extends StatusReport>(x: T): T => { const { same_as, ...rest } = x; return named && same_as?.toLowerCase() === r.same_as?.toLowerCase() ? rest as T : x; };
    const said = again ? opts.read(again) : null;
    // It says it is another decision, its question left out or cut short: the one it asked first stands. So does it when only the kind cannot be read.
    const apart = sameWordAlone(again, said);
    const read = (apart && unsaidAsk(said)) || said?.kindless_ask ? null : said;
    // The question whose answer stands, kept with nothing new said of it, or with no second answer to read: he is not asked it again.
    const takenOff = repeats(read ?? r) && apart !== 'different';
    const adopted = takenOff ? withoutOwnAsk(read ?? r) as R : read;
    // Its second answer asks another question, whose kind cannot be read: that one goes on no report either, so its session is told, whatever it heard before. Unsaid, a question he never saw is gone and nobody knows.
    const unread = takenOff && said?.kindless_ask ? said.waiting_on?.trim() : undefined;
    const lost = unread && !repeats({ ...said!, ask: unread }) ? unread : undefined;
    const stillAsks = !!adopted && adopted.state === 'needs' && !!adopted.ask?.trim();
    log.session.info('ask-repeat: the status answer names a decision he answered, asked once more', { ...ids, kept: takenOff ? 'taken off' : adopted ? (stillAsks ? 'the ask' : 'no ask') : 'the first answer' });
    if (!adopted) return apart === 'different' && unsaidAsk(said) && (named || !r.same_as) ? { report: { ...knowing(apartFromCard(r)), ask_distinct: true } } : { report: knowing(apartFromCard(r)) };
    // The second answer keeps the ask, or asks it in words that say how it differs.
    if (stillAsks && named) spent.delete(key);
    if (stillAsks) return { report: knowing(apartFromCard(adopted)), lines: again };
    // It left the ask out: a native session heard that only in a side question, so it is told in its
    // conversation, once the report is stored (the turn that note starts reads the stored status).
    // Its status is put right each time; told once of that answer, it hears it no second time.
    const tells = !opts.inConversation && !named?.unread && !(await heardBefore(opts.taskId, answer));
    await followHisPick(opts.taskId, answer, true);
    // Told where he answered it, it left it out: the question the task's report asked before is over for that (open-ask-kept.ts).
    const same = opts.prev?.state === 'needs' && (r.ask_id ? opts.prev.ask_id?.toLowerCase() === r.ask_id.toLowerCase() : askedInWords(opts.prev.ask, r.ask));
    const over = same && !adopted.close_why ? { close_why: answer.closed ? ASK_OVER.closed : `You answered it on the card "${clip(answer.title, 60)}".` } : {};
    // In its conversation it is told the way on that a call has: its status is not being asked there.
    const note = (stands ? repeatLine(answer, found.nodeTitle, true, STANDS) : line) + (lost ? ` ${kindlessLost(lost)}` : '');
    return { report: { ...adopted, ...over }, ...(read ? { lines: again } : {}), ...(tells || lost ? { after: async () => { await tellAnswered(opts.taskId, opts.sessionId, r.ask!, note, key, !takenOff ? 'asked your status again, you left it out' : answer.closed ? 'he closed its card' : 'he answered it'); } } : {}) };
  } catch (err) {
    log.session.debug('ask-repeat: the turn-end check failed, the answer is kept', { taskId: opts.taskId, error: err instanceof Error ? err.message : String(err) });
    return keep;
  }
}

/** Tests: forget what was refused. */
export function __resetAskRepeat(): void {
  spent.clear();
}
