/**
 * Class guard: a read the server's own restart cut short (503 server_restarting) goes again to the
 * next server and ends with its answer (src/ops/restart-ride.ts). 2026-12-01: 53 host_exec_read
 * long-polls that came over HTTP ended server_restarting at the day's deploys.
 *
 *  1. Every op that waits (it takes wait_ms or wait_for) is classified from the registry: tagged
 *     readonly, it rides a restart (checked by running it through executeOpRidingRestart against a
 *     fake executor); not readonly, it is listed below with why it is never sent twice.
 *  2. The ride itself: the same call id, the wait (its own or its default) cut by the time spent,
 *     bounded, ending with the newest answer; writes never, nor a trigger check's call.
 */
import { describe, it, expect } from 'vitest'
import { getOp, listOps, type OpOutcome } from '../../src/ops/index.js'
import type { ExecuteOpOptions } from '../../src/ops/executor.js'
import { RESTART_READ_RIDE_MS, argsWithWaitLeft, defaultWaitMs, executeOpRidingRestart, ridesServerRestart } from '../../src/ops/restart-ride.js'

const RESTARTING: OpOutcome = { ok: false, status: 503, code: 'server_restarting', message: 'Walnut API error (503): The Walnut server is restarting (a deploy) and cut this call short.' }
const REFUSED: OpOutcome = { ok: false, unreachable: true, message: 'Walnut server not running at http://127.0.0.1:3456' }
const ANSWER: OpOutcome = { ok: true, result: { running: false, exitCode: 0, output: 'done\n', nextOffset: 5 } }

/** Waiting ops that are not reads: running one twice could do its work twice, so none rides. */
const NOT_RIDDEN: Record<string, string> = {
  host_exec: 'starts a run',
  host_exec_pinned: 'starts a run under one grant',
  approval_wait: 'its poll is a write; walnut approve rides restarts itself (lib/wait-through-restart.ts)',
  password_wait: 'its poll is a write; walnut pass rides restarts itself (lib/wait-through-restart.ts)',
  locked_note_wait: 'its poll is a write that hands the note over once',
  browser: 'acts in a browser',
  task_switch_engine: 'switches a session\'s engine',
  task_move: 'moves a task\'s session',
  subagent_run: 'starts a subagent',
  subagent_send: 'sends a subagent a message',
  task_transfer: 'copies a task\'s work to another host',
}

/** An op that waits for something: it takes a wait (a long-poll). */
function waits(op: { input: Record<string, unknown> }): boolean {
  return Object.hasOwn(op.input, 'wait_ms') || Object.hasOwn(op.input, 'wait_for')
}

/** A fake executor answering in turn, and the calls it got. */
function fakeExecutor(answers: OpOutcome[]) {
  const calls: Array<{ name: string; args: Record<string, unknown>; options: ExecuteOpOptions }> = []
  const execute = (async (name: string, args: Record<string, unknown>, options: ExecuteOpOptions) => {
    calls.push({ name, args, options })
    return answers[Math.min(calls.length - 1, answers.length - 1)]!
  }) as never
  return { calls, execute }
}

/** A clock the fake sleep moves. */
function fakeClock(start = 1_000_000) {
  let t = start
  return { now: () => t, sleep: async (ms: number) => { t += ms }, advance: (ms: number) => { t += ms } }
}

const OPTIONS = { origin: 'local', callId: 'oc-restart-ride-test' } as unknown as ExecuteOpOptions

