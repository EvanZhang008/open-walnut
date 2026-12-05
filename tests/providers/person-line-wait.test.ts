/**
 * When a person's line waits behind a foreground call, that call is moved to the background
 * (src/providers/person-line-wait.ts). 2026-12-05: a message waited 131.7 s behind a 127 s
 * foreground subagent; 32 of the 65 waits over 30 s in 13 days were behind one Bash or Agent call.
 */
import { describe, expect, it } from 'vitest'
import {
  LINE_FORGET_MS, MAX_ASKS, movableForegroundCall, PERSON_LINE_GRACE_MS, PersonLineWait, TOOL_MIN_AGE_MS,
} from '../../src/providers/person-line-wait.js'

/** A clock and a timer queue the test drives, and every move the class asked for. */
function rig(opts: { enabled?: boolean; running?: boolean; refuse?: boolean; notStarted?: boolean } = {}) {
  let now = 1_000_000
  const timers: Array<{ at: number; fn: () => void; live: boolean }> = []
  const moved: string[] = []
  const logs: Array<{ level: string; msg: string; fields: Record<string, unknown> }> = []
  const state = { enabled: opts.enabled ?? true, running: opts.running ?? true, refuse: opts.refuse ?? false, notStarted: opts.notStarted ?? false, enabledReads: 0, asks: 0 }
  /** Lines the CLI's registry still holds (line-consumption.ts): every written line until the test says otherwise. */
  const gone = new Set<string>()
  const wait = new PersonLineWait({
    now: () => now,
    setTimer: (fn, ms) => { const t = { at: now + ms, fn, live: true }; timers.push(t); return t },
    clearTimer: (t) => { (t as { live: boolean }).live = false },
    enabled: async () => { state.enabledReads++; return state.enabled },
    turnRunning: () => state.running,
    lineAwaited: (uuid) => !gone.has(uuid),
    background: async (id) => {
      state.asks++
      if (state.refuse) throw new Error('background_tasks is not supported in this context')
      if (state.notStarted) return false
      moved.push(id)
      return true
    },
    log: (level, msg, fields) => { logs.push({ level, msg, fields }) },
  })
  /** Move the clock on, firing every live timer that comes due, in order. */
  const advance = async (ms: number) => {
    const end = now + ms
    for (;;) {
      const next = timers.filter((t) => t.live && t.at <= end).sort((a, b) => a.at - b.at)[0]
      if (!next) break
      now = Math.max(now, next.at)
      next.live = false
      next.fn()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    }
    now = end
  }
  const liveTimers = () => timers.filter((t) => t.live).length
  return { wait, moved, logs, state, gone, advance, liveTimers }
}

describe('movableForegroundCall', () => {
  it('is a Bash or Agent call that is not already in the background', () => {
    expect(movableForegroundCall('Bash', { command: 'make' })).toBe(true)
    expect(movableForegroundCall('Agent', { prompt: 'x', run_in_background: false })).toBe(true)
    expect(movableForegroundCall('Task', { prompt: 'x' })).toBe(true)
    expect(movableForegroundCall('Bash', { command: 'make', run_in_background: true })).toBe(false)
    expect(movableForegroundCall('Agent', { prompt: 'x', run_in_background: 'true' })).toBe(false)
    expect(movableForegroundCall('Read', { file_path: '/x' })).toBe(false)
    expect(movableForegroundCall('mcp__walnut__search', {})).toBe(false)
    expect(movableForegroundCall(undefined, {})).toBe(false)
  })
})

