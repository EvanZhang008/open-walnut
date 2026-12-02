/**
 * The rehearsals' wait before a switch (scripts/leader-switch/rehearsal.ts untilCaughtUp): a standby is
 * caught up only when a batch of the leader's runner that began after the writes took at most the
 * catch-up's budget AND landed at the copy. Its bound's end says "standby not caught up", with what the
 * standby did, and is a check of its own: never a failed switch.
 *
 * Found by the lead's 20 GB run (2026-11-25): the switch back at 20 Mbit/s was started while the copy back
 * was still sending; its catch-up refused after 300 s and the next try a minute later read as a failed switch.
 * And standby-behind's 180 s wait for one batch threw "timed out waiting for a standby batch" on a 20 GB
 * tracked home, reported as the scenario not running to its end.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Checks, caughtUpBeforeSwitch, catchUpBoundMs, slowCopyBackCapMs, switchOnCaughtUp, untilCaughtUp, untilFirstBatchLanded, type CaughtUp } from '../../scripts/leader-switch/rehearsal.js'
import type { Machine } from '../../scripts/leader-switch/world.js'
import { snapshotTo } from '../../src/core/standby/index.js'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) {
    const open = (p: string) => { try { fs.chmodSync(p, 0o700) } catch { return } for (const e of fs.readdirSync(p, { withFileTypes: true })) if (e.isDirectory()) open(path.join(p, e.name)) }
    open(d)
    fs.rmSync(d, { recursive: true, force: true })
  }
})

/** A leader machine with a home, a standby copy of it (batch 1 current), and its server log in its daemon dir. */
async function world(): Promise<{ m: Machine; standby: string; log: (batch: number, endAt: number, totalMs: number) => void }> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rehearsal-caught-up-'))
  dirs.push(root)
  const home = path.join(root, 'a', 'home')
  fs.mkdirSync(path.join(home, 'notes'), { recursive: true })
  fs.writeFileSync(path.join(home, 'notes', 'a.md'), 'a\n')
  const standby = path.join(root, 'b', 'standby')
  const out = await snapshotTo(home, standby)
  expect(out.ok, out.ok ? '' : out.reason).toBe(true)
  const daemon = path.join(root, 'a', 'daemon')
  fs.mkdirSync(daemon, { recursive: true })
  const file = path.join(daemon, 'open-walnut-2026-11-26.log')
  const m: Machine = { id: 'machine-a', dir: path.join(root, 'a'), idFile: path.join(root, 'a', 'machine-id'), home, standbyDir: path.join(root, 'a', 'standby'), port: 0, env: { WALNUT_DAEMON_DIR: daemon } }
  const log = (batch: number, endAt: number, totalMs: number) =>
    fs.appendFileSync(file, `${JSON.stringify({ time: new Date(endAt).toISOString(), level: 'info', subsystem: 'session', message: 'standby: batch committed', batch, totalMs, sentBytes: 2 * 1_048_576 })}\n`)
  return { m, standby, log }
}

