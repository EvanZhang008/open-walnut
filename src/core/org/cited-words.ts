/**
 * Words an ask cites as the user's (user_kind_words) are words he really wrote. Kept apart from
 * user-kind.ts because the web bundle reads that one (threads-model.ts -> user-kind.ts), and this
 * reaches the task store and the session record, which the browser build cannot load
 * (tests/web/web-reach-guard.test.ts).
 */

/** What a door reads for the check: the kind and the words. */
export interface CitedWords { kind?: unknown; words?: unknown }

/**
 * An ask of kind user_own that rests on words of his stands on ones in Walnut's record: user_kind_words
 * quotes one message of his (user-spoke.ts verifyUsersWords, the check an answer in his place uses, at any
 * time) or one whole sentence of it (quotesHisSentence). His words anywhere in that record count, a stray
 * "ok" in a thread linked to the task too: a brake against invented words, not a proof of what they were
 * about. Read at each explicit door before its lock; `taskId`: the task the ask is about; `callerTaskId`:
 * who writes it. A refusal's message, or null. Never throws. Until 2026-12-23 only an ask that read as
 * "shall I close the task" was checked, told by its words.
 */
export async function citedWordsNotHis(taskId: string, callerTaskId: string, a: CitedWords): Promise<string | null> {
  const words = typeof a.words === 'string' ? a.words.trim() : '';
  if (!words || typeof a.kind !== 'string' || a.kind.trim() !== 'user_own') return null;
  try {
    const [{ getTask, listTasks }, { verifyUsersWords }] = await Promise.all([import('../task-manager.js'), import('../sessions/user-spoke.js')]);
    const task = await getTask(taskId).catch(() => null);
    if (!task) return null;
    const check = await verifyUsersWords(task, callerTaskId, words, await listTasks().catch(() => []), 'question', new Date(0).toISOString(), Date.now(), 'sentence');
    if (check.ok) return null;
  } catch {
    // An unreadable record proves nothing of his: the refusal stands.
  }
  return 'Not sent to the user: the user_kind_words you quote are not one message of his in Walnut\'s record (his task chat, '
    + 'or a thread about the task). Paste that message, or one whole sentence of it, exactly as he wrote it, typos included; or, when he '
    + 'said it elsewhere, leave user_kind_words out and say in user_kind_why what in this question makes it his.';
}
