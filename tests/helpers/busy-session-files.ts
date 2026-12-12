/**
 * One synthetic busy session, written as both files a host keeps of it (for
 * tests/web/routes/companion-busy-transcript-parity.test.ts, which reads it with the Mac's reader
 * and with the companion's):
 *   the CLI's own transcript   60 finished turns, then a turn with three messages of the person
 *                              and 23 tool calls, still running; tool outputs of 30 KB make it
 *                              over 4 MB, so both readers take the windowed read a long session gets
 *   the stream file            the same lines as the CLI printed them, the person's words as
 *                              `walnut-injected` markers, and between them the turn's token
 *                              deltas (`stream_event` content_block_delta) and `thinking_tokens`
 *                              counters: 30 MB, megabytes of them after the person's last message
 * The measured shape of 2026-12-11: a 31 MB stream file whose last 512 KB was two minutes of deltas.
 *
 * Two variants of the stream file, one writer (`cliTimestamps`):
 *   default   the CLI's `assistant` and `user` lines carry a `timestamp`, as the current CLI prints them
 *   false     they carry none (an older CLI, another writer): only Walnut's marker lines are stamped.
 *             The CLI's own transcript is the same in both.
 */
import fs from 'node:fs'
import path from 'node:path'

export const MB = 1024 * 1024
export const L = (o: unknown): string => JSON.stringify(o) + '\n'

/** The person's three messages of the busy turn. */
export const BUSY_PERSON = ['Start on the acme import now.', 'Also keep the marina rows as they are.', 'And tell me when the build-box is green.']

/** One step of the conversation, as the CLI's own transcript holds it and as the CLI printed it to its stream. */
export interface Step { cli: unknown[]; stream: unknown[] }

/** How the stream file is written: `cliTimestamps` false leaves the time off the CLI's own lines (an older CLI, another writer). */
export interface StreamShape { cliTimestamps?: boolean }

