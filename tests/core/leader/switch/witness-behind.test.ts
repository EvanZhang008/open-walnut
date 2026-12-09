/**
 * A witness behind the leader: it answers, but holds none of the leader's records. It missed them while out of reach,
 * and a witness that restarted counts the record it had as taken at its restart (permit/witness.ts), so it refuses the
 * new leader until that runs out there; the leader's renewals then catch it up (permit/client.ts renew).
 *
 * The remote rehearsal's witness-down (2026-11-30): w-a missed the old leader's handover while its door was cut, came
 * back in the old machine's standby holding the old leader's record, and the new leader handed over again 25 s after
 * it led. The handover stood on w-b and w-k only, w-k dropped, and the commit had no majority: no leader until a
 * person's --resume. The leader now says which witnesses are behind (runtime.ts readWitnesses), and the switch's
 * preflight gives them the time their old record can last before it hands over (source-job.ts waitForWitnessesBehind).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setUpLocalWitnesses, forgetLocalWitnesses } from '../../../../src/core/leader/switch/local-witnesses.js'
import { startPermitRuntime, type PermitRuntime } from '../../../../src/core/leader/switch/runtime.js'
import { setOutwardDoorChecker } from '../../../../src/core/leader/switch/doors.js'
import { openPermitClient, proposeAndWait } from '../../../../src/core/leader/switch/permit-ops.js'
import { behindWaitMs, waitForWitnessesBehind } from '../../../../src/core/leader/switch/source-job.js'
import type { LeaderSwitchSettings, LocalWitnessPlace } from '../../../../src/core/leader/switch/settings.js'
import type { WitnessReading } from '../../../../src/core/leader/switch/witness-reader.js'
import { DEFAULT_PERMIT_PARAMS } from '../../../../src/core/leader/permit/types.js'
import { witnessHoldMs } from '../../../../src/core/leader/permit/rules.js'
import { removeTree } from '../../../../src/core/standby/target-files.js'
import { eventually } from '../../../helpers/wall-clock-cures.js'

let root = ''
let settings: LeaderSwitchSettings & { witnesses: LocalWitnessPlace[] }
const runtimes: PermitRuntime[] = []
const params = { ...DEFAULT_PERMIT_PARAMS, validMs: 3_000, renewEveryMs: 750, holderMarginMs: 200, witnessMarginMs: 200, minSendRemainingMs: 500, backoffBaseMs: 100, backoffMaxMs: 200 }

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'witness-behind-'))
  const witnesses = ['w1', 'w2', 'w3'].map((id) => ({ id, dir: path.join(root, 'witnesses', id) }))
  setUpLocalWitnesses(witnesses)
  settings = {
    witnesses,
    machines: ['machine-a', 'machine-b'].map((id, i) => ({ id, home: path.join(root, id, 'home'), standbyDir: path.join(root, id, 'standby'), port: 4970 + i })),
    backWindowHours: 24, params, commitWindowMs: 300_000, stopWaitMs: 120_000, relayCommit: false,
  }
  for (const m of settings.machines) fs.mkdirSync(m.home, { recursive: true })
})

afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.stop()
  setOutwardDoorChecker(null)
  forgetLocalWitnesses()
  await removeAll(root)
})

/**
 * removeTree, again while the tree changes under it: a stop's release stands at a majority, and the
 * ask still on its way to the third witness releases its file lock while the tree goes (2026-12-03,
 * loaded: ENOENT on the lock's own folder). That ask ends by itself; the removal goes on until it did.
 */
async function removeAll(dir: string): Promise<void> {
  for (;;) {
    try { await removeTree(dir); return } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT' && (err as NodeJS.ErrnoException).code !== 'ENOTEMPTY') throw err
    }
  }
}

