/**
 * A riding notice that says how something stands is written from how it stands when it is read
 * (src/core/sessions/riding-relook.ts, src/core/routines/trigger-notice-now.ts).
 *
 * 2026-12-28: 47 "Trigger cannot read" notices reached 23 tasks 7 to 19 hours after the sign-in they
 * named was back, up to three for one trigger, each telling its reader to correct its status.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants())

const cron = vi.hoisted(() => ({ service: null as any }))
vi.mock('../../../src/web/routes/cron.js', () => ({ getCronService: () => cron.service }))
vi.mock('../../../src/core/session-tracker.js', () => ({
  getSessionByClaudeId: async (sid: string) => ({ claudeSessionId: sid, taskId: sid === 'lead-s' ? 't-lead' : 't-owner' }),
}))
vi.mock('../../../src/core/task-manager.js', () => ({
  getTask: async (id: string) => ({ id, title: 'Watch the reviews', phase: 'IN_PROGRESS', status: 'todo' }),
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import * as ops from '../../../src/core/cron/ops.js'
import { MACHINE_FAULT_QUIET_MAX_MS, applyTriggerChecked, forgetTriggerTold, type TriggerCheckedApplied } from '../../../src/core/cron/trigger-apply.js'
import type { CronServiceState } from '../../../src/core/cron/types.js'
import type { TriggerCheckedEvent } from '../../../src/providers/trigger-check-core.js'
import {
  _resetTriggerNoticesForTest, buildMachineFaultNotice, buildUnreadableNotice, unreadableToldRecently, type TriggerNoticeAudience,
} from '../../../src/core/routines/trigger-health.js'
import { triggerOfNotice } from '../../../src/core/routines/trigger-notice-now.js'
import { _clearHeldNotices, heldAsItRides, pendingHeldNotices } from '../../../src/core/sessions/held-notices.js'
import { held } from '../../../src/core/sessions/held-notices-store.js'
import { RELOOKS, RIDES_AS_WRITTEN } from '../../../src/core/sessions/riding-relook.js'
import { NOTICE_RIDES, RIDING_NOTICES_KEY, holdRidingNotice } from '../../../src/core/sessions/wake-policy.js'
import { hintBlocksIn } from '../../../src/core/hints/hint-format.js'
import { buildWalnutMessage } from '../../../src/core/peers/walnut-message-tag.js'

const MIN = 60_000
const HOUR = 60 * MIN
const SID = 'owner-s'
const now = { value: 0 }
let counter = 0
let state: CronServiceState

const REASON = 'could not read: HTTP 401 Unauthenticated'
const say = (outcome: string, body: string) => buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut', outcome, note: 'automated Walnut status notice' }, body })
const count = (text: string, word: string) => text.split(word).length - 1

async function addTrigger(name: string, host = 'devhost', target = 't-owner') {
  return await ops.add(state, {
    name, enabled: true, wakeMode: 'now', schedule: { kind: 'every', everyMs: 10 * MIN },
    executor: { type: 'session', config: { target, prompt: 'p' } }, check: { run: 'bash /tmp/check.sh', host },
  } as any)
}

async function check(id: string, extra: Partial<TriggerCheckedEvent>) {
  const event = { type: 'trigger.checked', id, atMs: now.value, outcome: 'error', durationMs: 300, nextRunAtMs: now.value + 10 * MIN, consecutiveErrors: 0, ...extra } as TriggerCheckedEvent
  return { event, applied: await applyTriggerChecked(state, event) as TriggerCheckedApplied & { found: true } }
}
const blind = (id: string, error = REASON) => check(id, { error, unreadable: true })
const reads = (id: string) => check(id, { outcome: 'quiet' })
const failsByMachine = (id: string) => check(id, { error: 'ENOSPC', fault: 'disk_full' })
const later = (ms: number) => { now.value += ms }

/** Two checks 40 minutes apart that cannot read; the second is told, and its notice held as the queue holds it. */
async function goBlind(id: string, sid = SID, audience?: TriggerNoticeAudience) {
  await blind(id)
  later(40 * MIN)
  const { event, applied } = await blind(id)
  if (applied.tellUnreadable) await holdRidingNotice(sid, buildUnreadableNotice(event, applied, audience))
  return !!applied.tellUnreadable
}
const parts = () => held.get(SID)!.get(RIDING_NOTICES_KEY)!
const job = async (id: string) => (await ops.list(state, { includeDisabled: true, recompute: false })).find((j) => j.id === id)!

