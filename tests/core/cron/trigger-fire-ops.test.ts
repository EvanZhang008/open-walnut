/**
 * A trigger fire's op ids with the automatic takeover on (cron/trigger-apply.ts applyTriggerFired, doors.ts
 * registersOps): each fire registers `<trigger>:<epoch>:<seq>` before it is delivered, a known op sets the fire aside,
 * a try that failed before its work was out takes the next id, and a begin the witnesses did not take delivers
 * nothing. With the takeover off nothing registers and the door's checks are as before.
 *
 * The permit's ledger is a stand-in here (known ops refuse as the witnesses would); the real one is in
 * tests/core/leader/switch/takeover-trigger-fire.test.ts. A real cron store, the real event sink, a stand-in daemon.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import path from 'node:path'
import { writeFileSync } from 'node:fs'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-trigger-fire-ops'))
const cron = vi.hoisted(() => ({ service: null as unknown, run: null as null | ((...a: unknown[]) => unknown) }))
vi.mock('../../../src/web/routes/cron.js', () => ({ getCronService: () => cron.service }))
const health = vi.hoisted(() => ({ raised: [] as Array<{ title: string; body: string; dedupKey: string }> }))
vi.mock('../../../src/core/notifications/health-items.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/notifications/health-items.js')>()),
  raiseHealthItem: async (item: { title: string; body: string; dedupKey: string }) => { health.raised.push(item); return 'created' },
}))
vi.mock('../../../src/core/routines/registry.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/routines/registry.js')>()),
  runExecutor: (...a: unknown[]) => cron.run!(...a),
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { CronService } from '../../../src/core/cron/service.js'
import { fireLaneBusy, handleTriggerEvent, handleTriggerFired } from '../../../src/core/routines/trigger-events.js'
import { setTriggerDaemonLookupForTest } from '../../../src/core/routines/trigger-daemon.js'
import { fireMessageId, type TriggerFiredEvent } from '../../../src/providers/trigger-check-core.js'
import { setOutwardDoorChecker, setOutwardSender, setRegisteredOpKinds, type KnownOpState } from '../../../src/core/leader/switch/doors.js'
import { FIRE_OPS_PER_TRY, triggerFireOpId } from '../../../src/core/cron/trigger-apply.js'
import { enqueueMessage, getQueue, noteTakenOnce, takeLinesForHost, takenOnce } from '../../../src/core/session-message-queue.js'
import { leaderOpsView, readRedeliveredOps, redeliveredWords, writeUnresolvedOps } from '../../../src/core/leader/switch/records.js'
// What a fire and its notice load on first use. Loaded here, before any case: compiling them took 6 to 9 s of the first
// case that met them, against a case's 10 s limit (2026-12-28, 2 of 4 runs timed out on a busy machine).
import '../../../src/core/routines/trigger-health.js'
import '../../../src/core/sessions/status-push.js'
import '../../../src/core/sessions/session-send-core.js'
import '../../../src/core/sessions/task-input-clock.js'
import '../../../src/core/session-tracker.js'
import '../../../src/core/task-manager.js'
import '../../../src/core/task-wait-resume.js'
import '../../../src/core/task-wait-until.js'
import '../../../src/providers/daemon-connection.js'

let counter = 0
let delivered: string[]
let acks: number[]
let asked: string[]
let begun: string[]
let reported: string[]
let failNext: number

function service(): CronService {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), trace: vi.fn(), fatal: vi.fn(), child: vi.fn().mockReturnThis() } as any
  return new CronService({
    nowMs: () => Date.now(), log, storePath: path.join(WALNUT_HOME, `cron-${++counter}.json`), cronEnabled: false,
    broadcastCronNotification: vi.fn(), runMainAgentWithPrompt: vi.fn().mockResolvedValue(undefined),
    runIsolatedAgentJob: vi.fn().mockResolvedValue({ status: 'ok' }), runExecutor: (...a: unknown[]) => cron.run!(...a), onEvent: vi.fn(),
  } as never)
}

const fire = (id: string, seq: number, more: Partial<TriggerFiredEvent> = {}): TriggerFiredEvent =>
  ({ type: 'trigger.fired', id, epoch: 'e1', seq, atMs: Date.now(), items: [{ id: `item-${seq}` }], durationMs: 5, ...more } as TriggerFiredEvent)

async function until(cond: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 20))
  }
}

/** The permit as the runtime is to the doors: its checker (open), and its ledger, where `known` ops refuse. */
function permit(known: Record<string, KnownOpState | 'no-majority' | 'unknown-earlier-run' | 'unknown-by-box-two' | 'unknown-by-self'> = {}, kinds: Array<'cron-fire' | 'trigger-fire'> = ['cron-fire', 'trigger-fire']): void {
  setOutwardDoorChecker((kind, opId) => { asked.push(`${kind} ${opId}`) }, () => true)
  setOutwardSender({
    begin: async (_kind, opId) => {
      const k = known[opId]
      if (k === 'no-majority') throw Object.assign(new Error('no majority took the op id'), { name: 'PermitNotHeld' })
      // Registered by an earlier process of this machine, never reported (runtime.ts beginSend, opEarlierRun).
      if (k === 'unknown-earlier-run') throw Object.assign(new Error(`op ${opId} was registered by an earlier holder`), { name: 'PermitNotHeld', opKnown: true, opState: 'unknown', opEarlierRun: true })
      // Registered by another machine (the witnesses' record names it), never reported: it began the try and left no result.
      // Registered by an earlier process of this machine before another machine led this data (a switch back).
      if (k === 'unknown-by-self') throw Object.assign(new Error(`op ${opId} was registered by an earlier holder`), { name: 'PermitNotHeld', opKnown: true, opState: 'unknown', opBy: 'box-one', opBySelf: true })
      if (k === 'unknown-by-box-two') throw Object.assign(new Error(`op ${opId} was registered by an earlier holder`), { name: 'PermitNotHeld', opKnown: true, opState: 'unknown', opBy: 'box-two' })
      if (k) throw Object.assign(new Error(`op ${opId} is ${k} already`), { name: 'PermitNotHeld', opKnown: true, opState: k })
      begun.push(opId)
    },
    report: (opId, outcome) => { reported.push(`${opId} ${outcome}`) },
  })
  setRegisteredOpKinds(kinds)
}

