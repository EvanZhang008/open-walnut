/**
 * The server doors of the close rule (close-only-ask.ts): telling the session, and checking his cited
 * words in Walnut's record. Kept apart from the pure rule because the web bundle reads the rule
 * (threads-model.ts -> user-kind.ts -> close-only-ask.ts), and these reach the task store and the
 * session record, which the browser build cannot load (tests/web/web-reach-guard.test.ts).
 */
import { asksOnlyToClose, CLOSE_ASK_RULE, closeRuleReadsPast, HIS_WORDS_WAY, namesOtherThing } from './close-only-ask.js';

/** A status answer's ask read as no ask for asking only to close (`waitingOn`: its words): the session's next message tells it so. */
export async function tellCloseAsk(sessionId: string, taskId: string, waitingOn: string | undefined): Promise<void> {
  if (!asksOnlyToClose(waitingOn)) return;
  const { rideLine } = await import('../sessions/status-riding.js');
  rideLine(sessionId, `close-ask:${taskId}`, `- Your status answer asked the user whether to close this task. ${CLOSE_ASK_RULE} The call: task_complete {"id":"${taskId}"}.`);
}

/** What a door reads for the close rule's cited words: the kind, the words, the card's question and its title. */
export interface CloseAskWords {
  kind?: unknown; words?: unknown; question?: string; title?: string;
}

/**
 * A close-only ask let through on his cited words (userKindVerdict) stands on words he really wrote:
 * user_kind_words must quote one message of his in Walnut's record (user-spoke.ts verifyUsersWords,
 * the check an answer in his place uses, at any time, or one whole sentence of it: quotesHisSentence).
 * His words anywhere in that record count, a stray "ok" in a thread linked to the task too: a brake
 * against invented words, not a proof they were about the close. Read at each explicit door before its lock;
 * `taskId`: the task the ask is about; `callerTaskId`: who writes it. A refusal's message, or null. Never throws.
 */
export async function closeAskWordsRefusal(taskId: string, callerTaskId: string, a: CloseAskWords): Promise<string | null> {
  const words = typeof a.words === 'string' ? a.words.trim() : '';
  const kind = typeof a.kind === 'string' ? a.kind.trim() : '';
  if (!words || !kind || !closeRuleReadsPast(kind) || !asksOnlyToClose(a.question) || namesOtherThing(a.title)) return null;
  try {
    const [{ getTask, listTasks }, { verifyUsersWords }] = await Promise.all([import('../task-manager.js'), import('../sessions/user-spoke.js')]);
    const task = await getTask(taskId).catch(() => null);
    if (!task) return null;
    const check = await verifyUsersWords(task, callerTaskId, words, await listTasks().catch(() => []), 'close', new Date(0).toISOString(), Date.now(), true);
    if (check.ok) return null;
  } catch {
    // An unreadable record proves nothing of his: the refusal stands.
  }
  return 'Not sent to the user: the user_kind_words you quote are not one message of his in Walnut\'s record (his task chat, '
    + `or a thread about the task), so they do not make closing this task his. ${HIS_WORDS_WAY} ${CLOSE_ASK_RULE}`;
}