describe('every op that waits is classified for a server restart', () => {
  const waiting = listOps({ includeDeprecated: true }).filter(waits)

  it('finds the long-polls the audit named, so the enumeration cannot go empty', () => {
    const reads = waiting.filter((op) => op.tags.readonly).map((op) => op.name)
    for (const name of ['host_exec_read', 'host_copy_result', 'host_mcp_result', 'transfer_get']) expect(reads).toContain(name)
  })

  it('a waiting op that is no read is listed with why it is never sent twice; a listed one still waits and still writes', () => {
    const writes = waiting.filter((op) => !op.tags.readonly).map((op) => op.name).sort()
    expect(writes.filter((n) => !(n in NOT_RIDDEN)), 'a new op that waits and is not tagged readonly: tag it readonly if it only reads, or list it in NOT_RIDDEN with why').toEqual([])
    expect(Object.keys(NOT_RIDDEN).filter((n) => !writes.includes(n)).sort(), 'listed ops that no longer wait or are reads now').toEqual([])
  })

  it('every readonly op that waits says how long it waits by default, so a resend waits only the rest', () => {
    for (const op of waiting.filter((o) => o.tags.readonly)) {
      expect(defaultWaitMs(getOp(op.name), {}), `${op.name}: name its default wait in SERVER_DEFAULT_WAIT_MS (src/ops/restart-ride.ts) or its schema`).toBeTypeOf('number')
    }
  })

  it('every readonly op that waits rides a restart to the next server\'s answer', async () => {
    for (const op of waiting.filter((o) => o.tags.readonly)) {
      expect(ridesServerRestart(op), op.name).toBe(true)
      const clock = fakeClock()
      const { calls, execute } = fakeExecutor([RESTARTING, REFUSED, RESTARTING, ANSWER])
      const r = await executeOpRidingRestart(op.name, { wait_ms: 20_000 }, OPTIONS, { execute, now: clock.now, sleep: clock.sleep, say: () => {}, env: {} })
      expect(r, op.name).toEqual(ANSWER)
      expect(calls.length, op.name).toBe(4)
    }
  })

  it('no op that may write rides: its restart answer is its answer, after one call', async () => {
    for (const op of listOps({ includeDeprecated: true }).filter((o) => !o.tags.readonly)) {
      expect(ridesServerRestart(op), op.name).toBe(false)
    }
    for (const name of Object.keys(NOT_RIDDEN)) {
      const { calls, execute } = fakeExecutor([RESTARTING, ANSWER])
      const r = await executeOpRidingRestart(name, { wait_ms: 20_000 }, OPTIONS, { execute, say: () => {}, env: {} })
      expect(r, name).toEqual(RESTARTING)
      expect(calls.length, name).toBe(1)
    }
  })
})

