/**
 * The guard behind the remote rehearsal's cuts (scripts/leader-switch/cut-guard.ts) and the witness route cut a rehearsal
 * server applies (witness-links.ts). The class (rehearsal (b), run 7, 2026-12-03): a witness declared down was still
 * answered by a way the cut did not sever (the 'link' way over the daemon link to a machine's host replica), so the leader
 * rightly kept its majority and `two-down` and `cut-after-commit` failed as if the product were wrong.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CutWatch } from '../../scripts/leader-switch/cut-guard.js'
import { cutRehearsalWitnessRoutes, witnessRouteCut } from '../../scripts/leader-switch/witness-links.js'

const keptBy = (id: string) => (id === 'w-a' ? 'machine-a' : id === 'w-b' ? 'machine-b' : null)

describe('CutWatch', () => {
  it('a way that answered during the cut fails, naming the way and the witness', () => {
    const watch = new CutWatch(['w-b', 'w-k'], keptBy)
    watch.see('machine-a', [{ witness: 'w-b', way: 'link', count: 10 }, { witness: 'w-k', way: 'direct', count: 10 }], true)
    watch.see('machine-a', [{ witness: 'w-b', way: 'link', count: 10 }, { witness: 'w-k', way: 'direct', count: 10 }])
    expect(watch.open()).toEqual([])
    watch.see('machine-a', [{ witness: 'w-b', way: 'link', count: 12 }, { witness: 'w-k', way: 'direct', count: 10 }])
    expect(watch.open()).toEqual([{ machine: 'machine-a', witness: 'w-b', way: 'link', answers: 2 }])
    expect(watch.describe()).toContain('the cut left way link to w-b open')
  })

  it('a witness a machine keeps itself is no way the cut can take (way a): not judged on that machine', () => {
    const watch = new CutWatch(['w-a'], keptBy)
    watch.see('machine-a', [{ witness: 'w-a', way: 'here', count: 1 }], true)
    watch.see('machine-a', [{ witness: 'w-a', way: 'here', count: 9 }])
    expect(watch.open()).toEqual([])
    // The other machine's client is judged: it has no way but the network.
    watch.see('machine-b', [{ witness: 'w-a', way: 'direct', count: 1 }], true)
    watch.see('machine-b', [{ witness: 'w-a', way: 'direct', count: 2 }])
    expect(watch.open()).toEqual([{ machine: 'machine-b', witness: 'w-a', way: 'direct', answers: 1 }])
  })

  it('a permit client born inside the cut (a machine that leads from the commit on) has every answer judged', () => {
    const watch = new CutWatch(['w-k'], keptBy)
    watch.see('machine-b', null, true)
    watch.see('machine-b', [])
    watch.see('machine-b', [{ witness: 'w-k', way: 'relay', count: 3 }])
    expect(watch.open()).toEqual([{ machine: 'machine-b', witness: 'w-k', way: 'relay', answers: 3 }])
  })

  it('a new leader process (a count below the last) starts from nothing, and an unreadable status changes nothing', () => {
    const watch = new CutWatch(['w-k'], keptBy)
    watch.see('machine-a', [{ witness: 'w-k', way: 'direct', count: 40 }], true)
    watch.see('machine-a', undefined)
    watch.see('machine-a', [{ witness: 'w-k', way: 'direct', count: 40 }])
    expect(watch.open()).toEqual([])
    watch.see('machine-a', [{ witness: 'w-k', way: 'direct', count: 2 }])
    expect(watch.open()).toEqual([{ machine: 'machine-a', witness: 'w-k', way: 'direct', answers: 2 }])
  })

  it('a cut that held says so', () => {
    const watch = new CutWatch(['w-b'], keptBy)
    watch.see('machine-a', [{ witness: 'w-b', way: 'link', count: 5 }], true)
    watch.see('machine-a', [{ witness: 'w-b', way: 'link', count: 5 }])
    expect(watch.describe()).toBe('no way to w-b answered while it was cut')
  })
})

describe('the witness route cut of a rehearsal server', () => {
  const dirs: string[] = []
  afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })
  const fileIn = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'route-cut-')); dirs.push(d); return path.join(d, 'witness-route-cut') }

  it('names the hosts of the file, and no host while the file is missing, empty or not a list', () => {
    const f = fileIn()
    expect(witnessRouteCut(f, 'machine-b')).toBe(false)
    fs.writeFileSync(f, JSON.stringify(['machine-b']))
    expect(witnessRouteCut(f, 'machine-b')).toBe(true)
    expect(witnessRouteCut(f, 'machine-a')).toBe(false)
    fs.writeFileSync(f, 'not json')
    expect(witnessRouteCut(f, 'machine-b')).toBe(false)
    fs.writeFileSync(f, JSON.stringify({ 'machine-b': true }))
    expect(witnessRouteCut(f, 'machine-b')).toBe(false)
    expect(witnessRouteCut(undefined, 'machine-b')).toBe(false)
  })

  it('a cut host\'s call hangs before any later reach is asked, and an uncut host\'s goes on to them', async () => {
    const f = fileIn()
    const saved = process.env.WALNUT_REHEARSAL_WITNESS_ROUTE_CUT
    process.env.WALNUT_REHEARSAL_WITNESS_ROUTE_CUT = f
    try {
      await cutRehearsalWitnessRoutes()
      const { addWitnessReach, hostLinkCall } = await import('../../src/core/leader/switch/witness-transport.js')
      const asked: string[] = []
      const undo = addWitnessReach(async (host) => { asked.push(host); return { status: 200, body: { ok: true } } })
      try {
        const call = hostLinkCall({ timeoutMs: 200 })
        const place = (host: string) => ({ id: `w-${host}`, host, machine: host }) as never
        const run = (host: string) => new Promise<unknown>((resolve) => { call(place(host), '/x', { walnutId: 'wid' } as never, resolve) })
        fs.writeFileSync(f, JSON.stringify(['machine-b']))
        const cut = await Promise.race([run('machine-b'), new Promise((r) => setTimeout(() => r('hung'), 400))])
        expect(cut).toBe('hung')
        expect(asked).toEqual([])
        expect(await run('machine-a')).toEqual({ status: 200, body: { ok: true } })
        expect(asked).toEqual(['machine-a'])
        // Mended: the file is gone and the same host is answered.
        fs.rmSync(f)
        expect(await run('machine-b')).toEqual({ status: 200, body: { ok: true } })
      } finally {
        undo()
      }
    } finally {
      if (saved === undefined) delete process.env.WALNUT_REHEARSAL_WITNESS_ROUTE_CUT
      else process.env.WALNUT_REHEARSAL_WITNESS_ROUTE_CUT = saved
    }
  })
})