/** Each wait is for an event that must come; a hang fails on the test's own timeout, never on a span a busy machine outlasts. */
const until = (what: string, fn: () => boolean | Promise<boolean>) => eventually(what, fn)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/**
 * A read of the witnesses that ends once all three answered: what they hold is the claim, never how
 * soon they answer. Its own 1.5 s wait ran out on a loaded machine with two answers in (2026-12-03,
 * 48 spinners on 48 CPUs); a witness that never answers fails on the test's own timeout.
 */
const readAll = (r: PermitRuntime) => r.readWitnesses(600_000)

describe('a witness behind the leader', () => {
  it('the leader names a witness that restarted holding an older record as behind, until its renewals catch it up', async () => {
    // An earlier process of machine-b holds at all three and stops renewing (its server stopped): the new one takes the
    // permission once that record ran out at a majority (a witness takes no other machine's grant over a record that
    // only ran out; a switch moves it), so it stands in here for the old leader of the rehearsal.
    const a = openPermitClient('machine-b', settings.witnesses, params)
    expect((await proposeAndWait(a, (c) => c.requestGrant()))?.outcome).toBe('chosen')
    a.client.stop('stopped')
    // Shortly before that record runs out, w3 restarts: it holds it a whole hold from its restart (w1 and w2 do not).
    // It restarts again and again until machine-b has read the witnesses, the last time just before that read, so it
    // still holds the older record there however long a busy machine takes to start machine-b (one restart left a
    // 2.6 s window that a loaded start outlasted). It frees no sooner than a hold after its last restart.
    await sleep(params.validMs - 400)
    let w3Free = 0
    const restartW3 = () => { forgetLocalWitnesses([settings.witnesses[2]!.dir]); w3Free = Date.now() + witnessHoldMs(params) }
    restartW3()
    const restarts = setInterval(restartW3, 250)
    let b: PermitRuntime
    let now: Awaited<ReturnType<PermitRuntime['readWitnesses']>>
    try {
      b = await startPermitRuntime({ home: settings.machines[1]!.home, holderId: 'machine-b', settings, trial: false })
      runtimes.push(b)
      await until('machine-b to lead', () => b.mayAct())
      restartW3()
      // The permission stands on w1 and w2; w3 answers, holding the earlier process's record still.
      now = await readAll(b)
    } finally {
      clearInterval(restarts)
    }
    expect(now.answered).toBe(3)
    expect(now.leading).toBe(true)
    expect(now.behind).toEqual(['w3'])
    // Once that record ran out at w3, the leader's next renewal round (a grant to the witness behind) catches it up.
    await until('w3 to hold machine-b\'s record', async () => (await readAll(b)).behind?.length === 0)
    expect(Date.now()).toBeGreaterThanOrEqual(w3Free - 100)
  }, 30_000)

  it('names no witness behind while it does not lead', async () => {
    // machine-a holds at all three (live): machine-b waits, and every witness holds a record that is not its own.
    const a = openPermitClient('machine-a', settings.witnesses, params)
    expect((await proposeAndWait(a, (c) => c.requestGrant()))?.outcome).toBe('chosen')
    const b = await startPermitRuntime({ home: settings.machines[1]!.home, holderId: 'machine-b', settings, trial: false })
    runtimes.push(b)
    const now = await readAll(b)
    expect(b.mayAct()).toBe(false)
    expect(now.answered).toBe(3)
    // Not known, never an empty list a wait would take as caught up.
    expect(now.leading).toBe(false)
    expect(now.behind).toBeUndefined()
    a.client.stop('done')
  }, 30_000)
})