describe('the ride', () => {
  it('sends the same call id again, with the wait cut by the time already spent', async () => {
    const clock = fakeClock()
    const { calls, execute } = fakeExecutor([RESTARTING, ANSWER])
    const slow = (async (name: string, args: Record<string, unknown>, options: ExecuteOpOptions) => {
      // The first try held 15 s before the stop cut it.
      if (calls.length === 0) clock.advance(15_000)
      return (execute as (n: string, a: Record<string, unknown>, o: ExecuteOpOptions) => Promise<OpOutcome>)(name, args, options)
    }) as never
    const r = await executeOpRidingRestart('host_exec_read', { host: 'devbox', job_id: 'hx-1', offset: 16, wait_ms: 20_000 }, OPTIONS, { execute: slow, now: clock.now, sleep: clock.sleep, say: () => {}, env: {} })
    expect(r).toEqual(ANSWER)
    expect(calls.map((c) => c.options.callId)).toEqual(['oc-restart-ride-test', 'oc-restart-ride-test'])
    expect(calls[0]!.args.wait_ms).toBe(20_000)
    // 15 s held, then the first pause (1 s): 4 s of the 20 s wait are left.
    expect(calls[1]!.args).toEqual({ host: 'devbox', job_id: 'hx-1', offset: 16, wait_ms: 4_000 })
  })

  it('a read with no wait_ms keeps its arguments; a spent wait goes as 0, never below', () => {
    expect(argsWithWaitLeft({ host: 'h', job_id: 'j' }, 5_000)).toEqual({ host: 'h', job_id: 'j' })
    expect(argsWithWaitLeft({ host: 'h', job_id: 'j' }, 5_000, 0)).toEqual({ host: 'h', job_id: 'j' })
    expect(argsWithWaitLeft({ wait_ms: 3_000 }, 9_000)).toEqual({ wait_ms: 0 })
  })

  it('a read that named no wait_ms waits only what is left of its default, never a whole one again', async () => {
    const cases: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
      ['host_copy_result', { copy_id: 'hc-1' }, { copy_id: 'hc-1', wait_ms: 44_000 }],
      ['transfer_get', { id: 'tr-1' }, { id: 'tr-1', wait_ms: 9_000 }],
      ['host_exec_read', { host: 'h', job_id: 'j', wait_for: { output: 'ready' } }, { host: 'h', job_id: 'j', wait_for: { output: 'ready' }, wait_ms: 44_000 }],
      // No default wait: nothing to cut.
      ['host_exec_read', { host: 'h', job_id: 'j' }, { host: 'h', job_id: 'j' }],
      ['host_mcp_result', { host: 'h', call_id: 'c' }, { host: 'h', call_id: 'c' }],
    ]
    for (const [name, args, resent] of cases) {
      const clock = fakeClock()
      const { calls, execute } = fakeExecutor([RESTARTING, ANSWER])
      const held = (async (n: string, a: Record<string, unknown>, o: ExecuteOpOptions) => {
        if (calls.length === 0) clock.advance(15_000)
        return (execute as (n: string, a: Record<string, unknown>, o: ExecuteOpOptions) => Promise<OpOutcome>)(n, a, o)
      }) as never
      expect(await executeOpRidingRestart(name, args, OPTIONS, { execute: held, now: clock.now, sleep: clock.sleep, say: () => {}, env: {} }), name).toEqual(ANSWER)
      expect(calls[1]!.args, name).toEqual(resent)
    }
  })

  it('a trigger check\'s call never rides: its own limit would end the check first, so the restart answer comes at once', async () => {
    const { calls, execute } = fakeExecutor([RESTARTING, ANSWER])
    const r = await executeOpRidingRestart('host_exec_read', { host: 'h', job_id: 'j', wait_ms: 20_000 }, OPTIONS, { execute, say: () => {}, env: { WALNUT_CHECK_TOKEN: 'tc-check-token' } })
    expect(r).toEqual(RESTARTING)
    expect(calls.length).toBe(1)
  })

  it('a resend lost near the deadline ends the ride with that newest answer', async () => {
    const lost: OpOutcome = { ok: false, lost: true, message: 'Walnut request failed: fetch failed' }
    const clock = fakeClock()
    const { execute } = fakeExecutor([RESTARTING, lost])
    expect(await executeOpRidingRestart('host_exec_read', { host: 'h', job_id: 'j' }, OPTIONS, { execute, now: clock.now, sleep: clock.sleep, say: () => {}, env: {}, rideMs: 2_500 })).toEqual(lost)
  })

  it('ends with the newest answer when no server answers within the ride, and tells a terminal once', async () => {
    const clock = fakeClock()
    const said: string[] = []
    const { calls, execute } = fakeExecutor([RESTARTING, REFUSED])
    const t0 = clock.now()
    const r = await executeOpRidingRestart('host_exec_read', { host: 'h', job_id: 'j' }, OPTIONS, { execute, now: clock.now, sleep: clock.sleep, say: (l) => said.push(l), env: {} })
    expect(r).toEqual(REFUSED)
    expect(clock.now() - t0).toBeLessThanOrEqual(RESTART_READ_RIDE_MS)
    expect(calls.length).toBeGreaterThan(2)
    expect(calls.length).toBeLessThan(20)
    expect(said).toHaveLength(1)
    expect(said[0]).toMatch(/^walnut host_exec_read: lost Walnut for a moment/)
  })

  it('a definite answer of the next server ends the ride, an error too', async () => {
    const gone: OpOutcome = { ok: false, status: 404, code: 'unknown_job', message: 'Walnut API error (unknown_job): no such job' }
    const clock = fakeClock()
    const { calls, execute } = fakeExecutor([RESTARTING, gone])
    expect(await executeOpRidingRestart('host_exec_read', { host: 'h', job_id: 'j' }, OPTIONS, { execute, now: clock.now, sleep: clock.sleep, say: () => {}, env: {} })).toEqual(gone)
    expect(calls.length).toBe(2)
  })

  it('an answer that is not the restart one is returned at once, whatever the op', async () => {
    for (const first of [ANSWER, REFUSED, { ok: false, status: 503, code: 'host_offline', message: 'Walnut lost devbox' } as OpOutcome]) {
      const { calls, execute } = fakeExecutor([first, ANSWER])
      expect(await executeOpRidingRestart('host_exec_read', { host: 'h', job_id: 'j' }, OPTIONS, { execute, say: () => {}, env: {} })).toEqual(first)
      expect(calls.length).toBe(1)
    }
  })
})

