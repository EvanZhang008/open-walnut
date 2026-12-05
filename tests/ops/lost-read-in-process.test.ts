/**
 * The Mac's own CLI and MCP server run ops in their process (src/commands/tools.ts, mcp-client.ts),
 * so a lost read comes back to them as an outcome, not a gateway hub_timeout. It goes again once
 * under its id by the same rule (src/ops/restart-ride.ts resendLostCall, providers/lost-call-follow.ts),
 * a core read only, never a re-run, never a write, and never inside the server (no retry there).
 */
import { describe, expect, it } from 'vitest'
import '../../src/ops/index.js'
import type { OpOutcome } from '../../src/ops/index.js'
import type { ExecuteOpOptions } from '../../src/ops/executor.js'
import { executeOpRidingRestart } from '../../src/ops/restart-ride.js'
import { definePluginOp, removePluginOps } from '../../src/ops/registry.js'
import { z } from 'zod'

const LOST: OpOutcome = { ok: false, lost: true, message: 'Walnut request timed out after 10000ms: GET /tasks/t1' }
const ANSWER: OpOutcome = { ok: true, result: { id: 't1' } }
const OPTIONS = { origin: 'local', callId: 'oc-lost-read-test' } as unknown as ExecuteOpOptions

function fake(answers: OpOutcome[]) {
  const calls: Array<{ name: string; args: Record<string, unknown>; options: ExecuteOpOptions }> = []
  const execute = (async (name: string, args: Record<string, unknown>, options: ExecuteOpOptions) => {
    calls.push({ name, args, options })
    return answers[Math.min(calls.length - 1, answers.length - 1)]!
  }) as never
  return { calls, execute }
}
const noPause = async () => {}

describe('a lost read in the Mac\'s own CLI and MCP server', () => {
  it('a core read goes again once under its call id, and its answer is the call\'s', async () => {
    const f = fake([LOST, ANSWER])
    expect(await executeOpRidingRestart('task_get', { id: 't1' }, OPTIONS, { execute: f.execute, sleep: noPause, env: {} })).toEqual(ANSWER)
    expect(f.calls).toHaveLength(2)
    expect(f.calls[1].options.callId).toBe('oc-lost-read-test')
  })

  it('goes again only once: a copy lost too is the answer', async () => {
    const f = fake([LOST, LOST, ANSWER])
    expect(await executeOpRidingRestart('task_get', { id: 't1' }, OPTIONS, { execute: f.execute, sleep: noPause, env: {} })).toEqual(LOST)
    expect(f.calls).toHaveLength(2)
  })

  it('never a re-run under an earlier id, a write, a plugin\'s read, or a trigger check\'s call', async () => {
    definePluginOp('acme', { name: 'acme_read', title: 't', description: 't', input: { x: z.string().optional() }, bind: { method: 'GET', path: '/acme' }, tags: { readonly: true, remote: 'allow' } })
    try {
      for (const [name, args, deps] of [
        ['task_get', { id: 't1' }, { rerun: true }],
        ['task_get', { id: 't1', _call_id: 'oc-0123456789abcdef' }, {}],
        ['task_update', { id: 't1', phase: 'WAITING' }, {}],
        ['acme_read', {}, {}],
        ['task_get', { id: 't1' }, { env: { WALNUT_CHECK_TOKEN: 'tok' } }],
      ] as Array<[string, Record<string, unknown>, Record<string, unknown>]>) {
        const f = fake([LOST, ANSWER])
        expect(await executeOpRidingRestart(name, args, OPTIONS, { execute: f.execute, sleep: noPause, env: {}, ...deps }), name).toEqual(LOST)
        expect(f.calls, name).toHaveLength(1)
      }
    } finally { removePluginOps('acme') }
  })

  it('a copy\'s self-calls wait no longer than what is left of its caller\'s wait', async () => {
    const f = fake([LOST, ANSWER])
    const before = Date.now()
    await executeOpRidingRestart('task_get', { id: 't1' }, OPTIONS, { execute: f.execute, sleep: noPause, env: {}, lostWaitMs: 20_000 })
    expect(f.calls[0].options.selfCallUntil).toBeUndefined()
    const until = f.calls[1].options.selfCallUntil!
    expect(until).toBeGreaterThan(before)
    expect(until).toBeLessThanOrEqual(Date.now() + 20_000)
  })

  it('a read\'s copy waits only what is left of its wait_ms', async () => {
    const f = fake([LOST, ANSWER])
    await executeOpRidingRestart('host_exec_read', { host: 'h', job_id: 'hx-abcd', wait_ms: 30_000 }, OPTIONS, { execute: f.execute, sleep: noPause, env: {} })
    expect(f.calls).toHaveLength(2)
    expect(f.calls[1].args.wait_ms as number).toBeLessThanOrEqual(30_000)
  })
})