async function watchRoutine(s: CronService): Promise<string> {
  const job = await s.add({
    name: 'Watch the channel', enabled: true, wakeMode: 'now', schedule: { kind: 'every', everyMs: 300_000 },
    check: { run: './check.sh', host: 'clouddev' },
    executor: { type: 'session', config: { target: 'task-watch', prompt: 'Read what is new.' } },
  } as never)
  return job.id
}

const stored = async (s: CronService, id: string) => (await s.list({ includeDisabled: true, recompute: false })).find((j) => j.id === id)!

/** The daemon sends these fires, in one burst; settled once the trigger's lane is empty. */
async function fires(id: string, events: TriggerFiredEvent[]): Promise<void> {
  for (const e of events) handleTriggerEvent('clouddev', e)
  await new Promise((r) => setTimeout(r, 20))
  await until(() => !fireLaneBusy(id))
}

/** One batch of the daemon's fires, delivered as one envelope (deliverFires). */
async function batch(events: TriggerFiredEvent[]): Promise<void> {
  await handleTriggerFired('clouddev', events)
}

beforeEach(() => {
  delivered = []
  acks = []
  asked = []
  begun = []
  reported = []
  failNext = 0
  health.raised = []
  cron.run = async (_job: unknown, _executor: unknown, _message: unknown, ctx: { messageId?: string } = {}) => {
    if (failNext > 0) { failNext--; throw new Error('the host is not reachable right now') }
    delivered.push(ctx.messageId ?? '')
    return { status: 'ok', summary: 'sent' }
  }
  setTriggerDaemonLookupForTest((host) => ({
    host, hasCapability: () => true, capabilitiesKnown: true, triggersPushed: true,
    send: async (cmd: string, p: Record<string, unknown> = {}) => {
      if (cmd === 'triggers.ack') acks.push(p.seq as number)
      if (cmd === 'triggers.claim') return { ok: true, claimed: p.seqs, unknown: [], host: [], busy: [] }
      return { ok: true }
    },
  }) as never)
})

afterEach(() => {
  setTriggerDaemonLookupForTest(null)
  setOutwardDoorChecker(null)
  setOutwardSender(null)
  setRegisteredOpKinds([])
})

