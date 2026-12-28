/**
 * What he answered lately on other tasks' cards, listed to a task ONCE in its turn-end status question
 * (sessions/status-question.ts; 2026-12-27).
 *
 * No code and no model judges whether a question of this task is one he answered elsewhere (same-ask.ts, ask-repeat.ts):
 * the session that asks knows. So it is given the answers of the last 7 days it may be told (ask-repeat.ts
 * answersFor: the private mark, areas, projects that sync out), and leaves out a question one of them settles.
 * Nothing is refused for it. An answer on a card of its own is not listed: it reached the task as his message.
 *
 * One on a card about a task in a project that syncs nowhere, or in the Inbox, is listed only inside that project or that
 * task's own tree (inScope): no mark says which local tasks he keeps private (ask-repeat.ts), and nothing says the two
 * questions have to do with each other (2026-12-28, a review: an answer in one local project was read by a task of every other).
 *
 * Only to a task that has a question for him (asksHimNow): one that asks nothing is given none, no other task's cards are
 * read for it and nothing is marked, so they are listed the first time it does ask.
 *
 * Once: Task.answers_listed_at keeps the time of the newest answer listed, on the task, since a restart
 * would list them all again. Nothing newer: no section, not a byte. The newest first, within
 * RECENT_ANSWERS_MAX_BYTES; an older one that did not fit is not listed later, and the heading counts those.
 *
 * To a native session that question is a side question, which never enters its conversation. So when it ends its question
 * on what it read there, the same lines go into its conversation once its report is stored (toldAfter).
 */
import type { Task } from './types.js';
import type { HisAnswer, Projects } from './ask-repeat.js';
import type { StatusReport } from './user-status.js';
import { hisChoice } from './org/his-answers.js';
import { isInboxProject, sameProject } from './inbox-project.js';
import { teamKeysOf, type TasksById } from './task-tree-index.js';
import { truncateUtf8 } from './outside-content.js';
import { log } from '../logging/index.js';

/** The whole section, heading and sentence included. */
export const RECENT_ANSWERS_MAX_BYTES = 1000;
/**
 * In bytes. The card's name and his choice have room of their own, the choice the most (a condition he put under it is part of
 * it). A question is cut only when the section is full: to what makes its line LINE_MAX, never under ASK_MIN. The longest line
 * of all fits beside the heading and the sentence.
 */
const LINE_MAX = 200, NAME_MAX = 90, CHOICE_MAX = 300, ASK_MIN = 60;
/** More lines than the section can hold, however short: no older one is read into words. */
const LINES_TRIED = 12;

const head = (hidden: number): string =>
  `\n\nThe user answered these on cards of other tasks in the last 7 days (each is told to you once${hidden ? `; ${hidden} older ${hidden === 1 ? 'one is' : 'ones are'} not shown` : ''}):\n`;
export const RECENT_ANSWERS_RULE = 'An answer counts only for the very thing it was asked about, which that card\'s task carries out: do not ask that again or do it a second time, but never take it as his yes to another matter, or to the same step for another person, thing, amount or day, however close: ask him that one.';

const bytes = (s: string): number => Buffer.byteLength(s);
const cut = (s: string, max: number): string => (bytes(s) <= max ? s : `${truncateUtf8(s, max - 3).text}\u2026`);

/** One answer as a line, its question apart: when, the card and its task (what thread_get reads the rest with), the question, what he chose or wrote. */
function lineOf(a: HisAnswer, masked: (s: string) => string): { before: string; ask: string; after: string } {
  return {
    before: `- ${a.at.slice(5, 16).replace('T', ' ')} UTC, card ${a.threadId} "${cut(masked(a.title), NAME_MAX)}" (task ${a.node}): "`,
    ask: masked(a.ask),
    after: `" ${a.pick === undefined ? 'He wrote' : 'He chose'} "${cut(masked(hisChoice(a)), CHOICE_MAX)}".\n`,
  };
}

/**
 * The section of `answers`, the newest first: as many as fit with their questions cut short, and the room left goes to the
 * questions, in that order. `masked`: hides a credential, before any cut. `lines`: the answers alone; '' for none. Pure.
 */
