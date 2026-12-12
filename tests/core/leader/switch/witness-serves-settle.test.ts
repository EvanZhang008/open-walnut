/**
 * Nothing of a stopped permit client touches a witness of this machine after its stop: a request still waiting for
 * its tick is dropped there, a serve under way is waited for (runtime.ts stop, witness-transport.ts settled), and
 * localWitnessesIdle says when no serve of a witness file runs in this process.
 *
 * The class (2026-12-11, stand-down.test.ts on a loaded machine): a stop's release stood at a majority while the
 * same release, sent again, still waited for its tick. It took `permit-record.json.lock` in a witness directory
 * after the stop resolved, while the test removed that tree (ENOENT in removeTree), or after the test set the
 * witnesses up again for its next round (a fresh witness took the stopped client's old record).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setUpLocalWitnesses, forgetLocalWitnesses, localWitnessesIdle, serveLocalWitness, witnessRecordFile } from '../../../../src/core/leader/switch/local-witnesses.js'
import { startPermitRuntime, type PermitRuntime } from '../../../../src/core/leader/switch/runtime.js'
import { setOutwardDoorChecker } from '../../../../src/core/leader/switch/doors.js'
import { createWitnessTransport } from '../../../../src/core/leader/switch/witness-transport.js'
import type { LeaderSwitchSettings, LocalWitnessPlace } from '../../../../src/core/leader/switch/settings.js'
import { DEFAULT_PERMIT_PARAMS, type PermitReply } from '../../../../src/core/leader/permit/types.js'
import { withFileLock } from '../../../../src/utils/file-lock.js'
import { removeTreeUntilGone } from '../../../helpers/remove-tree-until-gone.js'
import { eventually } from '../../../helpers/wall-clock-cures.js'

let root = ''
let settings: LeaderSwitchSettings & { witnesses: LocalWitnessPlace[] }
const runtimes: PermitRuntime[] = []
const params = { ...DEFAULT_PERMIT_PARAMS, validMs: 3_000, renewEveryMs: 750, holderMarginMs: 200, witnessMarginMs: 200, minSendRemainingMs: 500, backoffBaseMs: 100, backoffMaxMs: 200 }
const home = () => path.join(root, 'machine-a', 'home')

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'witness-serves-settle-'))
  const witnesses = ['w1', 'w2', 'w3'].map((id) => ({ id, dir: path.join(root, 'witnesses', id) }))
  setUpLocalWitnesses(witnesses)
  settings = {
    witnesses,
    machines: [{ id: 'machine-a', home: home(), standbyDir: path.join(root, 'machine-a', 'standby'), port: 4990 }],
    backWindowHours: 24, params, commitWindowMs: 300_000, stopWaitMs: 120_000, relayCommit: false,
  }
  fs.mkdirSync(home(), { recursive: true })
})

afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.stop()
  setOutwardDoorChecker(null)
  forgetLocalWitnesses()
  await localWitnessesIdle()
  await removeTreeUntilGone(root)
})

/** Every entry made or removed in the witness directories from now until `stop()` (a lock's folder included). */
function watchWitnesses(): { seen: string[]; stop: () => void } {
  const seen: string[] = []
  const watchers = settings.witnesses.map((w) => fs.watch(w.dir, (_event, name) => { seen.push(`${w.id}/${String(name)}`) }))
  return { seen, stop: () => { for (const x of watchers) x.close() } }
}

describe('a stopped permit runtime', () => {
  it('with witnesses that answer late, takes no witness lock once its stop resolved', async () => {
    // Each local request waits 350 ms for its tick: the release is sent again (every 300 ms) before the first answers come.
    const a = await startPermitRuntime({ home: home(), holderId: 'machine-a', settings, trial: false, net: { defer: (fn: () => void) => { setTimeout(fn, 350) } } })
    await eventually('the lead', () => a.mayAct())
    // A renewal or two on the late witnesses, so requests are under way when the stop begins.
    await new Promise((r) => setTimeout(r, 2 * params.renewEveryMs))
    await a.stop()
    const w = watchWitnesses()
    try {
      // Past every tick a request sent before the stop still waited for (350 ms), with room to spare.
      await new Promise((r) => setTimeout(r, 1_000))
    } finally { w.stop() }
    expect(w.seen).toEqual([])
  }, 30_000)
})

describe('the transport to a witness of this machine', () => {
  const place = () => settings.witnesses[0]!
  const read = { type: 'read' } as const

  it('drops a request still waiting for its tick once the client stopped, and is settled', async () => {
    const ticks: Array<() => void> = []
    const delivered: PermitReply[] = []
    let stopped = false
    const t = createWitnessTransport({ placeOf: (id) => (id === place().id ? place() : undefined), params, deliver: (r) => delivered.push(r), defer: (fn) => ticks.push(fn), stopped: () => stopped })
    t.send(place().id, read)
    let settled = false
    void t.settled().then(() => { settled = true })
    await new Promise((r) => setTimeout(r, 20))
    expect(settled).toBe(false)
    stopped = true
    const w = watchWitnesses()
    try {
      while (ticks.length) ticks.shift()!()
      await t.settled()
      await new Promise((r) => setTimeout(r, 100))
    } finally { w.stop() }
    expect(settled).toBe(true)
    expect(delivered).toEqual([])
    expect(w.seen).toEqual([])
  })

  it('is settled only once a request it served has ended, and that request is answered', async () => {
    const delivered: PermitReply[] = []
    const t = createWitnessTransport({ placeOf: (id) => (id === place().id ? place() : undefined), params, deliver: (r) => delivered.push(r) })
    t.send(place().id, read)
    await t.settled()
    expect(delivered.map((r) => r.witness)).toEqual([place().id])
  })
})

describe('localWitnessesIdle', () => {
  it('waits for a serve under way, here one held on the witness lock', async () => {
    const file = witnessRecordFile(settings.witnesses[0]!)
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    let locked!: () => void
    const isLocked = new Promise<void>((r) => { locked = r })
    const holder = withFileLock(file, async () => { locked(); await held }, { timeoutMs: 2_000 })
    await isLocked
    const serve = serveLocalWitness(settings.witnesses[0]!, { type: 'read' }, params)
    let idle = false
    const waiting = localWitnessesIdle().then(() => { idle = true })
    await new Promise((r) => setTimeout(r, 200))
    expect(idle).toBe(false)
    release()
    await holder
    await waiting
    expect(idle).toBe(true)
    expect((await serve)?.witness).toBe('w1')
  })
})

describe('the tests that remove a tree of local witnesses', () => {
  it('wait for its serves first, never a removal tried again until it passes', () => {
    const dir = path.resolve(__dirname, '../../..')
    const files: string[] = []
    const walk = (d: string): void => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name)
        if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p) } else if (e.name.endsWith('.test.ts')) files.push(p)
      }
    }
    walk(dir)
    const offenders: string[] = []
    for (const f of files) {
      const src = fs.readFileSync(f, 'utf8')
      if (!/setUpLocalWitnesses\(/.test(src) || !/\bremoveTree\(/.test(src)) continue
      const rel = path.relative(dir, f)
      if (!/await localWitnessesIdle\(\)/.test(src)) offenders.push(`${rel}: removes a witness tree without awaiting localWitnessesIdle()`)
      // A removal retried on ENOENT is this race hidden, not ended.
      if (/removeTree\([^)]*\)[\s\S]{0,200}?catch\s*\([^)]*\)\s*\{[\s\S]{0,200}?'ENOENT'/.test(src)) offenders.push(`${rel}: retries removeTree on ENOENT`)
    }
    expect(offenders).toEqual([])
  })
})
