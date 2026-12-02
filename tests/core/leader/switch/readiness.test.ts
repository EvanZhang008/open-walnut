/**
 * The window's readiness check (core/leader/switch/readiness.ts): each row from the switch's own checks, the verdict,
 * and one check at a time. Its parts are stand-ins here; the real parts are the command's preflight (switch-checks.ts).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { readinessCheck, resetReadinessForTests, startReadinessCheck, type ReadinessDeps, type ReadinessCheckState } from '../../../../src/core/leader/switch/readiness.js'
import type { CheckReport } from '../../../../src/core/leader/switch/ticket.js'

const report = (over: Partial<CheckReport> = {}): CheckReport => ({
  switchId: 'sw', machine: 'm-b', ok: true, problems: [], version: '0.6.40', at: '2026-12-01T21:41:00.000Z',
  checks: { setup: null, server: null, copy: null, disk: null, reach: null },
  read: { copy: { batch: 7, takenAt: '2026-12-01T21:40:48.000Z', landedAgoS: 12, bytes: 20.5e9 }, disk: { freeBytes: 11e9, needBytes: 4.1e9 }, reach: { answered: 3, alone: 3, need: 2, of: 3 } },
  ...over,
})

let n = 0
function deps(over: Partial<ReadinessDeps> = {}): ReadinessDeps {
  return {
    permit: () => ({ machine: 'm-a', state: 'leading', mayAct: true }),
    readWitnesses: async () => ({ answered: 3, of: 3, need: 2, naming: 3, standingHolder: 'm-a' }),
    begin: async () => ({ ok: true, settings: {} as never, homeSessions: '', plan: { rows: 4, moves: 3, live: { turn: 0, idle: 1 }, ends: [{ sid: 's4', title: 'Scratch', why: 'its folder stays on this machine' }] }, peerKind: 'daemon' }),
    candidate: async () => ({ ok: true, report: report(), verify: { drift: 0 } }),
    catchUp: async () => ({ ok: true, batches: [], ms: 9_000, budgetMs: 75_000 }),
    wayBack: async () => ({ answered: 1, alone: 1, need: 2, of: 3, relayNeeded: true, relayCommit: false }),
    commitWindowMs: () => 300_000,
    version: () => '0.6.40',
    newSwitchId: () => `20261201T214100Z-test${n++}`,
    olderVersion: (a, b) => !!a && !!b && a < b,
    switchUnderWay: () => null,
    deadlineMs: () => 60_000,
    now: () => Date.now(),
    ...over,
  }
}

/** The check once it finished. */
async function done(): Promise<ReadinessCheckState> {
  for (let i = 0; i < 200; i++) {
    const c = readinessCheck()
    if (c?.finishedAt) return c
    await new Promise((r) => setTimeout(r, 5))
  }
  throw new Error('the check did not finish')
}

const row = (c: ReadinessCheckState, key: string) => c.rows.find((r) => r.key === key)!

afterEach(() => resetReadinessForTests())