describe('a lost write its caller made idempotent by its own run id, in the Mac\'s own CLI and MCP server', () => {
  const RUN: OpOutcome = { ok: true, result: { jobId: 'hx-abcd', running: false } }
  /** op_result answers `read`; the op itself answers `answers` in turn. */
  function script(read: Record<string, unknown> | null, answers: OpOutcome[], refusal?: OpOutcome) {
    const calls: Array<{ name: string; args: Record<string, unknown>; options: ExecuteOpOptions }> = []
    let ops = 0
    const execute = (async (name: string, args: Record<string, unknown>, options: ExecuteOpOptions) => {
      calls.push({ name, args, options })
      if (name === 'op_result') return refusal ?? (read ? { ok: true, result: read } : { ok: false, message: 'no answer', lost: true })
      return answers[Math.min(ops++, answers.length - 1)]!
    }) as never
    return { calls, execute, ran: () => calls.filter((c) => c.name !== 'op_result') }
  }
  const later = () => ({ call_id: 'x', state: 'unknown', held_since: new Date(Date.now() + 5_000).toISOString(), resend_ids: true })
  const HOST_EXEC = { host: 'h', command: 'true', job_id: 'hx-abcd' }

  it('goes again once under its call id and job_id after op_result says it ended, with a write sent and unanswered or a later server start', async () => {
    for (const read of [later(), { call_id: 'x', state: 'lost', writes_sent: 1, writes_unanswered: 1, resend_ids: true }, { call_id: 'x', state: 'lost', writes_sent: 1, writes_unanswered: 0, resend_ids: true }]) {
      for (const name of ['host_exec', 'host_exec_pinned']) {
        const f = script(read, [LOST, RUN])
        const args = name === 'host_exec' ? HOST_EXEC : { ...HOST_EXEC, grant_id: 'xg-abcd' }
        expect(await executeOpRidingRestart(name, args, OPTIONS, { execute: f.execute, sleep: noPause, env: {} }), name).toEqual(RUN)
        expect(f.ran(), name).toHaveLength(2)
        expect(f.ran()[1].options.callId).toBe('oc-lost-read-test')
        expect(f.ran()[1].args).toEqual(args)
      }
    }
  })

  it('op_result saying the call ended with its answer is the call\'s answer: nothing is sent again', async () => {
    const f = script({ call_id: 'x', state: 'done', ok: true, result: { jobId: 'hx-abcd', exitCode: 0 } }, [LOST, RUN])
    expect(await executeOpRidingRestart('host_exec', HOST_EXEC, OPTIONS, { execute: f.execute, sleep: noPause, env: {} })).toEqual({ ok: true, result: { jobId: 'hx-abcd', exitCode: 0 } })
    expect(f.ran()).toHaveLength(1)
    const failed = script({ call_id: 'x', state: 'done', ok: false, message: 'host_exec: nothing to run there' }, [LOST, RUN])
    expect(await executeOpRidingRestart('host_exec', HOST_EXEC, OPTIONS, { execute: failed.execute, sleep: noPause, env: {} })).toMatchObject({ ok: false, message: 'host_exec: nothing to run there' })
    expect(failed.ran()).toHaveLength(1)
  })

  it('stays lost for a server that does not say it keeps run ids (one rolled back)', async () => {
    const f = script({ call_id: 'x', state: 'unknown', held_since: new Date(Date.now() + 5_000).toISOString() }, [LOST, RUN])
    expect(await executeOpRidingRestart('host_exec', HOST_EXEC, OPTIONS, { execute: f.execute, sleep: noPause, env: {} })).toEqual(LOST)
    expect(f.ran()).toHaveLength(1)
  })

  it('a definite refusal of op_result (a bad id, not found) ends the follow at once, with the call\'s loss', async () => {
    const f = script(null, [LOST, RUN], { ok: false, message: 'Invalid call id', code: 'bad_request', status: 400 } as OpOutcome)
    expect(await executeOpRidingRestart('host_exec', HOST_EXEC, OPTIONS, { execute: f.execute, sleep: noPause, env: {} })).toEqual(LOST)
    expect(f.calls.filter((c) => c.name === 'op_result')).toHaveLength(1)
    expect(f.ran()).toHaveLength(1)
  })

  it('stays lost when op_result says it is running, gets no answer, or the copy fails: the loss and its run lines stand', async () => {
    for (const [read, answers] of [
      [{ call_id: 'x', state: 'running' }, [LOST, RUN]],
      [null, [LOST, RUN]],
      [later(), [LOST, { ok: false, message: 'refused' } as OpOutcome]],
    ] as Array<[Record<string, unknown> | null, OpOutcome[]]>) {
      const f = script(read, answers)
      expect(await executeOpRidingRestart('host_exec', HOST_EXEC, OPTIONS, { execute: f.execute, sleep: noPause, env: {}, lostWaitMs: 90_000, lostFollowMs: 1 })).toEqual(LOST)
    }
  })

  it('never a host_exec without its job_id, a host_copy, or a re-run', async () => {
    for (const [name, args, deps] of [
      ['host_exec', { host: 'h', command: 'true' }, {}],
      ['host_copy', { copy_id: 'hc-abcd' }, {}],
      ['host_exec', HOST_EXEC, { rerun: true }],
    ] as Array<[string, Record<string, unknown>, Record<string, unknown>]>) {
      const f = script(later(), [LOST, RUN])
      expect(await executeOpRidingRestart(name, args, OPTIONS, { execute: f.execute, sleep: noPause, env: {}, ...deps }), name).toEqual(LOST)
      expect(f.ran(), name).toHaveLength(1)
    }
  })
})