export function answersSection(answers: readonly HisAnswer[], masked: (s: string) => string): { block: string; lines: string } {
  const lines = answers.slice(0, LINES_TRIED).map((a) => lineOf(a, masked));
  const short = (l: (typeof lines)[number]): number => Math.min(bytes(l.ask), Math.max(ASK_MIN, LINE_MAX - bytes(l.before) - bytes(l.after)));
  const room = (n: number): number => lines.slice(0, n).reduce((left, l) => left - bytes(l.before) - short(l) - bytes(l.after), RECENT_ANSWERS_MAX_BYTES - bytes(head(answers.length - n)) - bytes(RECENT_ANSWERS_RULE));
  let n = lines.length;
  while (n && room(n) < 0) n -= 1;
  if (!n) return { block: '', lines: '' };
  let left = room(n);
  const text = lines.slice(0, n).map((l) => {
    const ask = cut(l.ask, short(l) + left);
    left -= Math.max(0, bytes(ask) - short(l));
    return `${l.before}${ask}${l.after}`;
  }).join('');
  return { block: `${head(answers.length - n)}${text}${RECENT_ANSWERS_RULE}`, lines: text };
}

/** `t` is of the task tree of `task`: under one top-level task with it (teamKeysOf: Main, a VP or a lead is no top of a tree), or below it. Pure. */
function sameTree(task: Task, t: Task, byId: TasksById): boolean {
  const root = (x: Task): string | undefined => teamKeysOf(x, byId, []).find((k) => k.startsWith('root:'));
  if (root(task) === root(t)) return true;
  for (let up = t.parent_task_id, hops = 0; up && hops < 12; up = byId.get(up)?.parent_task_id, hops += 1) if (up === task.id) return true;
  return false;
}

/**
 * Whether the answer `a` has to do with `task` where no outside service sees its card: every task of the card is in a project
 * that syncs, or in `task`'s own project (the Inbox is none: two tasks there share nothing), or of its tree. Beside privacyAllows, never in its place. Pure.
 */
export function inScope(task: Task, a: Pick<HisAnswer, 'tasks'>, byId: TasksById, syncsOut: (t: Task) => boolean): boolean {
  return a.tasks.every((id) => {
    const t = byId.get(id);
    return !!t && (syncsOut(t) || (!isInboxProject(t.project) && sameProject(task.project, t.project)) || sameTree(task, t, byId));
  });
}

/** What the task has for him now: `card`, the question of a card of its own that waits on him; `report`, the one its report asks. */
interface Asking { card?: string; report?: string }

/**
 * Whether the task has a question for him now, read from its records and never from words: a card of its own, a decision letter
 * it sent, a Board choice about it, or its report's own ask while he has not answered that one (in the task, on its card, or
 * through a task above). A card line or an op of the turn that just ended is on its card or letter by then.
 */
async function asksHimNow(task: Task): Promise<Asking | null> {
  const [{ readThreads }, { asksHim }, { repliedSinceAsk }, { reportAsksOwn }, { readOpenLetters }, { personInputAtOf, reportQuestionIds }, { answerFor, answersOf }, { answerContextOf }] = await Promise.all([
    import('./org/threads-store.js'), import('./org/card-decision.js'), import('./org/ask-threads.js'), import('./user-ask-park.js'), import('./same-ask-tree.js'), import('./sessions/person-inputs.js'), import('./same-ask.js'), import('./ask-decision.js'),
  ]);
  const { threads } = await readThreads(task.id).catch(() => ({ threads: [] }));
  const waits = threads.find(asksHim), card = waits && { card: waits.ask ?? waits.title };
  const r = task.status_report;
  const answered = !r || !reportAsksOwn(r) || !!answerFor(answersOf(task), r.ask, Date.now(), answerContextOf(r, task.due_date)) || (!!r.ask_id && threads.some((t) => t.reportAsk?.id === r.ask_id && repliedSinceAsk(t, r.at)));
  // His answer to another question of the task is no word on this one.
  const spoke = answered ? undefined : await personInputAtOf(task, reportQuestionIds(r));
  if (!answered && (!spoke || Date.parse(spoke) < Date.parse(r.at))) return { ...card, report: r.ask! };
  if (card) return card;
  if (task.user_status?.state === 'needs' && task.user_status.source === 'choice') return {};
  return (await readOpenLetters().catch(() => [])).some((l) => l.taskId === task.id) ? {} : null;
}

/** What a turn-end status question lists of his answers. */
export interface RecentAnswers {
  block: string;
  /** Run once the question reached the session, so none is listed again. */
  listed: () => Promise<void>;
  /** Run once the report `said` of that answer is stored, for a session the question never entered the conversation of. */
  toldAfter: (sessionId: string, said: Pick<StatusReport, 'state' | 'ask' | 'kindless_ask'>) => Promise<void>;
}
const NOTHING: RecentAnswers = { block: '', listed: async () => {}, toldAfter: async () => {} };

