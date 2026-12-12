/**
 * A CLI that ended with nothing in flight is not a crash, and what it printed before its last
 * finished turn is not its cause.
 *
 * 2026-12-12, a dev host: two tasks' sessions read Error "Session process exited with code -1 —
 * tput: terminal attributes: No such device or address" after their turns ended. Both CLIs had
 * been adopted by a later daemon (no exit code seen: -1) and ended on a SIGTERM no Walnut stop
 * sent. The reap's clean-exit check read only the stream's last line, and Claude Code ends every
 * turn with `command_lifecycle` and `session_state_changed` lines after its result, so no real
 * turn end counted. The stderr quoted was the user's shell start-up noise, hours old.
 *
 * The reap now judges a death by the daemon's fold (daemon-fold.ts settledTurnEnd), the reading
 * the snapshot and the status use. A turn that left work running (a backgrounded command, a
 * cron, a wakeup) is NOT a clean end: its CLI dying took that work with it (review, same day:
 * 377 result→idle points in one real stream had a backgrounded task still running).
 *
 * MACHINE SAFETY: nothing is signalled; every kill primitive is an injected spy and
 * `process.kill` is asserted never called.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { buildDeps, makeTestSession, createDaemonCore } from '../helpers/daemon-core-fixtures.js'
import { foldLine, foldLines, initialFoldState, settledTurnEnd, detachedBgIdsOf, isWakeupArmed, type FoldState } from '../../src/providers/daemon-fold.js'
import { daemonRuntimeText } from '../helpers/daemon-runtime-text.js'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const j = (o: Record<string, unknown>): string => JSON.stringify(o)
const SID = '00000000-0000-4000-8000-000000000001'
const NOW = Date.now()

const INIT = j({ type: 'system', subtype: 'init', session_id: SID })
const USER = j({ type: 'user', message: { role: 'user', content: 'do it' } })
const RUNNING = j({ type: 'system', subtype: 'session_state_changed', state: 'running', session_id: SID })
const ASSISTANT = j({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] } })
const RESULT = j({ type: 'result', subtype: 'success', is_error: false, stop_reason: 'end_turn', session_id: SID })
/** What Claude Code 2.1.322 writes after every turn's result, then Walnut's own control replies. */
const AFTER_TURN = [
  j({ type: 'command_lifecycle', command_uuid: 'c1', state: 'completed', uuid: 'u1' }),
  j({ type: 'system', subtype: 'session_state_changed', state: 'idle', session_id: SID }),
  j({ type: 'control_response', response: { subtype: 'success', request_id: 'mcp-status-1', response: { mcpServers: [] } } }),
  j({ type: 'system', subtype: 'control_request_progress', request_id: 'sq-1', status: 'started', session_id: SID }),
  j({ type: 'control_response', response: { subtype: 'success', request_id: 'sq-1', response: { response: 'STATE: working' } } }),
]
const turn = (...middle: string[]) => [INIT, USER, RUNNING, ...middle, ASSISTANT, RESULT, ...AFTER_TURN]
const text = (lines: string[]): string => lines.join('\n') + '\n'
const fold = (lines: string[]): FoldState => foldLines(text(lines))
const settled = (lines: string[], extra: { fromOffset?: number; pendingCtrl?: unknown } = {}) =>
  settledTurnEnd(fold(lines), { fromOffset: extra.fromOffset ?? 0, pendingCtrl: extra.pendingCtrl ?? null, nowMs: NOW })

