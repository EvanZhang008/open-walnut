/**
 * Whether a session's task is still open, asked by a host whose copy does not hold it
 * (core/sessions/task-standing.ts, task-standing-door.ts). The host's own client speaks over a byte
 * stream into the leader's real door; both sides share one store here, so a task "the copy lacks" is
 * one the host's read is made to miss.
 */
import { randomUUID } from 'node:crypto'
import { duplexPair, type Duplex } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-task-standing'))

import { acceptBackendLeaderStream } from '../../../src/core/plugins/backend-leader-door.js'
import { _resetServerRoleForTesting } from '../../../src/core/server-role.js'
import { createSessionRecord } from '../../../src/core/session-tracker.js'
import { IdleCompaction, resolveIdleCompactionConfig, type IdleCompactionDeps } from '../../../src/core/sessions/idle-compaction.js'
import { defaultDeps as recoveryDeps } from '../../../src/core/sessions/auto-recover-env.js'
import { classifyRestartLoss } from '../../../src/core/sessions/restart-loss.js'
import { sessionWaitHoldsOff } from '../../../src/core/sessions/endpoint-wait.js'
import { installHostTaskOpenAsk } from '../../../src/core/sessions/task-standing-door.js'
import { TASK_OPEN_WAIT_MS, taskStanding, taskStillOpen } from '../../../src/core/sessions/task-standing.js'
import * as taskManager from '../../../src/core/task-manager.js'
import type { SessionRecord } from '../../../src/core/types.js'
import { log } from '../../../src/logging/index.js'
import { createBackendLeaderClient, setHostLeaderClient } from '../../../src/replica/backend-leader-client.js'

const HOST = 'devbox'
let SID = ''
/** Every byte that crossed the link, both ways. */
let wire = ''
let uninstall: () => void

/** The host's link: a stream into the leader's door, as the host key the leader knows it by. */
function linkAs(hostKey: string, linked = true): void {
  setHostLeaderClient(createBackendLeaderClient({
    linked: () => linked,
    open: async () => {
      const [near, far] = duplexPair() as [Duplex, Duplex]
      for (const end of [near, far]) {
        const write = end.write.bind(end) as (...a: unknown[]) => boolean
        end.write = ((chunk: unknown, ...rest: unknown[]) => { wire += String(chunk); return write(chunk, ...rest) }) as typeof end.write
      }
      acceptBackendLeaderStream({ hostKey, machineId: null }, far)
      return near
    },
  }))
}

/** This process is the host, and its copy lacks `id` (a task kept local). */
function onHostWithout(id: string): void {
  process.env.WALNUT_HOST_SERVER = '1'
  _resetServerRoleForTesting()
  const real = taskManager.getTask
  vi.spyOn(taskManager, 'getTask').mockImplementation(async (ref) => { if (ref === id) throw new Error(`No task found matching "${id}"`); return real(ref) })
}

async function keptTask(over: { phase?: 'WAITING' | 'COMPLETE' | 'IN_PROGRESS'; host?: string } = {}): Promise<string> {
  const { task } = await taskManager.addTask({ title: 'Kept title words', project: 'marina' })
  await taskManager.updateTask(task.id, { phase: over.phase ?? 'WAITING' }, { source: 'api' })
  await createSessionRecord(SID, task.id, 'marina', undefined, { host: over.host ?? HOST })
  return task.id
}

beforeEach(() => {
  SID = randomUUID()
  wire = ''
  uninstall = installHostTaskOpenAsk()
  linkAs(HOST)
})
afterEach(() => {
  uninstall()
  setHostLeaderClient(null)
  vi.restoreAllMocks()
  vi.useRealTimers()
  delete process.env.WALNUT_HOST_SERVER
  _resetServerRoleForTesting()
})

describe('a task the host\'s copy does not hold', () => {
  it('is open or closed as the leader says, with one id out and one boolean back', async () => {
    const id = await keptTask()
    onHostWithout(id)
    expect(await taskStanding(id, { by: 'test' })).toEqual({ standing: 'open', task: null })
    expect(wire).toContain(`{"taskId":"${id}"}`)
    expect(wire).toContain('{"open":true}')
    expect(wire).not.toContain('Kept title')
    expect(wire).not.toContain('marina')
    vi.restoreAllMocks()
    await taskManager.updateTask(id, { phase: 'COMPLETE' }, { source: 'api' })
    onHostWithout(id)
    expect(await taskStanding(id, { by: 'test' })).toEqual({ standing: 'closed', task: null })
  })

  it('is taken as open, with a line in the log, when the leader does not say', async () => {
    const id = await keptTask()
    onHostWithout(id)
    const said = vi.spyOn(log.session, 'info')
    const lines = () => said.mock.calls.filter(([m]) => String(m).includes('taken as open')).map(([, d]) => (d as { why: string }).why)
    setHostLeaderClient(null)
    expect(await taskStillOpen(id, { by: 'test', sessionId: SID })).toBe(true)
    linkAs(HOST, false)
    expect(await taskStillOpen(id, { by: 'test' })).toBe(true)
    // An older leader has no such route.
    linkAs(HOST); uninstall()
    expect(await taskStillOpen(id, { by: 'test' })).toBe(true)
    expect(lines()).toHaveLength(3)
    vi.useFakeTimers()
    setHostLeaderClient({ call: () => new Promise(() => {}) })
    const slow = taskStillOpen(id, { by: 'test' })
    await vi.advanceTimersByTimeAsync(TASK_OPEN_WAIT_MS)
    expect(await slow).toBe(true)
    expect(lines().at(-1)).toBe('no answer in time')
  })

  it('is told to the host its session runs on, and to no other', async () => {
    const id = await keptTask({ phase: 'COMPLETE', host: 'otherbox' })
    onHostWithout(id)
    // Refused, so not known: open.
    expect(await taskStillOpen(id, { by: 'test' })).toBe(true)
    expect(wire).toContain('403')
    linkAs('otherbox')
    expect(await taskStillOpen(id, { by: 'test' })).toBe(false)
  })
})

