/**
 * A session stopped through the companion while this server was away, then given new work there: taking
 * the host back ends nothing of that work (core/offline-handover.ts, core/sessions/session-stop.ts).
 * The host answers for a stop it carried out before (daemon-session-stop.ts); a host of an older build
 * would end what runs now, so where its journal shows that it started the session again, it is not asked.
 *
 * Through the real drain, the real session store and the real queue; only the host is made up.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { quotedStrings } from '../helpers/source-literals.js'

vi.mock('../../src/constants.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/constants.js')>()), ...createMockConstants('walnut-handover-stop-once'),
}))
const link = vi.hoisted(() => ({ current: null as unknown }))
vi.mock('../../src/providers/daemon-connection.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/providers/daemon-connection.js')>()), getConnectedDaemonConnection: () => link.current,
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { _resetOfflineHandoverForTesting, runOfflineHandover } from '../../src/core/offline-handover.js'
import { sessionStops } from '../../src/core/sessions/session-stop.js'
import { enqueueMessage, getQueue, resetCache } from '../../src/core/session-message-queue.js'
import { _resetSessionTrackerForTesting, createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import type { OfflineRecord } from '../../src/providers/offline-host-core.js'

const S = 'cccccccc-1111-4222-8333-888888888888'
const STOP = 'aaaaaaaa-1111-4111-8111-888888888888'
const LATER = 'bbbbbbbb-1111-4111-8111-888888888888'
const AT = '2026-10-10T10:00:00.000Z'
const [OLD_PID, NEW_PID] = [4_101_001, 4_202_002]

const rec = (seq: number, body: Record<string, unknown>) => ({ seq, at: Date.parse(AT) + seq * 1_000, ...body }) as unknown as OfflineRecord
const stop = (seq: number, id = STOP) => rec(seq, { kind: 'stop', sid: S, stopRequestId: id, requestedAt: new Date(Date.parse(AT) + seq * 1_000).toISOString() })
const resume = (seq: number) => rec(seq, { kind: 'resume', sid: S, messageId: `qm-new-${seq}` })
const delivery = (seq: number) => rec(seq, { kind: 'delivery', fromSessionId: '', toSessionId: S, messageId: `qm-new-${seq}` })

/** The session's host: the stop it holds, the process it runs, and whether it knows a stop it did before. */
function makeHost(o: { fence?: string; pid: number | null; older?: boolean }) {
  const host = { fence: o.fence, pid: o.pid, asked: [] as string[], looked: [] as string[] }
  const command = async (cmd: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    host.asked.push(cmd)
    if (cmd === 'status') return { ok: true, exists: true, alive: host.pid !== null, pid: host.pid }
    if (cmd !== 'stop') throw new Error(`the host was asked for ${cmd}`)
    if (!o.older && host.fence === params.stopRequestId) return { ok: true, stopped: true, noop: true, reason: 'stop_already_done', running: host.pid !== null, ...(host.pid ? { pid: host.pid } : {}) }
    host.fence = params.stopRequestId as string
    host.pid = null
    return { ok: true, stopped: true }
  }
  link.current = { connected: true, hasCapability: () => true, send: command, lookAgainAt: (sids: string[]) => { host.looked.push(...sids) } }
  return Object.assign(host, {
    drain: async (...records: OfflineRecord[]) => {
      let given = false
      return runOfflineHandover({
        hostKey: 'devbox',
        send: async (cmd, params) => {
          if (cmd === 'offline.ack') return { ok: true }
          if (cmd !== 'offline.drain') return command(cmd, params)
          if (given) return { ok: true, records: [] }
          given = true
          return { ok: true, records }
        },
        rescue: async (sids) => { host.looked.push(...sids) },
      })
    },
  })
}

beforeEach(async () => {
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await createSessionRecord(S, 'stop-once-task', 'Orchard', undefined, { host: 'devbox', cwd: '/w' })
  await updateSessionRecord(S, { process_status: 'running', pid: OLD_PID })
})
afterEach(async () => {
  _resetOfflineHandoverForTesting()
  link.current = null
  resetCache()
  _resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
})
const row = async () => (await getSessionByClaudeId(S))!

