/**
 * A CLI that ended between turns is not a crash, and old stderr is not its cause.
 *
 * 2026-12-12, a dev host: two tasks' sessions read Error "Session process exited with
 * code -1 — tput: terminal attributes: No such device or address" right after their
 * turn ended. Both CLIs had been adopted by a later daemon (so nobody saw an exit code:
 * -1), both ended on a SIGTERM no Walnut stop sent, and the reap's clean-exit check
 * read only the stream's last line: Claude Code ends every turn with `result`, then
 * `command_lifecycle` completed and `session_state_changed` idle, then the replies to
 * Walnut's own control requests, so no real turn end ever counted as one. The stderr
 * quoted as the cause was the user's shell start-up (a prompt theme's `tput` with no
 * terminal), written when the CLI started, hours before.
 *
 * MACHINE SAFETY: this file signals nothing; every kill primitive is an injected spy
 * and `process.kill` is asserted never called.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { buildDeps, makeTestSession, createDaemonCore } from '../helpers/daemon-core-fixtures.js'
import { streamEndsAtSettledTurn, stderrWrittenAtTheEnd } from '../../src/providers/cli-exit-evidence.js'
import { foldLine, initialFoldState, type FoldState } from '../../src/providers/daemon-fold.js'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const j = (o: Record<string, unknown>): string => JSON.stringify(o)
const SID = '00000000-0000-4000-8000-000000000001'

const INIT = j({ type: 'system', subtype: 'init', session_id: SID })
const USER = j({ type: 'user', message: { role: 'user', content: 'do it' } })
const ASSISTANT = j({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] } })
const RESULT = j({ type: 'result', subtype: 'success', is_error: false, stop_reason: 'end_turn', session_id: SID })
/** The lines Claude Code 2.1.322 writes after every turn's result (the incident's streams). */
const AFTER_TURN = [
  j({ type: 'command_lifecycle', command_uuid: 'c1', state: 'completed', uuid: 'u1' }),
  j({ type: 'system', subtype: 'session_state_changed', state: 'idle', session_id: SID }),
]
/** Replies to Walnut's own control requests while the session sits idle (an MCP status, a side question). */
const CONTROL_REPLIES = [
  j({ type: 'control_response', response: { subtype: 'success', request_id: 'mcp-status-1', response: { mcpServers: Array.from({ length: 40 }, (_, i) => ({ name: `server-${i}`, status: 'connected', config: { type: 'stdio', command: 'x'.repeat(300) } })) } } }),
  j({ type: 'system', subtype: 'control_request_progress', request_id: 'sq-1', status: 'started', session_id: SID }),
  j({ type: 'control_response', response: { subtype: 'success', request_id: 'sq-1', response: { response: 'STATE: working' } } }),
]
const text = (lines: string[]): string => lines.join('\n') + '\n'
const SETTLED_TAIL = [INIT, USER, ASSISTANT, RESULT, ...AFTER_TURN, ...CONTROL_REPLIES]

describe('streamEndsAtSettledTurn', () => {
  it('reads the current CLI turn end, Walnut control replies after it included, as settled', () => {
    expect(streamEndsAtSettledTurn(text([INIT, RESULT]))).toBe(true)
    expect(streamEndsAtSettledTurn(text([INIT, RESULT, ...AFTER_TURN]))).toBe(true)
    expect(streamEndsAtSettledTurn(text(SETTLED_TAIL))).toBe(true)
  })

  it('reads work after the result as not settled', () => {
    const work = [
      j({ type: 'system', subtype: 'task_started', task_id: 'b1', is_backgrounded: false }),
      j({ type: 'system', subtype: 'task_progress', task_id: 'a1' }),
      j({ type: 'assistant', parent_tool_use_id: 'toolu_1', message: { role: 'assistant', content: [] } }),
      j({ type: 'system', subtype: 'session_state_changed', state: 'running' }),
      j({ type: 'system', subtype: 'session_state_changed', state: 'requires_action' }),
      j({ type: 'command_lifecycle', state: 'started' }),
      j({ type: 'command_lifecycle', state: 'queued' }),
      j({ type: 'user', subtype: 'walnut-injected', message: { role: 'user', content: 'next' } }),
      j({ type: 'stream_event', event: { type: 'message_start' } }),
      j({ type: 'control_request', request_id: 'p1', request: { subtype: 'can_use_tool', tool_name: 'Bash' } }),
    ]
    for (const line of work) {
      expect(streamEndsAtSettledTurn(text([...SETTLED_TAIL, line])), line).toBe(false)
      // A control reply after the work does not hide it.
      expect(streamEndsAtSettledTurn(text([RESULT, line, ...CONTROL_REPLIES])), line).toBe(false)
    }
  })

  it('a failed turn, no result, or an unreadable line is not settled', () => {
    expect(streamEndsAtSettledTurn(text([INIT, j({ type: 'result', subtype: 'error_during_execution' }), ...AFTER_TURN]))).toBe(false)
    expect(streamEndsAtSettledTurn(text([INIT, j({ type: 'result', subtype: 'error_max_budget_usd' }), ...AFTER_TURN]))).toBe(false)
    expect(streamEndsAtSettledTurn(text([INIT, j({ type: 'result', subtype: 'success', is_error: true }), ...AFTER_TURN]))).toBe(false)
    expect(streamEndsAtSettledTurn(text([INIT, ...AFTER_TURN, ...CONTROL_REPLIES]))).toBe(false)
    expect(streamEndsAtSettledTurn(text([RESULT, '{"type":"control_resp']))).toBe(false)
    expect(streamEndsAtSettledTurn('')).toBe(false)
  })

  it('never trusts a cut first line', () => {
    // The read window began inside the result line: the part left proves nothing.
    expect(streamEndsAtSettledTurn(RESULT + '\n' + AFTER_TURN.join('\n'), true)).toBe(false)
    expect(streamEndsAtSettledTurn('x\n' + RESULT + '\n' + AFTER_TURN.join('\n'), true)).toBe(true)
  })
})

