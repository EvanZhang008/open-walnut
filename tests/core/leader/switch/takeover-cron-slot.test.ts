/**
 * A routine's scheduled slot across an automatic takeover, with the old leader killed (the takeover rehearsal's
 * "takeover (kill)", scripts/leader-switch/takeover-rehearsal.ts checkNeverTwo): over real witness directories and the
 * real permit runtime, A runs the slot from its cron store, A is killed, and B takes over from a copy of that store
 * taken before the slot (its standby batch). Read as the rehearsal reads both machines' door lines, no slot passed a
 * door on both.
 *
 * Found by the remote rehearsal (2026-12-02, "on both: cron-fire:<job>:<slot>"): A was killed 31 ms after the slot
 * came due, while its begin (the op id on its way to the witnesses) had not reached a majority. A never ran the slot,
 * and B rightly ran it, but A had already written a door line that the slot passed (the backstop check in executeJob,
 * before the begin), which the rehearsal reads as run. A slot that registers its op id has one door, its begin: no
 * line may say it passed before the begin stood.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../../helpers/mock-constants.js'

vi.mock('../../../../src/constants.js', () => createMockConstants())

import { setUpLocalWitnesses, forgetLocalWitnesses } from '../../../../src/core/leader/switch/local-witnesses.js'
import { startPermitRuntime, type PermitRuntime } from '../../../../src/core/leader/switch/runtime.js'
import { setOutwardDoorChecker, setRegisteredOpKinds } from '../../../../src/core/leader/switch/doors.js'
import { readMayAct, type MayActLine } from '../../../../src/core/leader/switch/records.js'
import { openPermitClient, readStanding } from '../../../../src/core/leader/switch/permit-ops.js'
import { DEFAULT_PERMIT_PARAMS } from '../../../../src/core/leader/permit/types.js'
import type { LeaderSwitchSettings, LocalWitnessPlace } from '../../../../src/core/leader/switch/settings.js'
import * as ops from '../../../../src/core/cron/ops.js'
import { onTimer, stopTimer } from '../../../../src/core/cron/timer.js'
import type { CronJob, CronJobCreate, CronServiceState } from '../../../../src/core/cron/types.js'
import { checkNeverTwo } from '../../../../scripts/leader-switch/takeover-rehearsal.js'
import { Checks } from '../../../../scripts/leader-switch/rehearsal.js'

let root = ''
let settings: LeaderSwitchSettings & { witnesses: LocalWitnessPlace[] }
const runtimes: PermitRuntime[] = []
const home = (m: string) => path.join(root, m, 'home')
const cronStore = (m: string) => path.join(root, m, 'cron', 'cron-jobs.json')

const MIN = 60_000
const HOUR = 60 * MIN
const BASE = Date.UTC(2026, 10, 12, 16, 0, 0)
const D1 = Date.UTC(2026, 10, 13, 8, 0, 0)
/** The routine's clock (deps.nowMs); the permit runs on the real one. */
let now = BASE
const executed: Record<string, number[]> = {}
let release: (() => void) | null = null
let holdRuns = false

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'takeover-cron-'))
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
  now = BASE
  executed['machine-a'] = []
  executed['machine-b'] = []
  holdRuns = false
  release = null
})

afterEach(async () => {
  release?.()
  for (const r of runtimes.splice(0)) await r.stop()
  setOutwardDoorChecker(null)
  setRegisteredOpKinds([])
  forgetLocalWitnesses()
  fs.rmSync(root, { recursive: true, force: true })
})

const until = async (what: string, fn: () => boolean | Promise<boolean>, ms = 20_000) => {
  const end = Date.now() + ms
  while (!(await fn())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 25))
  }
}

/** One machine's server: its permit runtime as boot.ts starts it with the takeover on (the slot registers its op id). */
async function lead(machine: string, more: Partial<Parameters<typeof startPermitRuntime>[0]> = {}): Promise<PermitRuntime> {
  const r = await startPermitRuntime({ home: home(machine), holderId: machine, settings, ...more })
  runtimes.push(r)
  setRegisteredOpKinds(['cron-fire'])
  await until(`${machine} to lead`, () => r.mayAct() && r.status().state === 'leading', 40_000)
  return r
}