/**
 * The lines go into the session's conversation when its question ended on them, or may have: its report's question, over by its
 * own word (`close_why`: open-ask-kept.ts keeps who ended it), in a note that starts a turn, since it goes on with his choice
 * and nobody else will wake it; the one on its card while it says it works on, with its next message, since the card still
 * asks him. Told from the records alone, never from the words of either. Never throws.
 */
async function toldAfter(task: Task, asking: Asking, { lines, at }: { lines: string; at: string }, sessionId: string, said: Pick<StatusReport, 'state' | 'ask' | 'kindless_ask'>): Promise<void> {
  try {
    if (said.state === 'needs' || said.kindless_ask) return;
    const { getTask } = await import('./task-manager.js');
    const over = asking.report ? (await getTask(task.id)).status_report?.last_ask?.over : undefined;
    const ended = over?.by === `task:${task.id}` && over.at > task.status_report!.at;
    if (!ended && !(asking.card && said.state === 'working')) return;
    const [{ tellInConversation }, { quoted }] = await Promise.all([import('./ask-repeat.js'), import('./sessions/card-end.js')]);
    const did = ended ? `your question to the user "${quoted(asking.report!, 200)}" was taken off him, on your word` : `you said the work goes on while your card asks the user "${quoted(asking.card!, 200)}"`;
    const body = `At the end of your last turn ${did}. You had just been shown what he answered on cards of other tasks, in a question that is not in this conversation:\n${lines}If one of these settles yours, go on with his choice. ${RECENT_ANSWERS_RULE}`;
    const how = await tellInConversation({ taskId: task.id, sessionId, note: 'what the user answered on other cards', body, key: `recent-answers:${at}`, wakes: ended });
    log.task.info('recent-answers: the session is told in its conversation what it was shown', { taskId: task.id, sessionId, how, ended });
  } catch (err) {
    log.task.warn('recent-answers: the session was not told in its conversation what it was shown', { taskId: task.id, sessionId, error: err instanceof Error ? err.message : String(err) });
  }
}

/** Never throws: with nothing new, no question for him, the switch off, or a record that cannot be read in time, there is no section and nothing is marked. */
export async function recentAnswersFor(task: Task, nowMs = Date.now()): Promise<RecentAnswers> {
  try {
    const { answersToldTo, asksOnceOn, inWindow, syncsOut } = await import('./ask-repeat.js');
    // Its own records first: a task that asks nothing, the usual one, costs no read of every task's cards.
    const asking = await asksOnceOn() ? await asksHimNow(task) : null;
    const read = asking && await answersToldTo(task.id);
    if (!asking || !read) return NOTHING;
    const since = task.answers_listed_at ?? '', projects: Projects = read.projects;
    const news = read.answers.filter((a) => !a.own && a.at > since && inWindow(a, nowMs) && inScope(task, a, read.byId, (t) => syncsOut(t, projects))).sort((a, b) => (a.at < b.at ? 1 : -1));
    if (!news.length) return NOTHING;
    const { quoted } = await import('./sessions/card-end.js');
    const { block, lines } = answersSection(news, (s) => quoted(s, Infinity));
    const at = news[0]!.at;
    return {
      block,
      listed: async () => {
        const { updateTaskRaw } = await import('./task-manager.js');
        // Never back: of two questions that end side by side the one that read less may write last.
        await updateTaskRaw(task.id, (cur) => ({ answers_listed_at: (cur.answers_listed_at ?? '') > at ? cur.answers_listed_at : at }), { push: false, source: 'recent-answers' })
          .catch((err: unknown) => log.task.warn('recent-answers: what was listed is not kept, it is listed once more', { taskId: task.id, error: err instanceof Error ? err.message : String(err) }));
        log.task.info('recent-answers: his answers were listed in the status question', { taskId: task.id, answers: news.length, bytes: bytes(block), upTo: at });
      },
      toldAfter: (sessionId, said) => toldAfter(task, asking, { lines, at }, sessionId, said),
    };
  } catch (err) {
    log.task.debug('recent-answers: not read, nothing is listed', { taskId: task.id, error: err instanceof Error ? err.message : String(err) });
    return NOTHING;
  }
}
