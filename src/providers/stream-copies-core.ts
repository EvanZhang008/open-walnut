/**
 * Which lines of a stopped session's stream file are only copies: the CLI prints each message to its
 * stdout (the stream file) and writes the same message, under the same uuid, to its own transcript,
 * which is the conversation's record. After a compaction (stream-compact-core.ts) those messages are
 * about 80% of what is left of a stream file (one session measured 2026-12-30: all 142 of its
 * messages stood in the transcript, content and tool results equal).
 *
 * A line may go only when all of these hold:
 *  - it is an assistant message, or a user line that carries nothing but tool results: never a
 *    message a person or Walnut sent, which the delivery checks look for;
 *  - the fold and the task state read nothing from it (no cron, team, wakeup, task or
 *    local-command trace), so a fold of the smaller file ends in the same state;
 *  - the transcript holds a message of that uuid with the same content and the same tool result, by
 *    digest. A line whose copy is not found, or differs in any way, stays.
 *
 * Imported by daemon-stream-compaction.ts. Everything outside arrives through deps.
 */

export interface StreamCopiesDeps {
  fs: typeof import('node:fs')
  createHash: typeof import('node:crypto').createHash
  /** Longest line read whole (the tailer's carry cap). */
  maxLineBytes: number
  chunkBytes?: number
}

/** A line over this is never parsed here: the parse holds the loop. It stays. */
const MAX_PARSE_BYTES = 8 * 1024 * 1024

/** What the fold (daemon-fold.ts foldLine) or the task state reads from a message line. */
const STATE_MARKS = ['TeamCreate', 'TeamDelete', 'CronCreate', 'CronDelete', '"stp-', 'local_command_outcome', 'scheduledFor', '"task_']

interface MessageLine {
  type?: unknown
  subtype?: unknown
  uuid?: unknown
  isSynthetic?: unknown
  message?: { content?: unknown }
  /** The stream's name for it, and the transcript's. */
  tool_use_result?: unknown
  toolUseResult?: unknown
}

export function createStreamCopies(deps: StreamCopiesDeps) {
  const fsp = deps.fs.promises
  const CHUNK = deps.chunkBytes && deps.chunkBytes > 0 ? deps.chunkBytes : 1024 * 1024
  const USER = Buffer.from('{"type":"user",')
  const ASSISTANT = Buffer.from('{"type":"assistant",')
  const marks = STATE_MARKS.map((m) => Buffer.from(m))

  function parse(line: Buffer): MessageLine | null {
    if (line.length > MAX_PARSE_BYTES) return null
    try {
      const o = JSON.parse(line.toString('utf-8')) as MessageLine
      return o && typeof o === 'object' ? o : null
    } catch { return null }
  }

  function digest(o: MessageLine, result: unknown): string {
    return deps.createHash('sha256')
      .update(JSON.stringify([o.type, o.message?.content ?? null, result ?? null]))
      .digest('base64')
  }

  /**
   * The messages of these transcript files, uuid to digest; null when one could not be read whole
   * (then nothing is proven, and nothing may go).
   */
  async function readTranscripts(files: readonly string[], aborted: () => boolean = () => false): Promise<Map<string, string> | null> {
    const held = new Map<string, string>()
    const take = (line: Buffer): void => {
      const o = parse(line)
      if (!o || (o.type !== 'user' && o.type !== 'assistant') || typeof o.uuid !== 'string') return
      held.set(o.uuid, digest(o, o.toolUseResult))
    }
    for (const file of files) {
      let fh: import('node:fs/promises').FileHandle | null = null
      try {
        fh = await fsp.open(file, 'r')
        const buf = Buffer.alloc(CHUNK)
        // The pieces of a line longer than a chunk, joined once at its end.
        let carry: Buffer[] = []
        let carried = 0
        for (;;) {
          if (aborted()) return null
          const { bytesRead: n } = await fh.read(buf, 0, CHUNK, null)
          if (n <= 0) break
          let start = 0
          for (;;) {
            const nl = buf.subarray(0, n).indexOf(10, start)
            if (nl === -1) break
            const piece = buf.subarray(start, nl)
            take(carry.length ? Buffer.concat([...carry, piece]) : piece)
            carry = []
            carried = 0
            start = nl + 1
          }
          if (start < n) { carry.push(Buffer.from(buf.subarray(start, n))); carried += n - start }
          if (carried > deps.maxLineBytes) return null
        }
        // A last line with no newline may still be being written: it proves nothing.
      } catch {
        return null
      } finally {
        if (fh) await fh.close().catch(() => {})
      }
    }
    return held
  }

  /** True when this stream line (no newline) is a copy of a message in `held` that nothing else reads. */
  function isCopy(line: Buffer, held: ReadonlyMap<string, string>): boolean {
    const user = line.subarray(0, USER.length).equals(USER)
    if (!user && !line.subarray(0, ASSISTANT.length).equals(ASSISTANT)) return false
    if (marks.some((m) => line.includes(m))) return false
    const o = parse(line)
    if (!o || typeof o.uuid !== 'string' || o.subtype !== undefined) return false
    if (user) {
      const content = o.message?.content
      if (o.isSynthetic === true || !Array.isArray(content) || content.length === 0) return false
      if (!content.every((b) => b && typeof b === 'object' && (b as { type?: unknown }).type === 'tool_result')) return false
    }
    const kept = held.get(o.uuid)
    return kept !== undefined && kept === digest(o, o.tool_use_result)
  }

  /** The transcript and the transcripts of its subagents, whose messages the stream carries too. */
  async function filesOf(transcript: string): Promise<string[]> {
    const dir = transcript.replace(/\.jsonl$/, '') + '/subagents'
    let names: string[] = []
    try { names = await fsp.readdir(dir) } catch { /* it ran none */ }
    return [transcript, ...names.filter((n) => n.endsWith('.jsonl')).sort().map((n) => dir + '/' + n)]
  }

  return { readTranscripts, isCopy, filesOf }
}