/** A turn that backgrounded a command (the 9414f38e shape): it ends in result and idle while the command runs. */
const BG_STARTED = j({ type: 'system', subtype: 'task_started', task_id: 'b1', tool_use_id: 'toolu_bg', is_backgrounded: true, task_type: 'local_bash', session_id: SID })
const BG_DONE = j({ type: 'system', subtype: 'task_notification', task_id: 'b1', tool_use_id: 'toolu_bg', status: 'completed', session_id: SID })
const CRON_CREATE = j({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_cron', name: 'CronCreate', input: { cron: '*/5 * * * *' } }] } })
const CRON_OK = j({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_cron', content: 'ok' }] }, tool_use_result: { id: 'job-1' } })
const WAKEUP = j({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_w', content: 'Next wakeup scheduled' }] }, tool_use_result: { scheduledFor: NOW + 15 * 60_000 } })

describe('settledTurnEnd', () => {
  it('a turn that ended with the current CLI shape, control replies after it, is settled', () => {
    expect(settled(turn())).toBe(true)
  })

  it('a turn that left a backgrounded command, a cron or a wakeup is not', () => {
    expect(settled(turn(BG_STARTED))).toBe(false)
    expect(settled(turn(CRON_CREATE, CRON_OK))).toBe(false)
    expect(settled(turn(WAKEUP))).toBe(false)
    // The command finished before the end: nothing left.
    expect(settled([...turn(BG_STARTED), BG_DONE])).toBe(true)
  })

  it('an open turn, a failed turn, a prompt open, or a result another process wrote is not', () => {
    expect(settled([INIT, USER, RUNNING, ASSISTANT])).toBe(false)
    // is_error:true is a failed turn even under subtype success (decided 2026-12-12: the fold's own reading).
    expect(settled([INIT, USER, RUNNING, ASSISTANT, j({ type: 'result', subtype: 'success', is_error: true }), ...AFTER_TURN])).toBe(false)
    expect(settled(turn(), { pendingCtrl: { reqId: 'p1', toolName: 'Bash' } })).toBe(false)
    // A resumed process that has not finished a turn of its own: the previous one's result is not its.
    const lines = turn()
    expect(settled(lines, { fromOffset: Buffer.byteLength(text(lines)) })).toBe(false)
  })
})

describe('reapSession judges a death by the fold', () => {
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

  const TPUT = 'tput: terminal attributes: No such device or address\n\n'.repeat(3)
  /** An adopted CLI: its stream and fold, stderr written at spawn, its mark at its last finished turn. */
  function adopted(name: string, lines: string[]) {
    const jsonlPath = path.join(ctx.tmpDir, `jsonl-${name}`)
    fs.writeFileSync(jsonlPath, text(lines))
    fs.writeFileSync(jsonlPath + '.err', TPUT)
    const session = makeTestSession({ pid: 8087, jsonlPath, parented: false })
    Object.assign(session, { foldState: fold(lines), stderrAtLastResult: Buffer.byteLength(TPUT) })
    ctx.sessions.set(name, session)
    return session
  }
  const death = () => ctx.spies.broadcastSessionStateFn.mock.calls[0][0] as Record<string, unknown>

  it('an idle adopted CLI (the 8e59 shape) reads clean, and its spawn-time stderr is not quoted', () => {
    const core = createDaemonCore(ctx.deps)
    const session = adopted('idle', turn())
    core.reapSession('idle', -1, 'orphan-poll-dead')
    expect(session.exitCode).toBe(0)
    expect(session.exitReason).toBe('orphan-poll-dead+turn-complete')
    expect(death()).toMatchObject({ state: 'dead', exitCode: 0 })
    expect(death().stderr).toBeUndefined()
  })

  it('a signal exit with nothing in flight reads clean too', () => {
    const core = createDaemonCore(ctx.deps)
    const session = adopted('sig', turn())
    core.reapSession('sig', 143, 'proc-exit')
    expect(session.exitCode).toBe(0)
  })

  it('a CLI that left background work keeps -1 (the ae3f shape), and old stderr is still not quoted', () => {
    const core = createDaemonCore(ctx.deps)
    const session = adopted('busy', turn(BG_STARTED))
    core.reapSession('busy', -1, 'orphan-poll-dead')
    expect(session.exitCode).toBe(-1)
    expect(session.exitReason).toBe('orphan-poll-dead')
    expect(death().stderr).toBeUndefined()
  })

  it("a CLI's own exit code is kept, with what it wrote after its last turn as the cause", () => {
    const core = createDaemonCore(ctx.deps)
    const session = adopted('own', turn())
    fs.appendFileSync(session.jsonlPath + '.err', 'Error: something real broke\n')
    core.reapSession('own', 1, 'proc-exit')
    expect(session.exitCode).toBe(1)
    expect(death()).toMatchObject({ exitCode: 1, stderr: 'Error: something real broke' })
  })

  it('folds the last lines before it judges: a result the tailer had not read yet counts', () => {
    const lines = turn()
    const jsonlPath = path.join(ctx.tmpDir, 'jsonl-late')
    fs.writeFileSync(jsonlPath, text(lines))
    const session = makeTestSession({ pid: 8088, jsonlPath, parented: false })
    // The tailer has read only up to the assistant line.
    Object.assign(session, { foldState: fold(lines.slice(0, 4)) })
    ctx.sessions.set('late', session)
    const drained: string[] = []
    const core = createDaemonCore({
      ...ctx.deps,
      drainFoldFn: (s) => { drained.push(String(s.state)); (s as { foldState?: FoldState }).foldState = fold(lines) },
    })
    core.reapSession('late', -1, 'orphan-poll-dead')
    expect(drained, 'drained once, after the state is dead (the tailer reads no more)').toEqual(['dead'])
    expect(session.exitCode).toBe(0)
  })
})

/**
 * The guard for the class, both directions, on every recorded stream (tests/fixtures/incident-replays)
 * and the shapes above: wherever the reap's verdict says clean, the fold holds no open turn and no
 * background task, cron or wakeup (a clean verdict never hides work); and the verdict is the fold's
 * own reading, not a second parser of the stream (a new line kind the CLI writes is the fold's to
 * learn, once, for the status and the reap alike).
 */
describe('guard: a clean verdict never hides work, and it is the fold', () => {
  function streams(): Array<[string, string[]]> {
    const dir = path.join(ROOT, 'tests/fixtures/incident-replays')
    const out: Array<[string, string[]]> = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).map((f) =>
      [f, fs.readFileSync(path.join(dir, f), 'utf-8').split('\n').filter((l) => l.trim())])
    out.push(['settled', turn()], ['backgrounded', turn(BG_STARTED)], ['cron', turn(CRON_CREATE, CRON_OK)], ['wakeup', turn(WAKEUP)])
    return out
  }

  it('at every prefix, a clean verdict means nothing was in flight', () => {
    const wrong: string[] = []
    let cleanSeen = 0
    for (const [name, lines] of streams()) {
      let f = initialFoldState()
      let v = 0
      for (let i = 0; i < lines.length; i++) {
        v += Buffer.byteLength(lines[i]!) + 1
        f = foldLine(f, lines[i]!, v)
        if (!settledTurnEnd(f, { fromOffset: 0, pendingCtrl: null, nowMs: NOW })) continue
        cleanSeen++
        const inFlight = f.turnActive || !f.lastResult || f.lastResult.isError || detachedBgIdsOf(f).length > 0
          || Object.values(f.bgTasks).some((t) => !t.terminal && !t.endedPerLevel)
          || Object.keys(f.cronIds).length > 0 || isWakeupArmed(f.wakeupAt || null, NOW) || f.teamActive
        if (inFlight) wrong.push(`${name} line ${i + 1}`)
      }
    }
    expect(wrong).toEqual([])
    expect(cleanSeen, 'the streams hold clean turn ends').toBeGreaterThan(0)
  })

  it('the completed-turn recording and the incident shape end clean; work left in flight does not', () => {
    const all = Object.fromEntries(streams())
    const end = (lines: string[]) => settledTurnEnd(fold(lines), { fromOffset: 0, pendingCtrl: null, nowMs: NOW })
    expect(end(all['completed-turn.shape.jsonl']!)).toBe(true)
    expect(end(all.settled!)).toBe(true)
    expect(end(all.backgrounded!)).toBe(false)
    expect(end(all.cron!)).toBe(false)
    expect(end(all.wakeup!)).toBe(false)
  })

  it('reapSession takes the verdict from the fold when it has one, and reads no stream tail of its own for it', () => {
    const core = fs.readFileSync(path.join(ROOT, 'src/providers/daemon-core.ts'), 'utf-8')
    const at = core.indexOf('function reapSession(')
    const body = core.slice(at, core.indexOf('\n  }\n', at))
    expect(body).toMatch(/session\.foldState\s*\?\s*settledTurnEnd\(session\.foldState/)
    // Drained before the verdict, after the state is dead.
    expect(body.indexOf("session.state = 'dead'")).toBeLessThan(body.indexOf('drainFoldFn(session)'))
    expect(body.indexOf('drainFoldFn(session)')).toBeLessThan(body.indexOf('settledTurnEnd('))
    // Only a code that says nothing is replaced by the verdict.
    expect(body).toMatch(/cleanExit && codeSaysNothing/)
    // The adopting daemon takes the spawn-time offsets, so an adopted CLI is judged by its own lines.
    const runtime = daemonRuntimeText()
    expect(runtime).toMatch(/outputStartOffset: entry\.cronMetadataOrigin\.offset/)
    expect(runtime).toMatch(/stderrAtLastResult: entry\.stderrAtLastResult/)
  })
})
