/**
 * A trigger's fire across an automatic takeover with the old leader killed, the same class as a routine's slot
 * (takeover-cron-slot.test.ts): over real witness directories and the real permit runtime, A delivers a daemon's fire
 * from its cron store, A is killed before its ack reached the daemon, and B takes over from a copy of that store taken
 * before the fire (its standby batch). The daemon still holds the fire (pendingFires is at-least-once) and replays it
 * to B, whose copy has no record of it. Read as the rehearsal reads both machines' door lines, no fire passed a door
 * on both, and B never delivers what A began.
 *
 * Before the fix a fire asked the door only (a check, no op id at the witnesses): B delivered A's fire again.
 *
 * The daemon is a hand-written stand-in (claim and ack); the fire goes through the real event sink (claimFire, the
 * fire lane, deliverFires, applyTriggerFired) into a stand-in executor at the routines registry.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../../helpers/mock-constants.js'

vi.mock('../../../../src/constants.js', () => createMockConstants('walnut-takeover-trigger'))
const cron = vi.hoisted(() => ({ service: null as unknown, run: null as null | ((...a: unknown[]) => unknown) }))
vi.mock('../../../../src/web/routes/cron.js', () => ({ getCronService: () => cron.service }))
vi.mock('../../../../src/core/routines/registry.js', async (orig) => ({
  ...(await orig<typeof import('../../../../src/core/routines/registry.js')>()),
  runExecutor: (...a: unknown[]) => cron.run!(...a),
}))

import { setUpLocalWitnesses, forgetLocalWitnesses } from '../../../../src/core/leader/switch/local-witnesses.js'
import { startPermitRuntime, type PermitRuntime } from '../../../../src/core/leader/switch/runtime.js'
import { setOutwardDoorChecker, setRegisteredOpKinds, type OutwardDoorKind } from '../../../../src/core/leader/switch/doors.js'
import { readMayAct, type MayActLine } from '../../../../src/core/leader/switch/records.js'
import { openPermitClient, readStanding } from '../../../../src/core/leader/switch/permit-ops.js'
import { DEFAULT_PERMIT_PARAMS } from '../../../../src/core/leader/permit/types.js'
import type { LeaderSwitchSettings, LocalWitnessPlace } from '../../../../src/core/leader/switch/settings.js'
import { CronService } from '../../../../src/core/cron/service.js'
import { fireLaneBusy, handleTriggerEvent } from '../../../../src/core/routines/trigger-events.js'
import { setTriggerDaemonLookupForTest } from '../../../../src/core/routines/trigger-daemon.js'
import { fireMessageId, type TriggerFiredEvent } from '../../../../src/providers/trigger-check-core.js'
import { checkNeverTwo } from '../../../../scripts/leader-switch/takeover-rehearsal.js'
import { Checks } from '../../../../scripts/leader-switch/rehearsal.js'
import { enqueueMessage, getQueue, takeLinesForHost } from '../../../../src/core/session-message-queue.js'

/** The trigger's session. One queue file serves both machines here: B's copy of it carries what A's queue took. */
const SID = '50000000-0000-4000-8000-00000000f2f2'

/** The two kinds the automatic takeover registers (boot.ts setRegisteredOpKinds). */
const TAKEOVER_KINDS: OutwardDoorKind[] = ['cron-fire', 'trigger-fire']

let root = ''
let settings: LeaderSwitchSettings & { witnesses: LocalWitnessPlace[] }
const runtimes: PermitRuntime[] = []
const home = (m: string) => path.join(root, m, 'home')
const cronStore = (m: string) => path.join(root, m, 'cron', 'cron-jobs.json')