describe('a trigger fire with the automatic takeover on', () => {
  it('registers its op id before it is delivered, asks no door check that writes a line, and reports it sent', async () => {
    const s = service()
    cron.service = s
    const id = await watchRoutine(s)
    permit()
    await fires(id, [fire(id, 1)])
    expect(begun).toEqual([`${id}:e1:1`])
    expect(delivered).toEqual([fireMessageId(id, 'e1', [1])])
    expect(reported).toEqual([`${id}:e1:1 sent`])
    expect(acks).toEqual([1])
    // The claim and the delivery asked the query: no check line that the fire passed before its begin.
    expect(asked).toEqual([])
  })

  it('a fire whose op is known sent (the old leader delivered it) is set aside: recorded and acked, never delivered', async () => {
    for (const state of ['sent'] as const) {
      const s = service()
      cron.service = s
      const id = await watchRoutine(s)
      delivered = []; acks = []; begun = []
      permit({ [triggerFireOpId(id, { epoch: 'e1', seq: 1 })]: state })
      await fires(id, [fire(id, 1)])
      expect(delivered, state).toEqual([])
      expect(acks, state).toEqual([1])
      const j = await stored(s, id)
      expect(j.state.lastFireSeq, state).toBe(1)
      expect(j.state.runningAtMs, state).toBeUndefined()
    }
  })

  it('in a batch, only the fires whose op is free are delivered; every fire is acked', async () => {
    const s = service()
    cron.service = s
    const id = await watchRoutine(s)
    permit({ [`${id}:e1:1`]: 'sent' })
    await batch([fire(id, 1), fire(id, 2)])
    expect(begun).toEqual([`${id}:e1:2`])
    expect(delivered).toEqual([fireMessageId(id, 'e1', [2])])
    expect(acks.sort()).toEqual([1, 2])
    expect((await stored(s, id)).state.lastFireSeq).toBe(2)
  })

  it('a try that failed before its work was out is reported not sent, and the next try takes the next op id', async () => {
    const s = service()
    cron.service = s
    const id = await watchRoutine(s)
    const known: Record<string, KnownOpState> = {}
    permit(known)
    failNext = 1
    await fires(id, [fire(id, 1)])
    expect(delivered).toEqual([])
    expect(acks).toEqual([])
    expect(reported).toEqual([`${id}:e1:1 not-sent`])
    // The witnesses now say so; the daemon's replay begins the fire's second op id.
    known[`${id}:e1:1`] = 'not-sent'
    await fires(id, [fire(id, 1, { replay: true } as never)])
    expect(begun).toEqual([`${id}:e1:1`, `${id}:e1:1#2`])
    expect(delivered).toEqual([fireMessageId(id, 'e1', [1])])
    expect(reported).toEqual([`${id}:e1:1 not-sent`, `${id}:e1:1#2 sent`])
    expect(acks).toEqual([1])
  })

  it('an op this process holds still (its last try may have gone out) goes on under the same id', async () => {
    const s = service()
    cron.service = s
    const id = await watchRoutine(s)
    permit({ [`${id}:e1:1`]: 'sending' })
    await fires(id, [fire(id, 1)])
    expect(delivered).toEqual([fireMessageId(id, 'e1', [1])])
    expect(reported).toEqual([`${id}:e1:1 sent`])
    expect(acks).toEqual([1])
  })

  it('an op an earlier process of this machine began and never reported (a restart mid-try) goes on under the next id', async () => {
    const s = service()
    cron.service = s
    const id = await watchRoutine(s)
    permit({ [`${id}:e1:1`]: 'unknown-earlier-run' })
    await fires(id, [fire(id, 1)])
    expect(begun).toEqual([`${id}:e1:1#2`])
    // The same message id as the first try's: the session queue on this machine's data keeps one row of it.
    expect(delivered).toEqual([fireMessageId(id, 'e1', [1])])
    expect(acks).toEqual([1])
  })

  it('a try under an op an earlier try holds (its work may be out) that fails reports nothing: never not-sent', async () => {
    const s = service()
    cron.service = s
    const id = await watchRoutine(s)
    permit({ [`${id}:e1:1`]: 'sending' })
    failNext = 1
    await fires(id, [fire(id, 1)])
    expect(delivered).toEqual([])
    expect(reported).toEqual([])
    expect(acks).toEqual([])
  })

  it('a try begins at most FIRE_OPS_PER_TRY fires; the rest are held, unacked, for the replay', async () => {
    const s = service()
    cron.service = s
    const id = await watchRoutine(s)
    permit()
    const many = Array.from({ length: FIRE_OPS_PER_TRY + 7 }, (_, i) => fire(id, i + 1))
    await batch(many)
    expect(begun).toHaveLength(FIRE_OPS_PER_TRY)
    expect(delivered).toHaveLength(1)
    expect(acks.sort((a, b) => a - b)).toEqual(many.slice(0, FIRE_OPS_PER_TRY).map((e) => e.seq))
    // The daemon replays what it still holds: those are delivered now, and the delivered ones are duplicates.
    await batch(many)
    expect(begun).toHaveLength(FIRE_OPS_PER_TRY + 7)
    expect(delivered).toHaveLength(2)
    expect(new Set(acks).size).toBe(FIRE_OPS_PER_TRY + 7)
  })

  it('a fire kept after its fast tries carries its next op try, so a later holder starts there', async () => {
    const s = service()
    cron.service = s
    const id = await watchRoutine(s)
    const known: Record<string, KnownOpState> = {}
    permit(known)
    for (let i = 1; i <= 3; i++) {
      failNext = 1
      await fires(id, [fire(id, 1, i > 1 ? { replay: true } as never : {})])
      known[i === 1 ? `${id}:e1:1` : `${id}:e1:1#${i}`] = 'not-sent'
    }
    expect(begun).toEqual([`${id}:e1:1`, `${id}:e1:1#2`, `${id}:e1:1#3`])
    const j = await stored(s, id)
    expect(j.state.owedFires?.map((o) => [o.seq, o.opTry])).toEqual([[1, 4]])
  })

  it('a begin the witnesses did not take delivers nothing, acks nothing, counts no try, and reports the batch\'s begun fires not sent', async () => {
    const s = service()
    cron.service = s
    const id = await watchRoutine(s)
    const known: Record<string, 'no-majority'> = { [`${id}:e1:2`]: 'no-majority' }
    permit(known)
    await batch([fire(id, 1), fire(id, 2)])
    expect(delivered).toEqual([])
    expect(acks).toEqual([])
    expect(begun).toEqual([`${id}:e1:1`])
    expect(reported).toEqual([`${id}:e1:1 not-sent`])
    const j = await stored(s, id)
    expect(j.state.runningAtMs).toBeUndefined()
    expect(j.state.fireRetry).toBeUndefined()
    expect(j.state.lastFireSeq).toBeUndefined()
    // The replay once the witnesses answer: delivered once, seq 1 under its next id.
    delete known[`${id}:e1:2`]
    ;(known as Record<string, string>)[`${id}:e1:1`] = 'not-sent'
    await batch([fire(id, 1), fire(id, 2)])
    expect(delivered).toEqual([fireMessageId(id, 'e1', [1, 2])])
    expect(acks.sort()).toEqual([1, 2])
  })

  it('a fire its host delivered is only recorded: it begins nothing', async () => {
    const s = service()
    cron.service = s
    const id = await watchRoutine(s)
    permit()
    const host = { sessionId: 'sess-1', atMs: Date.now(), messageId: 'qm-host-1', seqs: [1] }
    await fires(id, [fire(id, 1, { host } as never)])
    expect(begun).toEqual([])
    expect(delivered).toEqual([])
    expect(acks).toEqual([1])
  })

  it('a Run of the check asks the query, not a check line under run:<id>: the fire it brings back has its own door', async () => {
    const s = service()
    cron.service = s
    const id = await watchRoutine(s)
    permit()
    await expect(s.run(id, 'force')).resolves.toMatchObject({ status: 'ok', ran: true })
    expect(asked).toEqual([])
  })
})

