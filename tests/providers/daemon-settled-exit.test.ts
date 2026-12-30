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
import os from 'node:os'
import { foldLine, foldLines, initialFoldState, settledTurnEnd, foldShowsOwnFinishedTurn, WAKEUP_FIRE_GRACE_MS, type FoldState } from '../../src/providers/daemon-fold.js'
import { cliExitCode, FOUND_LATE } from '../../src/providers/daemon-core.js'
import { stderrMarkAfterRead } from '../../src/providers/daemon-session-tailer.js'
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

/** A turn that backgrounded a command (the ab0053cd shape): it ends in result and idle while the command runs. */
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
    // The command finished and the turn that told the model ended: nothing left.
    expect(settled([...turn(BG_STARTED), BG_DONE, ...turn()])).toBe(true)
    // It ended and the process died before that turn: the model never heard (untoldBg).
    expect(settled([...turn(BG_STARTED), BG_DONE])).toBe(false)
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

  /** A /loop turn that armed a wakeup `dueIn` after `armedAt`, its stream and stderr last written at `lastWrite`. */
  function looped(name: string, armedAt: number, dueIn: number, lastWrite: number, extra: string[] = []) {
    const wake = j({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_w', content: 'Next wakeup scheduled' }] }, tool_use_result: { scheduledFor: armedAt + dueIn } })
    const session = adopted(name, [...turn(wake), ...extra])
    fs.utimesSync(session.jsonlPath, lastWrite / 1000, lastWrite / 1000)
    fs.utimesSync(session.jsonlPath + '.err', lastWrite / 1000, lastWrite / 1000)
    return session
  }
  const LATE = ['reconcile-dead', 'reconcile-pid-recycled', 'idle-scan-missed-exit', 'attach-kill-check', 'status-kill-check']

  it('a wakeup still due when the CLI died is pending, however late the death is found', () => {
    // A /loop turn armed a 270 s wakeup and ended; the host went down for 10 minutes. A check that
    // finds the pid gone after the wakeup's time judges at the CLI's last write, not at the reap,
    // so the loop is not taken for a clean end (2026-12-12 review).
    const armedAt = NOW - 10 * 60_000
    const core = createDaemonCore(ctx.deps)
    expect(NOW > armedAt + 270_000 + WAKEUP_FIRE_GRACE_MS, 'the wakeup is past at the reap').toBe(true)
    for (const reason of LATE) {
      looped(reason, armedAt, 270_000, armedAt)
      core.reapSession(reason, -1, reason)
      expect(ctx.sessions.get(reason)!.exitCode, reason).toBe(-1)
    }
    // A death the daemon watched is noticed at once: its time is now, the wakeup had fired.
    looped('watched', armedAt, 270_000, armedAt)
    core.reapSession('watched', -1, 'orphan-poll-dead')
    expect(ctx.sessions.get('watched')!.exitCode).toBe(0)
  })

  it('a wakeup that already fired is not pending, however late the death is found', () => {
    // The loop ran its last wakeup at W (its turn's lines follow, the last 20 s later) and
    // stopped; the CLI died hours later in a reboot. wakeupAt stays W in the fold.
    const armedAt = NOW - 5 * 3_600_000
    const core = createDaemonCore(ctx.deps)
    const fired = [USER, RUNNING, ASSISTANT, RESULT, ...AFTER_TURN]
    for (const reason of LATE) {
      looped(reason, armedAt, 270_000, armedAt + 290_000, fired)
      core.reapSession(reason, -1, reason)
      expect(ctx.sessions.get(reason)!.exitCode, reason).toBe(0)
    }
  })

  it('a resumed CLI that dies in its first turn quotes what it wrote to stderr', () => {
    // Its spawn put the mark at stderrStartOffset (all it writes counts); an adopt of an older
    // daemon's entry with no mark leaves none while its own first turn is open.
    const prev = turn()
    const jsonlPath = path.join(ctx.tmpDir, 'jsonl-first')
    fs.writeFileSync(jsonlPath, text(prev))
    fs.writeFileSync(jsonlPath + '.err', TPUT)
    const outputStartOffset = fs.statSync(jsonlPath).size
    const stderrStartOffset = fs.statSync(jsonlPath + '.err').size
    fs.appendFileSync(jsonlPath, text([INIT, USER, RUNNING]))
    fs.appendFileSync(jsonlPath + '.err', 'Error: API connection lost\n')
    const session = makeTestSession({ pid: 8090, jsonlPath, parented: false })
    const foldState = fold([...prev, INIT, USER, RUNNING])
    expect(foldShowsOwnFinishedTurn(foldState, outputStartOffset), 'the adopt fallback gives no mark here').toBe(false)
    Object.assign(session, { foldState, outputStartOffset, stderrStartOffset, stderrAtLastResult: stderrStartOffset })
    ctx.sessions.set('first', session)
    const core = createDaemonCore(ctx.deps)
    core.reapSession('first', -1, 'orphan-poll-dead')
    expect(session.exitCode).toBe(-1)
    expect(death().stderr).toBe('Error: API connection lost')
  })
})

