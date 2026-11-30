/**
 * The periodic standby (src/core/standby/runner.ts): off, it runs nothing, opens no write gate
 * and writes no file; on (with a target folder), it takes batches, opens the gate, sends a
 * drift report to Walnut Health once, and stops cleanly when the flag goes off.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { startStandbyRunner, type StandbySettings, type StandbyRunner } from '../../../src/core/standby/runner.js'
import { standbyStatus } from '../../../src/core/standby/index.js'
import { writeGateEnabled } from '../../../src/utils/write-gate.js'
import { sandbox, seedHome, walk, type Sandbox } from './helpers.js'
import { fakeStandbyHost } from './fake-standby-host.js'
import { standbyWatchFiles } from '../../../src/providers/standby-watch-files.js'

let sb: Sandbox
let runner: StandbyRunner | null = null
const dbs: Array<{ close: () => unknown }> = []
afterEach(async () => {
  runner?.stop()
  runner = null
  for (const db of dbs.splice(0)) db.close()
  await sb?.cleanup()
})

describe('standby runner', () => {
  it('off: no timer, no gate, no file anywhere', async () => {
    sb = await sandbox('off')
    dbs.push(...seedHome(sb.home).dbs)
    const before = walk(sb.root)
    const setTimer = vi.spyOn(globalThis, 'setTimeout')
    const settings = vi.fn(async (): Promise<StandbySettings> => ({ on: false, home: sb.home, dir: sb.target, intervalSeconds: 5 }))
    runner = startStandbyRunner({ settings, notify: async () => true })
    await runner.reconcile()
    expect(settings).toHaveBeenCalled()
    expect(runner.running()).toBe(false)
    expect(writeGateEnabled()).toBe(false)
    expect(await runner.runOnce()).toBeNull()
    expect(setTimer.mock.calls.filter(([, ms]) => ms === 5000)).toEqual([])
    setTimer.mockRestore()
    expect(walk(sb.root)).toEqual(before)
  })

  it('on without a target folder: still nothing runs', async () => {
    sb = await sandbox('nodir')
    runner = startStandbyRunner({ settings: async () => ({ on: true, home: sb.home, intervalSeconds: 30 }), notify: async () => true })
    await runner.reconcile()
    expect(runner.running()).toBe(false)
    expect(writeGateEnabled()).toBe(false)
  })

  it('on: batches run, the gate is open, drift goes to Health once; off again: all stops', async () => {
    sb = await sandbox('on')
    dbs.push(...seedHome(sb.home).dbs)
    let on = true
    const notices: Array<{ title: string; dedupScope: string }> = []
    runner = startStandbyRunner({
      settings: async () => ({ on, home: sb.home, dir: sb.target, intervalSeconds: 3600 }),
      notify: async (n) => { notices.push(n); return true },
    })
    await runner.reconcile()
    expect(runner.running()).toBe(true)
    expect(writeGateEnabled()).toBe(true)
    const first = await runner.runOnce()
    expect(first?.ok, first && !first.ok ? first.reason : '').toBe(true)
    expect((await standbyStatus(sb.target)).batch).toBeGreaterThanOrEqual(1)

    const file = path.join(sb.target, 'copy', 'memory/MEMORY.md')
    fs.chmodSync(path.dirname(file), 0o755)
    fs.chmodSync(file, 0o644)
    fs.writeFileSync(file, 'edited on the standby\n')
    await runner.runOnce()
    await runner.runOnce()
    const drift = notices.filter((n) => n.title.includes('changed there directly'))
    expect(drift).toHaveLength(1)
    expect(fs.readFileSync(file, 'utf8')).toBe('# Memory\n')

    on = false
    await runner.reconcile()
    expect(runner.running()).toBe(false)
    expect(writeGateEnabled()).toBe(false)
  }, 60_000)

  it('on with a standby host: batches go there through its link, its drift goes to Health once', async () => {
    sb = await sandbox('on-remote')
    dbs.push(...seedHome(sb.home).dbs)
    const host = fakeStandbyHost(sb.root)
    const hosts: string[] = []
    const notices: Array<{ title: string; body: string }> = []
    runner = startStandbyRunner({
      settings: async () => ({ on: true, home: sb.home, dir: sb.target, host: 'standby-box', intervalSeconds: 3600 }),
      notify: async (n) => { notices.push(n); return true },
      connect: async (h) => { hosts.push(h); return host.link },
    })
    await runner.reconcile()
    const first = await runner.runOnce()
    expect(first?.ok, first && !first.ok ? first.reason : '').toBe(true)
    expect(hosts[0]).toBe('standby-box')
    expect((await standbyStatus(sb.target)).batch).toBeGreaterThanOrEqual(1)
    expect(host.log.some((e) => e.cmd === 'receive apply')).toBe(true)

    const file = path.join(sb.target, 'copy', 'memory/MEMORY.md')
    fs.chmodSync(path.dirname(file), 0o755)
    fs.chmodSync(file, 0o644)
    fs.writeFileSync(file, 'edited on the standby\n')
    await runner.runOnce()
    await runner.runOnce()
    const drift = notices.filter((n) => n.title.includes('changed there directly'))
    expect(drift).toHaveLength(1)
    expect(drift[0].body).toContain(`standby-box:${sb.target}`)
    expect(fs.readFileSync(file, 'utf8')).toBe('# Memory\n')
  }, 60_000)

  it('a carry rides each complete batch into <dir>/carry, here and on a standby host; its failure only logs', async () => {
    sb = await sandbox('carry')
    dbs.push(...seedHome(sb.home).dbs)
    const eng = path.join(sb.root, 'claude')
    fs.mkdirSync(path.join(eng, 'projects', '-f'), { recursive: true })
    fs.writeFileSync(path.join(eng, 'projects', '-f', '00000000-0000-4000-8000-000000000001.jsonl'), '{"t":1}\n')
    const place = {
      dirMayHold: (rel: string) => rel === 'projects' || rel === 'projects/-f',
      fileTest: () => (dir: string) => dir === 'projects/-f',
      appendOnly: (rel: string) => rel.endsWith('.jsonl'),
      holdsDir: (rel: string) => rel === 'projects/-f',
    }
    let fail = false
    const carry = async () => { if (fail) throw new Error('no records now'); return { root: eng, place, stagingDir: path.join(sb.root, 'carry-staging') } }
    runner = startStandbyRunner({ settings: async () => ({ on: true, home: sb.home, dir: sb.target, intervalSeconds: 3600 }), notify: async () => true, carry })
    await runner.reconcile()
    const first = await runner.runOnce()
    expect(first?.ok).toBe(true)
    // The carry that rode the batch comes with its outcome, and its state is there for the switch's preflight.
    expect(first?.carry?.ok).toBe(true)
    expect(runner.carryState().last).toMatchObject({ ok: true })
    expect(runner.carryState().underWaySince).toBeUndefined()
    expect((await standbyStatus(path.join(sb.target, 'carry'))).batch).toBeGreaterThanOrEqual(1)
    expect(fs.readFileSync(path.join(sb.target, 'carry', 'copy', 'projects', '-f', '00000000-0000-4000-8000-000000000001.jsonl'), 'utf8')).toBe('{"t":1}\n')
    fail = true
    const second = await runner.runOnce()
    expect(second?.ok).toBe(true)
    expect(second?.carry).toMatchObject({ ok: false, reason: 'no records now' })
    expect(runner.carryState().last).toMatchObject({ ok: false, reason: 'no records now' })
    runner.stop()

    const host = fakeStandbyHost(sb.root)
    const target = path.join(sb.root, 'remote-target')
    fail = false
    runner = startStandbyRunner({ settings: async () => ({ on: true, home: sb.home, dir: target, host: 'standby-box', intervalSeconds: 3600 }), notify: async () => true, connect: async () => host.link, carry })
    await runner.reconcile()
    expect((await runner.runOnce())?.ok).toBe(true)
    expect((await standbyStatus(path.join(target, 'carry'))).batch).toBeGreaterThanOrEqual(1)
  }, 60_000)

  it('the org nodes\' carry rides each batch into <dir>/carry-org, beside the carry and never in it, here and on a standby host', async () => {
    sb = await sandbox('carry-org')
    dbs.push(...seedHome(sb.home).dbs)
    const eng = path.join(sb.root, 'claude')
    fs.mkdirSync(path.join(eng, 'projects', '-f'), { recursive: true })
    fs.mkdirSync(path.join(eng, 'projects', '-vp'), { recursive: true })
    fs.writeFileSync(path.join(eng, 'projects', '-f', '00000000-0000-4000-8000-000000000001.jsonl'), '{"t":1}\n')
    fs.writeFileSync(path.join(eng, 'projects', '-vp', '00000000-0000-4000-8000-000000000002.jsonl'), '{"vp":1}\n')
    const placeOf = (folder: string) => ({
      dirMayHold: (rel: string) => rel === 'projects' || rel === `projects/${folder}`,
      fileTest: () => (dir: string) => dir === `projects/${folder}`,
      appendOnly: (rel: string) => rel.endsWith('.jsonl'),
      holdsDir: (rel: string) => rel === `projects/${folder}`,
    })
    let orgFails = false
    const carry = async () => ({ root: eng, place: placeOf('-f'), stagingDir: path.join(sb.root, 'carry-staging') })
    const carryOrg = async () => { if (orgFails) throw new Error('no org records now'); return { root: eng, place: placeOf('-vp'), stagingDir: path.join(sb.root, 'carry-staging-org') } }
    runner = startStandbyRunner({ settings: async () => ({ on: true, home: sb.home, dir: sb.target, intervalSeconds: 3600 }), notify: async () => true, carry, carryOrg })
    await runner.reconcile()
    const first = await runner.runOnce()
    expect(first?.carry?.ok).toBe(true)
    expect(first?.carryOrg?.ok).toBe(true)
    expect(fs.readFileSync(path.join(sb.target, 'carry-org', 'copy', 'projects', '-vp', '00000000-0000-4000-8000-000000000002.jsonl'), 'utf8')).toBe('{"vp":1}\n')
    expect(fs.existsSync(path.join(sb.target, 'carry', 'copy', 'projects', '-vp'))).toBe(false)
    expect(fs.existsSync(path.join(sb.target, 'carry-org', 'copy', 'projects', '-f'))).toBe(false)
    // The switch's preflight reads the carry's state only; the org carry's is its own.
    expect(runner.orgCarryState().last).toMatchObject({ ok: true })
    orgFails = true
    const second = await runner.runOnce()
    expect(second?.carry?.ok).toBe(true)
    expect(second?.carryOrg).toMatchObject({ ok: false, reason: 'no org records now' })
    expect(runner.carryState().last).toMatchObject({ ok: true })
    runner.stop()

    const host = fakeStandbyHost(sb.root)
    const target = path.join(sb.root, 'remote-target')
    orgFails = false
    runner = startStandbyRunner({ settings: async () => ({ on: true, home: sb.home, dir: target, host: 'standby-box', intervalSeconds: 3600 }), notify: async () => true, connect: async () => host.link, carry, carryOrg })
    await runner.reconcile()
    expect((await runner.runOnce())?.carryOrg?.ok).toBe(true)
    expect((await standbyStatus(path.join(target, 'carry-org'))).batch).toBeGreaterThanOrEqual(1)
    expect((await standbyStatus(path.join(target, 'carry'))).batch).toBeGreaterThanOrEqual(1)
  }, 60_000)

  it('the experiment going off sends one last batch, whose apply removes the standby\'s watch pointer at once; lastBatch where none run sends one by itself', async () => {
    sb = await sandbox('last-batch')
    dbs.push(...seedHome(sb.home).dbs)
    const machineIdFile = path.join(sb.root, 'standby-machine', 'machine-id')
    vi.stubEnv('WALNUT_MACHINE_ID_FILE', machineIdFile)
    const pointerFile = standbyWatchFiles({ WALNUT_MACHINE_ID_FILE: machineIdFile }).pointer
    const config = (on: boolean) => fs.writeFileSync(path.join(sb.home, 'config.yaml'), `experimental:\n  switchable_leader: ${on}\n`)
    const copyConfig = () => fs.readFileSync(path.join(sb.target, 'copy', 'config.yaml'), 'utf8')
    const host = fakeStandbyHost(sb.root)
    let s: StandbySettings = { on: true, home: sb.home, dir: sb.target, host: 'standby-box', intervalSeconds: 3600 }
    try {
      config(true)
      runner = startStandbyRunner({ settings: async () => s, notify: async () => true, connect: async () => host.link })
      await runner.reconcile()
      const first = await runner.runOnce()
      expect(first?.ok, first && !first.ok ? first.reason : '').toBe(true)
      // The first batch's init found no copy yet: the pointer comes with the apply that made one with the experiment on.
      expect(fs.existsSync(pointerFile)).toBe(true)
      expect(await runner.lastBatch()).toBeNull() // still on: nothing to send as a last batch

      config(false)
      s = { ...s, on: false, offByExperiment: true }
      const applies = host.log.filter((e) => e.cmd === 'receive apply').length
      await runner.reconcile()
      expect(runner.running()).toBe(false)
      expect(writeGateEnabled()).toBe(false)
      expect(host.log.filter((e) => e.cmd === 'receive apply').length).toBe(applies + 1)
      expect(copyConfig()).toContain('switchable_leader: false')
      expect(fs.existsSync(pointerFile)).toBe(false)

      // A boot with the experiment off (a stand-down's end, stand-down.ts): no batches run, the last one goes by itself.
      fs.writeFileSync(path.join(sb.home, 'memory', 'MEMORY.md'), '# Memory after the switch-off\n')
      const last = await runner.lastBatch()
      expect(last?.ok, last && !last.ok ? last.reason : '').toBe(true)
      expect(fs.readFileSync(path.join(sb.target, 'copy', 'memory', 'MEMORY.md'), 'utf8')).toBe('# Memory after the switch-off\n')
      expect(runner.running()).toBe(false)
      expect(writeGateEnabled()).toBe(false)

      // Not off by the experiment (a trial, a standby: the leader role is off): no last batch.
      s = { ...s, offByExperiment: false }
      expect(await runner.lastBatch()).toBeNull()
    } finally {
      vi.unstubAllEnvs()
    }
  }, 60_000)

  it('stopped with chunks still waiting to go to a standby host, it sends nothing more there', async () => {
    sb = await sandbox('remote-stop')
    dbs.push(...seedHome(sb.home).dbs)
    fs.writeFileSync(path.join(sb.home, 'big.bin'), crypto.randomBytes(12 * 1024 * 1024))
    const host = fakeStandbyHost(sb.root)
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    let started = 0
    const link = { ...host.link, async send(cmd: string, params?: Record<string, unknown>, ms?: number) {
      if (cmd === 'fs.writePart' && String(params?.path).includes('/chunks/')) { started++; await gate }
      return host.link.send(cmd, params, ms)
    } }
    const notices: unknown[] = []
    runner = startStandbyRunner({
      settings: async () => ({ on: true, home: sb.home, dir: sb.target, host: 'standby-box', intervalSeconds: 3600 }),
      notify: async (n) => { notices.push(n); return true },
      connect: async () => link,
    })
    await runner.reconcile()
    const run = runner.runOnce()
    for (let i = 0; i < 200 && started < 8; i++) await new Promise((r) => setTimeout(r, 25))
    expect(started).toBe(8)
    runner.stop()
    runner = null
    release()
    const out = await run
    expect(out?.ok).toBe(false)
    await new Promise((r) => setTimeout(r, 200))
    // Only the parts already on the wire went; no apply, no verify, no notice.
    expect(started).toBe(8)
    expect(host.log.some((e) => e.cmd === 'receive apply' || e.cmd === 'receive verify')).toBe(false)
    expect(notices).toEqual([])
    expect(writeGateEnabled()).toBe(false)
    // Its chunks waited on this machine's disk, in the home's scratch: all gone with it.
    expect(fs.readdirSync(path.join(sb.home, 'tmp', 'standby-spool'))).toEqual([])
  }, 60_000)

  it('a batch that sends long is told behind while it runs, with how far it got; landing late tells no second one; a fresh batch ends it', async () => {
    sb = await sandbox('remote-long')
    dbs.push(...seedHome(sb.home).dbs)
    fs.writeFileSync(path.join(sb.home, 'big.bin'), crypto.randomBytes(12 * 1024 * 1024))
    const host = fakeStandbyHost(sb.root)
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    let held = true
    const link = { ...host.link, async send(cmd: string, params?: Record<string, unknown>, ms?: number) {
      // The first batch's chunks after the first few wait: a link far slower than the disk.
      if (held && cmd === 'fs.writePart' && String(params?.path).includes('/chunks/') && host.log.filter((e) => e.cmd === 'fs.writePart').length > 4) await gate
      return host.link.send(cmd, params, ms)
    } }
    const notices: Array<{ title: string; body: string }> = []
    let recovered = 0
    runner = startStandbyRunner({
      settings: async () => ({ on: true, home: sb.home, dir: sb.target, host: 'standby-box', intervalSeconds: 3600 }),
      notify: async (n) => { notices.push(n); return true },
      onRecovered: () => { recovered++ },
      connect: async () => link,
      behindMs: 6_000,
    })
    await runner.reconcile()
    const run = runner.runOnce()
    const behind = () => notices.filter((n) => n.title === 'Standby copy is behind')
    for (let i = 0; i < 600 && !behind().length; i++) await new Promise((r) => setTimeout(r, 25))
    // Told while the first batch still sends: nothing there yet, and how much of what is staged went.
    expect(behind()).toHaveLength(1)
    expect(behind()[0].body).toMatch(new RegExp(`^The standby copy at standby-box:${sb.target.replace(/[/.]/g, '\\$&')} holds no complete batch yet\\. A batch has been running for \\d+ s: \\d+ MB of the \\d+ MB staged so far went$`))
    // Its batch lands well past behindMs after it was taken.
    await new Promise((r) => setTimeout(r, 2_000))
    held = false
    release()
    const first = await run
    expect(first?.ok, first && !first.ok ? first.reason : '').toBe(true)
    // It landed more than behindMs after it was taken: progress, not a second "behind" ("Last attempt: ok").
    expect(behind()).toHaveLength(1)
    expect(notices.some((n) => n.body.includes('Last attempt: ok'))).toBe(false)
    expect(recovered).toBe(0)
    // The next batch lands fresh: the episode ends.
    const next = await runner.runOnce()
    expect(next?.ok).toBe(true)
    expect(recovered).toBe(1)
    expect(behind()).toHaveLength(1)
  }, 60_000)

  it('a standby host out of reach is reported behind once, with the last batch known there, without waiting out each step', async () => {
    sb = await sandbox('remote-away')
    dbs.push(...seedHome(sb.home).dbs)
    const host = fakeStandbyHost(sb.root)
    // Each batch attempt reads the target first, into an export of its own.
    const exports = new Set<string>()
    const link = { ...host.link, send(cmd: string, params?: Record<string, unknown>, ms?: number) {
      const args = (params?.args ?? []) as string[]
      if (cmd === 'exec.script' && args.includes('--export')) exports.add(args[args.indexOf('--export') + 1])
      return host.link.send(cmd, params, ms)
    } }
    const notices: Array<{ title: string; body: string }> = []
    runner = startStandbyRunner({
      settings: async () => ({ on: true, home: sb.home, dir: sb.target, host: 'standby-box', intervalSeconds: 3600 }),
      notify: async (n) => { notices.push(n); return true },
      connect: async () => link,
      linkWaitMs: 300,
    })
    await runner.reconcile()
    expect((await runner.runOnce())?.ok).toBe(true)
    host.state.down = true
    const real = Date.now.bind(Date)
    const later = vi.spyOn(Date, 'now').mockImplementation(() => real() + 6 * 60_000)
    try {
      const started = real()
      exports.clear()
      const out = await runner.runOnce()
      expect(out?.ok).toBe(false)
      expect(exports.size).toBe(1)
      // One attempt and no verify or state read over the dead link: a few waits of 300 ms, not minutes.
      expect(real() - started).toBeLessThan(10_000)
      const behind = notices.filter((n) => n.title === 'Standby copy is behind')
      expect(behind).toHaveLength(1)
      expect(behind[0].body).toMatch(/could not be read \(its host is out of reach\); the last batch known there is batch 1/)
      await runner.runOnce()
      expect(notices.filter((n) => n.title === 'Standby copy is behind')).toHaveLength(1)
    } finally {
      later.mockRestore()
    }
  }, 60_000)
})
