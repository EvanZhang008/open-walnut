/**
 * A turn that ended on an error while its host was out of contact. Its CLI retried the model until it
 * gave up, wrote an error result, and that `session:result` reached nobody: the waits that continue
 * such a turn (endpoint-wait.ts, session-auto-continue.ts) start on that event alone. When the host is
 * back, its fold says only "the last turn is over", which a turn that finished says too.
 *
 *   its process is gone (another machine, a reboot) ──► restart recovery counts the turn as cut
 *                                                       (cutTurnError; restart-loss.ts `turnError`)
 *   its process lives (only the network was away)   ──► the wait that takes this error is opened, as its
 *                                                       event would have (continueUnheardFailure)
 *
 * Which errors: the ones Walnut continues by itself anyway (daemon-core.ts classifyTurnError
 * 'retryable'). A refusal, a sign-in or a prompt too long is the user's, as when it is heard. A turn
 * someone stopped is no error in the fold (daemon-fold.ts `aborted`).
 */
import type { SessionSnapshot } from '../../providers/daemon-fold.js'
import { classifyTurnError, parseTurnErrorLine } from '../../providers/daemon-core.js'
import type { SessionRecord } from '../types.js'
import { log } from '../../logging/index.js'

/** An error result is one line of a few KB; its stream before it does not matter. */
const RESULT_WINDOW_BYTES = 128 * 1024
const READ_DEADLINE_MS = 10_000
/** What is said of an end whose words could not be read. */
export const UNREAD_ERROR = 'an error that could not be read'

type Fold = Pick<SessionSnapshot, 'turnActive' | 'lastResult'>

/** The last turn is over, and it ended on an error. */
export function endedOnError(snap: Fold): boolean {
  return !snap.turnActive && snap.lastResult?.isError === true
}

/** The error's own words, from the result line the fold points at. null: that line holds none. Throws when it cannot be read. */
export async function readTurnError(record: Pick<SessionRecord, 'claudeSessionId' | 'host'>, snap: Fold): Promise<string | null> {
  const end = snap.lastResult?.endOffset ?? 0
  if (!(end > 0)) return null
  const read = async (): Promise<string | null> => {
    const [{ statStreamFile }, { DaemonFileReader }, { readHostOf }] = await Promise.all([
      import('../session-reconcile.js'), import('../daemon-file-reader.js'), import('./session-row-owner.js'),
    ])
    const host = readHostOf(record) ?? '__local__'
    const file = await statStreamFile(record.claudeSessionId, host)
    if (typeof file === 'string') throw new Error(file)
    const start = Math.max(0, end - RESULT_WINDOW_BYTES)
    const part = await new DaemonFileReader(host).readRangeBytes(file.path, start, end - start)
    if (!part) throw new Error('no-stream-file')
    return parseTurnErrorLine(part.buf.toString('utf8').trimEnd().split('\n').pop() ?? '').text
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('no answer in time')), READ_DEADLINE_MS) })
  try { return await Promise.race([read(), late]) } finally { clearTimeout(timer) }
}

/**
 * For a dead process: the error its last turn was cut off by, or null when that turn is over for good.
 * One whose words cannot be read counts as cut: a resume is bounded, and a turn left standing is not.
 */
export async function cutTurnError(record: SessionRecord, snap: Fold, read: typeof readTurnError = readTurnError): Promise<string | null> {
  if (!endedOnError(snap)) return null
  // Heard before its machine went: that wait goes on by itself once the endpoint answers.
  if (record.endpointWait?.state === 'waiting') return null
  try {
    const text = await read(record, snap)
    return classifyTurnError(text) === 'retryable' ? text!.slice(0, 200) : null
  } catch (err) {
    log.session.warn('restart recovery: the error its last turn ended on could not be read; taken as cut', {
      sessionId: record.claudeSessionId, error: err instanceof Error ? err.message : String(err),
    })
    return UNREAD_ERROR
  }
}

/**
 * For a live process whose record still read running (or out of reach): open the wait that takes this
 * error, before the end is written, so the hand-back is held as at a heard end. Returns the error's
 * words for the record, or null. A second report of the same end (its event, read late) changes nothing.
 * `still`: no new turn began meanwhile. Never throws.
 */
export async function continueUnheardFailure(record: SessionRecord, snap: SessionSnapshot, still: () => boolean, read: typeof readTurnError = readTurnError): Promise<string | null> {
  const sid = record.claudeSessionId
  try {
    if (!endedOnError(snap) || record.archived || record.stopRequest?.state === 'pending') return null
    const [{ heldByPersonStop }, { judgedHere }, { isQuietTurn }] = await Promise.all([
      import('./person-stop.js'), import('./judge-of.js'), import('./quiet-turn.js'),
    ])
    if (heldByPersonStop(record) || !judgedHere(sid) || isQuietTurn(sid)) return null
    const autoContinue = async () => (await import('../session-auto-continue.js')).getSessionAutoContinue()
    let text: string | null
    try { text = await read(record, snap) } catch (err) {
      log.session.warn('the error a turn ended on while its host was away could not be read; it is tried once more', { sessionId: sid, error: err instanceof Error ? err.message : String(err) })
      if (still()) (await autoContinue())?.takeUnheard(sid, record.taskId, null)
      return null
    }
    if (!text || !still()) return null
    const { endpointWaitTakes } = await import('./endpoint-wait-takes.js')
    const facts = { isError: true, result: text, teamActive: snap.teamActive, backgroundActive: snap.gatingBgCount > 0 }
    if (endpointWaitTakes(facts)) await (await import('./endpoint-wait.js')).getEndpointWaiter()?.takeUnheard(sid, text)
    else (await autoContinue())?.takeUnheard(sid, record.taskId, text)
    log.session.info('a turn ended on an error while its host was out of contact', { sessionId: sid, taskId: record.taskId ?? null, error: text.slice(0, 200) })
    return text
  } catch (err) {
    log.session.warn('a turn that failed while its host was away could not be taken on', { sessionId: sid, error: err instanceof Error ? err.message : String(err) })
    return null
  }
}