describe('readiness check', () => {
  it('every switch check passes but the way back does not: one-way, with each row read', async () => {
    expect(startReadinessCheck('cloud-box', 'm-b', deps()).ok).toBe(true)
    const c = await done()
    expect(c.verdict).toBe('one-way')
    expect(c.rows.map((r) => [r.key, r.state])).toEqual([
      ['permit', 'ready'], ['copy', 'ready'], ['witnesses-here', 'ready'], ['witnesses-there', 'ready'],
      ['run', 'ready'], ['caught-up', 'ready'], ['sessions', 'ready'], ['way-back', 'not-yet'],
    ])
    expect(row(c, 'run').facts).toMatchObject({ freeBytes: 11e9, needBytes: 4.1e9, version: '0.6.40', ourVersion: '0.6.40' })
    expect(row(c, 'sessions').facts).toMatchObject({ moves: 3, liveIdle: 1, ends: [{ title: 'Scratch' }] })
    expect(row(c, 'way-back').facts).toMatchObject({ alone: 1, need: 2, relayNeeded: true, relayCommit: false })
  })

  it('a finished check is handed to the server to keep (its verdict, for a stopped switch\'s resume), once, as a copy; a failing keeper changes nothing', async () => {
    const kept: ReadinessCheckState[] = []
    startReadinessCheck('cloud-box', 'm-b', deps({ finished: (st) => { kept.push(st) } }))
    const c = await done()
    expect(kept).toHaveLength(1)
    expect(kept[0]).toEqual(c)
    expect(kept[0]).not.toBe(c)
    resetReadinessForTests()
    startReadinessCheck('cloud-box', 'm-b', deps({ finished: () => { throw new Error('disk full') } }))
    expect((await done()).verdict).toBe('one-way')
  })

  it('a way back through the relay with relay_commit on, or on its own: ready', async () => {
    startReadinessCheck('cloud-box', 'm-b', deps({ wayBack: async () => ({ answered: 2, alone: 2, need: 2, of: 3, relayNeeded: true, relayCommit: true }) }))
    expect((await done()).verdict).toBe('ready')
    resetReadinessForTests()
    startReadinessCheck('cloud-box', 'm-b', deps({ wayBack: async () => ({ answered: 2, alone: 2, need: 2, of: 3, relayNeeded: false, relayCommit: false }) }))
    expect((await done()).verdict).toBe('ready')
    resetReadinessForTests()
    // Off with the relay needed: not yet, whatever it reaches through it.
    startReadinessCheck('cloud-box', 'm-b', deps({ wayBack: async () => ({ answered: 2, alone: 2, need: 2, of: 3, relayNeeded: true, relayCommit: false }) }))
    expect((await done()).verdict).toBe('one-way')
  })

  it('the candidate reaches one witness alone: that row refused with its sentence, the rest still read', async () => {
    const why = 'the new leader cannot reach a majority of the witnesses on its own: m-b reaches 1 of 3 (2 needed)'
    startReadinessCheck('cloud-box', 'm-b', deps({ candidate: async () => ({ ok: true, report: report({ ok: false, problems: [why], checks: { setup: null, server: null, copy: null, disk: null, reach: why }, read: { ...report().read, reach: { answered: 1, alone: 1, need: 2, of: 3 } } }), verify: {} }) }))
    const c = await done()
    expect(c.verdict).toBe('refused')
    expect(row(c, 'witnesses-there')).toMatchObject({ state: 'refused', why, facts: { alone: 1, need: 2 } })
    expect(row(c, 'copy').state).toBe('ready')
    expect(row(c, 'caught-up').state).toBe('ready')
  })

  it('no copy link: the copy row says why, the candidate is never asked and the rows after it wait', async () => {
    let asked = 0
    startReadinessCheck('cloud-box', 'm-b', deps({
      begin: async () => ({ ok: false, status: 403, why: 'standby.host is cloud-box, but leader_switch.machines names no machine of it' }),
      candidate: async () => { asked++; return { ok: true, report: report(), verify: {} } },
    }))
    const c = await done()
    expect(asked).toBe(0)
    expect(row(c, 'copy')).toMatchObject({ state: 'refused', why: expect.stringContaining('names no machine') })
    for (const key of ['witnesses-there', 'run', 'caught-up', 'sessions']) expect(row(c, key).state).toBe('waits')
    expect(c.verdict).toBe('refused')
  })

  it('this server does not hold the permission: refused, and nothing is asked over the link', async () => {
    let asked = 0
    startReadinessCheck('cloud-box', 'm-b', deps({ permit: () => null, begin: async () => { asked++; return { ok: false, status: 403, why: 'x' } } }))
    const c = await done()
    expect(asked).toBe(0)
    expect(row(c, 'permit').state).toBe('refused')
    expect(c.verdict).toBe('refused')
  })

  it('a stale copy and an older program there: the copy and run rows refused; no catch-up on a copy that failed', async () => {
    let caught = 0
    const stale = 'the standby copy\'s last batch landed 900 s ago (more than 300 s), and no batch is under way here'
    startReadinessCheck('cloud-box', 'm-b', deps({
      candidate: async () => ({ ok: true, report: report({ ok: false, version: '0.6.38', problems: [stale], checks: { setup: null, server: null, copy: stale, disk: null, reach: null } }), verify: {} }),
      catchUp: async () => { caught++; return { ok: true, batches: [], ms: 1, budgetMs: 1 } },
    }))
    const c = await done()
    expect(row(c, 'copy')).toMatchObject({ state: 'refused', why: stale })
    expect(row(c, 'run')).toMatchObject({ state: 'refused', why: expect.stringContaining('older than 0.6.40') })
    expect(row(c, 'caught-up').state).toBe('waits')
    expect(caught).toBe(0)
  })

  it('a candidate on a build before the parts: its problems on the copy row', async () => {
    startReadinessCheck('cloud-box', 'm-b', deps({ candidate: async () => ({ ok: true, report: { switchId: 'sw', machine: 'm-b', ok: false, problems: ['only 0.4 GB free'], version: '0.6.40', at: '' }, verify: {} }) }))
    const c = await done()
    expect(row(c, 'copy')).toMatchObject({ state: 'refused', why: 'only 0.4 GB free' })
  })

  it('one check at a time: the same machine gets the running one, another machine is refused', async () => {
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    const first = startReadinessCheck('cloud-box', 'm-b', deps({ catchUp: async () => { await held; return { ok: true, batches: [], ms: 1, budgetMs: 1 } } }))
    expect(first.ok).toBe(true)
    const again = startReadinessCheck('cloud-box', 'm-b', deps())
    expect(again.ok && again.check.id).toBe(first.ok && first.check.id)
    expect(startReadinessCheck('spare-box', 'm-c', deps())).toMatchObject({ ok: false, why: expect.stringContaining('cloud-box') })
    release()
    await done()
    // Finished: a new one starts with a new id.
    const next = startReadinessCheck('cloud-box', 'm-b', deps())
    expect(next.ok && next.check.id).not.toBe(first.ok && first.check.id)
  })

  it('a candidate report that is not ok never reads as ready: a part it never reached waits, its error refuses the check', async () => {
    // An error the candidate's catch put in `problems` with no part (a build before it named the part): after disk.
    startReadinessCheck('cloud-box', 'm-b', deps({ candidate: async () => ({ ok: true, report: report({ ok: false, problems: ['reachWitnesses: socket closed'], checks: { setup: null, server: null, copy: null, disk: null }, read: { copy: report().read!.copy, disk: report().read!.disk } }), verify: {} }) }))
    const a = await done()
    expect(a.verdict).toBe('refused')
    expect(row(a, 'witnesses-there')).toMatchObject({ state: 'waits', why: expect.stringContaining('stopped before') })
    expect(row(a, 'other')).toMatchObject({ state: 'refused', why: 'reachWitnesses: socket closed' })
    expect(row(a, 'witnesses-there').facts?.alone).toBeUndefined()
    resetReadinessForTests()
    // Thrown at the config read: no part at all.
    startReadinessCheck('cloud-box', 'm-b', deps({ candidate: async () => ({ ok: true, report: report({ ok: false, problems: ['EACCES config.yaml'], checks: {} }), verify: {} }) }))
    const b = await done()
    expect(b.verdict).toBe('refused')
    for (const key of ['copy', 'witnesses-there', 'run']) expect(row(b, key).state).toBe('waits')
    expect(row(b, 'other').state).toBe('refused')
  })

  it('a candidate stopped at setup: the copy refused, the parts after it wait (never "ready")', async () => {
    const why = 'this machine (m-b) is not one of leader_switch.machines'
    startReadinessCheck('cloud-box', 'm-b', deps({ candidate: async () => ({ ok: true, report: report({ ok: false, problems: [why], checks: { setup: why }, read: {} }), verify: {} }) }))
    const c = await done()
    expect(row(c, 'copy')).toMatchObject({ state: 'refused', why })
    expect(row(c, 'witnesses-there').state).toBe('waits')
    expect(row(c, 'run').state).toBe('waits')
    expect(c.rows.find((r) => r.key === 'other')).toBeUndefined()
  })

  it('while this server is not leading, or a switch runs from this home, nothing reaches the standby', async () => {
    for (const over of [
      { permit: () => ({ machine: 'm-a', state: 'handing-over', mayAct: false }) },
      { switchUnderWay: () => 'a leader switch runs from this home now (process 4242); check again once it ends' },
    ] as Array<Partial<ReadinessDeps>>) {
      let reached = 0
      startReadinessCheck('cloud-box', 'm-b', deps({
        ...over,
        begin: async () => { reached++; return deps().begin('m-b', 'x') },
        candidate: async () => { reached++; return { ok: true, report: report(), verify: {} } },
        catchUp: async () => { reached++; return { ok: true, batches: [], ms: 1, budgetMs: 1 } },
      }))
      const c = await done()
      expect(reached).toBe(0)
      expect(c.verdict).toBe('refused')
      for (const key of ['copy', 'witnesses-there', 'run', 'caught-up', 'sessions']) expect(row(c, key).state).toBe('waits')
      if (over.switchUnderWay) expect(row(c, 'other')).toMatchObject({ state: 'refused', why: expect.stringContaining('process 4242') })
      else expect(row(c, 'permit').state).toBe('refused')
      resetReadinessForTests()
    }
  })

  it('a part that hangs: refused at the check\'s deadline, the next check may start, and its late answer changes nothing', async () => {
    let release!: () => void
    const hung = new Promise<void>((r) => { release = r })
    startReadinessCheck('cloud-box', 'm-b', deps({ deadlineMs: () => 50, candidate: async () => { await hung; return { ok: true, report: report(), verify: {} } } }))
    const c = await done()
    expect(c.verdict).toBe('refused')
    expect(row(c, 'witnesses-there')).toMatchObject({ state: 'refused', why: 'not finished within 0 s' })
    release()
    await new Promise((r) => setTimeout(r, 10))
    expect(readinessCheck()!.rows.find((r) => r.key === 'witnesses-there')!.state).toBe('refused')
    expect(startReadinessCheck('cloud-box', 'm-b', deps()).ok).toBe(true)
  })

  it('the way back keeps its reason when the begin adds how the new leader reaches this machine', async () => {
    startReadinessCheck('cloud-box', 'm-b', deps({
      wayBack: async () => { throw new Error('config.yaml has no leader_switch section') },
      begin: async () => ({ ...(await deps().begin('m-b', 'x')), oldMachine: 'over its host link' } as never),
    }))
    const c = await done()
    expect(row(c, 'way-back')).toMatchObject({ state: 'not-yet', why: 'config.yaml has no leader_switch section', facts: { oldMachine: 'over its host link' } })
  })

  it('a part that throws: the way back lands before the check finishes, and nothing rewrites it after', async () => {
    startReadinessCheck('cloud-box', 'm-b', deps({
      wayBack: async () => { await new Promise((r) => setTimeout(r, 30)); return { answered: 3, alone: 3, need: 2, of: 3, relayNeeded: false, relayCommit: false } },
      begin: async () => { throw new Error('listSessions failed') },
    }))
    const c = await done()
    expect(row(c, 'way-back').state).toBe('ready')
    expect(row(c, 'sessions')).toMatchObject({ state: 'refused', why: 'listSessions failed' })
    expect(c.verdict).toBe('refused')
  })

  it('a part that throws ends the check with its error on every row still checking', async () => {
    startReadinessCheck('cloud-box', 'm-b', deps({ candidate: async () => { throw new Error('link reset') } }))
    const c = await done()
    expect(c.verdict).toBe('refused')
    expect(row(c, 'copy')).toMatchObject({ state: 'refused', why: 'link reset' })
  })
})
