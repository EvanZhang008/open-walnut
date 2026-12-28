/**
 * A test run's call from a host, answered by the cloud companion while it leads. The label rides the
 * relay as `testRun`; the companion dropped it (read 2026-12-28), so a test's task was an ordinary one
 * on the user's board, and a write whose label did not name this Walnut was made.
 */
import fs from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBackupGateway, type BackupGatewayDeps, type GatewayRequestFrame } from '../../src/core/leader/backup-gateway.js'
import type { BackupLeader } from '../../src/core/leader/backup-leader.js'
import { ambientTestRun } from '../../src/core/test-run.js'

function harness() {
  const leader = { leadFor: () => ({ walnutId: 'wprimary0001', epoch: 2 }), lostHost: () => {} } as unknown as BackupLeader
  const sent: Array<Record<string, any>> = []
  const ran: Array<[string, string | undefined]> = []
  const deps: BackupGatewayDeps = {
    leader,
    request: async (_host, cmd, params) => { if (cmd === 'gateway-result') sent.push(params); else ran.push([cmd, ambientTestRun()]); return { ok: true } },
    sessions: async () => [],
    findTask: async (id) => ({ id, title: 'Worker' }),
    madeWhileAway: async () => true,
    keepStart: async () => { ran.push(['kept start', ambientTestRun()]); return true },
    executeOp: async (name) => { ran.push([name, ambientTestRun()]); return { ok: true, result: {} } },
  }
  const gw = createBackupGateway(deps)
  const call = async (name: string, args: Record<string, unknown>, testRun?: string) => {
    await gw.handle('devbox', {
      relayId: 9, capability: 'tools.call', callerSid: 'aaaaaaaa-1111-4111-8111-111111111111',
      payload: { name, args, ...(testRun ? { testRun } : {}) }, walnutId: 'wprimary0001', epoch: 2,
    } as GatewayRequestFrame)
    return sent.at(-1)!
  }
  return { call, ran }
}

const WRITES: Array<[string, Record<string, unknown>]> = [
  ['task_create', { title: 'Count the gulls' }],
  ['task_complete', { id: 'mtaskbbb-0002' }],
  ['task_start', { id: 'mtaskbbb-0002' }],
  ['task_send', { to: 'mtaskbbb-0002', text: 'hello' }],
]

describe('a test run on the companion', () => {
  afterEach(() => { vi.unstubAllEnvs() })

  it('writes only when its label names this Walnut; a read is answered', async () => {
    vi.stubEnv('WALNUT_TEST_RUN_GUARD', '1')
    for (const [name, args] of WRITES) {
      const h = harness()
      expect(await h.call(name, args, 'gulls'), name).toMatchObject({ errorCode: 'bad_request', api: { status: 409, code: 'test_run' } })
      expect(h.ran, name).toEqual([])
    }
    const h = harness()
    await h.call('task_get', { id: 'mtaskbbb-0002' }, 'gulls')
    expect(h.ran).toEqual([['task_get', 'gulls']])
  })

  it('what it makes is made in the test run, and a call beside it is not', async () => {
    vi.stubEnv('WALNUT_TEST_RUN_GUARD', '1')
    const h = harness()
    await h.call('task_create', { title: 'Count the gulls' }, 'production:gulls')
    await h.call('task_start', { id: 'mtaskbbb-0002' }, 'production:gulls')
    await h.call('task_create', { title: 'An ordinary one' })
    expect(h.ran).toEqual([['task_create', 'production:gulls'], ['kept start', 'production:gulls'], ['task_create', undefined]])
  })

  it('a throwaway server takes the call as any other', async () => {
    vi.stubEnv('WALNUT_TEST_RUN_MARK', '0')
    const h = harness()
    await h.call('task_create', { title: 'Count the gulls' }, 'gulls')
    expect(h.ran).toEqual([['task_create', undefined]])
  })

  it("every mark the Mac's gateway reads off a call is read by the companion's too", () => {
    const marks = (file: string): Set<string> => new Set([...fs.readFileSync(file, 'utf8').matchAll(/\bpayload\.([A-Za-z]+)/g)].map((m) => m[1]!))
    const mac = fs.readFileSync('src/core/peers/capability-router.ts', 'utf8')
    const call = mac.slice(mac.indexOf('payload.testRun') - 6_000)
    const read = [...new Set([...call.matchAll(/\bpayload\.([A-Za-z]+)/g)].map((m) => m[1]!))]
    expect(read).toEqual(expect.arrayContaining(['testRun', 'client', 'callId', 'callerProof']))
    const here = marks('src/core/leader/backup-gateway.ts')
    /** Read by what it hands the whole payload to. */
    const led = marks('src/core/leader/led-asks-gateway.ts')
    expect(read.filter((m) => !here.has(m) && !led.has(m)), 'the companion would drop it: read it in backup-gateway.ts').toEqual([])
  })
})