it('a task the copy holds is read there, and one the leader lacks is gone: neither asks anyone', async () => {
  const id = await keptTask({ phase: 'COMPLETE' })
  expect((await taskStanding(id, { by: 'test' })).standing).toBe('closed')
  expect((await taskStanding('no-such-task', { by: 'test' })).standing).toBe('gone')
  onHostWithout('another')
  expect((await taskStanding(id, { by: 'test' })).standing).toBe('closed')
  expect(wire).toBe('')
})

describe('what a host runs goes on for such a task (2026-12-23: each skipped it as completed)', () => {
  it('the idle compaction is sent', async () => {
    const id = await keptTask()
    onHostWithout(id)
    const now = Date.parse('2026-12-23T05:20:00Z')
    const facts = { requestAt: '2026-12-23T04:25:00Z', expiresAt: '2026-12-23T05:25:00Z', ttlMs: 3_600_000, tokens: 700_000, compactsAt: 800_000 }
    const rec = { claudeSessionId: SID, taskId: id, host: HOST, process_status: 'idle', promptCache: facts } as unknown as SessionRecord
    const send = vi.fn(async () => {})
    const over: Partial<IdleCompactionDeps> = {
      now: () => now, config: async () => resolveIdleCompactionConfig(undefined, {}), getSession: async () => rec, saveSession: async () => {},
      live: () => ({ promptCache: facts as never, inTurn: false, outliving: false, cron: false }), queued: async () => 0, send, emitNote: () => {}, announce: () => {},
    }
    expect(await new IdleCompaction(over).fire(SID, facts.requestAt)).toBe('sent')
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('work a restart cut is resumed, and not once the task is completed', async () => {
    const id = await keptTask({ phase: 'IN_PROGRESS' })
    onHostWithout(id)
    const facts = { source: 'fold', turnActive: true, pendingPermission: false, backgroundCount: 0, wakeupArmed: false, cronActive: false, teamActive: false } as const
    const { getTask } = recoveryDeps()
    const judge = async (over: Partial<Record<keyof typeof facts, unknown>> = {}) => {
      const task = await getTask(id)
      return classifyRestartLoss({ facts: { ...facts, ...over } as never, phase: task?.phase ?? null, phaseUnknown: task?.phaseUnknown, cwdMissing: false }).verdict
    }
    expect(await judge()).toBe('resume')
    // Only a background command was left: the task may wait on the user already, so nothing starts by itself.
    expect(await judge({ turnActive: false, backgroundCount: 1 })).toBe('handed_back')
    vi.restoreAllMocks()
    await taskManager.updateTask(id, { phase: 'COMPLETE' }, { source: 'api' })
    onHostWithout(id)
    expect(await judge()).toBe('handed_back')
  })

  it('a Stop pressed while the leader is asked keeps the compaction from going out', async () => {
    let rec = { claudeSessionId: SID, taskId: 'kept', process_status: 'idle' } as unknown as SessionRecord
    const send = vi.fn(async () => {})
    const ic = new IdleCompaction({
      config: async () => resolveIdleCompactionConfig(undefined, {}), getSession: async () => rec, queued: async () => 0, send,
      live: () => ({ promptCache: undefined, inTurn: false, outliving: false, cron: false }),
      standing: async () => { rec = { ...rec, process_status: 'stopped' }; return { standing: 'open', task: null } },
    })
    expect(await ic.fire(SID, '2026-12-23T04:25:00Z')).toBe('status-stopped')
    expect(send).not.toHaveBeenCalled()
  })

  it('a wait continues its session, but not when its team was stopped above it', async () => {
    const id = await keptTask()
    const rec = { claudeSessionId: SID, taskId: id, host: HOST } as SessionRecord
    onHostWithout(id)
    expect(await sessionWaitHoldsOff(rec)).toBeNull()
    vi.restoreAllMocks()
    await taskManager.updateTaskRaw(id, { team_stop: { at: '2026-12-23T00:00:00Z', by: 'human', when: 'now', members: [] } } as never)
    onHostWithout(id)
    // Held, never ended: a resumed team's session goes on (usage-limit-wait.ts).
    expect(await sessionWaitHoldsOff(rec)).toBe('team-stopped')
    // The task itself is still open for every other asker.
    expect(await taskStillOpen(id, { by: 'test' })).toBe(true)
  })
})
