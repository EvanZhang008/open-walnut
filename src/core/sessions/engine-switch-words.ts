/**
 * His message that starts a task's new session through an engine switch (the composer picked another
 * engine: web/routes/session-chat.ts) is still his request to that node: it is filed under its
 * Threads like any other (org/thread-capture.ts) with the id of the session that got it, once the
 * switch names that session. Only that session's turn end places it (org/thread-chat-first.ts reads
 * which session got his words); a held message with no session is never decided by another one.
 *
 * The switch keeps the wish to file on its own record (EngineSwitchState.file_words), so a switch that
 * waits for the old turn's end, or runs after a restart, files it too. A switch that fails files
 * nothing: his words reached no session, and a cancel that delivers them to the old session files them
 * there (engine-switch.ts, its cancel). Never throws.
 */
import { log } from '../../logging/index.js';

/**
 * File `words` (what he typed) on task `taskId`'s Threads as the message session `sessionId` got,
 * and keep them as an ask owed an answer, as the hinted send does (sessions/user-asks.ts).
 */
export async function fileSwitchWords(taskId: string, words: string | undefined, sessionId: string): Promise<void> {
  if (!words?.trim()) return;
  try {
    const [{ getTask }, { prepareThreadCapture }, { prepareUserAskCapture }] = await Promise.all([
      import('../task-manager.js'), import('../org/thread-capture.js'), import('./user-asks.js'),
    ]);
    const task = await getTask(taskId);
    const capture = await prepareThreadCapture({ task, message: words, inChat: true, sid: sessionId });
    await capture?.commit({ told: false });
    await (await prepareUserAskCapture({ task, message: words, inChat: true, sid: sessionId }))?.commit();
  } catch (err) {
    log.session.warn('org threads: switched request not filed', { taskId, sessionId, error: err instanceof Error ? err.message : String(err) });
  }
}