/** The steps of session `sid`, each stamped a second after the one before it. */
export function sessionSteps(sid: string, shape: StreamShape = {}) {
  /** The time on a line the CLI printed to its stream, where this variant writes one. */
  const printedAt = (timestamp: string): { timestamp?: string } => (shape.cliTimestamps === false ? {} : { timestamp })
  let seq = 0
  const at = (): string => new Date(Date.UTC(2026, 11, 11, 16, 0, 0) + (++seq) * 1000).toISOString()

  function ask(id: string, text: string): Step {
    const timestamp = at()
    return {
      cli: [{ type: 'user', uuid: `u-${id}`, timestamp, message: { role: 'user', content: [{ type: 'text', text }] } }],
      // The CLI does not echo the person's words to its stream: Walnut's marker is their only copy there.
      stream: [{ type: 'user', subtype: 'walnut-injected', message: { role: 'user', content: text }, walnutMessageId: `qm-${id}`, timestamp }],
    }
  }

  /** A tool call and its output of about `outputBytes` (a file read or a build log: what makes the CLI's own transcript megabytes long). */
  function toolCall(id: string, command: string, outputBytes = 0): Step {
    const [useAt, resultAt] = [at(), at()]
    const use = { id: `msg-${id}`, role: 'assistant', content: [{ type: 'tool_use', id: `tu-${id}`, name: 'Bash', input: { command } }] }
    const output = `ok ${command}` + (outputBytes > 0 ? '\n' + 'record 0000: tidy, checked, kept\n'.repeat(Math.round(outputBytes / 33)) : '')
    const result = { role: 'user', content: [{ type: 'tool_result', tool_use_id: `tu-${id}`, content: output }] }
    return {
      cli: [
        { type: 'assistant', uuid: `a-${id}`, timestamp: useAt, message: use },
        { type: 'user', uuid: `r-${id}`, timestamp: resultAt, message: result },
      ],
      stream: [
        { type: 'assistant', message: use, parent_tool_use_id: null, session_id: sid, ...printedAt(useAt) },
        { type: 'user', message: result, parent_tool_use_id: null, session_id: sid, ...printedAt(resultAt) },
      ],
    }
  }

  function prose(id: string, text: string): Step {
    const timestamp = at()
    const message = { id: `msg-${id}`, role: 'assistant', content: [{ type: 'text', text }] }
    return {
      cli: [{ type: 'assistant', uuid: `p-${id}`, timestamp, message }],
      stream: [
        { type: 'assistant', message, parent_tool_use_id: null, session_id: sid, ...printedAt(timestamp) },
        { type: 'result', subtype: 'success', is_error: false, result: text, session_id: sid },
      ],
    }
  }

  /** One API message that says `text` and then calls a tool: its words and its call are two rows. */
  function proseAndCall(id: string, text: string, command: string): Step {
    const [useAt, resultAt] = [at(), at()]
    const message = { id: `msg-${id}`, role: 'assistant', content: [{ type: 'text', text }, { type: 'tool_use', id: `tu-${id}`, name: 'Bash', input: { command } }] }
    const result = { role: 'user', content: [{ type: 'tool_result', tool_use_id: `tu-${id}`, content: `ok ${command}` }] }
    return {
      cli: [
        { type: 'assistant', uuid: `pc-${id}`, timestamp: useAt, message },
        { type: 'user', uuid: `pr-${id}`, timestamp: resultAt, message: result },
      ],
      stream: [
        { type: 'assistant', message, parent_tool_use_id: null, session_id: sid, ...printedAt(useAt) },
        { type: 'user', message: result, parent_tool_use_id: null, session_id: sid, ...printedAt(resultAt) },
      ],
    }
  }

  /**
   * One API message of several blocks, as the CLI writes it: `each` block on a line of its own, all
   * lines carrying the message's id (a tool call's output right after its line); or all blocks on
   * `one` line. `replayed`: every line is written twice (a stream replayed after a reconnect).
   */
  function message(id: string, m: WrittenMessage): Step {
    const step: Step = { cli: [], stream: [] }
    type Block = { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: { command: string } }
    const content: Block[] = m.blocks.map((b, k) => ('text' in b
      ? { type: 'text', text: b.text }
      : { type: 'tool_use', id: `tu-${id}-${k}`, name: 'Bash', input: { command: b.command } }))
    const put = (blocks: Block[], k: number): void => {
      const timestamp = at()
      const body = { id: `msg-${id}`, role: 'assistant', content: blocks }
      for (let copy = 0; copy < (m.replayed ? 2 : 1); copy++) {
        step.cli.push({ type: 'assistant', uuid: `m-${id}-${k}-${copy}`, timestamp, message: body })
        step.stream.push({ type: 'assistant', message: body, parent_tool_use_id: null, session_id: sid, ...printedAt(timestamp) })
      }
      for (const b of blocks) {
        if (b.type !== 'tool_use') continue
        const resultAt = at()
        const result = { role: 'user', content: [{ type: 'tool_result', tool_use_id: b.id, content: `ok ${b.input.command}` }] }
        step.cli.push({ type: 'user', uuid: `r-${b.id}`, timestamp: resultAt, message: result })
        step.stream.push({ type: 'user', message: result, parent_tool_use_id: null, session_id: sid, ...printedAt(resultAt) })
      }
    }
    if (m.lines === 'one') put(content, 0)
    else content.forEach((b, k) => put([b], k))
    return step
  }

  /** About `bytes` of what a streaming turn prints between its lines: token deltas, a `thinking_tokens` counter after every fourth. */
  function streaming(bytes: number): string {
    const delta = L({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'tidying the next batch of records, ' } }, session_id: sid, parent_tool_use_id: null, uuid: 'c0ffee00-0000-4000-8000-000000000000' })
    const counter = L({ type: 'system', subtype: 'thinking_tokens', tokens: 12345, session_id: sid })
    const block = delta.repeat(4) + counter
    return block.repeat(Math.max(1, Math.round(bytes / block.length)))
  }

  return { ask, toolCall, prose, proseAndCall, message, streaming }
}

/** The busy session's conversation in order, one entry per row a reader gets: a message's words, or a tool call's command. */
export function busyConversation(): Array<{ text: string } | { command: string }> {
  const rows: Array<{ text: string } | { command: string }> = []
  for (let t = 0; t < 60; t++) rows.push({ text: `Earlier ask ${t}: tidy the marina records.` }, { command: `step ${t}.a` }, { command: `step ${t}.b` }, { text: `Turn ${t} done.` })
  const calls = (name: string, n: number) => Array.from({ length: n }, (_, c) => ({ command: `import batch ${name}${c}` }))
  rows.push({ text: BUSY_PERSON[0] }, ...calls('a', 4), { text: BUSY_PERSON[1] }, ...calls('b', 4), { text: BUSY_PERSON[2] }, ...calls('c', 4), ...calls('d', 11))
  return rows
}