describe('the rehearsal waits until the standby caught up before a switch', () => {
  it('caught up: a batch begun after the writes, within the budget, that landed at the copy', async () => {
    const { m, standby, log } = await world()
    const since = Date.now() - 60_000
    log(1, Date.now() - 1_000, 4_000)
    const r = await untilCaughtUp(m, standby, { since, boundMs: 0 })
    expect(r).toMatchObject({ ok: true, batch: 1, batchMs: 4_000 })
  })

  it('not caught up: batches over the budget (50 s of the default window), a batch begun before the writes, or one that has not landed', async () => {
    const { m, standby, log } = await world()
    const since = Date.now() - 600_000
    log(1, Date.now() - 5_000, 300_000)
    // Began before `since`: its writes may not be in it.
    log(1, Date.now() - 2_000, 700_000)
    // Fits, but the copy holds batch 1 only.
    log(2, Date.now() - 1_000, 3_000)
    const r = await untilCaughtUp(m, standby, { since, boundMs: 0 })
    expect(r.ok).toBe(false)
    const why = r.ok ? '' : r.why
    expect(why).toMatch(/^standby not caught up: /)
    expect(why).toMatch(/took at most 50\.0 s/)
    expect(why).toMatch(/batch 1 300\.0 s\/2\.0 MB, batch 2 3\.0 s\/2\.0 MB/)
    expect(why).toMatch(/the copy holds batch 1, landed /)
    expect(why).toMatch(/nothing under way there/)
  })

  it('a batch that fits later is waited for within the bound', async () => {
    const { m, standby, log } = await world()
    const since = Date.now() - 5_000
    setTimeout(() => log(1, Date.now(), 500), 300)
    const r = await untilCaughtUp(m, standby, { since, boundMs: 10_000 })
    expect(r.ok).toBe(true)
  })

  it('as a check: a FAIL named for the standby, never for the switch, and no switch tried', async () => {
    const { m, standby } = await world()
    const c = new Checks()
    const ok = await caughtUpBeforeSwitch(c, 'kill after-handover', m, standby, { boundMs: 0 })
    expect(ok).toBe(false)
    expect(c.all).toHaveLength(1)
    expect(c.all[0]!.name).toBe('kill after-handover: the standby caught up before the switch (no switch was tried)')
    expect(c.all[0]!.detail).toMatch(/^standby not caught up: /)
  })

  // Review round 1, minor 5: a log line is written a little after its batch ended, so end - totalMs is a little late.
  it('a batch that began just before the writes is not counted as begun after them (the log line\'s slack)', async () => {
    const { m, standby, log } = await world()
    const since = Date.now() - 10_000
    // end - totalMs is 200 ms after `since`, but the line was written after the batch ended: it may have begun before.
    log(1, since + 4_200, 4_000)
    expect((await untilCaughtUp(m, standby, { since, boundMs: 0 })).ok).toBe(false)
    log(1, since + 6_000, 4_000)
    expect((await untilCaughtUp(m, standby, { since, boundMs: 0 })).ok).toBe(true)
  })

  // Review round 1, M2: a preflight that refuses a standby the rehearsal saw caught up is the switch's failure, not
  // "the standby did not catch up, no switch was tried"; only a wait that runs out is the standby's.
  describe('who failed: the standby or the switch', () => {
    const seen = { ok: true as const, batch: 7, batchMs: 3_000, waitedMs: 0 }
    const refusal = { code: 1, out: 'leader: the standby on machine-b is not caught up, so the final batch would not fit in the commit window: ...' }
    const ok = (batch: number): CaughtUp => ({ ok: true, batch, batchMs: 2_000, waitedMs: 10 })

    it('refused once, caught up again, switched: the switch ran', async () => {
      let n = 0
      const r = await switchOnCaughtUp({ seen, trySwitch: async () => (++n === 1 ? refusal : { code: 0, out: 'Switched' }), waitAgain: async () => ok(8), boundMs: 60_000 })
      expect(r).toMatchObject({ kind: 'ran', refused: 1, r: { code: 0 } })
    })

    it('refused after each time the rehearsal saw it caught up: the switch failed, naming the batch it saw', async () => {
      const waits: number[] = []
      const r = await switchOnCaughtUp({ seen, trySwitch: async () => refusal, waitAgain: async (ms) => { waits.push(ms); return ok(8) }, boundMs: 60_000 })
      expect(r.kind).toBe('refused-after-caught-up')
      expect(r.refused).toBe(2)
      expect(waits).toHaveLength(1)
      const why = r.kind === 'ran' ? '' : r.why
      expect(why).toMatch(/the rehearsal saw the standby caught up \(batch 8, 2\.0 s\) and the switch's preflight still refused it as not caught up, 2 time\(s\)/)
      expect(why).not.toMatch(/^standby not caught up/)
    })

    it('refused, then the standby never caught up again within the bound: the standby\'s failure', async () => {
      const r = await switchOnCaughtUp({ seen, trySwitch: async () => refusal, waitAgain: async () => ({ ok: false, why: 'standby not caught up: within 0.0 s ...', waitedMs: 0 }), boundMs: 0 })
      expect(r.kind).toBe('not-caught-up')
      expect(r.kind === 'ran' ? '' : r.why).toMatch(/then standby not caught up: within 0\.0 s/)
    })

    // Review round 2: an attempt's own catch-up may run a whole commit window (300 s) before it refuses, longer than
    // a small home's bound (180 s). The wait after a refusal still gets the whole bound, so a standby the rehearsal
    // saw caught up and refused again is the switch's failure, not "not caught up within 0.0 s".
    it('an attempt that outlasts the bound before it refuses: the wait after it still gets the whole bound', async () => {
      const waits: number[] = []
      const slowRefusal = async () => { await new Promise((r) => setTimeout(r, 60)); return refusal }
      // A wait handed no time left cannot see the standby caught up: it fails as the standby's.
      const waitAgain = async (ms: number): Promise<CaughtUp> => { waits.push(ms); return ms > 0 ? ok(8) : { ok: false, why: 'standby not caught up: within 0.0 s ...', waitedMs: 0 } }
      const r = await switchOnCaughtUp({ seen, trySwitch: slowRefusal, waitAgain, boundMs: 20 })
      expect(waits).toEqual([20])
      expect(r.kind).toBe('refused-after-caught-up')
    })

    it('any other refusal or failure is the switch\'s own result, never retried', async () => {
      let n = 0
      const r = await switchOnCaughtUp({ seen, trySwitch: async () => { n++; return { code: 1, out: 'leader: only 1 of 3 witnesses answered' } }, waitAgain: async () => ok(9), boundMs: 60_000 })
      expect(r).toMatchObject({ kind: 'ran', refused: 0 })
      expect(n).toBe(1)
    })
  })

  it('the bound grows with the home: 180 s small, 30 min or 3 min per GB with filler', () => {
    expect(catchUpBoundMs()).toBe(180_000)
    expect(catchUpBoundMs(1)).toBe(1_800_000)
    expect(catchUpBoundMs(20)).toBe(3_600_000)
  })
})

describe('--slow-copy-back: the whole home back at 20 Mbit/s', () => {
  it('the cap is 3 times what the measured home needs at the measured wire factor, never under 30 minutes', () => {
    expect(slowCopyBackCapMs(0)).toBe(1_800_000)
    // 8.28 GB (the two-machine --gb 4 home, 2026-12-02) x 1.52 / 2.5 MB/s = 5034 s; the cap is 3 times that.
    expect(slowCopyBackCapMs(8.28e9)).toBe(Math.ceil(3 * 8.28e9 * 1.52 / 2_500_000) * 1000)
    expect(slowCopyBackCapMs(8.28e9)).toBeGreaterThan(3 * 5_000_000)
    expect(slowCopyBackCapMs(0.5e9)).toBe(1_800_000)
  })

  it('the first batch after the switch is waited for whatever its duration (untilCaughtUp wants one within the budget)', async () => {
    const { m, standby, log } = await world()
    // Five hours long: no fit for the switch's budget, but the first batch back, and it landed (the copy holds batch 1).
    log(1, Date.now() - 1_000, 18_000_000)
    expect((await untilCaughtUp(m, standby, { since: Date.now() - 20_000_000, boundMs: 0 })).ok).toBe(false)
    const r = await untilFirstBatchLanded(m, standby, { since: Date.now() - 20_000_000, stallMs: 600_000, capMs: 600_000 })
    expect(r).toMatchObject({ ok: true, batch: 1, batchMs: 18_000_000, sentBytes: 2 * 1_048_576 })
  })

  /** A chunk landing at the standby, as a batch under way writes one: chunks/<xx>/<name>, its time after the last batch. */
  const land = (standby: string, name: string, bytes: number) => {
    const dir = path.join(standby, 'chunks', name.slice(0, 2))
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, name), Buffer.alloc(bytes, 1))
  }

  it('goes on past any time estimate while the copy grows, then lands', async () => {
    const { m, standby, log } = await world()
    const since = Date.now() - 10_000
    let n = 0
    const grow = setInterval(() => land(standby, `aa${n++}`.padEnd(8, '0'), 1_000), 150)
    // The batch commits only after a while, far past the stall bound (0.5 s) that no progress would have hit.
    setTimeout(() => { clearInterval(grow); log(1, Date.now() + 1_000, 2_000) }, 1_600)
    const r = await untilFirstBatchLanded(m, standby, { since, stallMs: 500, capMs: 30_000, sampleMs: 100 })
    expect(r.ok).toBe(true)
    expect(n).toBeGreaterThan(5)
  })

  it('a stall (no chunk landing for the stall bound) ends the wait, naming the bytes so far and the last progress', async () => {
    const { m, standby } = await world()
    land(standby, 'bb000000', 5_000_000)
    const r = await untilFirstBatchLanded(m, standby, { since: Date.now() - 10_000, stallMs: 600, capMs: 30_000, sampleMs: 100 })
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.kind).toBe('stalled')
    expect(r.bytesSoFar).toBe(5_000_000)
    expect(r.lastProgressAt).toMatch(/^\d{4}-\d\d-\d\dT/)
    expect(r.why).toMatch(/made no progress for .*the stall bound 0\.6 s.*5 MB so far, last progress \d{4}-/)
    expect(r.why).toMatch(/the copy holds batch 1, landed .*no batch of its committed yet/)
  })

  it('a batch that never ends while the copy keeps growing stops at the cap', async () => {
    const { m, standby } = await world()
    let n = 0
    const grow = setInterval(() => land(standby, `cc${n++}`.padEnd(8, '0'), 1_000), 100)
    try {
      const r = await untilFirstBatchLanded(m, standby, { since: Date.now() - 10_000, stallMs: 5_000, capMs: 800, sampleMs: 100 })
      expect(r.ok).toBe(false)
      if (!r.ok) {
        expect(r.kind).toBe('cap')
        expect(r.bytesSoFar).toBeGreaterThan(0)
        expect(r.why).toMatch(/had not landed within the cap of 0\.8 s/)
      }
    } finally {
      clearInterval(grow)
    }
  })

  it('a batch begun before the switch is not the first batch back', async () => {
    const { m, standby, log } = await world()
    const since = Date.now() - 10_000
    log(1, since + 1_000, 60_000)
    const r = await untilFirstBatchLanded(m, standby, { since, stallMs: 400, capMs: 5_000, sampleMs: 100 })
    expect(r.ok).toBe(false)
  })
})