describe('stderrWrittenAtTheEnd', () => {
  const now = 1_800_000_000_000
  it('start-up noise written long before the stream ended is not the cause', () => {
    expect(stderrWrittenAtTheEnd({ errMtimeMs: now - 3 * 3600_000, streamMtimeMs: now - 3300_000, nowMs: now })).toBe(false)
  })
  it('a write at or after the stream ended, or just before the death was seen, can be', () => {
    expect(stderrWrittenAtTheEnd({ errMtimeMs: now - 3300_000, streamMtimeMs: now - 3300_000, nowMs: now })).toBe(true)
    expect(stderrWrittenAtTheEnd({ errMtimeMs: now - 2_000, streamMtimeMs: now - 3300_000, nowMs: now })).toBe(true)
    expect(stderrWrittenAtTheEnd({ errMtimeMs: now - 2_000, streamMtimeMs: null, nowMs: now })).toBe(true)
    expect(stderrWrittenAtTheEnd({ errMtimeMs: now - 3600_000, streamMtimeMs: null, nowMs: now })).toBe(false)
  })
})

describe('reapSession of an adopted CLI (no exit code seen)', () => {
  let ctx: Awaited<ReturnType<typeof buildDeps>>
  let killSpy: ReturnType<typeof vi.spyOn>
  beforeEach(async () => {
    killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
    ctx = await buildDeps()
  })
  afterEach(async () => {
    expect(killSpy, 'no test in this file may signal a real process').not.toHaveBeenCalled()
    vi.restoreAllMocks()
    await ctx.cleanup()
  })

  const TPUT = 'tput: terminal attributes: No such device or address\n\n'
  function adopted(name: string, lines: string[], errAgeMs: number, streamAgeMs: number) {
    const jsonlPath = path.join(ctx.tmpDir, `jsonl-${name}`)
    fs.writeFileSync(jsonlPath, text(lines))
    fs.writeFileSync(jsonlPath + '.err', TPUT.repeat(3))
    const now = Date.now()
    fs.utimesSync(jsonlPath, new Date(now - streamAgeMs), new Date(now - streamAgeMs))
    fs.utimesSync(jsonlPath + '.err', new Date(now - errAgeMs), new Date(now - errAgeMs))
    // Adopted: no outputStartOffset / stderrStartOffset (this daemon did not spawn it).
    const session = makeTestSession({ pid: 8087, jsonlPath, parented: false })
    ctx.sessions.set(name, session)
    return session
  }
  const death = () => ctx.spies.broadcastSessionStateFn.mock.calls[0][0] as Record<string, unknown>

  it('an idle CLI that ended after its turn reads clean, and its spawn-time stderr is not quoted', () => {
    const core = createDaemonCore(ctx.deps)
    // The 8e59 shape: turn ended, control replies after it, quiet for 55 minutes, stderr from its spawn 3 hours before.
    const session = adopted('idle', SETTLED_TAIL, 3 * 3600_000, 55 * 60_000)

    core.reapSession('idle', -1, 'orphan-poll-dead')

    expect(session.exitCode).toBe(0)
    expect(session.exitReason).toBe('orphan-poll-dead+turn-complete')
    expect(death()).toMatchObject({ state: 'dead', exitCode: 0 })
    expect(death().stderr).toBeUndefined()
    expect(ctx.spies.broadcastExitToWatchersFn.mock.calls[0][2]).toBeUndefined()
    expect(ctx.spies.logger.mock.calls.some((c) => c[1] === 'reapSession: stderr not written at the end of the run, not quoted as the cause')).toBe(true)
  })

  it('a CLI that ended with work in flight keeps -1, but old stderr is still not its cause', () => {
    const core = createDaemonCore(ctx.deps)
    // The ae3f shape: the main turn had ended, background subagents were still writing.
    const busy = [...SETTLED_TAIL, j({ type: 'system', subtype: 'task_progress', task_id: 'a1' }), j({ type: 'assistant', parent_tool_use_id: 'toolu_1', message: { role: 'assistant', content: [] } })]
    const session = adopted('busy', busy, 2 * 86400_000, 1_000)

    core.reapSession('busy', -1, 'orphan-poll-dead')

    expect(session.exitCode).toBe(-1)
    expect(session.exitReason).toBe('orphan-poll-dead')
    expect(death().stderr).toBeUndefined()
  })

  it('stderr the CLI wrote as it ended is still quoted', () => {
    const core = createDaemonCore(ctx.deps)
    const session = adopted('crash', [INIT, USER, ASSISTANT], 3 * 3600_000, 5_000)
    fs.appendFileSync(session.jsonlPath + '.err', 'Error: something real broke\n')

    core.reapSession('crash', -1, 'orphan-poll-dead')

    expect(session.exitCode).toBe(-1)
    expect(String(death().stderr)).toContain('Error: something real broke')
  })
})