/** What the busy session's files are made of, in bytes. */
export interface BusySessionMade { size: number; deltas: number; afterLastMessage: number; cliSize: number; cliMessages: number }

/** Write the busy session `sid` as its stream file and its CLI transcript. */
export function writeBusySession(o: { sid: string; streamFile: string; cliFile: string } & StreamShape): BusySessionMade {
  const { ask, toolCall, prose, streaming } = sessionSteps(o.sid, o)
  const made: BusySessionMade = { size: 0, deltas: 0, afterLastMessage: 0, cliSize: 0, cliMessages: 0 }
  const cli: string[] = []
  const out = fs.openSync(o.streamFile, 'w')
  const put = (step: Step, deltaBytes: number): void => {
    for (const line of step.cli) cli.push(L(line))
    made.cliMessages += step.cli.length
    const deltas = deltaBytes > 0 ? streaming(deltaBytes) : ''
    made.deltas += deltas.length
    fs.writeSync(out, deltas + step.stream.map(L).join(''))
  }
  // 60 finished turns: an ask, two tool calls with 30 KB of output each, a closing line.
  for (let t = 0; t < 60; t++) {
    put(ask(`old-${t}`, `Earlier ask ${t}: tidy the marina records.`), 0)
    put(toolCall(`old-${t}-a`, `step ${t}.a`, 30 * 1024), 8 * 1024)
    put(toolCall(`old-${t}-b`, `step ${t}.b`, 30 * 1024), 8 * 1024)
    put(prose(`old-${t}`, `Turn ${t} done.`), 8 * 1024)
  }
  // The busy turn: the person's three messages, megabytes of deltas between its tool calls.
  put(ask('now-0', BUSY_PERSON[0]), 0)
  for (let c = 0; c < 4; c++) put(toolCall(`now-a${c}`, `import batch a${c}`, 30 * 1024), 2 * MB)
  put(ask('now-1', BUSY_PERSON[1]), 0)
  for (let c = 0; c < 4; c++) put(toolCall(`now-b${c}`, `import batch b${c}`, 30 * 1024), 2 * MB)
  put(ask('now-2', BUSY_PERSON[2]), 0)
  const lastMessageAt = fs.fstatSync(out).size
  for (let c = 0; c < 4; c++) put(toolCall(`now-c${c}`, `import batch c${c}`, 30 * 1024), 3 * MB)
  // Its last two minutes: eleven tool calls, 40 KB of deltas before each.
  for (let c = 0; c < 11; c++) put(toolCall(`now-d${c}`, `import batch d${c}`), 40 * 1024)
  made.size = fs.fstatSync(out).size
  made.afterLastMessage = made.size - lastMessageAt
  fs.closeSync(out)
  fs.mkdirSync(path.dirname(o.cliFile), { recursive: true })
  fs.writeFileSync(o.cliFile, cli.join(''))
  made.cliSize = cli.join('').length
  return made
}

/** A reply as its session wrote it; with `command`, the same API message goes on to call a tool. */
export interface WrittenReply { written: string; command?: string }

/** One block of an API message: its words, or a tool call. */
export type WrittenBlock = { text: string } | { command: string }

/** A reply of several blocks in one API message, and how the CLI wrote it (sessionSteps `message`). */
export interface WrittenMessage { blocks: readonly WrittenBlock[]; lines: 'one' | 'each'; replayed?: true }

/**
 * A short conversation, one turn per reply (the person asks, the session answers `written`, or the
 * blocks of one API message), as both files a host keeps of it: for a test that reads the same
 * replies with two parsers (tests/core/sessions/reply-as-read-parity.test.ts).
 */
export function writeRepliesSession(o: { sid: string; streamFile: string; cliFile: string; replies: ReadonlyArray<WrittenReply | WrittenMessage> } & StreamShape): void {
  const { ask, prose, proseAndCall, message } = sessionSteps(o.sid, o)
  const steps = o.replies.flatMap((r, n) => [
    ask(`reply-${n}`, `Ask ${n} about the marina records.`),
    'blocks' in r ? message(`reply-${n}`, r) : r.command ? proseAndCall(`reply-${n}`, r.written, r.command) : prose(`reply-${n}`, r.written),
  ])
  for (const [file, lines] of [[o.streamFile, steps.flatMap((s) => s.stream)], [o.cliFile, steps.flatMap((s) => s.cli)]] as const) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, lines.map(L).join(''))
  }
}
