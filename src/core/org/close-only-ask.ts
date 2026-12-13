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

/**
 * The close names the task itself as what it closes (review r1, 2026-12-13: "close it", "close this",
 * "complete this purchase" were real decisions of his read as close-only). English: a close word
 * whose object is "task" with at most a determiner between, the task marked or set done, or the task
 * as the subject of a done word ("Is this task finished", "Can this task be closed"). Never "task's".
 * The clause ends at the task (review r2: "close the task meeting", "complete the task by paying the
 * invoice", "close the task for Alice" carry the real step after it): only "now", "please" and the
 * like, the close's own alternative or a question back about it ("can I close it?") may follow.
 */
const DET = String.raw`(?:(?:this|the|that|my|your|our)\s+)?`;
const CLOSES_TASK_EN = new RegExp([
  String.raw`\b(?:close|closing|complete|completing|finish|finishing|archive|archiving|wrap(?:ping)?\s+up)\s+(?:out\s+|up\s+)?${DET}task\b(?!['\u2019]s)`,
  String.raw`\b(?:mark|marking|set|setting|move|moving)\s+${DET}task\s+(?:as\s+|to\s+)?(?:done|complete|completed|finished|closed|resolved)\b`,
  String.raw`\b(?:is|can|could|should|shall|may)\s+(?:this|the)\s+task\s+(?:now\s+)?(?:be\s+)?(?:marked\s+(?:as\s+)?)?(?:closed|complete|completed|finished|done)\b`,
].join('|'), 'i');
/** What may follow the close in its sentence: nothing that names a step or a thing (no preposition, no noun). */
const TAIL_EN = /^(?:\s*,?\s*(?:now|please|yet|already|today|for now|as well|then|or (?:keep|leave) (?:it|this task|the task) open|or not|(?:can|shall|should|may) i (?:close|archive|complete|finish) it(?: now)?|want me to|ok|okay|right))*\s*[?.!]*$/i;
/** A second matter in the close sentence: another clause or an alternative ("or keep it open" and "or not" are the close's own). */
const SECOND_EN = /\b(?:and|or|then|also|but|after|before|plus)\b/i;
const OWN_ALTERNATIVE_EN = /\bor\s+(?:(?:keep|leave)\s+(?:it|this task|the task)\s+open|not)\b/gi;
/** Something that is not the task (an outward, paid or destructive step, or a thing of his), anywhere in the ask. */
const OTHER_EN = /\b(?:pr|pull request|merge request|issue|ticket|cr|code review|branch|repo|repository|account|instance|cluster|server|stack|bucket|database|db|vpc|security group|domain|subscription|plan|purchase|order|payment|transfer|migration|delete|deleting|remove|removing|cancel|cancelling|discard|reject|send|post|publish|push|deploy|pay|buy|approve|sign|login|log in|password|key|phone|device|machine|thread)\b/i;
/** Close words in Chinese: close (and its spoken forms), end, finish, mark complete, wrap up, archive. */
const CLOSE_ZH = /(?:\u5173\u95ed|\u5173\u6389|\u5173\u4e86|\u7ed3\u675f|\u7ed3\u6389|\u5b8c\u7ed3|\u6536\u5c3e|\u6807\u8bb0\u4e3a?\u5b8c\u6210|\u5f52\u6863)/;
/**
 * The close of the task in Chinese, the clause ending at the task (review r2: "end the task meeting",
 * "close the PR linked to this task", "close the task and the bill" carry another thing after renwu).
 * Two shapes, spaces dropped: the close then the task ("yao guanbi zhege renwu ma"), or the task as
 * the topic then the close ("zhege renwu wancheng le, yao guanbi ma", "renwu yi wancheng, keyi guidang
 * ma", "ba renwu guandiao"). After the task or the close only a question particle, le or a mark.
 */
