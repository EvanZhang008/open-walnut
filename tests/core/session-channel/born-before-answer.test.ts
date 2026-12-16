/**
 * A host's born row of a session nobody handed it is refused and counted in Walnut Health
 * (refused-sessions.ts). One shape of it is no fault of the host: an unseeded start (a subagent
 * lane's Codex session) whose row was written outside the start's run carries no echo of its hand
 * (host-port.ts handFor), and reaches the leader before the start's answer names its session. The
 * answer then names it and the leader asks for the row (answered-rows.ts). Such a refusal is held
 * while the host's start for that task is in flight, and counted only when no answer names it.
 *
 * 2026-12-16: clouddev's subagent lane row came 8 s into its start, about 90 ms before the answer,
 * and raised "New big clouddev named sessions that are not its own". Real here: the hands and rows
 * in the store (handed-sessions.ts, session-tracker applyHostChannelBatch).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-born-before-answer'))
const raised: string[] = []
vi.mock('../../../src/core/notifications/health-items.js', () => ({
  hostLabel: async (k: string) => k,
  recoverHealthItems: async () => true,
  healthConditions: () => ({
    raise: async (key: string, item: () => Promise<unknown>) => { await item(); raised.push(key) },
    recover: async () => {},
    reset: () => {},
  }),
}))

import { _resetSessionTrackerForTesting, applyHostChannelBatch } from '../../../src/core/session-tracker.js'
import { closeDb } from '../../../src/core/session-db.js'
import { handStart, settleAnswer, type HandRefusal } from '../../../src/core/session-channel/handed-sessions.js'
import { _endHeldRefusalsForTesting, _resetRefusedSessionsForTesting, refusedSessionsKey, startAnswerNamed } from '../../../src/core/session-channel/refused-sessions.js'
import { WALNUT_HOME } from '../../../src/constants.js'

const HOST = 'marina-box'
const OTHER = 'acme-box'
const KEY = refusedSessionsKey(HOST)

const tick = () => new Promise((r) => setTimeout(r, 0))
async function settle(): Promise<void> { for (let i = 0; i < 20; i++) await tick() }

const bornRow = (sid: string, o: { taskId?: string; hand?: string } = {}) => applyHostChannelBatch({
  hostId: HOST, renames: [], cursor: { logId: 'L', seq: 1 },
  rows: [{
    sid, born: true, seq: 1, ...(o.hand ? { hand: o.hand } : {}),
    patch: { claudeSessionId: sid, taskId: o.taskId ?? '', project: 'p', host: HOST, judge: 'host', process_status: 'running', startedAt: 'x', lastActiveAt: 'x', messageCount: 0 },
  }],
})

/** The hold's bound passes (HELD_REFUSAL_MS), then the raise it starts finishes. */
async function pastTheHold(): Promise<void> {
  await _endHeldRefusalsForTesting()
  await settle()
}

beforeEach(async () => {
  closeDb()
  _resetSessionTrackerForTesting()
  _resetRefusedSessionsForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  raised.length = 0
})
afterEach(() => {
  _resetRefusedSessionsForTesting()
  closeDb()
  _resetSessionTrackerForTesting()
})

describe('a born row that comes before its start\'s answer', () => {
  it('is refused, not counted; the answer that names it ends the hold, and nothing is raised after', async () => {
    const hand = await handStart(HOST, null, { taskId: '' })
    const r = await bornRow('acp-lane-1')
    expect(r.written).toEqual([])
    expect(r.refused).toEqual(['acp-lane-1'])
    await settle()
    expect(raised).toEqual([])
    expect(await settleAnswer(HOST, 'acp-lane-1', hand, { taskId: '' })).toEqual({ ok: true, row: false })
    startAnswerNamed(HOST, 'acp-lane-1')
    await pastTheHold()
    expect(raised).toEqual([])
  })

  it('a cancel that missed (the answer came under another key) is no item: the session is the host\'s by its hand at the bound', async () => {
    const hand = await handStart(HOST, null, { taskId: '' })
    await bornRow('acp-lane-4')
    expect(await settleAnswer(HOST, 'acp-lane-4', hand, { taskId: '' })).toEqual({ ok: true, row: false })
    await pastTheHold()
    expect(raised).toEqual([])
  })

  it('no answer names it within the hold: counted then, as any refusal', async () => {
    await handStart(HOST, null, { taskId: '' })
    expect((await bornRow('acp-lane-2')).written).toEqual([])
    await settle()
    expect(raised).toEqual([])
    await pastTheHold()
    expect(raised).toEqual([KEY])
  })

  it('an answer naming another session leaves the held row counted at the bound', async () => {
    await handStart(HOST, null, { taskId: '' })
    await bornRow('acp-lane-3')
    startAnswerNamed(HOST, 'acp-lane-other')
    startAnswerNamed(OTHER, 'acp-lane-3')
    await pastTheHold()
    expect(raised).toEqual([KEY])
  })
})

describe('every other refusal still counts at once', () => {
  it('none: no start of this host in flight', async () => {
    expect((await bornRow('acp-none-1')).written).toEqual([])
    await settle()
    expect(raised).toEqual([KEY])
  })

  it('none: the start in flight is for another task than the row names', async () => {
    await handStart(HOST, null, { taskId: 'task-a' })
    await bornRow('acp-none-2', { taskId: '' })
    await settle()
    expect(raised).toEqual([KEY])
  })

  it('none: the start in flight is another host\'s', async () => {
    await handStart(OTHER, null, { taskId: '' })
    await bornRow('acp-none-3')
    await settle()
    expect(raised).toEqual([KEY])
  })

  // Ratchet: each refusal kind is placed here, so a new one must say whether it may be held.
  const OTHERS: Record<Exclude<HandRefusal, 'none'>, (sid: string) => Promise<void>> = {
    // The session was handed to another host.
    other: async (sid) => { await handStart(OTHER, sid, { taskId: '' }); await handStart(HOST, null, { taskId: '' }) },
    // The row echoes a hand of another task.
    task: async (sid) => { const h = await handStart(HOST, null, { taskId: 'task-b' }); await handStart(HOST, null, { taskId: '' }); echoes.set(sid, h) },
  }
  const echoes = new Map<string, string>()
  for (const [kind, arrange] of Object.entries(OTHERS)) {
    it(`${kind}: counted at once even while this host's start for the row's task is in flight`, async () => {
      const sid = `acp-${kind}-1`
      await arrange(sid)
      const hand = echoes.get(sid)
      expect((await bornRow(sid, hand ? { hand } : {})).written).toEqual([])
      await settle()
      expect(raised).toEqual([KEY])
    })
  }
})