describe('PersonLineWait', () => {
  it('moves a foreground Bash call once a person line has waited the grace', async () => {
    const r = rig()
    r.wait.toolOpened('tu-bash', 'Bash', { command: 'bun run build' })
    await r.advance(20_000)
    r.wait.lineWritten('line-1')
    await r.advance(PERSON_LINE_GRACE_MS - 1)
    expect(r.moved).toEqual([])
    await r.advance(1)
    expect(r.moved).toEqual(['tu-bash'])
    expect(r.logs.at(-1)?.level).toBe('info')
    expect(r.logs.at(-1)?.fields).toMatchObject({ toolUseId: 'tu-bash', tool: 'Bash', moved: true })
  })

  it('moves a foreground subagent (the 131.7 s case)', async () => {
    const r = rig()
    r.wait.lineWritten('line-1')
    // The line came while the model was thinking; the subagent started five seconds later.
    await r.advance(5_000)
    r.wait.toolOpened('tu-agent', 'Agent', { prompt: 'research', run_in_background: false })
    await r.advance(PERSON_LINE_GRACE_MS)
    expect(r.moved).toEqual(['tu-agent'])
  })

  it('leaves a call alone for its first moments, even when the line has waited long', async () => {
    const r = rig()
    r.wait.lineWritten('line-1')
    await r.advance(30_000)
    r.wait.toolOpened('tu-bash', 'Bash', { command: 'ls' })
    await r.advance(TOOL_MIN_AGE_MS - 1)
    expect(r.moved).toEqual([])
    r.wait.toolClosed('tu-bash')
    await r.advance(10_000)
    expect(r.moved).toEqual([])
  })

  it('asks nothing when the line is read before the grace', async () => {
    const r = rig()
    r.wait.toolOpened('tu-bash', 'Bash', { command: 'make' })
    r.wait.lineWritten('line-1')
    await r.advance(PERSON_LINE_GRACE_MS / 2)
    r.wait.lineSettled('line-1')
    await r.advance(60_000)
    expect(r.moved).toEqual([])
    expect(r.liveTimers()).toBe(0)
  })

  it('asks nothing with no person line (an agent line is never registered)', async () => {
    const r = rig()
    r.wait.toolOpened('tu-agent', 'Agent', { prompt: 'x' })
    await r.advance(10 * 60_000)
    expect(r.moved).toEqual([])
    expect(r.liveTimers()).toBe(0)
  })

  it('never moves a call already in the background, nor a tool the CLI cannot move', async () => {
    const r = rig()
    r.wait.toolOpened('tu-bg', 'Bash', { command: 'make', run_in_background: true })
    r.wait.toolOpened('tu-read', 'Read', { file_path: '/x' })
    r.wait.lineWritten('line-1')
    await r.advance(60_000)
    expect(r.moved).toEqual([])
  })

  it('with the switch off, asks nothing and arms no timer again', async () => {
    const r = rig({ enabled: false })
    r.wait.toolOpened('tu-bash', 'Bash', { command: 'make' })
    r.wait.lineWritten('line-1')
    await r.advance(5 * 60_000)
    expect(r.moved).toEqual([])
    expect(r.state.enabledReads).toBe(1)
    expect(r.liveTimers()).toBe(0)
  })

  it('a refusal from the CLI is logged once and that call is not asked again', async () => {
    const r = rig({ refuse: true })
    r.wait.toolOpened('tu-bash', 'Bash', { command: 'make' })
    r.wait.lineWritten('line-1')
    await r.advance(5 * 60_000)
    expect(r.logs.filter((l) => l.level === 'warn')).toHaveLength(1)
    expect(r.logs[0].fields.error).toMatch(/not supported/)
    expect(r.liveTimers()).toBe(0)
  })

  it('asks nothing once the turn has ended', async () => {
    const r = rig({ running: false })
    r.wait.toolOpened('tu-bash', 'Bash', { command: 'make' })
    r.wait.lineWritten('line-1')
    await r.advance(60_000)
    expect(r.moved).toEqual([])
    expect(r.liveTimers()).toBe(0)
  })

  it('moves each of several open calls once', async () => {
    const r = rig()
    r.wait.toolOpened('tu-1', 'Bash', { command: 'a' })
    r.wait.toolOpened('tu-2', 'Agent', { prompt: 'b' })
    r.wait.lineWritten('line-1')
    r.wait.lineWritten('line-2')
    await r.advance(PERSON_LINE_GRACE_MS)
    expect(r.moved.sort()).toEqual(['tu-1', 'tu-2'])
    await r.advance(5 * 60_000)
    expect(r.moved).toHaveLength(2)
  })

  it('a new turn forgets the old turn\'s calls; a process end forgets everything', async () => {
    const r = rig()
    r.wait.toolOpened('tu-old', 'Bash', { command: 'a' })
    r.wait.turnReset()
    r.wait.lineWritten('line-1')
    await r.advance(60_000)
    expect(r.moved).toEqual([])
    r.wait.toolOpened('tu-new', 'Bash', { command: 'b' })
    r.wait.dispose()
    await r.advance(60_000)
    expect(r.moved).toEqual([])
    expect(r.wait.snapshot()).toEqual({ lines: 0, calls: [] })
  })

  it('a line the CLI never names stops counting', async () => {
    const r = rig()
    r.wait.lineWritten('line-lost')
    await r.advance(LINE_FORGET_MS + 1)
    r.wait.toolOpened('tu-bash', 'Bash', { command: 'make' })
    await r.advance(60_000)
    expect(r.moved).toEqual([])
    expect(r.wait.snapshot().lines).toBe(0)
  })

  it('the same call opened twice keeps its first start', async () => {
    const r = rig()
    r.wait.toolOpened('tu-bash', 'Bash', { command: 'make' })
    r.wait.lineWritten('line-1')
    await r.advance(PERSON_LINE_GRACE_MS - 1_000)
    // A replay of the same tool_use (stream and final message) must not restart its clock.
    r.wait.toolOpened('tu-bash', 'Bash', { command: 'make' })
    await r.advance(1_000)
    expect(r.moved).toEqual(['tu-bash'])
  })

  it('a line that left the CLI queue by another path (read past and parked, evicted) moves nothing', async () => {
    const r = rig()
    r.wait.lineWritten('line-parked')
    r.gone.add('line-parked')
    r.wait.toolOpened('tu-build', 'Bash', { command: 'bun run build' })
    await r.advance(60_000)
    // A later build of the same turn is not moved either: nothing of his waits.
    r.wait.toolOpened('tu-test', 'Bash', { command: 'bun run test' })
    await r.advance(60_000)
    expect(r.moved).toEqual([])
    expect(r.wait.snapshot().lines).toBe(0)
  })

  it('a call the CLI had not started yet is asked again, a few times at most', async () => {
    const r = rig({ notStarted: true })
    r.wait.toolOpened('tu-second', 'Bash', { command: 'bun run test' })
    r.wait.lineWritten('line-1')
    await r.advance(PERSON_LINE_GRACE_MS)
    expect(r.state.asks).toBe(1)
    // It started meanwhile: the next ask, once it has run a moment, moves it.
    r.state.notStarted = false
    await r.advance(TOOL_MIN_AGE_MS)
    expect(r.moved).toEqual(['tu-second'])
  })

  it('a call the CLI never starts is asked MAX_ASKS times, then left alone', async () => {
    const r = rig({ notStarted: true })
    r.wait.toolOpened('tu-held', 'Bash', { command: 'rm -rf build' })
    r.wait.lineWritten('line-1')
    await r.advance(10 * 60_000)
    expect(r.state.asks).toBe(MAX_ASKS)
    expect(r.liveTimers()).toBe(0)
  })
})
