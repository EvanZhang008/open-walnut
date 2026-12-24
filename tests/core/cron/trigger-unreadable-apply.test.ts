/**
 * The server's side of a check that ran and could not read its source (trigger-apply.ts,
 * trigger-unreadable-core.ts): a `trigger.checked` error with `unreadable` shows on the card, in
 * trigger_list and in History as "could not read", never counts toward the five that stop a
 * trigger and never tells "Trigger check failed"; past 30 minutes the owner hears once for the run;
 * a check that reads again ends the run. A script's error is still told and counted as before.
 *
 * 2026-12-20: an expired sign-in left a dozen watches reporting "no change" for twelve hours; their
 * scripts stayed quiet because five errors would have stopped them for good.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants())

import { WALNUT_HOME } from '../../../src/constants.js'
import * as ops from '../../../src/core/cron/ops.js'
import { UNREADABLE_TELL_AFTER_MS, applyTriggerChecked, type TriggerCheckedApplied } from '../../../src/core/cron/trigger-apply.js'
import type { CronServiceState } from '../../../src/core/cron/types.js'
import { MAX_CONSECUTIVE_CHECK_ERRORS, type TriggerCheckedEvent } from '../../../src/providers/trigger-check-core.js'
import { triggerRunState } from '../../../src/core/cron/trigger-run-state.js'
import { checkLine } from '../../../src/ops/trigger-list-rows.js'

const MIN = 60_000
const now = { value: Date.UTC(2026, 11, 20, 4, 0, 0) }
let counter = 0

function makeState(): CronServiceState {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), trace: vi.fn(), fatal: vi.fn(), child: vi.fn().mockReturnThis() } as any
  return {
    deps: {
      nowMs: () => now.value, log, storePath: path.join(WALNUT_HOME, `cron-unreadable-${++counter}.json`), cronEnabled: false,
      broadcastCronNotification: vi.fn(), runMainAgentWithPrompt: vi.fn(), runIsolatedAgentJob: vi.fn(), runExecutor: vi.fn(),
      onEvent: vi.fn(),
    },
    store: null, timer: null, running: false, op: Promise.resolve(), warnedDisabled: false, replayGuard: new Map(),
  } as unknown as CronServiceState
}

async function addTrigger(state: CronServiceState) {
  return await ops.add(state, {
    name: 'Review watch', enabled: true, wakeMode: 'now', schedule: { kind: 'every', everyMs: 10 * MIN },
    executor: { type: 'session', config: { target: 't-owner', prompt: 'p' } },
    check: { run: 'bash /tmp/check.sh', host: 'devhost' },
  } as any)
}

function checked(id: string, extra: Partial<TriggerCheckedEvent>): TriggerCheckedEvent {
  now.value += 10 * MIN
  return { type: 'trigger.checked', id, atMs: now.value, outcome: 'error', durationMs: 300, nextRunAtMs: now.value + 10 * MIN, consecutiveErrors: 0, ...extra }
}

const BLIND = 'could not read: HTTP 401 Unauthenticated'
const blind = (id: string) => checked(id, { error: BLIND, unreadable: true })

function told(a: TriggerCheckedApplied): string[] {
  return [
    ...(a.disabled ? ['disabled'] : []), ...(a.tellSessionError ? ['failed'] : []), ...(a.tellFailing ? ['failing'] : []),
    ...(a.tellMachineFault ? ['machine'] : []), ...(a.tellUnreadable ? ['unreadable'] : []),
  ]
}

const stored = async (state: CronServiceState, id: string) =>
  (await ops.list(state, { includeDisabled: true, recompute: false })).find((j) => j.id === id)!

beforeEach(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
})

describe('a check that could not read its source', () => {
  it('shows as could not read, is never counted or stopped, and is told once past 30 minutes', async () => {
    const state = makeState()
    const job = await addTrigger(state)
    const first = await applyTriggerChecked(state, blind(job.id))
    const since = now.value
    expect(told(first)).toEqual([])
    expect(first.unreadable).toBe(true)
    expect(first.notCounted).toBe('unreadable')
    expect(first.consecutiveErrors).toBe(0)
    const card = await stored(state, job.id)
    expect(card.state.lastCheck).toMatchObject({ outcome: 'error', unreadable: true, error: BLIND })
    expect(checkLine(card.state.lastCheck as never)).toContain('error (not counted: could not read) at ')
    expect(checkLine({ atMs: 1, outcome: 'error', error: 'x', reportedLate: true })).toContain('error (not counted: it ran while Walnut was away) at ')
    expect(checkLine({ atMs: 1, outcome: 'error', error: 'x' }), 'a counted error says nothing more').toMatch(/^error at /)
    expect(card.state.lastError).toBe(BLIND)
    expect(card.state.checkLog?.[0]).toMatchObject({ outcome: 'error', unreadable: true })
    expect(checkLine(card.state.lastCheck as never)).toContain(BLIND)

    // Twelve hours of it: one notice, at the first check 30 minutes in; no count, no stop.
    const notices: number[] = []
    for (let i = 0; i < 72; i++) {
      const a = await applyTriggerChecked(state, blind(job.id))
      expect(a.consecutiveErrors, `check ${i + 2}`).toBe(0)
      if (a.tellUnreadable) {
        notices.push(now.value)
        expect(a.tellUnreadable).toEqual({ sinceMs: since })
      }
      expect(told(a).filter((t) => t !== 'unreadable')).toEqual([])
    }
    expect(notices).toEqual([since + UNREADABLE_TELL_AFTER_MS])
    expect((await stored(state, job.id)).enabled).toBe(true)
  })

  it('a check that reads again ends the run; the next run is told again past its own 30 minutes', async () => {
    const state = makeState()
    const job = await addTrigger(state)
    for (let i = 0; i < 4; i++) await applyTriggerChecked(state, blind(job.id))
    const back = await applyTriggerChecked(state, checked(job.id, { outcome: 'quiet', reason: 'fire-false' }))
    expect(told(back)).toEqual([])
    const card = await stored(state, job.id)
    expect(card.state.unreadableSinceMs).toBeUndefined()
    expect(card.state.lastError).toBeUndefined()
    expect(card.state.lastCheck).toMatchObject({ outcome: 'quiet' })
    // Past the 12 hours a source that came back may stay quiet before it is told again.
    now.value += 12 * 60 * MIN
    const again: string[][] = []
    for (let i = 0; i < 4; i++) again.push(told(await applyTriggerChecked(state, blind(job.id))))
    expect(again).toEqual([[], [], [], ['unreadable']])
  })

  it('a replay neither starts nor ends a run, and is never told', async () => {
    const state = makeState()
    const job = await addTrigger(state)
    await applyTriggerChecked(state, blind(job.id))
    const since = (await stored(state, job.id)).state.unreadableSinceMs
    await applyTriggerChecked(state, checked(job.id, { outcome: 'quiet', reason: 'fire-false', replay: true }))
    expect((await stored(state, job.id)).state.unreadableSinceMs).toBe(since)
  })

  it('a source that comes and goes is told at most every 12 hours; a machine fault between ends no run', async () => {
    const state = makeState()
    const job = await addTrigger(state)
    const notices: number[] = []
    for (let hour = 0; hour < 12; hour++) {
      for (let i = 0; i < 4; i++) if ((await applyTriggerChecked(state, blind(job.id))).tellUnreadable) notices.push(hour)
      await applyTriggerChecked(state, checked(job.id, { outcome: 'quiet', reason: 'fire-false' }))
      now.value += 10 * MIN
    }
    expect(notices).toEqual([0])
    // A machine fault in the middle of a run keeps it going.
    now.value += 13 * 60 * MIN
    await applyTriggerChecked(state, blind(job.id))
    const since = (await stored(state, job.id)).state.unreadableSinceMs
    await applyTriggerChecked(state, checked(job.id, { error: 'exit 1: Walnut API error (507)', fault: 'disk_full' }))
    expect((await stored(state, job.id)).state.unreadableSinceMs).toBe(since)
  })

  it('a replay of an unreadable check its host kept shows as one, and starts nothing', async () => {
    const state = makeState()
    const job = await addTrigger(state)
    const a = await applyTriggerChecked(state, checked(job.id, { error: BLIND, replay: true }))
    expect(a.consecutiveErrors).toBe(0)
    expect(told(a)).toEqual([])
    const card = await stored(state, job.id)
    expect(card.state.lastCheck).toMatchObject({ outcome: 'error', unreadable: true })
    expect(card.state.unreadableSinceMs).toBeUndefined()
  })

  it('a check that reads its way to an answer ends a run of script errors', async () => {
    const state = makeState()
    const job = await addTrigger(state)
    for (let i = 0; i < MAX_CONSECUTIVE_CHECK_ERRORS - 1; i++) await applyTriggerChecked(state, checked(job.id, { error: 'exit 1' }))
    expect((await applyTriggerChecked(state, blind(job.id))).consecutiveErrors).toBe(0)
    const next = await applyTriggerChecked(state, checked(job.id, { error: 'exit 1' }))
    expect(next.disabled).toBe(false)
    expect(next.consecutiveErrors).toBe(1)
  })

  it('a reason whose words change every check is still the same run', async () => {
    const state = makeState()
    const job = await addTrigger(state)
    const notices: number[] = []
    for (let i = 0; i < 8; i++) {
      const a = await applyTriggerChecked(state, checked(job.id, { error: `could not read: HTTP 401 (request ${i})`, unreadable: true }))
      if (a.tellUnreadable) notices.push(i)
    }
    expect(notices).toEqual([3])
  })

  it('a script error is still told and counted, and five in a row stop the trigger', async () => {
    const state = makeState()
    const job = await addTrigger(state)
    const script = () => applyTriggerChecked(state, checked(job.id, { error: 'exit 1: jq: parse error' }))
    expect(told(await script())).toEqual(['failed'])
    expect((await script()).consecutiveErrors).toBe(2)
    for (let i = 0; i < MAX_CONSECUTIVE_CHECK_ERRORS - 3; i++) await script()
    expect(told(await script())).toEqual(['disabled'])
  })

  it('an older daemon\'s plain error with the same words is a script error, counted as before', async () => {
    const state = makeState()
    const job = await addTrigger(state)
    const a = await applyTriggerChecked(state, checked(job.id, { error: BLIND }))
    expect(a.consecutiveErrors).toBe(1)
    expect(a.unreadable).toBeUndefined()
  })
})

describe('what a check says it must tell by a time', () => {
  const due = [{ id: 'lease', atMs: Date.UTC(2026, 11, 20, 12), what: 'the lease ends' }]
  it('is kept from a quiet run, stands through a failed one, and goes when the check no longer says it', async () => {
    const state = makeState()
    const job = await addTrigger(state)
    await applyTriggerChecked(state, checked(job.id, { outcome: 'quiet', due }))
    expect((await stored(state, job.id)).state.due).toEqual(due)
    await applyTriggerChecked(state, blind(job.id))
    expect((await stored(state, job.id)).state.due).toEqual(due)
    // A fire Walnut held back says nothing of what is owed.
    await applyTriggerChecked(state, checked(job.id, { outcome: 'quiet', reason: 'rate-limited' }))
    expect((await stored(state, job.id)).state.due).toEqual(due)
    await applyTriggerChecked(state, checked(job.id, { outcome: 'quiet', reason: 'fire-false' }))
    expect((await stored(state, job.id)).state.due).toBeUndefined()
  })
})

describe('a pause of a trigger Walnut stopped', () => {
  it('is on purpose from then on; saving its form is not a pause', async () => {
    const state = makeState()
    const job = await addTrigger(state)
    const broken = () => checked(job.id, { error: 'exit 2', consecutiveErrors: MAX_CONSECUTIVE_CHECK_ERRORS })
    for (let i = 0; i < MAX_CONSECUTIVE_CHECK_ERRORS; i++) await applyTriggerChecked(state, broken())
    expect(triggerRunState(await stored(state, job.id))).toBe('stopped')
    await ops.update(state, job.id, { name: 'Renamed', enabled: false })
    expect(triggerRunState(await stored(state, job.id))).toBe('stopped')
    await ops.update(state, job.id, { enabled: false, checkActsFor: '' } as never)
    expect(triggerRunState(await stored(state, job.id))).toBe('paused')
  })
})