beforeEach(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  _clearHeldNotices()
  _resetTriggerNoticesForTest()
  now.value = Date.now() - 20 * HOUR
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), trace: vi.fn(), fatal: vi.fn(), child: vi.fn().mockReturnThis() } as any
  state = {
    deps: {
      nowMs: () => now.value, log, storePath: path.join(WALNUT_HOME, `cron-relook-${++counter}.json`), cronEnabled: false,
      broadcastCronNotification: vi.fn(), runMainAgentWithPrompt: vi.fn(), runIsolatedAgentJob: vi.fn(), runExecutor: vi.fn(), onEvent: vi.fn(),
    },
    store: null, timer: null, running: false, op: Promise.resolve(), warnedDisabled: false, replayGuard: new Map(),
  } as unknown as CronServiceState
  cron.service = {
    listKept: (o: any) => ops.listKept(state, o),
    forgetTriggerTold: (ids: string[], what: any) => forgetTriggerTold(state, ids, what),
  }
})

describe('every notice that rides says whether it can go out of date', () => {
  it('is written again as it rides, or says why its words stay true: one of the two, never both', () => {
    const lists = [...Object.keys(RELOOKS), ...Object.keys(RIDES_AS_WRITTEN)]
    // A new kind in wake-policy.ts NOTICE_RIDES fails here until riding-relook.ts lists it.
    expect([...lists].sort()).toEqual([...NOTICE_RIDES].sort())
    for (const why of Object.values(RIDES_AS_WRITTEN)) expect(why.length).toBeGreaterThan(20)
  })

  it('the trigger a notice is about is read from both notices, for both readers, whatever its name', () => {
    const lead: TriggerNoticeAudience = { kind: 'lead', owner: { id: 't-1', title: 'A task" (x-9): its checks on', phase: 'IN_PROGRESS', status: 'todo' } as any }
    for (const name of ['Review watch', 'CI (main) "nightly" (v2)', '\u767b\u5f55 (a)']) {
      const event = { type: 'trigger.checked', id: 'my1ytsmr-10c5', atMs: 1, outcome: 'error', error: 'x', durationMs: 1, nextRunAtMs: 1, consecutiveErrors: 0 } as TriggerCheckedEvent
      const applied = { found: true, disabled: false, jobName: name, host: 'devhost' } as any
      for (const audience of [{ kind: 'owner' } as const, lead]) {
        expect(triggerOfNotice(buildUnreadableNotice(event, applied, audience))).toBe('my1ytsmr-10c5')
        expect(triggerOfNotice(buildMachineFaultNotice(event, applied, audience))).toBe('my1ytsmr-10c5')
      }
    }
  })
})