function cronState(machine: string, cronEnabled = false): CronServiceState {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), trace: vi.fn(), fatal: vi.fn(), child: vi.fn().mockReturnThis() } as any
  return {
    deps: {
      nowMs: () => now, log, storePath: cronStore(machine), cronEnabled,
      broadcastCronNotification: vi.fn(),
      runMainAgentWithPrompt: vi.fn().mockResolvedValue(undefined),
      runIsolatedAgentJob: vi.fn().mockResolvedValue({ status: 'ok' }),
      runAction: vi.fn(async () => ({ status: 'ok' as const, summary: 'BATCH' })),
      runExecutor: vi.fn(async () => {
        executed[machine]!.push(now)
        // A run still going when its server is killed.
        if (holdRuns) await new Promise<void>((r) => { release = r })
        return { status: 'ok' as const, summary: 'started' }
      }),
      onEvent: vi.fn(),
    },
    store: null, timer: null, running: false, op: Promise.resolve(), warnedDisabled: false, replayGuard: new Map(),
  }
}

const daily: CronJobCreate = {
  name: 'reflection', enabled: true, wakeMode: 'now', schedule: { kind: 'cron', expr: '0 8 * * *', tz: 'UTC' },
  initProcessor: { actionId: 'batch' },
  executor: { type: 'claude-code', config: { instructions: 'Reflect.', cwd: '/tmp/x' } },
}

type Entry = { name: string; drive: (machine: string, id: string) => Promise<unknown> }

/** Each scheduler entry that runs a due slot on the server's clock (scheduled-run-entry-guard.test.ts ENTRIES). */
const ENTRIES: Entry[] = [
  { name: 'timer tick (onTimer)', drive: (m) => onTimer(cronState(m)) },
  { name: 'boot catch-up (start)', drive: async (m) => { const s = cronState(m, true); await ops.start(s); stopTimer(s) } },
  { name: 'a due Run (run due)', drive: (m, id) => ops.run(cronState(m), id, 'due') },
]

/** A's routine, its slot D1 due; and B's standby copy of A's cron store, taken before the slot ran. */
async function routineOnAWithCopyOnB(): Promise<string> {
  await fsp.mkdir(path.dirname(cronStore('machine-a')), { recursive: true })
  now = BASE
  const job = await ops.add(cronState('machine-a'), daily)
  await fsp.cp(path.dirname(cronStore('machine-a')), path.dirname(cronStore('machine-b')), { recursive: true })
  now = D1 + 3 * HOUR
  return job.id
}

const witnessesOff = () => { for (const w of settings.witnesses) fs.renameSync(w.dir, `${w.dir}.off`) }
const witnessesOn = () => { for (const w of settings.witnesses) fs.renameSync(`${w.dir}.off`, w.dir) }

/** The rehearsal's no-duplicate check over both machines' door lines. */
function noDuplicate(la: MayActLine[], lb: MayActLine[]): { ok: boolean; detail: string } {
  const c = new Checks()
  checkNeverTwo(c, 'takeover (kill)', la, lb)
  const x = c.all.find((y) => y.name.includes('no duplicate'))!
  return { ok: x.ok, detail: x.detail }
}

async function stored(machine: string, id: string): Promise<CronJob> {
  const j = (await ops.list(cronState(machine), { includeDisabled: true, recompute: false })).find((x) => x.id === id)
  if (!j) throw new Error(`no job ${id}`)
  return j
}

/** A is killed now: its door lines are what its home holds at this moment (a killed server writes no more). */
const killA = (): MayActLine[] => readMayAct(home('machine-a'))

/**
 * The killed A's server ends as a crash leaves it: it stops once its lease ran out with the witnesses unreachable, so
 * its stop gives nothing back (a release, or the outcomes a release carries, landing at a witness that comes back).
 */
async function endKilledA(a: PermitRuntime): Promise<void> {
  await until('A\'s lease to run out', () => !a.mayAct())
  await a.stop()
  // The local transport answers on a later tick: A's last proposals reach the missing directories (and fail there)
  // before they come back, so none lands later as a record of A's that a killed server never wrote.
  for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r))
  await new Promise((r) => setTimeout(r, 200))
}