/** Deliveries into the trigger's session, by machine (the one whose cron service ran it). */
const delivered: Record<string, string[]> = {}
/** Deliveries a machine made of a fire another machine began and left no result for (ExecutorRunContext.inDoubt). */
const inDoubt: Record<string, string[]> = {}
/** The daemon's acks, by machine: an ack the daemon got ends its replays of that fire. */
const acks: Record<string, number[]> = {}
let on = 'machine-a'
let release: (() => void) | null = null
let holdRuns = false
/** A's acks never reach the daemon (A is killed before them, or its link is gone): the daemon replays the fire. */
let acksLost = false
let failNext = 0

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'takeover-trigger-'))
  const witnesses = ['w1', 'w2', 'w3'].map((id) => ({ id, dir: path.join(root, 'witnesses', id) }))
  setUpLocalWitnesses(witnesses)
  settings = {
    witnesses,
    machines: ['machine-a', 'machine-b'].map((id, i) => ({ id, home: home(id), standbyDir: path.join(root, id, 'standby'), port: 4900 + i })),
    backWindowHours: 24,
    params: { ...DEFAULT_PERMIT_PARAMS, validMs: 3_000, renewEveryMs: 750, holderMarginMs: 200, witnessMarginMs: 200, minSendRemainingMs: 500, backoffBaseMs: 100, backoffMaxMs: 200 },
    commitWindowMs: 300_000, stopWaitMs: 120_000, relayCommit: false, takeover: { afterMs: 2_000, maxBehindMs: 60_000 },
  }
  for (const m of settings.machines) fs.mkdirSync(m.home, { recursive: true })
  for (const m of ['machine-a', 'machine-b']) { delivered[m] = []; acks[m] = []; inDoubt[m] = [] }
  on = 'machine-a'
  holdRuns = false
  release = null
  acksLost = false
  failNext = 0
  cron.run = async (_job: unknown, _executor: unknown, message: unknown, ctx: { messageId?: string; onceById?: true; inDoubt?: true } = {}) => {
    const machine = on
    if (failNext > 0) { failNext--; throw new Error('the host is not reachable right now') }
    // Into the session's real queue, as the session executor stores it (by its id once with the takeover on).
    await enqueueMessage(SID, String(message), { id: ctx.messageId, ...(ctx.onceById ? { onceById: true } : {}) })
    delivered[machine]!.push(ctx.messageId ?? '')
    if (ctx.inDoubt) inDoubt[machine]!.push(ctx.messageId ?? '')
    // A delivery still going when its server is killed.
    if (holdRuns) await new Promise<void>((r) => { release = r })
    return { status: 'ok', summary: 'sent' }
  }
  setTriggerDaemonLookupForTest((host) => ({
    host, hasCapability: () => true, capabilitiesKnown: true, triggersPushed: true,
    send: async (cmd: string, p: Record<string, unknown> = {}) => {
      if (cmd === 'triggers.ack' && !(acksLost && on === 'machine-a')) acks[on]!.push(p.seq as number)
      // The fire is the server's to deliver (trigger-claim-v1).
      if (cmd === 'triggers.claim') return { ok: true, claimed: p.seqs, unknown: [], host: [], busy: [] }
      return { ok: true }
    },
  }) as never)
})

afterEach(async () => {
  release?.()
  await until('the fire lane to empty', () => !fireLaneBusy(jobIdNow)).catch(() => {})
  for (const r of runtimes.splice(0)) await r.stop()
  setOutwardDoorChecker(null)
  setRegisteredOpKinds([])
  setTriggerDaemonLookupForTest(null)
  forgetLocalWitnesses()
  fs.rmSync(root, { recursive: true, force: true })
})

let jobIdNow = ''

const until = async (what: string, fn: () => boolean | Promise<boolean>, ms = 20_000) => {
  const end = Date.now() + ms
  while (!(await fn())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 25))
  }
}

/** One machine's server: its permit runtime as boot.ts starts it, the takeover on (or off: `kinds` empty). */
async function lead(machine: string, more: Partial<Parameters<typeof startPermitRuntime>[0]> = {}, kinds = TAKEOVER_KINDS): Promise<PermitRuntime> {
  const r = await startPermitRuntime({ home: home(machine), holderId: machine, settings, ...more })
  runtimes.push(r)
  setRegisteredOpKinds(kinds)
  await until(`${machine} to lead`, () => r.mayAct() && r.status().state === 'leading', 40_000)
    .catch((err: Error) => { throw new Error(`${err.message}: ${JSON.stringify(r.status())}`) })
  return r
}

function service(machine: string): CronService {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), trace: vi.fn(), fatal: vi.fn(), child: vi.fn().mockReturnThis() } as any
  return new CronService({
    nowMs: () => Date.now(), log, storePath: cronStore(machine), cronEnabled: false,
    broadcastCronNotification: vi.fn(), runMainAgentWithPrompt: vi.fn().mockResolvedValue(undefined),
    runIsolatedAgentJob: vi.fn().mockResolvedValue({ status: 'ok' }), runExecutor: vi.fn(), onEvent: vi.fn(),
  } as never)
}

