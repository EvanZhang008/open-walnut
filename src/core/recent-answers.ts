/**
 * What he answered lately on other tasks' cards, listed to a task ONCE in its turn-end status question
 * (sessions/status-question.ts; 2026-12-27).
 *
 * No code and no model judges whether a question of this task is one he answered elsewhere (same-ask.ts, ask-repeat.ts):
 * the session that asks knows. So it is given the answers of the last 7 days it may be told (ask-repeat.ts
 * answersFor: the private mark, areas, projects that sync out), and leaves out a question one of them settles.
 * Nothing is refused for it. An answer on a card of its own is not listed: it reached the task as his message.
 *
 * Once: Task.answers_listed_at keeps the time of the newest answer listed, on the task, since a restart
 * would list them all again. Nothing newer: no section, not a byte. The newest first, within
 * RECENT_ANSWERS_MAX_BYTES; an older one that did not fit is not listed later.
 */
import type { Task } from './types.js';
import type { HisAnswer } from './ask-repeat.js';
import { hisChoice } from './org/his-answers.js';
import { log } from '../logging/index.js';

/** The whole section, heading and sentence included. */
export const RECENT_ANSWERS_MAX_BYTES = 2000;
/** In characters; the longest line in any script fits beside the heading and the sentence. */
const CARD_MAX = 60, TITLE_MAX = 40, ASK_MAX = 140, CHOICE_MAX = 160;

const HEAD = '\n\nThe user answered these on cards of other tasks in the last 7 days (each is told to you once):\n';
const RULE = 'A question of yours that one of them settles is not asked again, since he would have to give the same answer twice. If yours differs, ask it.';

/** One answer as a line: when, the card, the question, what he chose or wrote. `quoted`: masks a credential, then cuts. Pure. */
export function answerLine(a: HisAnswer, nodeTitle: string, quoted: (s: string, max: number) => string): string {
  return `- ${a.at.slice(5, 16).replace('T', ' ')} UTC, card ${a.threadId} "${quoted(a.title, CARD_MAX)}" of ${quoted(nodeTitle, TITLE_MAX)} (${a.node}): `
    + `"${quoted(a.ask, ASK_MAX)}" ${a.pick === undefined ? 'He wrote' : 'He chose'} "${quoted(hisChoice(a), CHOICE_MAX)}".\n`;
}

/** The section: the lines in their order while they fit; '' for none. Pure. */
export function answersSection(lines: readonly string[]): string {
  let left = RECENT_ANSWERS_MAX_BYTES - Buffer.byteLength(HEAD) - Buffer.byteLength(RULE);
  const kept: string[] = [];
  for (const line of lines) {
    left -= Buffer.byteLength(line);
    if (left < 0) break;
    kept.push(line);
  }
  return kept.length ? `${HEAD}${kept.join('')}${RULE}` : '';
}

/** What a turn-end status question lists of his answers, and `listed`: run once the question reached the session, so none is listed again. */
export interface RecentAnswers { block: string; listed: () => Promise<void> }
const NOTHING: RecentAnswers = { block: '', listed: async () => {} };

/** Never throws: with nothing new, the switch off, or a record that cannot be read in time, there is no section and nothing is marked. */
export async function recentAnswersFor(task: Pick<Task, 'id' | 'answers_listed_at'>, nowMs = Date.now()): Promise<RecentAnswers> {
  try {
    const { answersToldTo, inWindow } = await import('./ask-repeat.js');
    const read = await answersToldTo(task.id);
    if (!read) return NOTHING;
    const since = task.answers_listed_at ?? '';
    const news = read.answers.filter((a) => !a.own && a.at > since && inWindow(a, nowMs)).sort((a, b) => (a.at < b.at ? 1 : -1));
    if (!news.length) return NOTHING;
    const { quoted } = await import('./sessions/card-end.js');
    const block = answersSection(news.map((a) => answerLine(a, read.byId.get(a.node)?.title ?? a.node, quoted)));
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
