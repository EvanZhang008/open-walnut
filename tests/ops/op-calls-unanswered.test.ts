/**
 * What op_result says before a client sends a lost call again by itself (src/ops/op-calls.ts).
 *
 * A copy under the call's id applies nothing twice only for a write the applied-ops ledger holds
 * an answer for. A write still running, one whose op id was freed while its handler ran, or one
 * answered 5xx (never kept: a retry may change it) has none, and a copy would run it again. So the
 * call keeps the op ids it sent, and unansweredWrites counts those with no answer kept.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { _resetOpCallsForTesting, callsHeldSince, opCallOf, runOnce, unansweredWrites } from '../../src/ops/op-calls.js'

afterEach(() => { _resetOpCallsForTesting() })

describe('the writes a call sent and their answers', () => {
  it('a call keeps the op ids of the writes it sent, read once it ended', async () => {
    const sent: string[] = []
    await runOnce('oc-aaaaaaaaaaaa', 'task_update', { id: 't1' }, 's1', async () => {
      sent.push('oc-aaaaaaaaaaaa-r1-0', 'oc-aaaaaaaaaaaa-r2-0')
      return { ok: false, lost: true, message: 'Walnut request timed out after 10000ms: PATCH /tasks/t1' }
    }, Date.now, () => sent)
    expect(opCallOf('oc-aaaaaaaaaaaa')?.sentWrites).toEqual(['oc-aaaaaaaaaaaa-r1-0', 'oc-aaaaaaaaaaaa-r2-0'])
  })

  it('a write with no answer kept counts: running, gone from the ledger (freed, or answered 5xx)', () => {
    const sent = ['w-0', 'w-1', 'w-2']
    expect(unansweredWrites(sent, [{ opId: 'w-0', state: 'recorded' }, { opId: 'w-1', state: 'recorded' }, { opId: 'w-2', state: 'recorded' }])).toBe(0)
    expect(unansweredWrites(sent, [{ opId: 'w-0', state: 'recorded' }, { opId: 'w-1', state: 'running' }, { opId: 'w-2', state: 'recorded' }])).toBe(1)
    // w-2 answered 5xx, or its id was freed while it ran: the ledger has no row for it.
    expect(unansweredWrites(sent, [{ opId: 'w-0', state: 'recorded' }, { opId: 'w-1', state: 'recorded' }])).toBe(1)
    expect(unansweredWrites([], [])).toBe(0)
  })

  it('every call that reached this process since callsHeldSince is still held', () => {
    const before = Date.now()
    _resetOpCallsForTesting()
    expect(callsHeldSince()).toBeGreaterThanOrEqual(before)
  })
})

describe('op_result for a call that went out under its caller\'s own run id (host_exec job_id)', () => {
  async function read(callId: string): Promise<Record<string, unknown>> {
    const express = (await import('express')).default
    const { opCallsV1Router } = await import('../../src/web/routes/op-calls-v1.js')
    const http = await import('node:http')
    const app = express()
    app.use('/api/v1', opCallsV1Router)
    const server = http.createServer(app)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const port = (server.address() as import('node:net').AddressInfo).port
      return await (await fetch(`http://127.0.0.1:${port}/api/v1/op-calls/${callId}`)).json() as Record<string, unknown>
    } finally {
      server.close()
    }
  }
  const LOST = { ok: false as const, lost: true as const, message: 'Walnut request timed out after 10000ms: POST /hosts/h/exec' }

  it('names the job id, counts no write, and says this server keeps run ids', async () => {
    await runOnce('oc-ownrunid0001', 'host_exec', { host: 'h', command: 'true', job_id: 'hx-abcd' }, undefined, async () => LOST, Date.now, () => [], 'hx-abcd')
    const body = await read('oc-ownrunid0001')
    expect(body).toMatchObject({ call_id: 'oc-ownrunid0001', state: 'lost', own_run_id: true, job_id: 'hx-abcd', resend_ids: true })
    expect(body).not.toHaveProperty('writes_sent')
    expect(body).not.toHaveProperty('writes_unanswered')
  })

  it('a call with no run id still counts its writes; an unknown call says this server keeps run ids too', async () => {
    await runOnce('oc-plainwrite001', 'task_update', { id: 't1' }, undefined, async () => LOST, Date.now, () => ['w-0'])
    expect(await read('oc-plainwrite001')).toMatchObject({ state: 'lost', writes_sent: 1, resend_ids: true })
    expect(await read('oc-neverseen0001')).toMatchObject({ state: 'unknown', resend_ids: true })
  })

  it('the words op_result gives never say "nothing it wrote is recorded" for such a call: they name the run and how to read it', async () => {
    await import('../../src/ops/index.js')
    const { getOp } = await import('../../src/ops/registry.js')
    const mapped = getOp('op_result')!.mapResult!({ body: { call_id: 'oc-ownrunid0001', op: 'host_exec', state: 'lost', own_run_id: true, job_id: 'hx-abcd', writes: [], resend_ids: true }, args: {} }) as { outcome?: string; next?: string }
    const text = JSON.stringify(mapped)
    expect(text).toContain('hx-abcd')
    expect(text).toContain('host_exec_read')
    expect(text).not.toContain('nothing it wrote is recorded')
  })
})

describe('op_result for a call whose write a stop cut (offline-merge/ledger.ts markOpsCutByStop)', () => {
  it('reads `cut`, never `applied`, once only the cut row is left; its words say it was not run again', async () => {
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const { WALNUT_HOME } = await import('../../src/constants.js')
    const { _setLedgerFileForTesting, recordApplied, LOCAL_HOST } = await import('../../src/core/offline-merge/ledger.js')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-op-result-cut-'))
    _setLedgerFileForTesting(path.join(dir, 'ledger.sqlite'))
    try {
      const callId = 'oc-cutcall0000001'
      recordApplied({ hostKey: LOCAL_HOST, home: WALNUT_HOME, opId: `${callId}-0a1b2c3d-0` }, { outcome: 'cut', source: 'http', route: 'POST /api/tasks', detail: 'cut' })
      const express = (await import('express')).default
      const { opCallsV1Router } = await import('../../src/web/routes/op-calls-v1.js')
      const http = await import('node:http')
      const app = express()
      app.use('/api/v1', opCallsV1Router)
      const server = http.createServer(app)
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      let body: Record<string, unknown>
      try {
        const port = (server.address() as import('node:net').AddressInfo).port
        body = await (await fetch(`http://127.0.0.1:${port}/api/v1/op-calls/${callId}`)).json() as Record<string, unknown>
      } finally {
        server.close()
      }
      expect(body).toMatchObject({ call_id: callId, state: 'cut', resend_ids: true })
      expect((body.writes as Array<{ outcome?: string }>).map((w) => w.outcome)).toEqual(['cut'])
      await import('../../src/ops/index.js')
      const { getOp } = await import('../../src/ops/registry.js')
      const mapped = JSON.stringify(getOp('op_result')!.mapResult!({ body, args: {} }))
      expect(mapped).toMatch(/not run again/)
      expect(mapped).not.toMatch(/applied: see/)
    } finally {
      _setLedgerFileForTesting(null)
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
