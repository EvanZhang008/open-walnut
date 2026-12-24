/**
 * What goes ahead on the bulk channel's own paced connection, and how a big upload yields to it
 * (2026-12-11).
 *
 * The connection is one stream of bytes going up at the pace, and a frame is one run of them: an
 * answer written after a frame waits for all of it. The send gate (paced-send-gate.ts) already
 * writes an upload only once a few seconds of the pace are ahead, and writes a relay answer at
 * once, but a single upload frame could still be a minute of the pace (2026-12-10 19:57Z: the
 * picture manifest, about 1.15 MB at 21.8 KB/s, 54 s), and two new sessions' tool lists behind it
 * were answered with an error and ran a minute without Walnut tools.
 *
 * So, to a daemon that takes chunks (frame-chunks-v1), an upload bigger than CHUNK_SECS of the pace
 * goes as chunks of about that much, each one admitted by the gate like any upload. An answer a
 * caller waits for (ANSWERS_FIRST) never waits in the gate: it goes whole between two chunks,
 * behind at most the few seconds the gate lets ahead plus one chunk. A daemon without the
 * capability, or an unpaced connection, gets every frame whole, as before.
 *
 * Except a big answer, over ANSWER_WHOLE_MAX_SECS of the pace: it goes as chunks too, so the smaller
 * answers after it pass between them (2026-12-24, 13.7 KB/s to a dev host: one task's whole Threads,
 * 1.1 MB packed, went up as one frame for 80 s, and every tool list and answer behind it was late).
 *
 * tests/providers/paced-chunk-send.test.ts holds the rules; tests/providers/daemon-connection-paced-gate.test.ts
 * holds DaemonConnection to them on a real paced forward.
 */
import { abortChunkFrame, frameChunks } from './frame-chunks.js'
import { markLinkFailure } from './link-failure.js'
import { fitsAlone, upSecs, YIELD_MAX_SECS, type LateAnswer } from './paced-send-gate.js'

/** A chunk is about this much time at the pace: what an answer written after it waits for at most. */
export const CHUNK_SECS = 1
export const CHUNK_MIN_BYTES = 16 * 1024
export const CHUNK_MAX_BYTES = 256 * 1024
/**
 * The longest an answer may hold the connection as one frame. A tool list (about 90 KB, 7 s at a dev
 * host's pace, its caller waits 20 s) is under it and keeps going whole and first; behind another
 * answer this long, and what the gate lets ahead, it still arrives in time.
 */
export const ANSWER_WHOLE_MAX_SECS = 8

/**
 * The commands that carry an answer a caller on the host waits for. Each goes on the paced
 * connection whole and ahead of the uploads waiting there (the gate's `first`), a big one as chunks
 * (chunkPlan), and its sender judges whether it arrives in time. Every answer command this Mac sends
 * a host that can ride the bulk channel is here (tests/providers/paced-chunk-send.test.ts, the class
 * guard).
 */
export const ANSWERS_FIRST: ReadonlySet<string> = new Set(['gateway-result'])

/** The bytes one chunk carries at `bytesPerSec`. */
export function chunkBytesAt(bytesPerSec: number): number {
  return Math.min(CHUNK_MAX_BYTES, Math.max(CHUNK_MIN_BYTES, Math.round(bytesPerSec * CHUNK_SECS)))
}

/**
 * How big the chunks of a frame of `bytes` for `cmd` are, or null: it goes whole (an answer that is
 * not a big one, an unpaced connection, a daemon without chunks, or a frame that fits in one chunk).
 * An answer too slow for one frame at the pace stays whole, so the gate refuses it as before: nobody
 * waits that long for it.
 *
 * The order contract: a chunked message runs on the host only once its last chunk came, so a
 * smaller upload sent after it may run first. Every sender that rides the bulk channel awaits each
 * command's reply before it sends the next that depends on it (fs.writePart, replica.sync/put,
 * attachments.sync/put, upload.part, fs.write, hooks.configure, skills.sync, host.slice,
 * sessions.discoverExternal; checked 2026-12-11): keep it so for a new one.
 */
export function chunkPlan(o: { cmd: string; bytes: number; pace: number | null; takesChunks: boolean }): number | null {
  if (o.pace === null || !o.takesChunks) return null
  if (ANSWERS_FIRST.has(o.cmd) && (upSecs(o.bytes, o.pace) <= ANSWER_WHOLE_MAX_SECS || !fitsAlone(o.bytes, o.pace))) return null
  const size = chunkBytesAt(o.pace)
  return o.bytes > size ? size : null
}