describe('a stop made while this server was away, taken when it is back', () => {
  it('new work the journal does not show (a direct message, or only a delivery): the host answers, the record goes on running', async () => {
    const host = makeHost({ fence: STOP, pid: NEW_PID })
    await enqueueMessage(S, 'from before the stop', { id: 'qm-before', sentBy: 'person', source: 'phone', relayTaken: true })
    expect(await host.drain(stop(1), delivery(2))).toMatchObject({ failed: 0 })
    expect(host.pid).toBe(NEW_PID)
    expect(await row()).toMatchObject({ process_status: 'running', pid: NEW_PID, stopRequest: { id: STOP, state: 'confirmed' } })
    await vi.waitFor(() => expect(host.looked).toEqual([S]))
    // What waited here from before the stop stays set aside, and the session takes messages again.
    expect((await getQueue(S)).map((m) => [m.id, m.status])).toEqual([['qm-before', 'parked']])
    expect(await sessionStops.fence(S)).toBe(STOP)
  })

  it.each([['this build', false], ['an older build', true]] as const)('started again after it, as its journal says: a host of %s is not sent the stop', async (_name, older) => {
    const host = makeHost({ fence: STOP, pid: NEW_PID, older })
    await host.drain(stop(1), resume(2))
    expect(host.asked).not.toContain('stop')
    expect(host.pid).toBe(NEW_PID)
    expect(await row()).toMatchObject({ process_status: 'running', pid: NEW_PID, stopRequest: { id: STOP, state: 'confirmed' } })
    expect(host.looked).toEqual([S])
  })

  it('started again and ended by itself since: the record says stopped', async () => {
    const host = makeHost({ fence: STOP, pid: null })
    await host.drain(stop(1), resume(2))
    expect(await row()).toMatchObject({ process_status: 'stopped', stopRequest: { id: STOP, state: 'confirmed' } })
  })

  it.each([
    ['asked after the new work', () => [resume(1), stop(2)]],
    ['asked again after the new work', () => [stop(1), resume(2), stop(3, LATER)]],
    ['the host never carried out', () => [stop(1)]],
  ])('a stop %s ends it', async (_name, records) => {
    const host = makeHost({ pid: NEW_PID })
    await host.drain(...records())
    expect(host.asked).toEqual(['stop'])
    expect(host.pid).toBeNull()
    expect((await row()).process_status).toBe('stopped')
    expect((await row()).stopRequest?.state).toBe('confirmed')
  })

  it('stopped and left so: still stopped', async () => {
    const host = makeHost({ fence: STOP, pid: null })
    await host.drain(stop(1))
    expect(await row()).toMatchObject({ process_status: 'stopped', stopRequest: { id: STOP, state: 'confirmed' } })
    expect(host.looked).toEqual([])
  })

  it('a person who presses Stop while that one still waits stops the new work', async () => {
    const host = makeHost({ fence: STOP, pid: NEW_PID })
    await updateSessionRecord(S, { stopRequest: { id: STOP, requestedAt: AT, state: 'pending' } })
    const pressed = await sessionStops.request(S, { by: 'human', why: 'asked' })
    expect(pressed).toMatchObject({ state: 'confirmed', by: 'human' })
    expect(pressed.id).not.toBe(STOP)
    expect(host.pid).toBeNull()
    expect((await row()).process_status).toBe('stopped')
    expect(host.looked).toEqual([])
  })
})

describe('what a person did to a session through the companion, done on its host already', () => {
  /** Each control the companion sends a host it leads, and the records it leaves; none: nothing to take. */
  const CONTROLS: Record<string, Array<Record<string, unknown>>> = {
    stop: [{ kind: 'stop', stopRequestId: STOP, requestedAt: AT }],
    mode: [{ kind: 'settings', mode: 'plan' }],
    interrupt: [{ kind: 'session-act', act: 'interrupt' }, { kind: 'session-act', act: 'spoke' }],
    queue: [{ kind: 'session-act', act: 'queue-remove', rowId: 'qm-a' }, { kind: 'session-act', act: 'queue-edit', rowId: 'qm-b', text: 'in new words' }],
    // The host answers its prompt once by the prompt's own id, and journals nothing.
    permission: [],
  }

  it('is every control the host takes', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/providers/daemon-standalone.ts'), 'utf8')
    const from = src.indexOf('async function cmdLeaderControl(')
    const taken = [...src.slice(from, src.indexOf('\n}\n', from)).matchAll(/cmd\.action === ('\w[\w-]*')/g)].flatMap((m) => quotedStrings(m[1]!))
    expect([...new Set(taken)].sort()).toEqual(Object.keys(CONTROLS).sort())
  })

  it('makes nothing happen on the host a second time: only a stop is asked again, by its id', async () => {
    const host = makeHost({ fence: STOP, pid: NEW_PID })
    await enqueueMessage(S, 'removed', { id: 'qm-a', sentBy: 'person', source: 'phone', relayTaken: true })
    await enqueueMessage(S, 'reworded', { id: 'qm-b', sentBy: 'person', source: 'phone', relayTaken: true })
    const records = Object.values(CONTROLS).flat().map((r, i) => rec(i + 1, {
      sid: S, ...(r.kind === 'session-act' ? { v: 2, opId: `act-${i}`, actId: LATER, requestedAt: AT } : {}), ...r,
    }))
    expect(await host.drain(...records)).toMatchObject({ records: records.length, failed: 0 })
    expect(host.asked).toEqual(['stop'])
    expect(host.pid).toBe(NEW_PID)
  })
})
