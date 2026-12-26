/**
 * The first message of a session stopped before its CLI read it.
 *
 * A fresh start carries its first message inside the start itself: no queue row holds it, so it is in
 * no list a stop sets aside. Claude Code writes it into the transcript as it says `init`, seconds after
 * the spawn, and a stop before that ended a process that had written nothing (2026-12-26, a session on a
 * host and one on this machine alike: a person's words were in no queue and no history, gone). So the
 * start's own message is set aside as the queue's are: a parked row the chat shows with Retry, under the
 * launch bubble's id. Retry starts the session under its own id with that message.
 *
 * Only words nobody read are kept: a transcript means the CLI had them (its `init` can be lost behind
 * the stop), and they show there.
 */
import { log } from '../../logging/index.js'
import { STOP_PARKED_REASON } from '../relay-fates.js'
import { isSessionStopSuperseded } from './session-stop.js'
import { forgetLaunchPrompt, launchPromptId } from './launch-prompts.js'

/** A start's first message: its words, and the file a long one was spilled to, which the words name. */
export interface StartLine { text: string; spill?: string }

/**
 * Set `line` aside in `sid`'s queue, parked with `reason`. `wasRead`: whether the session's transcript
 * exists (undefined: not known, and the words are kept: shown twice is better than lost). Never throws.
 * False only when the words could not be stored: the caller still has them.
 */
export async function keepStoppedStartLine(sid: string, line: StartLine, reason: string, wasRead?: () => Promise<boolean | undefined>): Promise<boolean> {
  if (!sid || !line.text.trim()) return true
  try {
    if (await wasRead?.().catch(() => undefined)) {
      log.session.info('stopped start: its CLI had read the first message; it is in the conversation', { sessionId: sid })
      return true
    }
    const { enqueueUntilStored } = await import('../session-message-queue.js')
    // A file that cannot be read leaves the words as they are (their head is in them).
    const text = line.spill
      ? await (await import('./quick-start-spill.js')).unspill(line.text, line.spill).catch((err: unknown) => {
        log.session.warn('stopped start: the file of its long message could not be read', { sessionId: sid, error: err instanceof Error ? err.message : String(err) })
        return line.text
      })
      : line.text
    // No uuid kept: a CLI that cancelled the line knows it and would skip a Retry under the same one.
    const store = (heldReason: string) => enqueueUntilStored(sid, text, { id: launchPromptId(sid), heldReason })
    // A person's stop is under way: whatever ended the start, the words wait for that person.
    const row = await store(reason).catch((err: unknown) => {
      if (!isSessionStopSuperseded(err)) throw err
      reason = STOP_PARKED_REASON
      return store(reason)
    })
    forgetLaunchPrompt(sid)
    log.session.info('stopped start: its first message was never read; it waits in the chat with Retry', { sessionId: sid, messageId: row.id, reason })
    ;(await import('../../providers/claude-code-session.js')).reportBatchFailed(sid, [row.id], reason, {})
    return true
  } catch (err) {
    log.session.error('stopped start: keeping its first message failed', { sessionId: sid, error: err instanceof Error ? err.message : String(err) })
    return false
  }
}