describe('the pieces the verdict and the stderr mark stand on', () => {
  it('every reap reason is a death watched as it happened or one found late, and only the found-late ones judge at the last write', () => {
    // Watched: the child's exit, the 1 s poll of an adopted pid, a send that met no reader, a stop.
    const WATCHED = ['proc-exit', 'orphan-poll-dead', 'pid-recycled', 'send-enxio', 'send-partial-write', 'send-precheck-dead',
      'sendRaw-enxio', 'sendRaw-partial-write', 'sendRaw-precheck-dead', 'stop-confirmed', 'stop-left-group', 'budget-stop-confirmed']
    const src = fs.readdirSync(path.join(ROOT, 'src/providers')).filter((f) => f.endsWith('.ts'))
      .map((f) => fs.readFileSync(path.join(ROOT, 'src/providers', f), 'utf-8')).join('\n')
    const reasons = new Set([...src.matchAll(/reapSession\(sid, [^,]+, '([a-zA-Z-]+)'/g)].map((m) => m[1]!))
    for (const v of src.matchAll(/return '(reconcile-[a-z-]+)'/g)) reasons.add(v[1]!)
    expect(reasons.size).toBeGreaterThan(10)
    const unclassified = [...reasons].filter((r) => !WATCHED.includes(r) && !FOUND_LATE.test(r))
    expect(unclassified, 'a new reap reason: add it to WATCHED here or to FOUND_LATE in daemon-core.ts').toEqual([])
    expect(WATCHED.filter((r) => FOUND_LATE.test(r))).toEqual([])
  })

  it('a signal exit a parent sees reads 128 + n, its own code stays', () => {
    expect(cliExitCode(null, 'SIGTERM', os.constants.signals)).toBe(143)
    expect(cliExitCode(null, 'SIGKILL', os.constants.signals)).toBe(137)
    expect(cliExitCode(1, null, os.constants.signals)).toBe(1)
    expect(cliExitCode(0, null, os.constants.signals)).toBe(0)
    expect(cliExitCode(null, null, os.constants.signals)).toBe(1)
  })

  it('the stderr mark moves on a new finished turn, never on a failed one, never back', () => {
    const ok = { isError: false, endOffset: 500 }
    expect(stderrMarkAfterRead(10, 200, ok, 40)).toBe(40)
    // A failed turn: what it wrote to stderr before its result stays quoted.
    expect(stderrMarkAfterRead(10, 200, { isError: true, endOffset: 500 }, 40)).toBe(10)
    // No new result in this read, or no size from before it: the mark stays.
    expect(stderrMarkAfterRead(10, 500, ok, 40)).toBe(10)
    expect(stderrMarkAfterRead(10, 200, ok, undefined)).toBe(10)
    expect(stderrMarkAfterRead(60, 200, ok, 40)).toBe(60)
  })

  it('the adopt fallback marks only a CLI with a finished turn of its own and none open', () => {
    const done = fold(turn())
    const end = done.lastResult!.endOffset
    expect(foldShowsOwnFinishedTurn(done, 0)).toBe(true)
    expect(foldShowsOwnFinishedTurn(done, end), 'the result is the previous process\'s').toBe(false)
    expect(foldShowsOwnFinishedTurn(fold([...turn(), USER, RUNNING]), 0), 'a turn is open').toBe(false)
    expect(foldShowsOwnFinishedTurn(initialFoldState(), 0)).toBe(false)
  })

  it('the tailer takes the stderr size before it reads, and marks through stderrMarkAfterRead', () => {
    const tailer = fs.readFileSync(path.join(ROOT, 'src/providers/daemon-session-tailer.ts'), 'utf-8')
    expect(tailer).toMatch(/beforeRead: async \(\{ capped \}\) => \{[\s\S]*?s\.stderrSizeBeforeRead = await stderrSizeWithin\(stderrPath/)
    expect(tailer).toMatch(/const mark = stderrMarkAfterRead\(s\.stderrAtLastResult, resultBefore, s\.foldState\.lastResult, s\.stderrSizeBeforeRead\)/)
    // pushStderrTail (after the result, after an async stat) no longer moves it.
    const push = tailer.slice(tailer.indexOf('async function pushStderrTail('), tailer.indexOf('function ensureWatcher('))
    expect(push).not.toContain('stderrAtLastResult')
    // A mark that moved is written to the registry (with its next write, or minutes later), so the next daemon adopts it.
    expect(tailer).toMatch(/if \(mark !== s\.stderrAtLastResult\) \{ s\.stderrAtLastResult = mark; persistRegistryLater\(\) \}/)
    // A read that is catching up (capped at the read size) takes no stderr size, so it moves no mark.
    expect(tailer).toMatch(/if \(!capped\) s\.stderrSizeBeforeRead = await stderrSizeWithin/)
    const runtime = daemonRuntimeText()
    expect(runtime).toMatch(/sessionData\.stderrAtLastResult = stderrStartOffset/)
    expect(runtime).toMatch(/if \(!foldShowsOwnFinishedTurn\(fold, from\)\) return \{\}/)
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

  /**
   * What was in flight after `lines`, read from the raw lines by a reader of its own, not the fold:
   * a guard that asked the fold would only restate settledTurnEnd. It knows the work kinds a CLI
   * leaves running after its result (a task started and not ended, a cron created and not
   * deleted, a wakeup still due) and whether the last turn ended without failing, so a fold that
   * forgets one of them (a new kind of line, a field renamed) fails here.
   */
  function rawInFlight(lines: string[], nowMs: number): string | null {
    const open = new Set<string>()
    const crons = new Set<string>()
    let turnOpen = false
    let lastResult: { isError: boolean } | null = null
    let wakeAt = 0
    for (const line of lines) {
      let o: Record<string, any>
      try { o = JSON.parse(line) } catch { continue }
      if (o.type === 'system' && o.subtype === 'task_started' && o.task_id) open.add(o.task_id)
      if (o.type === 'system' && o.subtype === 'task_notification' && o.task_id) open.delete(o.task_id)
      if (o.type === 'system' && o.subtype === 'task_updated' && ['completed', 'failed', 'killed', 'stopped'].includes(o.patch?.status)) open.delete(o.task_id)
      if (o.type === 'system' && o.subtype === 'session_state_changed') turnOpen = o.state !== 'idle'
      if (o.type === 'user' && !(Array.isArray(o.message?.content) && o.message.content.some((c: any) => c?.type === 'tool_result'))) turnOpen = true
      if (o.type === 'result') { lastResult = { isError: o.is_error === true || /^error/.test(String(o.subtype)) }; turnOpen = false }
      if (o.type === 'assistant') for (const c of o.message?.content ?? []) if (c?.type === 'tool_use' && c.name === 'CronCreate') crons.add(c.id)
      if (o.type === 'assistant') for (const c of o.message?.content ?? []) if (c?.type === 'tool_use' && c.name === 'CronDelete') crons.clear()
      if (typeof o.tool_use_result?.scheduledFor === 'number') wakeAt = Math.max(wakeAt, o.tool_use_result.scheduledFor)
    }
    if (!lastResult) return 'no turn ended'
    if (lastResult.isError) return 'the last turn failed'
    if (turnOpen) return 'a turn is open'
    if (open.size > 0) return `task ${[...open][0]} still runs`
    if (crons.size > 0) return 'a cron is set'
    if (wakeAt && wakeAt + WAKEUP_FIRE_GRACE_MS > nowMs) return 'a wakeup is due'
    return null
  }

  it('at every prefix, a clean verdict means nothing was in flight by an independent reading', () => {
    const wrong: string[] = []
    let cleanSeen = 0
    let busySeen = 0
    for (const [name, lines] of streams()) {
      let f = initialFoldState()
      let v = 0
      for (let i = 0; i < lines.length; i++) {
        v += Buffer.byteLength(lines[i]!) + 1
        f = foldLine(f, lines[i]!, v)
        const busy = rawInFlight(lines.slice(0, i + 1), NOW)
        if (busy) busySeen++
        if (!settledTurnEnd(f, { fromOffset: 0, pendingCtrl: null, nowMs: NOW })) continue
        cleanSeen++
        if (busy) wrong.push(`${name} line ${i + 1}: ${busy}`)
      }
    }
    expect(wrong).toEqual([])
    expect(cleanSeen, 'the streams hold clean turn ends').toBeGreaterThan(0)
    expect(busySeen, 'and points with work in flight').toBeGreaterThan(0)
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
    expect(body).toMatch(/!!session\.foldState\s*&&\s*settledTurnEnd\(session\.foldState/)
    // Judged at the CLI's last sign of life when a reconcile finds it dead (item: wakeup across a restart).
    expect(body).toMatch(/lastWriteMs = FOUND_LATE\.test\(reason\)/)
    // The stream file's birth dates a carried cron job as the snapshot does (cron-carry-bound.test.ts).
    expect(body).toMatch(/nowMs: now, bornMs: outStat \? Math\.floor\(outStat\.birthtimeMs\) : streamBirthMs\(session\.streamEpoch\), lastWriteMs \}/)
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