/**
 * The guard for the class. The daemon's fold (daemon-fold.ts) is the daemon's own reading
 * of the stream's turns. On every recorded stream (tests/fixtures/incident-replays, plus the
 * incident's after-turn shape), wherever the fold has a settled, successful turn and every
 * line after that result leaves the fold's turn state as it was, the clean-exit check must
 * agree. A new kind of line the CLI starts writing after its turns (as `command_lifecycle`
 * and `session_state_changed` once were) fails here once a stream holding it is recorded,
 * until cli-exit-evidence.ts says whether it carries a turn.
 */
describe('guard: the clean-exit check agrees with the fold on settled turn ends', () => {
  const turnState = (s: FoldState): string => JSON.stringify({
    turnActive: s.turnActive, lastResult: s.lastResult ? { isError: s.lastResult.isError, endOffset: s.lastResult.endOffset } : null,
    bg: s.bgTasks, team: s.teamActive, cron: s.cronIds, wakeupAt: s.wakeupAt,
  })
  function streams(): Array<[string, string[]]> {
    const dir = path.join(ROOT, 'tests/fixtures/incident-replays')
    const out: Array<[string, string[]]> = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).map((f) =>
      [f, fs.readFileSync(path.join(dir, f), 'utf-8').split('\n').filter((l) => l.trim())])
    out.push(['after-turn shape (2026-12-12)', SETTLED_TAIL])
    return out
  }

  it('every recorded stream is checked, and the completed turn among them reads clean', () => {
    const all = streams()
    expect(all.length).toBeGreaterThanOrEqual(5)
    const completed = all.find(([f]) => f.startsWith('completed-turn'))
    expect(completed, 'the completed-turn recording').toBeTruthy()
    expect(streamEndsAtSettledTurn(text(completed![1]))).toBe(true)
  })

  it('at every prefix the fold reads as a settled turn end, the check reads one too', () => {
    const misses: string[] = []
    for (const [name, lines] of streams()) {
      let fold = initialFoldState()
      let v = 0
      let atResult: string | null = null
      for (let i = 0; i < lines.length; i++) {
        v += Buffer.byteLength(lines[i]!) + 1
        const before = turnState(fold)
        fold = foldLine(fold, lines[i]!, v)
        const isResult = (JSON.parse(lines[i]!) as { type?: string }).type === 'result'
        if (isResult) { atResult = fold.turnActive || !fold.lastResult || fold.lastResult.isError ? null : turnState(fold); continue }
        if (atResult === null) continue
        if (turnState(fold) !== before || turnState(fold) !== atResult) { atResult = null; continue }
        // The fold saw nothing happen since a settled result: the check must not call it a crash.
        if (!streamEndsAtSettledTurn(text(lines.slice(0, i + 1)))) misses.push(`${name} line ${i + 1}: ${lines[i]!.slice(0, 120)}`)
      }
    }
    expect(misses, 'lines after a settled turn that the clean-exit check does not know (cli-exit-evidence.ts carriesNoTurn)').toEqual([])
  })
})
