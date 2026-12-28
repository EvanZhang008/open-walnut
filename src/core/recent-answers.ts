/**
 * What he answered lately on other tasks' cards, listed to a task ONCE in its turn-end status question
 * (sessions/status-question.ts; 2026-12-27).
 *
 * No code and no model judges whether a question of this task is one he answered elsewhere (same-ask.ts, ask-repeat.ts):
 * the session that asks knows. So it is given the answers of the last 7 days it may be told (ask-repeat.ts
 * answersFor: the private mark, areas, projects that sync out), and leaves out a question one of them settles.
 * Nothing is refused for it. An answer on a card of its own is not listed: it reached the task as his message.
 *
 * Only to a task that has a question for him (asksHimNow): one that asks nothing is given none and nothing is
 * marked, so they are listed the first time it does ask.
 *
 * Once: Task.answers_listed_at keeps the time of the newest answer listed, on the task, since a restart
 * would list them all again. Nothing newer: no section, not a byte. The newest first, within
 * RECENT_ANSWERS_MAX_BYTES; an older one that did not fit is not listed later.
 */
import type { Task } from './types.js';
import type { HisAnswer } from './ask-repeat.js';
import { hisChoice } from './org/his-answers.js';
import { truncateUtf8 } from './outside-content.js';
import { log } from '../logging/index.js';

/** The whole section, heading and sentence included. */
export const RECENT_ANSWERS_MAX_BYTES = 1000;
/**
 * In bytes. A line is cut in its question first, down to ASK_MIN; the card's name and his choice have room of their own,
 * the choice the most (a condition he put under it is part of it). The longest line of all fits beside the heading and the sentence.
 */
const LINE_MAX = 240, NAME_MAX = 90, CHOICE_MAX = 300, ASK_MIN = 60;

const HEAD = '\n\nThe user answered these on cards of other tasks in the last 7 days (each is told to you once):\n';
const RULE = 'An answer counts only for the very thing it was asked about, so do not ask that again, but never take it as his yes to another matter, however close: ask him that one.';

const bytes = (s: string): number => Buffer.byteLength(s);
const cut = (s: string, max: number): string => (bytes(s) <= max ? s : `${truncateUtf8(s, max - 3).text}\u2026`);

/** One answer as a line: when, the card and its task (what thread_get reads the rest with), the question, what he chose or wrote. `masked`: hides a credential, before any cut. Pure. */
export function answerLine(a: HisAnswer, masked: (s: string) => string): string {
  const head = `- ${a.at.slice(5, 16).replace('T', ' ')} UTC, card ${a.threadId} "${cut(masked(a.title), NAME_MAX)}" (task ${a.node}): "`;
  const tail = `" ${a.pick === undefined ? 'He wrote' : 'He chose'} "${cut(masked(hisChoice(a)), CHOICE_MAX)}".\n`;
  return `${head}${cut(masked(a.ask), Math.max(ASK_MIN, LINE_MAX - bytes(head) - bytes(tail)))}${tail}`;
}

/** The section: the lines in their order while they fit; '' for none. Pure. */
export function answersSection(lines: readonly string[]): string {
  let left = RECENT_ANSWERS_MAX_BYTES - bytes(HEAD) - bytes(RULE);
  const kept: string[] = [];
  for (const line of lines) {
    left -= bytes(line);
    if (left < 0) break;
    kept.push(line);
  }
  return kept.length ? `${HEAD}${kept.join('')}${RULE}` : '';
}

/**
 * Whether the task has a question for him now, read from its records and never from words: a card of its own, a decision letter
 * it sent, a Board choice about it, or its report's own ask while he has not answered that one (in the task, on its card, or
 * through a task above). A card line or an op of the turn that just ended is on its card or letter by then.
 */
export async function asksHimNow(task: Task): Promise<boolean> {
  const [{ readThreads }, { asksHim }, { repliedSinceAsk }, { reportAsksOwn }, { personInputAtOf, readOpenLetters }, { answerFor, answersOf }] = await Promise.all([
    import('./org/threads-store.js'), import('./org/card-decision.js'), import('./org/ask-threads.js'), import('./user-ask-park.js'), import('./same-ask-tree.js'), import('./same-ask.js'),
  ]);
  const { threads } = await readThreads(task.id).catch(() => ({ threads: [] }));
  if (threads.some(asksHim)) return true;
  if (task.user_status?.state === 'needs' && task.user_status.source === 'choice') return true;
  if ((await readOpenLetters().catch(() => [])).some((l) => l.taskId === task.id)) return true;
  const r = task.status_report;
  if (!r || !reportAsksOwn(r) || answerFor(answersOf(task), r.ask)) return false;
  if (r.ask_id && threads.some((t) => t.reportAsk?.id === r.ask_id && repliedSinceAsk(t, r.at))) return false;
  const spoke = await personInputAtOf(task);
  return !spoke || Date.parse(spoke) < Date.parse(r.at);
}

/** What a turn-end status question lists of his answers, and `listed`: run once the question reached the session, so none is listed again. */
export interface RecentAnswers { block: string; listed: () => Promise<void> }
const NOTHING: RecentAnswers = { block: '', listed: async () => {} };

/** Never throws: with nothing new, no question for him, the switch off, or a record that cannot be read in time, there is no section and nothing is marked. */
export async function recentAnswersFor(task: Task, nowMs = Date.now()): Promise<RecentAnswers> {
  try {
    const { answersToldTo, inWindow } = await import('./ask-repeat.js');
    const read = await answersToldTo(task.id);
    if (!read) return NOTHING;
    const since = task.answers_listed_at ?? '';
    const news = read.answers.filter((a) => !a.own && a.at > since && inWindow(a, nowMs)).sort((a, b) => (a.at < b.at ? 1 : -1));
    if (!news.length || !(await asksHimNow(task))) return NOTHING;
    const { quoted } = await import('./sessions/card-end.js');
    const block = answersSection(news.map((a) => answerLine(a, (s) => quoted(s, Infinity))));
    const at = news[0]!.at;
    return {
      block,
      listed: async () => {
        const { updateTaskRaw } = await import('./task-manager.js');
        await updateTaskRaw(task.id, { answers_listed_at: at }, { push: false, source: 'recent-answers' })
          .catch((err: unknown) => log.task.warn('recent-answers: what was listed is not kept, it is listed once more', { taskId: task.id, error: err instanceof Error ? err.message : String(err) }));
        log.task.info('recent-answers: his answers were listed in the status question', { taskId: task.id, answers: news.length, bytes: Buffer.byteLength(block), upTo: at });
      },
    };
  } catch (err) {
    log.task.debug('recent-answers: not read, nothing is listed', { taskId: task.id, error: err instanceof Error ? err.message : String(err) });
    return NOTHING;
  }
}