describe('a trigger that could not read, once its notice is read', () => {
  it('says nothing when the trigger reads again, however many notices waited', async () => {
    const a = await addTrigger('Review watch')
    expect(await goBlind(a.id)).toBe(true)
    // An older build held a copy per telling.
    await holdRidingNotice(SID, parts().parts![0] as string)
    later(10 * MIN)
    await reads(a.id)
    expect(await pendingHeldNotices(SID)).toBeNull()
    expect(held.has(SID)).toBe(false)
  })

  it('is told once, as it stands now, while it still cannot read', async () => {
    const a = await addTrigger('Review watch')
    const since = now.value
    await goBlind(a.id)
    await holdRidingNotice(SID, parts().parts![0] as string)
    later(9 * HOUR)
    await blind(a.id, 'could not read: the session expired')
    const p = (await pendingHeldNotices(SID))!
    expect(count(p.text, 'Trigger cannot read')).toBe(1)
    expect(p.text).toContain(`for about 10 hours, since ${new Date(since).toISOString()}`)
    expect(p.text).toContain('could not read: the session expired')
    // A message that did not carry it puts it back, and it is looked at again then.
    p.release()
    later(10 * MIN)
    await reads(a.id)
    expect(await pendingHeldNotices(SID)).toBeNull()
  })

  it('a watch the first notice spoke for is told when only the first reads again', async () => {
    const a = await addTrigger('Review watch')
    const b = await addTrigger('Build watch')
    const other = await addTrigger('Watch of another task', 'devhost', 't-other')
    const elsewhere = await addTrigger('Watch on another host', 'otherhost')
    for (const j of [b, other, elsewhere]) await blind(j.id)
    await goBlind(a.id)
    for (const j of [b, other, elsewhere]) await blind(j.id)
    const both = (await pendingHeldNotices(SID))!
    expect(count(both.text, 'Trigger cannot read')).toBe(1)
    expect(both.text).toContain(`"Review watch" (${a.id}): its checks on`)
    expect(both.text).toContain(`- "Build watch" (${b.id}), since `)
    expect(both.text).not.toContain('another')
    both.release()
    later(10 * MIN)
    await reads(a.id)
    const p = (await pendingHeldNotices(SID))!
    expect(p.text).toContain(`"Build watch" (${b.id}): its checks on`)
    expect(p.text).not.toContain('Review watch')
  })

  it('a notice dropped unread counts as never told: the next time it goes blind is told', async () => {
    const a = await addTrigger('Review watch')
    await goBlind(a.id)
    expect(unreadableToldRecently('t-owner|devhost', now.value)).toBe(false)
    later(10 * MIN)
    await reads(a.id)
    expect(await pendingHeldNotices(SID)).toBeNull()
    await vi.waitFor(async () => expect((await job(a.id)).state.unreadableToldAtMs).toBeUndefined())
    expect(unreadableToldRecently('t-owner|devhost', now.value)).toBe(false)
    // Within the 12 hours a told one is kept quiet for.
    later(10 * MIN)
    expect(await goBlind(a.id)).toBe(true)
    expect((await pendingHeldNotices(SID))!.text).toContain('Trigger cannot read')
  })

  it('a watch the dropped notice spoke for counts as never told too', async () => {
    const a = await addTrigger('Review watch')
    const b = await addTrigger('Build watch')
    for (const j of [a, b]) await blind(j.id)
    later(40 * MIN)
    const { event, applied } = await blind(a.id)
    await holdRidingNotice(SID, buildUnreadableNotice(event, applied))
    // Marked told, though only the first one's notice was sent (trigger-health.ts).
    expect((await blind(b.id)).applied.tellUnreadable).toBeTruthy()
    expect(unreadableToldRecently('t-owner|devhost', now.value)).toBe(false)
    later(10 * MIN)
    for (const j of [a, b]) await reads(j.id)
    expect(await pendingHeldNotices(SID)).toBeNull()
    await vi.waitFor(async () => expect((await job(b.id)).state.unreadableToldAtMs).toBeUndefined())
    expect(unreadableToldRecently('t-owner|devhost', now.value)).toBe(false)
    later(10 * MIN)
    expect(await goBlind(b.id)).toBe(true)
  })

  it('a machine fault between keeps the words it was told in; a hint beside a notice stays', async () => {
    const a = await addTrigger('Review watch')
    await goBlind(a.id)
    const hint = '<system-reminder>\nWalnut (rich-output): A HINT\n</system-reminder>'
    expect(hintBlocksIn(hint)).toHaveLength(1)
    parts().parts = [`${hint}\n\n${parts().parts![0]}`]
    later(10 * MIN)
    await failsByMachine(a.id)
    const p = (await pendingHeldNotices(SID))!
    expect(p.text).toContain(REASON)
    expect(p.text).not.toContain('ENOSPC')
    p.release()
    later(10 * MIN)
    await reads(a.id)
    expect((await pendingHeldNotices(SID))!.text).toBe(hint)
  })

  it('a paused or deleted trigger has nothing to say', async () => {
    const a = await addTrigger('Review watch')
    const b = await addTrigger('Build watch', 'otherhost')
    await goBlind(a.id)
    await goBlind(b.id)
    expect(parts().parts).toHaveLength(2)
    await ops.toggle(state, a.id)
    await ops.remove(state, b.id)
    expect(await pendingHeldNotices(SID)).toBeNull()
  })

  it('a lead reads it about its team\'s task', async () => {
    const a = await addTrigger('Review watch')
    await goBlind(a.id, 'lead-s', { kind: 'lead', owner: { id: 't-owner', title: 'Watch the reviews', phase: 'IN_PROGRESS', status: 'todo' } as any })
    expect((await pendingHeldNotices('lead-s'))!.text).toContain('of your team\'s task "Watch the reviews" (t-owner)')
  })
})