describe('a call whose host is away for its own update goes again once it is back', () => {
  const UPDATING: OpOutcome = { ok: false, status: 503, code: 'host_offline', hostUpdating: true, message: 'Walnut API error (host_offline): Walnut cannot reach gpu-box right now' }
  const args = { host: 'gpu-box', command: 'make', job_id: 'hx-update-1' }

  it('a write too, as it went and under the same call id, on the server\'s word that it may', async () => {
    const { calls, execute } = fakeExecutor([UPDATING, UPDATING, ANSWER])
    const clock = fakeClock()
    expect(await executeOpRidingRestart('host_exec', args, OPTIONS, { execute, ...clock, env: {} })).toEqual(ANSWER)
    expect(calls.map((c) => c.args)).toEqual([args, args, args])
    expect(new Set(calls.map((c) => c.options.callId)).size).toBe(1)
  })

  it('a write whose second copy may have arrived is never sent a third time; a read is', async () => {
    const LOST: OpOutcome = { ok: false, lost: true, message: 'Walnut request timed out after 90000ms: POST /x' }
    const post = { host: 'gpu-box', url: 'http://localhost:9000/x', method: 'POST' }
    for (const second of [LOST, RESTARTING, { ...REFUSED, lost: true } as OpOutcome]) {
      const { calls, execute } = fakeExecutor([UPDATING, second, ANSWER])
      expect(await executeOpRidingRestart('host_http', post, OPTIONS, { execute, ...fakeClock(), env: {} })).toEqual(second)
      expect(calls).toHaveLength(2)
    }
    const read = fakeExecutor([UPDATING, RESTARTING, ANSWER])
    expect(await executeOpRidingRestart('host_exec_read', { host: 'gpu-box', job_id: 'hx-1' }, OPTIONS, { execute: read.execute, ...fakeClock(), env: {} })).toEqual(ANSWER)
  })

  it('a host that is simply away, a trigger check, and a host that stays away are answered', async () => {
    const { hostUpdating: _u, ...AWAY } = UPDATING as OpOutcome & { ok: false; hostUpdating?: true }
    const away = fakeExecutor([AWAY as OpOutcome, ANSWER])
    expect(await executeOpRidingRestart('host_exec', args, OPTIONS, { execute: away.execute, ...fakeClock(), env: {} })).toEqual(AWAY)
    const check = fakeExecutor([UPDATING, ANSWER])
    expect(await executeOpRidingRestart('host_exec', args, OPTIONS, { execute: check.execute, ...fakeClock(), env: { WALNUT_CHECK_TOKEN: 't' } })).toEqual(UPDATING)
    const never = fakeExecutor([UPDATING])
    const clock = fakeClock()
    const from = clock.now()
    expect(await executeOpRidingRestart('host_exec', args, OPTIONS, { execute: never.execute, ...clock, env: {} })).toEqual(UPDATING)
    expect(clock.now() - from).toBeLessThanOrEqual(RESTART_READ_RIDE_MS)
  })
})