/** B takes over from its copy: its takeover's grant over A's last record, then its boot catch-up runs what the copy says is due. */
async function bTakesOver(): Promise<MayActLine[]> {
  forgetLocalWitnesses()
  // As the takeover's watch reads it (takeover.ts judgeTakeover: no majority yet is read again).
  const reader = openPermitClient('reader', settings.witnesses, settings.params)
  let read: Awaited<ReturnType<typeof readStanding>> | null = null
  await until('the witnesses to agree on A\'s last record', async () => (read = await readStanding(reader)).standing !== undefined, 10_000)
    .catch((err: Error) => { throw new Error(`${err.message}: ${JSON.stringify(read?.replies.map((r) => ({ w: r.witness, held: r.held && { n: r.held.number, kind: r.held.kind, holder: r.held.holder } })))}`) })
  const standing = read!.standing
  expect(standing?.holder).toBe('machine-a')
  await lead('machine-b', { commitHandover: standing!.number, commitKind: 'takeover' })
  const s = cronState('machine-b', true)
  await ops.start(s)
  stopTimer(s)
  return readMayAct(home('machine-b'))
}

describe('a routine slot across an automatic takeover with the old leader killed', () => {
  it.each(ENTRIES)('$name on A, killed while the slot\'s op id is on its way to the witnesses: A wrote no line that it passed, B runs it once', async ({ drive }) => {
    const id = await routineOnAWithCopyOnB()
    const a = await lead('machine-a')
    // The witnesses stop answering A: its begin cannot reach a majority.
    witnessesOff()
    // This A's begin is refused once no majority took its op id, and it runs nothing.
    await drive('machine-a', id)
    expect(executed['machine-a']).toEqual([])
    // A is killed the moment before that refusal, the latest point its begin is still on its way: what it wrote is
    // every line before the refusal. No door line of the slot at all, so none that says it passed.
    const all = killA()
    const slotLine = (l: MayActLine) => l.event === 'door' && l.kind === 'cron-fire' && l.opId === `${id}:${D1}`
    const refusal = all.findIndex((l) => slotLine(l) && !l.mayAct)
    expect(refusal, 'the begin ended in a refusal').toBeGreaterThanOrEqual(0)
    const linesA = all.slice(0, refusal)
    expect(linesA.filter(slotLine)).toEqual([])
    await endKilledA(a)
    witnessesOn()

    const linesB = await bTakesOver()
    // No majority took A's op id: the slot is B's, run once there.
    expect(executed['machine-b']).toEqual([D1 + 3 * HOUR])
    expect(linesB.some((l) => l.event === 'door' && l.kind === 'cron-fire' && l.opId === `${id}:${D1}` && l.why === 'send')).toBe(true)
    const verdict = noDuplicate(linesA, linesB)
    expect(verdict.ok, verdict.detail).toBe(true)
  }, 90_000)

  it.each(['reported', 'not reported'] as const)('A begins the slot and runs it, killed with its outcome %s: B, from the copy before the run, sets the slot aside', async (outcome) => {
    const id = await routineOnAWithCopyOnB()
    const a = await lead('machine-a')
    holdRuns = true
    const running = onTimer(cronState('machine-a'))
    await until('A to run the slot', () => executed['machine-a']!.length === 1)
    // The begin's outcome ('sent', reported as the run starts) rides A's next renew, unless A is killed first.
    if (outcome === 'reported') await new Promise((r) => setTimeout(r, 2 * settings.params.renewEveryMs))
    witnessesOff()
    const linesA = killA()
    expect(linesA.some((l) => l.event === 'door' && l.kind === 'cron-fire' && l.opId === `${id}:${D1}` && l.why === 'send')).toBe(true)
    await endKilledA(a)
    release?.()
    await running
    witnessesOn()

    const linesB = await bTakesOver()
    expect(executed['machine-b']).toEqual([])
    const j = await stored('machine-b', id)
    expect(j.state.runningAtMs).toBeUndefined()
    expect(j.state.nextRunAtMs).toBeGreaterThan(now)
    // B asked under the same op id as A (its copy's slot), and the witnesses refused it.
    expect(linesB.some((l) => l.event === 'door' && l.kind === 'cron-fire' && l.opId === `${id}:${D1}` && l.mayAct === false)).toBe(true)
    const verdict = noDuplicate(linesA, linesB)
    expect(verdict.ok, verdict.detail).toBe(true)
  }, 90_000)
})