describe('a trigger its machine failed', () => {
  it('is told while the machine still fails it, and not once a check ran; only its own telling starts over', async () => {
    const a = await addTrigger('Review watch')
    await failsByMachine(a.id)
    later(MACHINE_FAULT_QUIET_MAX_MS + MIN)
    const { event, applied } = await failsByMachine(a.id)
    await holdRidingNotice(SID, buildMachineFaultNotice(event, applied))
    const p = (await pendingHeldNotices(SID))!
    expect(p.text).toContain('Trigger blocked by the machine')
    expect(p.text).toContain('the Walnut server\'s data disk is full')
    p.release()
    later(10 * MIN)
    await reads(a.id)
    // A telling of the other kind that still stands stays told.
    later(10 * MIN)
    expect(await goBlind(a.id)).toBe(true)
    const toldAt = (await job(a.id)).state.unreadableToldAtMs
    await pendingHeldNotices(SID)
    await vi.waitFor(async () => expect((await job(a.id)).state.machineFaultToldSinceMs).toBeUndefined())
    expect((await job(a.id)).state.unreadableToldAtMs).toBe(toldAt)
  })
})

describe('the notices beside it, and a look that fails', () => {
  it('other notices ride as they were, in their order, with what was dropped before them', async () => {
    const a = await addTrigger('Review watch')
    await holdRidingNotice(SID, say('moved', 'FIRST'))
    await goBlind(a.id)
    await holdRidingNotice(SID, say('restarted', 'LAST'))
    parts().dropped = 2
    later(10 * MIN)
    await reads(a.id)
    // The panel lists what would ride, and takes nothing.
    const seen = (await heldAsItRides(SID, RIDING_NOTICES_KEY, parts()))!
    expect(seen.parts).toHaveLength(2)
    expect(seen.partsAt).toHaveLength(2)
    expect(parts().parts).toHaveLength(3)
    const { text } = (await pendingHeldNotices(SID))!
    expect(text).not.toContain('cannot read')
    expect(text.indexOf('FIRST')).toBeGreaterThan(-1)
    expect(text.indexOf('FIRST')).toBeLessThan(text.indexOf('LAST'))
    expect(text).toContain('2 older notices')
  })

  it('rides as it was written when the triggers cannot be read, or it names none', async () => {
    const a = await addTrigger('Review watch')
    await goBlind(a.id)
    later(10 * MIN)
    await reads(a.id)
    const odd = say('check_unreadable', 'SOME OTHER WORDS')
    await holdRidingNotice(SID, odd)
    const service = cron.service
    cron.service = null
    const p = (await pendingHeldNotices(SID))!
    expect(p.text).toContain('Review watch')
    p.release()
    cron.service = { ...service, listKept: () => new Promise(() => {}) }
    const slow = (await pendingHeldNotices(SID))!
    expect(slow.text).toContain('Review watch')
    slow.release()
    cron.service = service
    expect((await pendingHeldNotices(SID))!.text).toBe(odd)
  })
})