/** A's trigger; and B's standby copy of A's cron store, taken before the fire. */
async function triggerOnAWithCopyOnB(): Promise<string> {
  await fsp.mkdir(path.dirname(cronStore('machine-a')), { recursive: true })
  const job = await service('machine-a').add({
    name: 'Watch the channel', enabled: true, wakeMode: 'now', schedule: { kind: 'every', everyMs: 300_000 },
    check: { run: './check.sh', host: 'clouddev' },
    executor: { type: 'session', config: { target: 'task-watch', prompt: 'Read what is new.' } },
  } as never)
  await fsp.cp(path.dirname(cronStore('machine-a')), path.dirname(cronStore('machine-b')), { recursive: true })
  jobIdNow = job.id
  return job.id
}

const fire = (id: string, seq: number, replay = false): TriggerFiredEvent =>
  ({ type: 'trigger.fired', id, epoch: 'e1', seq, atMs: Date.now(), items: [{ id: `item-${seq}` }], durationMs: 5, ...(replay ? { replay: true } : {}) } as TriggerFiredEvent)

/** The daemon sends `seq` to `machine`'s server, through the real event sink. */
function fireOn(machine: string, id: string, seq: number, replay = false): void {
  on = machine
  cron.service = service(machine)
  handleTriggerEvent('clouddev', fire(id, seq, replay))
}

/**
 * The daemon replays an unacked fire until one is acked (pendingFires, about once a minute; here every 3 s): a replay
 * that met closed doors (a lease renewed late on a loaded machine) is answered by the next one, as in production.
 */
async function replayUntilAcked(machine: string, store: string, id: string, seq: number, what: string): Promise<void> {
  on = machine
  cron.service = service(store)
  let next = 0
  await until(what, () => {
    if (acks[machine]!.length > 0 && !fireLaneBusy(id)) return true
    if (Date.now() >= next && !fireLaneBusy(id)) { handleTriggerEvent('clouddev', fire(id, seq, true)); next = Date.now() + 3_000 }
    return false
  }, 60_000)
}

/** The op id one fire registers (trigger-apply.ts triggerFireOpId): its trigger, the daemon's epoch and seq. */
const opIdOf = (id: string, seq: number, attempt = 1) => `${id}:e1:${seq}${attempt > 1 ? `#${attempt}` : ''}`

const witnessesOff = () => { for (const w of settings.witnesses) fs.renameSync(w.dir, `${w.dir}.off`) }
const witnessesOn = () => { for (const w of settings.witnesses) fs.renameSync(`${w.dir}.off`, w.dir) }

function noDuplicate(la: MayActLine[], lb: MayActLine[]): { ok: boolean; detail: string } {
  const c = new Checks()
  checkNeverTwo(c, 'takeover (kill)', la, lb)
  const x = c.all.find((y) => y.name.includes('no duplicate'))!
  return { ok: x.ok, detail: x.detail }
}

const triggerLines = (lines: MayActLine[]) => lines.filter((l) => l.event === 'door' && l.kind === 'trigger-fire')

async function storedJob(machine: string, id: string) {
  const j = (await service(machine).list({ includeDisabled: true, recompute: false })).find((x) => x.id === id)
  if (!j) throw new Error(`no job ${id}`)
  return j
}

async function endKilledA(a: PermitRuntime): Promise<void> {
  await until('A\'s lease to run out', () => !a.mayAct())
  await a.stop()
  for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r))
  await new Promise((r) => setTimeout(r, 200))
}

/** B takes over from its copy (its takeover's grant over A's last record); the daemon replays the unacked fire to it. */
async function bTakesOverAndGetsTheReplay(id: string, seq: number, kinds = TAKEOVER_KINDS): Promise<MayActLine[]> {
  forgetLocalWitnesses()
  const reader = openPermitClient('reader', settings.witnesses, settings.params)
  let read: Awaited<ReturnType<typeof readStanding>> | null = null
  await until('the witnesses to agree on A\'s last record', async () => (read = await readStanding(reader)).standing !== undefined, 30_000)
  const standing = read!.standing
  expect(standing?.holder).toBe('machine-a')
  await lead('machine-b', { commitHandover: standing!.number, commitKind: 'takeover' }, kinds)
  await replayUntilAcked('machine-b', 'machine-b', id, seq, 'B to settle the replay')
  return readMayAct(home('machine-b'))
}