/** this, that, the current (zhege, gai, ci, ben, zhexiang, dangqian). */
const DET_ZH = String.raw`(?:\u8fd9\u4e2a|\u8fd9\u9879|\u8be5|\u6b64|\u672c|\u5f53\u524d)?`;
/** Question particles and le, then question or stop marks. */
const END_ZH = String.raw`[\u5417\u5462\u4e86\u5427\u554a]*[\uff1f?\u3002.\uff01!]*$`;
/** A request lead: now, want, may, can, whether, want-or-not, need; me. */
const ASK_ZH = String.raw`(?:\u73b0\u5728)?(?:\u8981\u4e0d\u8981|\u662f\u5426|\u53ef\u4ee5|\u80fd\u5426|\u80fd|\u9700\u8981|\u8981)?(?:\u6211)?(?:\u73b0\u5728)?`;
/** The task as topic: already, may, done (wancheng, zuowan, jieshu) le, a comma. */
const TOPIC_ZH = String.raw`(?:\u5df2\u7ecf|\u5df2|\u53ef\u4ee5|\u80fd|\u73b0\u5728)?(?:\u5b8c\u6210|\u505a\u5b8c|\u7ed3\u675f)?\u4e86?[\uff0c,]?`;
const CLOSES_TASK_ZH = new RegExp([
  String.raw`^${ASK_ZH}${CLOSE_ZH.source}(?:\u6389)?${DET_ZH}\u4efb\u52a1${END_ZH}`,
  String.raw`^(?:${ASK_ZH}\u628a)?${DET_ZH}\u4efb\u52a1${TOPIC_ZH}${ASK_ZH}${CLOSE_ZH.source}(?:\u6389|\u5b83)?${END_ZH}`,
].join('|'));
/** Another matter in Chinese: delete, send, publish, pay, buy, merge, ticket, account, password, deploy, instance, cluster, subscription, server, branch, domain, database, thread; or, then, also. */
const OTHER_ZH = /(?:\u5220\u9664|\u53d1\u9001|\u53d1\u5e03|\u4ed8\u8d39|\u8d2d\u4e70|\u5408\u5e76|\u5de5\u5355|\u8d26\u53f7|\u8d26\u6237|\u5bc6\u7801|\u90e8\u7f72|\u5b9e\u4f8b|\u96c6\u7fa4|\u8ba2\u9605|\u670d\u52a1\u5668|\u5206\u652f|\u57df\u540d|\u6570\u636e\u5e93|\u8bdd\u9898|\u8fd8\u662f|\u6216\u8005|\u7136\u540e|\u5e76\u4e14|\u987a\u4fbf)/;

/** A sentence that asks or tells him something: a question mark, a request word, or words to him. */
const ADDRESSES_EN = /[?]|\b(?:you|your|please|let me know|tell me|me)\b/i;
/** Question and request words in Chinese: ma, whether, want-or-not, please, you, the full-width question mark. */
const ADDRESSES_ZH = /[\uff1f\u5417\u5462\u8bf7\u4f60\u60a8]|\u662f\u5426|\u8981\u4e0d\u8981|\u53ef\u4ee5\u5417/;
/** A plain statement of where things stand (English: to be or have, a past form, a state word; Chinese: le, already, is). */
const STATES_EN = /\b(?:is|are|was|were|has|have|had|pass|passes|works|ready|done|green|live)\b|\b\w{2,}ed\b/i;
const STATES_ZH = /[\u4e86\u5df2\u662f]/;

/** The ask's sentences: split after a stop, a question or an exclamation mark (an ASCII one only before a space, so "3.5" stays whole). */
function sentences(text: string): string[] {
  return text.split(/(?<=[.?!])\s+|(?<=[\u3002\uff1f\uff01])\s*/).map((s) => s.trim()).filter(Boolean);
}

/** One sentence that asks only to close the task itself. */
function closeSentence(s: string): boolean {
  const en = CLOSES_TASK_EN.exec(s);
  if (en) return TAIL_EN.test(s.slice(en.index + en[0].length)) && !SECOND_EN.test(s.slice(0, en.index).replace(OWN_ALTERNATIVE_EN, ''));
  return CLOSES_TASK_ZH.test(s.replace(/\s+/g, ''));
}

/** One sentence that only says where things stand: no question, no request, a statement's verb. */
function plainStatement(s: string): boolean {
  if (ADDRESSES_EN.test(s) || ADDRESSES_ZH.test(s)) return false;
  return STATES_EN.test(s) || STATES_ZH.test(s);
}

/** Whether `text` names something other than the task (an account, a PR, a purchase...): a card titled so is about that thing. Pure. */
export function namesOtherThing(text: string | undefined): boolean {
  return OTHER_EN.test(text ?? '') || OTHER_ZH.test(text ?? '');
}

/**
 * The ask's only question is whether to close the task itself, named as the task: every other
 * sentence is a plain statement, and nothing in it names another thing. Pure.
 */
export function asksOnlyToClose(ask: string | undefined): boolean {
  const text = (ask ?? '').replace(/\s+/g, ' ').trim();
  if (!text || namesOtherThing(text)) return false;
  const all = sentences(text);
  const close = all.filter(closeSentence);
  return close.length > 0 && all.every((s) => close.includes(s) || plainStatement(s));
}

/**
 * The kinds the close rule may read past: none named (the turn-end line's own verdict), or user_own.
 * Any other kind the session wrote (spending, outward, credentials...) keeps its ask his, whatever
 * its words (review r1: a purchase asked as "Should I complete this purchase?"). Pure.
 */
export function closeRuleReadsPast(kind: string | undefined | null): boolean {
  return !kind || kind === 'user_own';
}

/** What the session hears when its ask only asked to close the task (status-question.ts, and the explicit doors' refusal). */
export const CLOSE_ASK_RULE =
  'Whether to close the task is never the user\'s question: closing is reversible (any new message reopens it), so it is yours. '
  + 'When the work and every request you hold are done, close it with task_complete; otherwise keep working. Nothing was put on the user.';

/** How the session honors his standing "ask me before you close it": his words, pasted as he wrote them. */
export const HIS_WORDS_WAY =
  'If he asked you to ask him before closing, paste that message of his, or one whole sentence of it, in user_kind_words exactly as he wrote it, typos included.';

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
