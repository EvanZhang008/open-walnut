/**
 * An ask whose only question is whether to close the task is never the user's (2026-12-13, QA on a
 * served build: two of four replies with a real result filled the card, and then the card turned to
 * Needs you because the status answer asked "shall I close this task?"). Closing a task is
 * reversible (any new message reopens it, docs/reference/tasks-and-teams.md) and an agent may set
 * COMPLETE itself, so by the charter (team-charter.ts, "Only some things are the user's to decide")
 * it is the agent's to do: it closes the task when the work is done, or keeps working.
 *
 * Read by every door that puts an ask on him: the status answer and the turn-end report
 * (session-hooks/builtins.ts readStatusReport: the ask is no ask, read as a report, and the session
 * is told, status-question.ts), and the explicit ones through userKindVerdict (task_report_set,
 * thread_update into needs, an action_required letter: refused, unless the user's own earlier words
 * are cited for it). A word rule, on the safe side: an ask with anything else in it (another
 * question, an instruction, a sentence it cannot read as a plain statement) is left alone. Pure but
 * for tellCloseAsk.
 */

/** Words that close or finish the task, its card or this subject (English). */
const CLOSE_EN = /\b(?:close|closing|closed|complete|completing|completed|finish|finishing|finished|wrap(?:ping)? up|mark(?:ing)?\b[^.?!]{0,30}\b(?:done|complete|completed|finished))\b/i;
/** What is closed: the task itself, its card or subject, or "this" / "it" with nothing else named. */
const OBJECT_EN = /\b(?:task|card|thread|subject|request|this|it)\b/i;
/** Something closed that is not the task (an outward or destructive step), or a second matter. */
const OTHER_EN = /\b(?:pr|pull request|merge request|issue|ticket|cr|code review|branch|account|instance|cluster|server|delete|deleting|remove|removing|cancel|cancelling|discard|reject|send|post|publish|push|deploy|pay|buy|approve|sign|login|log in|password|key|phone|device|machine)\b/i;
/** Close words in Chinese: close, end, finish, mark complete, wrap up. */
const CLOSE_ZH = /(?:\u5173\u95ed|\u7ed3\u675f|\u5b8c\u7ed3|\u6536\u5c3e|\u6807\u8bb0\u4e3a?\u5b8c\u6210|\u5f52\u6863)/;
/** The task, this one, the card (Chinese). */
const OBJECT_ZH = /(?:\u4efb\u52a1|\u8fd9\u4e2a|\u6b64|\u5b83|\u5361\u7247|\u8bdd\u9898)/;
/** Delete, send, publish, pay, merge, ticket, account (Chinese): another matter than the close. */
const OTHER_ZH = /(?:\u5220\u9664|\u53d1\u9001|\u53d1\u5e03|\u4ed8\u8d39|\u8d2d\u4e70|\u5408\u5e76|\u5de5\u5355|\u8d26\u53f7|\u5bc6\u7801|\u90e8\u7f72)/;

/** A sentence that asks or tells him something: a question mark, a request word, or words to him. */
const ADDRESSES_EN = /[?]|\b(?:you|your|please|let me know|tell me|me)\b/i;
/** Question and request words in Chinese: ma, whether, want-or-not, please, you, the full-width question mark. */
const ADDRESSES_ZH = /[\uff1f\u5417\u5462\u8bf7\u4f60\u60a8]|\u662f\u5426|\u8981\u4e0d\u8981|\u53ef\u4ee5\u5417/;
/** A plain statement of where things stand (English: a form of to be or have; Chinese: le, already, is). */
const STATES_EN = /\b(?:is|are|was|were|has|have|had)\b/i;
const STATES_ZH = /[\u4e86\u5df2\u662f]/;

/** The ask's sentences: split after a stop, a question or an exclamation mark (an ASCII one only before a space, so "3.5" stays whole). */
function sentences(text: string): string[] {
  return text.split(/(?<=[.?!])\s+|(?<=[\u3002\uff1f\uff01])\s*/).map((s) => s.trim()).filter(Boolean);
}

/** One sentence that asks only to close the task. */
function closeSentence(s: string): boolean {
  if (OTHER_EN.test(s) || OTHER_ZH.test(s)) return false;
  return (CLOSE_EN.test(s) && OBJECT_EN.test(s)) || (CLOSE_ZH.test(s) && OBJECT_ZH.test(s));
}

/** One sentence that only says where things stand: no question, no request, a statement's verb. */
function plainStatement(s: string): boolean {
  if (ADDRESSES_EN.test(s) || ADDRESSES_ZH.test(s)) return false;
  return STATES_EN.test(s) || STATES_ZH.test(s);
}

/** The ask's only question is whether to close the task (or its card): every other sentence is a plain statement. Pure. */
export function asksOnlyToClose(ask: string | undefined): boolean {
  const all = sentences((ask ?? '').replace(/\s+/g, ' ').trim());
  if (!all.length) return false;
  const close = all.filter(closeSentence);
  return close.length > 0 && all.every((s) => close.includes(s) || plainStatement(s));
}

/** What the session hears when its ask only asked to close the task (status-question.ts, and the explicit doors' refusal). */
export const CLOSE_ASK_RULE =
  'Whether to close the task is never the user\'s question: closing is reversible (any new message reopens it), so it is yours. '
  + 'When the work and every request you hold are done, close it with task_complete; otherwise keep working. Nothing was put on the user.';

/** A status answer's ask read as no ask for asking only to close (`waitingOn`: its words): the session's next message tells it so. */
export async function tellCloseAsk(sessionId: string, taskId: string, waitingOn: string | undefined): Promise<void> {
  if (!asksOnlyToClose(waitingOn)) return;
  const { rideLine } = await import('../sessions/status-riding.js');
  rideLine(sessionId, `close-ask:${taskId}`, `- Your status answer asked the user whether to close this task. ${CLOSE_ASK_RULE}`);
}