/**
 * The most bytes of uploads that go up between the chunks of `bytes` of big answers: the gate puts
 * the answers' chunks first, and lets one upload chunk by each YIELD_MAX_SECS.
 */
export function uploadShareBeside(bytes: number, pace: number): number {
  return Math.ceil(upSecs(bytes, pace) / YIELD_MAX_SECS) * chunkBytesAt(pace)
}

/** A big answer stopped between two chunks: what went up beside it left too little time for the rest. */
export class AnswerLateError extends Error {
  constructor(readonly late: LateAnswer) { super('gateway-result: the rest of it can no longer arrive before its caller stops waiting'); this.name = 'AnswerLateError' }
}

/**
 * One chunked message at a time per bulk socket, in the order they came: big uploads keep their
 * order among themselves (they shared one stream before too, so it costs nothing), and the daemon
 * holds at most one message's chunks of them. A smaller upload or an answer still goes between its
 * chunks. Big answers have turns of their own, and go ahead of the uploads (paced-send-gate.ts).
 */
export class ChunkTurns {
  private tail: Promise<void> = Promise.resolve()
  /** Bytes of the messages here (going up and in line) not written yet. */
  bytesLeft = 0
  /** Resolves when it is this message's turn, with the release to call once its chunks are written or failed. */
  turn(): Promise<() => void> {
    let release!: () => void
    const mine = new Promise<void>((r) => { release = r })
    const before = this.tail
    this.tail = before.then(() => mine)
    return before.then(() => release)
  }
}

export interface ChunkWrite {
  /** The whole message as it would go in one frame, and its command id (the chunks' key). */
  message: string | Buffer
  key: number
  chunkBytes: number
  /** This socket's turns for chunked messages. */
  turns: ChunkTurns
  /** The gate's turn for one chunk of `bytes`: null now, or a promise (paced-send-gate.ts admit, `yieldable`). */
  admit(bytes: number): Promise<void> | null
  /**
   * Why the message can go no further before chunk `index` (its socket gone, its command ended, or,
   * before the first chunk only, the daemon it was built for replaced), or null.
   */
  stopped(index: number): string | null
  /** Throws when the `left` bytes not written yet should not go (an answer that would come too late). */
  check?(left: number): void
  /** The socket is still open (an abort can go on it). */
  socketOpen(): boolean
  /** Writes one chunk frame to that socket. */
  write(chunk: Buffer): void
  /** For the error: what is being sent. */
  what: string
}

/**
 * Writes `message` as chunk frames, each once the gate lets it, in its socket's turn. Rejects
 * (nothing more written) when the gate refuses a chunk or the message can go no further; after
 * some chunks went, an abort tells the daemon to drop them. The command never runs half.
 */
export async function writeChunks(o: ChunkWrite): Promise<void> {
  let left = Buffer.byteLength(o.message)
  const wrote = (bytes: number) => { left -= bytes; o.turns.bytesLeft -= bytes }
  o.turns.bytesLeft += left
  const release = await o.turns.turn()
  let i = 0
  try {
    const chunks = frameChunks(o.message, o.key, o.chunkBytes)
    // Checked before a chunk waits at the gate (a message that ended holds no turn or gate place) and
    // again before it is written (the socket may have gone while it waited).
    const stop = () => {
      const why = o.stopped(i)
      if (!why) return
      throw markLinkFailure(new Error(i === 0
        ? `${o.what}: ${why} while it waited to go; nothing was sent, try again`
        : `${o.what}: ${why} after ${i} of its ${chunks.count} chunks went; it did not run, try again`), 'no-link')
    }
    for (; i < chunks.count; i++) {
      const chunk = chunks.at(i)
      stop()
      o.check?.(left)
      const turn = o.admit(chunk.length)
      if (turn) await turn
      stop()
      o.write(chunk)
      wrote(Math.min(left, o.chunkBytes))
    }
  } catch (err) {
    if (i > 0 && o.socketOpen()) { try { o.write(abortChunkFrame(o.key)) } catch { /* the socket went meanwhile */ } }
    throw err
  } finally { wrote(left); release() }
}
