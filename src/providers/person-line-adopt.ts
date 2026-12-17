/**
 * The foreground call a turn waits on, known again after a server restart (experiment
 * `person_line_backgrounds_tool`, person-line-wait.ts).
 *
 * A restarted server attaches to the CLI the session daemon kept alive and, without a floor to read
 * on from, reads only what the CLI writes next: the tool_use line of a Bash command or subagent that
 * was already running is never read, so a person line written behind it waited as before the
 * experiment (the call was unknown to the wait). The attach already folds the stream's tail
 * (session-reconcile.ts fetchStreamTailFold), and that fold names the main-lane calls still open
 * at its end (`openCalls`, with the live stream's own rule, observeCallLine). The stream goes on
 * between that read and the attach's cursor (a subagent writes many lines a second), so the lines in
 * between are read and folded on top before the calls are handed over: a call that returned there,
 * or a turn that ended there, is never handed over. A stretch that cannot be read whole, from the
 * same file, by its deadline hands over nothing: the wait goes on as it did before.
 */
import { mayTouchCalls, OpenCallFold, type OpenCall } from './person-line-wait.js'
import { sameStreamEpoch } from './stream-epoch-core.js'

/** The longest stretch between the fold's end and the attach's cursor read on (one range read). */
export const CALL_GAP_MAX_BYTES = 512 * 1024
/** How long that read may take: past it, nothing is handed over. */
export const CALL_GAP_DEADLINE_MS = 5_000

/** The attach's fold of the stream's tail, as attach-evidence.ts read it. */
export interface FoldedTail {
  /** `openCallsAt`: the end of the last whole line the fold read (session-reconcile.ts). */
  fold: { openCalls?: OpenCall[]; openCallsAt?: number }
  fileSize: number
  streamEpoch?: string
}

export interface CallGapReader {
  /** The stream file as it is now, or why there is none. */
  stat(): Promise<{ path: string; size: number; epoch?: string } | string>
  read(path: string, start: number, length: number): Promise<{ buf: Buffer } | null>
}

/** The session's own stream file, through the daemon reader of the host the attach's fold read. */
export function streamCallGapReader(sessionId: string, host: string | null | undefined): CallGapReader {
  return {
    stat: async () => (await import('../core/session-reconcile.js')).statStreamFile(sessionId, host),
    read: async (p, start, length) => {
      const { DaemonFileReader } = await import('../core/daemon-file-reader.js')
      return new DaemonFileReader(host ?? '__local__').readRangeBytes(p, start, length)
    },
  }
}

/**
 * The main-lane calls open at the attach's cursor, or null when that cannot be told.
 *
 * `late`: the fold was read after the attach answered (evidence that missed the send budget). Read
 * before the attach (the ordinary path), the fold saw a file that has only grown since: a cursor
 * short of the fold's end is another file (truncated, or a respawned process's stream), whose ids
 * are not this turn's, and nothing is handed over. A late fold that read up to the cursor or past
 * it is the answer itself: what the live stream said after the cursor reaches the wait on its own,
 * and the wait refuses a call it saw return or a turn it saw end (PersonLineWait.adopt). Either way
 * the file must still be the one the fold read (its epoch), when the fold names one.
 */
export async function openCallsAtCursor(
  tail: FoldedTail,
  cursor: number,
  reader: () => CallGapReader,
  opts: { late?: boolean; deadlineMs?: number } = {},
): Promise<OpenCall[] | null> {
  const calls = tail.fold.openCalls ?? []
  if (calls.length === 0) return []
  const end = tail.fold.openCallsAt
  if (end === undefined || !Number.isSafeInteger(cursor) || cursor <= 0) return null
  if (cursor < end && !opts.late) return null
  if (cursor - end > CALL_GAP_MAX_BYTES) return null
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), opts.deadlineMs ?? CALL_GAP_DEADLINE_MS); timer.unref?.() })
  try {
    return await Promise.race([readOn(calls, tail, end, cursor, reader()), late])
  } catch {
    return null
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function readOn(calls: OpenCall[], tail: FoldedTail, end: number, cursor: number, r: CallGapReader): Promise<OpenCall[] | null> {
  const gap = cursor > end
  // Nothing to read and no file identity to check: the fold is the answer.
  if (!gap && tail.streamEpoch === undefined) return calls
  const file = await r.stat()
  if (typeof file === 'string' || file.size < Math.max(cursor, end)) return null
  // Another file (a rewrite, a new incarnation): its offsets are not the fold's.
  if (tail.streamEpoch !== undefined && file.epoch !== undefined && !sameStreamEpoch(file.epoch, tail.streamEpoch)) return null
  if (!gap) return calls
  const length = cursor - end
  const res = await r.read(file.path, end, length)
  if (!res || res.buf.length !== length) return null
  // The fold ended on a line's end: a stretch that starts inside a line is not the fold's next line.
  if (res.buf[0] !== 0x7b) return null
  const fold = new OpenCallFold(calls)
  for (const line of res.buf.toString('utf8').split('\n')) {
    if (!line.trim() || !mayTouchCalls(line)) continue
    try { fold.observe(JSON.parse(line)) } catch { return null }
  }
  return fold.list()
}