describe('a trigger fire across an automatic takeover with the old leader killed', () => {
  it('A begins the fire and delivers it, killed before its ack with its outcome reported: B, from the copy before the fire, sets the replay aside', async () => {
    const outcome = 'reported' as string
    const id = await triggerOnAWithCopyOnB()
    const a = await lead('machine-a')
    acksLost = true
    holdRuns = outcome === 'not reported'
    fireOn('machine-a', id, 1)
    await until('A to deliver the fire', () => delivered['machine-a']!.length === 1)
    // The begin's outcome ('sent', reported once the delivery ends) rides A's next renew, unless A is killed first.
    if (outcome === 'reported') {
      await until('A to settle the fire', () => !fireLaneBusy(id))
      await new Promise((r) => setTimeout(r, 2 * settings.params.renewEveryMs))
    }
    witnessesOff()
    const linesA = readMayAct(home('machine-a'))
    await endKilledA(a)
    holdRuns = false
    release?.()
    await until('A\'s lane to end', () => !fireLaneBusy(id))
    witnessesOn()
    expect(acks['machine-a']).toEqual([])

    const linesB = await bTakesOverAndGetsTheReplay(id, 1)
    // Never delivered again; acked, so the daemon forgets it, and recorded in B's store.
    expect(delivered['machine-b']).toEqual([])
    expect(acks['machine-b']).toEqual([1])
    const j = await storedJob('machine-b', id)
    expect(j.state.lastFireSeq).toBe(1)
    expect(j.state.runningAtMs).toBeUndefined()
    // A began the fire's op before it delivered; B asked under the same op id, and the witnesses refused it.
    expect(triggerLines(linesA).some((l) => l.opId === opIdOf(id, 1) && l.why === 'send')).toBe(true)
    expect(triggerLines(linesB).some((l) => l.opId === opIdOf(id, 1) && l.mayAct === false)).toBe(true)
    const verdict = noDuplicate(linesA, linesB)
    expect(verdict.ok, verdict.detail).toBe(true)
  }, 90_000)

  it('A begins the fire and delivers it, killed with its outcome not reported: B delivers the replay again under the next op id, by the same message id, which the queue took once', async () => {
    const id = await triggerOnAWithCopyOnB()
    await takeLinesForHost(SID)
    const a = await lead('machine-a')
    acksLost = true
    holdRuns = true
    fireOn('machine-a', id, 1)
    await until('A to deliver the fire', () => delivered['machine-a']!.length === 1)
    // A's delivery reached the session's queue (the copy B starts from carries it), and ran there.
    expect((await getQueue(SID)).map((m) => m.id)).toEqual([fireMessageId(id, 'e1', [1])])
    await takeLinesForHost(SID)
    witnessesOff()
    const linesA = readMayAct(home('machine-a'))
    await endKilledA(a)
    holdRuns = false
    release?.()
    await until('A\'s lane to end', () => !fireLaneBusy(id))
    witnessesOn()
    expect(acks['machine-a']).toEqual([])

    const linesB = await bTakesOverAndGetsTheReplay(id, 1)
    // Delivered again, in doubt, under the same message id: the queue took it once, so nothing is queued a second time.
    expect(inDoubt['machine-b']).toEqual([fireMessageId(id, 'e1', [1])])
    expect(await getQueue(SID)).toEqual([])
    expect(acks['machine-b']).toEqual([1])
    const j = await storedJob('machine-b', id)
    expect(j.state.lastFireSeq).toBe(1)
    // B's first op id met A's op with no outcome; its next one passed.
    expect(triggerLines(linesB).some((l) => l.opId === opIdOf(id, 1) && l.mayAct === false)).toBe(true)
    expect(triggerLines(linesB).some((l) => l.opId === opIdOf(id, 1, 2) && l.why === 'send')).toBe(true)
    const verdict = noDuplicate(linesA, linesB)
    expect(verdict.ok, verdict.detail).toBe(true)
  }, 90_000)

  it('A killed while the fire\'s op id is on its way to the witnesses: A delivered nothing and wrote no line that it passed, B delivers it once', async () => {
    const id = await triggerOnAWithCopyOnB()
    const a = await lead('machine-a')
    // The witnesses stop answering A: its begin cannot reach a majority.
    witnessesOff()
    fireOn('machine-a', id, 1)
    await until('A\'s lane to end', () => !fireLaneBusy(id), 30_000)
    expect(delivered['machine-a']).toEqual([])
    expect(acks['machine-a']).toEqual([])
    // A is killed the moment before its begin's refusal: every line before it. No line of the fire says it passed.
    const all = readMayAct(home('machine-a'))
    const refusal = all.findIndex((l) => l.event === 'door' && l.kind === 'trigger-fire' && l.opId === opIdOf(id, 1) && !l.mayAct)
    expect(refusal, 'the begin ended in a refusal').toBeGreaterThanOrEqual(0)
    const linesA = all.slice(0, refusal)
    expect(triggerLines(linesA).filter((l) => l.mayAct)).toEqual([])
    await endKilledA(a)
    witnessesOn()

    const linesB = await bTakesOverAndGetsTheReplay(id, 1)
    expect(delivered['machine-b']).toEqual([fireMessageId(id, 'e1', [1])])
    expect(acks['machine-b']).toEqual([1])
    expect(triggerLines(linesB).some((l) => l.opId === opIdOf(id, 1) && l.why === 'send')).toBe(true)
    const verdict = noDuplicate(linesA, linesB)
    expect(verdict.ok, verdict.detail).toBe(true)
  }, 90_000)

  it('a delivery that failed for now is retried under the fire\'s next op id, on A and on B after a takeover, and delivered once', async () => {
    const id = await triggerOnAWithCopyOnB()
    const a = await lead('machine-a')
    failNext = 1
    fireOn('machine-a', id, 1)
    await until('A\'s failed try to end', () => !fireLaneBusy(id))
    expect(delivered['machine-a']).toEqual([])
    expect(acks['machine-a']).toEqual([])
    // A's failed try is reported not sent, so a later try (A's own replay, or B's) takes the next id.
    await new Promise((r) => setTimeout(r, 2 * settings.params.renewEveryMs))
    witnessesOff()
    const linesA = readMayAct(home('machine-a'))
    await endKilledA(a)
    witnessesOn()

    const linesB = await bTakesOverAndGetsTheReplay(id, 1)
    expect(delivered['machine-b']).toEqual([fireMessageId(id, 'e1', [1])])
    expect(triggerLines(linesB).some((l) => l.opId === opIdOf(id, 1, 2) && l.why === 'send')).toBe(true)
    const verdict = noDuplicate(linesA, linesB)
    expect(verdict.ok, verdict.detail).toBe(true)
  }, 90_000)

  it('a plain restart of the same machine mid-delivery: the restarted server, whose store never recorded the fire, delivers the replay again under the next op id, with the same message id (its session queue keeps one row of it)', async () => {
    const id = await triggerOnAWithCopyOnB()
    // The store as the restarted server reads it: the old process died before it recorded the fire.
    await fsp.cp(path.dirname(cronStore('machine-a')), path.dirname(cronStore('machine-a-again')), { recursive: true })
    const a = await lead('machine-a')
    acksLost = true
    holdRuns = true
    fireOn('machine-a', id, 1)
    await until('A to deliver the fire', () => delivered['machine-a']!.length === 1)
    // A planned stop with the delivery under way: its op is left with no outcome (runtime.ts stop lists it unknown).
    await a.stop()
    holdRuns = false
    release?.()
    await until('A\'s lane to end', () => !fireLaneBusy(id))
    acksLost = false

    const again = await lead('machine-a')
    await replayUntilAcked('machine-a', 'machine-a-again', id, 1, 'the restarted A to settle the replay')
    // Delivered again from this machine's own data, under the fire's message id (its session queue keeps one row).
    expect(delivered['machine-a']).toEqual([fireMessageId(id, 'e1', [1]), fireMessageId(id, 'e1', [1])])
    const lines = triggerLines(readMayAct(home('machine-a')))
    expect(lines.some((l) => l.opId === opIdOf(id, 1) && l.mayAct === false)).toBe(true)
    expect(lines.some((l) => l.opId === opIdOf(id, 1, 2) && l.why === 'send')).toBe(true)
    expect(again.mayAct()).toBe(true)
  }, 90_000)

  it('a takeover and a switch back: the op A\'s earlier process began is not passed as this data\'s: the replay goes in doubt, by the id the queue took once', async () => {
    const id = await triggerOnAWithCopyOnB()
    await takeLinesForHost(SID)
    const a = await lead('machine-a')
    acksLost = true
    holdRuns = true
    fireOn('machine-a', id, 1)
    await until('A to deliver the fire', () => delivered['machine-a']!.length === 1)
    await takeLinesForHost(SID)
    witnessesOff()
    await endKilledA(a)
    holdRuns = false
    release?.()
    await until('A\'s lane to end', () => !fireLaneBusy(id))
    witnessesOn()
    forgetLocalWitnesses()
    // B takes over from its copy and leads (its batches would carry its data back); the fire waits on B meanwhile.
    const reader = openPermitClient('reader', settings.witnesses, settings.params)
    let read: Awaited<ReturnType<typeof readStanding>> | null = null
    await until('the witnesses to agree on A\'s last record', async () => (read = await readStanding(reader)).standing !== undefined, 30_000)
    const b = await lead('machine-b', { commitHandover: read!.standing!.number, commitKind: 'takeover' })
    // The switch back: A's home takes B's data (its leader data, this record of who led it included), and B hands over.
    fs.mkdirSync(path.join(home('machine-a'), 'cache'), { recursive: true })
    fs.copyFileSync(path.join(home('machine-b'), 'cache', 'leader-op-runs.json'), path.join(home('machine-a'), 'cache', 'leader-op-runs.json'))
    const handed = await b.handover('machine-a')
    expect(handed.ok, handed.why).toBe(true)
    await b.stop()
    await lead('machine-a', { commitHandover: handed.record!.number })
    acksLost = false
    await replayUntilAcked('machine-a', 'machine-b', id, 1, 'A to settle the replay')
    // Its first process's op is not this data's (B led it since): in doubt, so delivered again by the same message id,
    // which the queue took once when the first process delivered it: nothing is queued a second time.
    expect(inDoubt['machine-a']).toEqual([fireMessageId(id, 'e1', [1])])
    expect(await getQueue(SID)).toEqual([])
    expect(acks['machine-a']).toEqual([1])
  }, 90_000)

  it('a server that cannot note in its data that it leads it begins no op: the fire waits, unacked', async () => {
    const id = await triggerOnAWithCopyOnB()
    // The note's file cannot be written (a directory stands in its place).
    fs.mkdirSync(path.join(home('machine-a'), 'cache', 'leader-op-runs.json'), { recursive: true })
    await lead('machine-a')
    fireOn('machine-a', id, 1)
    await until('A\'s lane to end', () => !fireLaneBusy(id), 30_000)
    expect(delivered['machine-a']).toEqual([])
    expect(acks['machine-a']).toEqual([])
    const lines = triggerLines(readMayAct(home('machine-a')))
    expect(lines.some((l) => l.opId === opIdOf(id, 1) && !l.mayAct && /could not note/.test(l.why ?? ''))).toBe(true)
  }, 90_000)

  it('with the takeover off nothing registers: the fire asks the door as before, and B delivers the replay of its copy', async () => {
    const id = await triggerOnAWithCopyOnB()
    const a = await lead('machine-a', {}, [])
    acksLost = true
    fireOn('machine-a', id, 1)
    await until('A to settle the fire', () => delivered['machine-a']!.length === 1 && !fireLaneBusy(id))
    witnessesOff()
    const linesA = readMayAct(home('machine-a'))
    await endKilledA(a)
    witnessesOn()

    const linesB = await bTakesOverAndGetsTheReplay(id, 1, [])
    // As before the fix: the door's checks only, under the delivery's message id, and no op at the witnesses.
    for (const lines of [linesA, linesB]) {
      expect(triggerLines(lines).length).toBeGreaterThan(0)
      expect(triggerLines(lines).every((l) => l.mayAct && l.why === undefined && l.opId === fireMessageId(id, 'e1', [1]))).toBe(true)
    }
    expect(delivered['machine-b']).toEqual([fireMessageId(id, 'e1', [1])])
  }, 90_000)
})
