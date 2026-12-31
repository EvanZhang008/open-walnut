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
 *  - folding it changes nothing but the offset (daemon-fold.ts foldLine, asked for each line in
 *    order), and the task state reads nothing from it, so the smaller file folds to the same state.
 *    Never told by a list of words: the line that confirms a one-shot reminder names no tool at all;
 *  - the transcript holds a message of that uuid with the same content and the same tool result, by
 *    digest. A line whose copy is not found, or says otherwise, stays. What the stream line has
 *    beside them (the parent tool call, the model's usage) is in the transcript's own fields.
 *
 * Imported by daemon-stream-compaction.ts. Everything outside arrives through deps.
 */

import type { FoldState } from './daemon-fold.js'

export interface StreamCopiesDeps {
  fs: typeof import('node:fs')
  createHash: typeof import('node:crypto').createHash
  /** Longest line read whole (the tailer's carry cap). */
  maxLineBytes: number
  chunkBytes?: number
  foldLine: (state: FoldState, rawLine: string, lineEndV: number, parseLine?: () => unknown) => FoldState
  initialFoldState: () => FoldState
  /** The loop's shared budget (loop-budget.ts). */
  budget?: { over(): boolean; yieldTurn(): Promise<void> }
}

/** A message line over this stays: its digest would hold the loop. The fold still parses a user line of any length, as it does in every fold of the file. */
const MAX_PARSE_BYTES = 1024 * 1024
/** What the task state reads (daemon-session-fold.ts TASK_LINE_MARKER). */
const TASK_MARK = Buffer.from('"task_')

/** The judge of one stream file: every line in order, then what it passed by. */
export interface CopyJudge {
  judge(line: Buffer): boolean
  /** Bytes of message lines too long to look at. */
  longBytes(): number
}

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
            if (deps.budget && deps.budget.over()) await deps.budget.yieldTurn()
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

  const isUser = (line: Buffer): boolean => line.subarray(0, USER.length).equals(USER)
  const isMessage = (line: Buffer): boolean => isUser(line) || line.subarray(0, ASSISTANT.length).equals(ASSISTANT)

  /** True when this message line, parsed as `o`, says what a message in `held` says and nobody sent it. */
  function isCopy(line: Buffer, o: MessageLine | null, held: ReadonlyMap<string, string>): boolean {
    if (!o || typeof o.uuid !== 'string' || o.subtype !== undefined || line.includes(TASK_MARK)) return false
    if (isUser(line)) {
      const content = o.message?.content
      if (o.isSynthetic === true || !Array.isArray(content) || content.length === 0) return false
      if (!content.every((b) => b && typeof b === 'object' && (b as { type?: unknown }).type === 'tool_result')) return false
    }
    const kept = held.get(o.uuid)
    return kept !== undefined && kept === digest(o, o.tool_use_result)
  }

  /** Judges the lines of one stream file against `held`: give it every line, in order. */
  function judgeOf(held: ReadonlyMap<string, string>): CopyJudge {
    let state = deps.initialFoldState()
    let n = 0
    let long = 0
    return {
      longBytes: () => long,
      judge(line) {
        const message = isMessage(line)
        const fits = line.length <= MAX_PARSE_BYTES
        if (message && !fits) long += line.length
        const o = message && fits ? parse(line) : null
        const before = state
        state = deps.foldLine(before, line.toString('utf-8'), ++n, o ? () => o : undefined)
        if (!isCopy(line, o, held)) return false
        for (const key of Object.keys(state) as Array<keyof FoldState>) {
          if (key !== 'v' && !Object.is(state[key], before[key])) return false
        }
        return true
      },
    }
  }

  /** The transcript and the transcripts of its subagents, whose messages the stream carries too. */
  async function filesOf(transcript: string): Promise<string[]> {
    const dir = transcript.replace(/\.jsonl$/, '') + '/subagents'
    let names: string[] = []
    try { names = await fsp.readdir(dir) } catch { /* it ran none */ }
    return [transcript, ...names.filter((n) => n.endsWith('.jsonl')).sort().map((n) => dir + '/' + n)]
  }

  /** The transcripts as they are now, and whether they still hold it: each file there, the same one, and no shorter. Asked again right before a stream gives up its copies. */
  async function recordOf(files: readonly string[]): Promise<{ bytes: number; stillHeld: () => boolean }> {
    const was = await Promise.all(files.map((f) => fsp.stat(f).catch(() => null)))
    return {
      bytes: was.reduce((n, st) => n + (st?.size ?? 0), 0),
      stillHeld: () => files.every((f, i) => { try { const st = deps.fs.statSync(f); return !!was[i] && st.ino === was[i]!.ino && st.size >= was[i]!.size } catch { return false } }),
    }
  }

  return { readTranscripts, judgeOf, filesOf, recordOf }
}