/**
 * A fire another machine began and left no result for (its op 'unknown' at the witnesses, registered by that machine):
 * delivered again under its next op id, by the same message id, which the session queue takes once (onceById; the fate
 * is in the queue file, which the standby copy carries). The executor here stores into the real queue.
 */
describe('a fire another machine began and left no result for', () => {
  const SID = '50000000-0000-4000-8000-00000000f1f1'
  const seen: Array<{ messageId?: string; onceById?: true; inDoubt?: true }> = []
  beforeEach(async () => {
    seen.length = 0
    await takeLinesForHost(SID)
    cron.run = async (_job: unknown, _executor: unknown, message: unknown, ctx: { messageId?: string; onceById?: true; inDoubt?: true; markSent?: (i?: unknown) => Promise<void> } = {}) => {
      seen.push({ messageId: ctx.messageId, onceById: ctx.onceById, inDoubt: ctx.inDoubt })
      await enqueueMessage(SID, String(message), { id: ctx.messageId, ...(ctx.onceById ? { onceById: true } : {}) })
      void ctx.markSent?.({ sessionId: SID })
      delivered.push(ctx.messageId ?? '')
      return { status: 'ok', summary: 'sent', delivered: { sessionId: SID } }
    }
  })
  /** The other machine's delivery of `seqs` that reached the data this server started from: it took the id once and ran. */
  const ranThere = async (id: string, seqs: number[]) => {
    await enqueueMessage(SID, 'the fire, delivered by the other machine', { id: fireMessageId(id, 'e1', seqs), onceById: true })
    await takeLinesForHost(SID)
    expect(await getQueue(SID)).toEqual([])
  }

  it('the replay grouped the same is delivered again under the next op id and queues nothing: the queue took its id once', async () => {
    const s = service()
    cron.service = s
    const id = await watchRoutine(s)
    await ranThere(id, [1])
    permit({ [`${id}:e1:1`]: 'unknown-by-box-two' })
    await fires(id, [fire(id, 1)])
    expect(begun).toEqual([`${id}:e1:1#2`])
    expect(seen).toEqual([{ messageId: fireMessageId(id, 'e1', [1]), onceById: true, inDoubt: true }])
    expect(await getQueue(SID)).toEqual([])
    expect(reported).toEqual([`${id}:e1:1#2 sent`])
    expect(acks).toEqual([1])
    expect((await stored(s, id)).state.lastFireSeq).toBe(1)
    // Never silent: one Health line names the trigger, the op in doubt and the machine that began it.
    await until(() => health.raised.length === 1)
    expect(health.raised[0].title).toMatch(/began, with no result, was delivered again here/)
    expect(health.raised[0].body).toContain(id)
    expect(health.raised[0].body).toContain(`${id}:e1:1`)
    expect(health.raised[0].body).toContain('box-two')
  })

  it('one the other machine never delivered is delivered here once, and a second replay queues nothing more', async () => {
    const s = service()
    cron.service = s
    const id = await watchRoutine(s)
    permit({ [`${id}:e1:1`]: 'unknown-by-box-two' })
    await fires(id, [fire(id, 1)])
    expect((await getQueue(SID)).map((m) => m.id)).toEqual([fireMessageId(id, 'e1', [1])])
    await takeLinesForHost(SID)
    // Its ack lost: the server's own dedup (lastFireSeq) answers the daemon's replay; the queue would too.
    await fires(id, [fire(id, 1, { replay: true } as never)])
    expect(await getQueue(SID)).toEqual([])
    expect(acks).toEqual([1, 1])
  })

  it('a replay grouped otherwise is a new message id: delivered once more (as with the takeover off)', async () => {
    const s = service()
    cron.service = s
    const id = await watchRoutine(s)
    // The other machine delivered fire 1 alone; the replay here carries fires 1 and 2, both begun there.
    await ranThere(id, [1])
    permit({ [`${id}:e1:1`]: 'unknown-by-box-two', [`${id}:e1:2`]: 'unknown-by-box-two' })
    await batch([fire(id, 1), fire(id, 2)])
    expect(seen).toEqual([{ messageId: fireMessageId(id, 'e1', [1, 2]), onceById: true, inDoubt: true }])
    expect((await getQueue(SID)).map((m) => m.id)).toEqual([fireMessageId(id, 'e1', [1, 2])])
    await until(() => health.raised.length === 1)
    expect(health.raised[0].body).toContain(`${id}:e1:1, ${id}:e1:2`)
  })

  it('fires in doubt go alone in their try: a free fire beside them waits for the next try, under its next op id', async () => {
    const s = service()
    cron.service = s
    const id = await watchRoutine(s)
    await ranThere(id, [1])
    const known: Record<string, KnownOpState | 'unknown-by-box-two'> = { [`${id}:e1:1`]: 'unknown-by-box-two' }
    permit(known)
    await batch([fire(id, 1), fire(id, 2)])
    // Fire 1 alone, by the id the other machine's queue took: nothing queued. Fire 2 began, went nowhere, waits unacked.
    expect(seen.map((x) => x.messageId)).toEqual([fireMessageId(id, 'e1', [1])])
    expect(await getQueue(SID)).toEqual([])
    expect(reported.sort()).toEqual([`${id}:e1:1#2 sent`, `${id}:e1:2 not-sent`])
    expect(acks).toEqual([1])
    known[`${id}:e1:2`] = 'not-sent'
    await batch([fire(id, 2)])
    expect(begun.at(-1)).toBe(`${id}:e1:2#2`)
    expect(seen.at(-1)).toEqual({ messageId: fireMessageId(id, 'e1', [2]), onceById: true })
    expect((await getQueue(SID)).map((m) => m.id)).toEqual([fireMessageId(id, 'e1', [2])])
    expect(acks.sort()).toEqual([1, 2])
  })

  it('a fire in doubt whose try failed stays in doubt on its later tries, which start past the op in doubt; a kept copy carries the doubt', async () => {
    const s = service()
    cron.service = s
    const id = await watchRoutine(s)
    const known: Record<string, KnownOpState | 'unknown-by-box-two'> = { [`${id}:e1:1`]: 'unknown-by-box-two' }
    permit(known)
    const inner = cron.run!
    let fails = 3
    cron.run = async (...a: unknown[]) => {
      const ctx = (a[3] ?? {}) as { messageId?: string; onceById?: true; inDoubt?: true }
      if (fails > 0) { fails--; seen.push({ messageId: ctx.messageId, onceById: ctx.onceById, inDoubt: ctx.inDoubt }); throw new Error('the host is not reachable right now') }
      return await inner(...a)
    }
    for (let i = 2; i <= 4; i++) {
      await fires(id, [fire(id, 1, i > 2 ? { replay: true } as never : {})])
      known[`${id}:e1:1#${i}`] = 'not-sent'
    }
    expect(begun).toEqual([`${id}:e1:1#2`, `${id}:e1:1#3`, `${id}:e1:1#4`])
    expect(seen.every((x) => x.inDoubt === true)).toBe(true)
    const j = await stored(s, id)
    expect(j.state.owedFires?.map((o) => [o.seq, o.opTry, o.opDoubt])).toEqual([[1, 5, { opId: `${id}:e1:1`, by: 'box-two' }]])
    expect(health.raised).toEqual([])
  })

  it('after a switch back the op is this machine\'s own earlier process\'s: the Health line says so, not "the previous machine"', async () => {
    const s = service()
    cron.service = s
    const id = await watchRoutine(s)
    permit({ [`${id}:e1:1`]: 'unknown-by-self' })
    await fires(id, [fire(id, 1)])
    expect(seen).toEqual([{ messageId: fireMessageId(id, 'e1', [1]), onceById: true, inDoubt: true }])
    await until(() => health.raised.length === 1)
    expect(health.raised[0].title).toMatch(/a fire an earlier process of this machine began/)
    expect(health.raised[0].body).toMatch(/before another machine led this data/)
    expect(health.raised[0].body).not.toMatch(/previous machine/)
  })

  /** A routine whose executor launches work (no session queue): its run is kept once by the fire's message id. */
  const launchRoutine = async (s: CronService, type = 'claude-code') => (await s.add({
    name: 'Run the report', enabled: true, wakeMode: 'now', schedule: { kind: 'every', everyMs: 300_000 },
    check: { run: './check.sh', host: 'clouddev' },
    executor: { type, config: { instructions: 'Write the report.', cwd: '/tmp' } },
  } as never)).id
  /** The launch executor's stand-in: it runs, and keeps no queue row. */
  const launches = () => {
    const ran: Array<{ messageId?: string; onceById?: true; inDoubt?: true }> = []
    cron.run = async (_job: unknown, _executor: unknown, _message: unknown, ctx: { messageId?: string; onceById?: true; inDoubt?: true } = {}) => {
      ran.push({ messageId: ctx.messageId, onceById: ctx.onceById, inDoubt: ctx.inDoubt })
      return { status: 'ok', summary: 'started' }
    }
    return ran
  }

  it('an executor that launches work delivers a fire in doubt again, by its id once, and names it in Health: never set aside', async () => {
    for (const type of ['claude-code', 'walnut-agent', 'watcher', 'router']) {
      const s = service()
      cron.service = s
      const id = await launchRoutine(s, type)
      health.raised = []; acks = []
      const ran = launches()
      permit({ [`${id}:e1:1`]: 'unknown-by-box-two' })
      await fires(id, [fire(id, 1)])
      expect(ran, type).toEqual([{ messageId: fireMessageId(id, 'e1', [1]), onceById: true, inDoubt: true }])
      expect(acks, type).toEqual([1])
      await until(() => health.raised.length === 1)
      expect(health.raised[0].title, type).toMatch(/was delivered again here/)
      expect(health.raised[0].body, type).toContain(`${id}:e1:1`)
    }
  })

  it('a launch the previous machine made, whose id reached this data, runs nothing again: it ran', async () => {
    for (const type of ['claude-code', 'watcher']) {
      const s = service()
      cron.service = s
      const id = await launchRoutine(s, type)
      health.raised = []; acks = []
      const ran = launches()
      // The previous machine ran it and recorded its id; the copy brought that here.
      await noteTakenOnce(fireMessageId(id, 'e1', [1]))
      permit({ [`${id}:e1:1`]: 'unknown-by-box-two' })
      await fires(id, [fire(id, 1)])
      expect(ran, type).toEqual([])
      expect(acks, type).toEqual([1])
      await until(() => health.raised.length === 1)
      expect(health.raised[0].title, type).toMatch(/had run already/)
    }
  })

  it('a launch here records its id once it ran, so a replay of the same fires runs nothing', async () => {
    const s = service()
    cron.service = s
    const id = await launchRoutine(s, 'watcher')
    const ran = launches()
    permit()
    await fires(id, [fire(id, 1)])
    expect(await takenOnce(fireMessageId(id, 'e1', [1]))).toBe(true)
    expect(ran).toHaveLength(1)
  })

  it('a fire in doubt whose run is refused for good (not launched again) is told so in Health and status, never promised again', async () => {
    const s = service()
    cron.service = s
    const id = await launchRoutine(s, 'claude-code')
    health.raised = []; acks = []
    cron.run = async () => ({ status: 'error', error: 'this fire\'s run did not start and its host did not confirm it stopped: it is not launched again' })
    permit({ [`${id}:e1:1`]: 'unknown-by-box-two' })
    await fires(id, [fire(id, 1)])
    await until(() => health.raised.length === 1)
    expect(health.raised[0].title).toMatch(/was not delivered again here/)
    expect(health.raised[0].body).toMatch(/not launched again/)
    expect(readRedeliveredOps(WALNUT_HOME).filter((r) => r.trigger === id)).toEqual([expect.objectContaining({ id: `${id}:e1:1`, outcome: 'refused' })])
    expect(await takenOnce(fireMessageId(id, 'e1', [1]))).toBe(false)
  })

  it('a run that did nothing (a watcher skipped with background AI off) records no id: a later delivery still runs it', async () => {
    const s = service()
    cron.service = s
    const id = await launchRoutine(s, 'watcher')
    cron.run = async () => ({ status: 'ok', summary: 'skipped', skipped: true })
    permit()
    await fires(id, [fire(id, 1)])
    expect(await takenOnce(fireMessageId(id, 'e1', [1]))).toBe(false)
  })

  it('with the takeover off a launch records no id', async () => {
    const s = service()
    cron.service = s
    const id = await launchRoutine(s, 'watcher')
    const ran = launches()
    permit({}, [])
    await fires(id, [fire(id, 1)])
    expect(ran).toEqual([{ messageId: fireMessageId(id, 'e1', [1]), onceById: undefined, inDoubt: undefined }])
    expect(await takenOnce(fireMessageId(id, 'e1', [1]))).toBe(false)
  })

  it('walnut leader status lists a fire delivered again as such, never as outcome unknown, never sent again', async () => {
    const s = service()
    cron.service = s
    const id = await watchRoutine(s)
    permit({ [`${id}:e1:1`]: 'unknown-by-box-two' })
    await fires(id, [fire(id, 1)])
    await until(() => readRedeliveredOps(WALNUT_HOME).some((r) => r.id === `${id}:e1:1`))
    // The witnesses still hold the first op with no outcome: the runtime lists it so (unresolved-ops.json).
    // A second fire of it, not delivered again yet, is one that goes again by its message id: not "never sent again".
    writeUnresolvedOps(WALNUT_HOME, [
      { id: `${id}:e1:1`, state: 'registered', by: 'box-two', nonce: 'n1' },
      { id: `${id}:e1:2`, state: 'registered', by: 'box-two', nonce: 'n1' },
      { id: 'mail:other', state: 'registered', by: 'box-two', nonce: 'n1' },
    ])
    // The status names a trigger fire's op by the routines of the home it reads (cron-jobs.json).
    writeFileSync(path.join(WALNUT_HOME, 'cron-jobs.json'), JSON.stringify({ version: 1, jobs: [{ id }] }))
    const view = leaderOpsView(WALNUT_HOME)
    expect(view.unresolvedOps.map((o) => o.id)).toEqual(['mail:other'])
    expect(view.triggerFiresToGoAgain.map((o) => o.id)).toEqual([`${id}:e1:2`])
    expect(redeliveredWords(view.redeliveredOps)).toEqual([expect.stringMatching(/delivered again here by their message id: .*:e1:1 as .*:e1:1#2$/)])
    expect(view.redeliveredOps).toEqual([expect.objectContaining({ id: `${id}:e1:1`, as: `${id}:e1:1#2`, trigger: id, by: 'box-two' })])
  })

  it('a fire with a free op raises no Health line and is sent by its id once', async () => {
    const s = service()
    cron.service = s
    const id = await watchRoutine(s)
    const other = await watchRoutine(s)
    permit({ [`${other}:e1:1`]: 'unknown-by-box-two' })
    await fires(id, [fire(id, 1)])
    expect(seen).toEqual([{ messageId: fireMessageId(id, 'e1', [1]), onceById: true }])
    // A fire in doubt after it: its line is the only one (each try raises its line before the next try's).
    await fires(other, [fire(other, 1)])
    await until(() => health.raised.length >= 1)
    expect(health.raised.map((h) => h.dedupKey)).toEqual([`leader-fire-again:${other}:e1:1`])
  })

  it('with the takeover off nothing changes: no onceById, no doubt, and a row that ran is queued again by the same id', async () => {
    const s = service()
    cron.service = s
    const id = await watchRoutine(s)
    permit({}, [])
    await fires(id, [fire(id, 1)])
    expect(seen).toEqual([{ messageId: fireMessageId(id, 'e1', [1]) }])
    await takeLinesForHost(SID)
    // As before this change: only a still-queued id collapses (the server's fire dedup is the guard).
    await enqueueMessage(SID, 'again', { id: fireMessageId(id, 'e1', [1]) })
    expect((await getQueue(SID)).map((m) => m.id)).toEqual([fireMessageId(id, 'e1', [1])])
    expect(health.raised).toEqual([])
  })
})

describe('a trigger fire with the automatic takeover off (nothing registers)', () => {
  it('begins no op and asks the door\'s checks as before, under the delivery\'s message id', async () => {
    const s = service()
    cron.service = s
    const id = await watchRoutine(s)
    permit({}, [])
    await fires(id, [fire(id, 1)])
    expect(begun).toEqual([])
    expect(reported).toEqual([])
    expect(delivered).toEqual([fireMessageId(id, 'e1', [1])])
    expect(asked).toEqual([`trigger-fire ${fireMessageId(id, 'e1', [1])}`, `trigger-fire ${fireMessageId(id, 'e1', [1])}`])
    expect(acks).toEqual([1])
    await expect(s.run(id, 'force')).resolves.toMatchObject({ status: 'ok', ran: true })
    expect(asked.at(-1)).toBe(`trigger-fire run:${id}`)
  })
})

/** A fire sent while its task moved is held for the move: its record names the session it lands in, whichever is written first. */
describe('a fire held for its task\'s move', () => {
  const heldBy = (then?: (id: string) => void) => {
    cron.run = async (_job: unknown, _executor: unknown, message: unknown, ctx: { messageId?: string } = {}) => {
      then?.(ctx.messageId!)
      return { status: 'ok', summary: 'held while task task-watch moves', delivered: { sessionId: 'old-sid', text: String(message), heldMessageId: ctx.messageId } }
    }
  }
  const rows = async (s: CronService, id: string) => {
    const state = (await stored(s, id)).state!
    return [state.fireLog?.[0]?.delivery, state.checkLog?.find((r) => r.outcome === 'fired')?.delivery]
  }

  it('the move ends after the record is written', async () => {
    const s = service()
    cron.service = s
    const id = await watchRoutine(s)
    let mid = ''
    heldBy((m) => { mid = m })
    await fires(id, [fire(id, 1)])
    for (const d of await rows(s, id)) expect(d).toMatchObject({ sessionId: 'old-sid', heldMessageId: mid })
    const { noteHeldFiresLanded } = await import('../../../src/core/session-queue-transit.js')
    noteHeldFiresLanded([mid], 'new-sid')
    await vi.waitFor(async () => { expect((await rows(s, id))[0]).toMatchObject({ sessionId: 'new-sid' }) })
    for (const d of await rows(s, id)) {
      expect(d).toMatchObject({ status: 'ok', sessionId: 'new-sid', summary: expect.stringContaining('new-sid') })
      expect(d).not.toHaveProperty('heldMessageId')
    }
  })

  it('the move ends before the record is written', async () => {
    const s = service()
    cron.service = s
    const id = await watchRoutine(s)
    const { noteHeldFiresLanded } = await import('../../../src/core/session-queue-transit.js')
    heldBy((m) => noteHeldFiresLanded([m], 'new-sid'))
    await fires(id, [fire(id, 1)])
    for (const d of await rows(s, id)) {
      expect(d).toMatchObject({ status: 'ok', sessionId: 'new-sid', summary: expect.stringContaining('new-sid') })
      expect(d).not.toHaveProperty('heldMessageId')
    }
  })

  it.each(['after', 'before'] as const)('a routine without a check: the move ends %s its record is written', async (when) => {
    const { noteHeldFiresLanded } = await import('../../../src/core/session-queue-transit.js')
    const s = service()
    cron.service = s
    const { id } = await s.add({
      name: 'Morning digest', enabled: true, wakeMode: 'now', schedule: { kind: 'every', everyMs: 3_600_000 },
      executor: { type: 'session', config: { target: 'task-watch', prompt: 'Write it.', instructions: 'Write it.' } },
    } as never)
    const mid = `qm-routine-${when}`
    cron.run = async () => {
      if (when === 'before') noteHeldFiresLanded([mid], 'new-sid')
      return { status: 'ok', summary: 'held while task task-watch moves', delivered: { sessionId: 'old-sid', text: 'Write it.', heldMessageId: mid } }
    }
    await expect(s.run(id, 'force')).resolves.toEqual({ ok: true, ran: true })
    const row = async () => (await stored(s, id)).state!.fireLog?.[0]?.delivery
    if (when === 'after') {
      expect(await row()).toMatchObject({ sessionId: 'old-sid', heldMessageId: mid })
      noteHeldFiresLanded([mid], 'new-sid')
    }
    await vi.waitFor(async () => { expect(await row()).toMatchObject({ status: 'ok', sessionId: 'new-sid' }) })
    expect(await row()).not.toHaveProperty('heldMessageId')
  })
})
