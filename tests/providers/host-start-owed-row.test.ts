/**
 * Every start a host answered is watched for its row (host-judged-runner.ts startOnJudgingHost,
 * answered-rows.ts watchAnsweredStart), a seeded one answered with its own id included: the seed row
 * is the leader's from before, so only the hand still standing says the host's born row has not come.
 * Review of the first cut: such a start was never watched, so a seeded session whose born row was
 * lost stayed a bare seed. One whose born row beat the answer is not asked about at all.
 *
 * Real: SessionRunner, the session store, the hands. Faked: the leader side's requests to the host.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-host-start-owed-row'))
vi.mock('../../src/providers/daemon-connection.js', () => ({ disconnectAllDaemons: vi.fn(), probeDaemonSession: vi.fn(async () => ({ alive: false })) }))
vi.mock('../../src/providers/cloud-session-link.js', () => ({ CloudSessionLink: vi.fn() }))

import { harness, probeSetup, probeTeardown } from '../helpers/runner-probe-harness.js'
import { _resetHostJudgedRunnerForTesting, hostStartWorkIdle } from '../../src/providers/host-judged-runner.js'
import { _resetJudgeOfForTesting, setHostJudgeProbe } from '../../src/core/sessions/judge-of.js'
import { _setActiveLeaderSideForTesting } from '../../src/core/session-channel/leader-boot.js'
import { _resetHostSessionTasksForTesting } from '../../src/core/session-channel/leader-tasks.js'
import { _resetRemoteJudgedSessionsForTesting } from '../../src/providers/remote-judged-session.js'
import type { LeaderSide } from '../../src/core/session-channel/leader-side.js'
import { applyHostChannelBatch, createSessionRecord } from '../../src/core/session-tracker.js'
import { _resetOwedRowsForTesting, owedRowsNow } from '../../src/core/session-channel/answered-rows.js'

const HOST = 'devbox'
let seq = 0
const bornOf = (sid: string) => applyHostChannelBatch({
  hostId: HOST, renames: [], cursor: { logId: 'L-owed', seq: ++seq },
  rows: [{ sid, born: true, seq, patch: { claudeSessionId: sid, taskId: 'gate-task-b', project: 'p', host: HOST, judge: 'host', process_status: 'running', startedAt: 'x', lastActiveAt: 'x', messageCount: 0 } }],
})

/** A host that answers every start with its seed; `before` runs first (its born row beating the answer). */
function fakeSide(before?: (sid: string) => Promise<unknown>) {
  const resyncs: Array<{ host: string; sids: readonly string[] }> = []
  const side = {
    resyncNow: (host: string, sids: readonly string[]) => { resyncs.push({ host, sids: [...sids] }) },
    startOnHost: async (_host: string, body: Record<string, unknown>) => {
      const sid = body.preassignedSessionId as string
      if (before) await before(sid)
      return { ok: true, sessionId: sid, title: 'Host title' }
    },
  }
  _setActiveLeaderSideForTesting(side as unknown as LeaderSide)
  return { resyncs }
}

async function seededStart(sid: string): Promise<void> {
  const { updateTask } = await import('../../src/core/task-manager.js')
  await updateTask('gate-task-b', { phase: 'TODO' })
  await createSessionRecord(sid, 'gate-task-b', 'p', '/w', { host: HOST, title: 'Seeded', initialProcessStatus: 'idle', initialStatusReason: 'awaiting_spawn' })
  const r = await harness().runner.startSession({ taskId: 'gate-task-b', message: 'go', host: HOST, preassignedSessionId: sid } as never, 'test')
  expect(r.claudeSessionId).toBe(sid)
}

beforeEach(async () => {
  await probeSetup()
  _resetJudgeOfForTesting()
  _resetRemoteJudgedSessionsForTesting()
  _resetHostJudgedRunnerForTesting()
  _resetHostSessionTasksForTesting()
  _resetOwedRowsForTesting()
  setHostJudgeProbe((host) => host === HOST)
})
afterEach(async () => {
  await hostStartWorkIdle()
  _resetOwedRowsForTesting()
  _setActiveLeaderSideForTesting(null)
  _resetJudgeOfForTesting()
  _resetRemoteJudgedSessionsForTesting()
  await probeTeardown()
})

describe('a seeded start the host answered with its own id', () => {
  it('whose born row has not come is asked for at the answer and again until it lands', async () => {
    const sid = '50000000-0000-4000-8000-0000000000a7'
    const f = fakeSide()
    await seededStart(sid)
    expect(f.resyncs).toEqual([{ host: HOST, sids: [sid] }])
    expect(owedRowsNow()).toEqual([{ host: HOST, sid, overdue: false, givenUp: false }])
    expect((await bornOf(sid)).written).toEqual([sid])
    // The next check (1 s after the answer) finds it landed and stops asking.
    await vi.waitFor(() => expect(owedRowsNow()).toEqual([]), { timeout: 5_000 })
    expect(f.resyncs).toHaveLength(1)
  })

  it('whose born row beat the answer is not watched and not asked about', async () => {
    const sid = '50000000-0000-4000-8000-0000000000a8'
    const f = fakeSide(async (s) => { expect((await bornOf(s)).written).toEqual([s]) })
    await seededStart(sid)
    expect(f.resyncs).toEqual([])
    expect(owedRowsNow()).toEqual([])
  })
})