describe('the preflight waits for a witness behind', () => {
  // `heard`: the witnesses that answered the read (a server that says so); null, as an older server that does not.
  const reading = (behind?: string[], heard: string[] | null = ['w-a', 'w-b', 'w-c']): WitnessReading => ({ standing: null, answered: heard?.length ?? 3, ...(behind ? { behind } : {}), ...(heard ? { heard } : {}) })

  it('waits until the witness behind took the leader\'s records, and says so', async () => {
    const seq = [['w-a'], ['w-a'], []]
    let reads = 0
    const lines: string[] = []
    const r = await waitForWitnessesBehind(reading(['w-a']), async () => reading(seq[Math.min(reads++, seq.length - 1)]), { boundMs: 10_000, from: 'machine-b', out: (l) => lines.push(l), pollMs: 20 })
    expect(r).toMatchObject({ outcome: 'caught-up', first: ['w-a'], witnesses: [] })
    expect(reads).toBe(3)
    expect(lines[0]).toMatch(/^waiting for w-a to take machine-b's records: it answers but holds an older record/)
    expect(lines[1]).toMatch(/^w-a took machine-b's records after \d+ s$/)
  })

  it('a witness behind that misses one poll stays behind: only an answer that holds the leader\'s records takes it off', async () => {
    // Poll 1: w-a gave no answer (so it is in no `behind` list), poll 2: it answered behind, poll 3: it answered caught up.
    const seq: Array<[string[], string[]]> = [[[], ['w-b', 'w-c']], [['w-a'], ['w-a', 'w-b', 'w-c']], [[], ['w-a', 'w-b', 'w-c']]]
    let reads = 0
    const lines: string[] = []
    const r = await waitForWitnessesBehind(reading(['w-a']), async () => reading(...seq[Math.min(reads++, seq.length - 1)]!), { boundMs: 10_000, from: 'machine-b', out: (l) => lines.push(l), pollMs: 20 })
    expect(r).toMatchObject({ outcome: 'caught-up', first: ['w-a'], witnesses: [] })
    expect(reads).toBe(3)
  })

  it('a server that does not say who answered (an older one) never takes a witness off the list', async () => {
    const r = await waitForWitnessesBehind(reading(['w-a']), async () => reading([], null), { boundMs: 300, from: 'machine-b', out: () => {}, pollMs: 20 })
    expect(r).toMatchObject({ outcome: 'still-behind', witnesses: ['w-a'] })
  })

  it('goes on past the bound and says what that leaves; a read that does not know is never taken as caught up', async () => {
    const lines: string[] = []
    const t0 = Date.now()
    const r = await waitForWitnessesBehind(reading(['w-a']), async () => reading(undefined), { boundMs: 300, from: 'machine-b', out: (l) => lines.push(l), pollMs: 20 })
    expect(Date.now() - t0).toBeGreaterThanOrEqual(300)
    expect(r).toMatchObject({ outcome: 'still-behind', witnesses: ['w-a'] })
    expect(lines[1]).toMatch(/^w-a still holds no record of machine-b after \d+ s: the handover stands on the other witnesses alone/)
  })

  it('a leader that stops leading while it waits ends the wait at once and says only what is known', async () => {
    const lines: string[] = []
    // The old reading said behind [] once the server no longer led: taken as caught up, the line said w-a took the records.
    // The bound is ten minutes, longer than this test may run: only the stop ends the wait.
    const r = await waitForWitnessesBehind(reading(['w-a']), async () => ({ standing: null, answered: 3, leading: false }), { boundMs: 600_000, from: 'machine-b', out: (l) => lines.push(l), pollMs: 20 })
    expect(r).toMatchObject({ outcome: 'stopped-leading', witnesses: ['w-a'] })
    expect(lines[1]).toMatch(/^machine-b no longer leads after \d+ s of waiting for w-a: whether it took its records is not known$/)
    expect(lines.join('\n')).not.toMatch(/took machine-b's records after/)
  })

  it('waits for nothing when none is behind, and its bound covers a whole hold and one renewal', async () => {
    const lines: string[] = []
    expect(await waitForWitnessesBehind(reading([]), async () => { throw new Error('not read') }, { boundMs: 10_000, from: 'machine-b', out: (l) => lines.push(l) })).toBeNull()
    expect(lines).toEqual([])
    expect(behindWaitMs({ params: DEFAULT_PERMIT_PARAMS })).toBe(witnessHoldMs(DEFAULT_PERMIT_PARAMS) + DEFAULT_PERMIT_PARAMS.renewEveryMs + 5_000)
  })
})
