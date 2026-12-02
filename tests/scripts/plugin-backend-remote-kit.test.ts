import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerMachineRoot, type MachineIO } from '../../scripts/leader-switch/machine-io.js'
import { BeatWatch, assertLive, sampleRunners } from '../../scripts/leader-switch/plugin-backend-remote-kit.js'

const dirs: string[] = []
const undo: Array<() => void> = []
afterEach(() => { for (const u of undo.splice(0)) u(); for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-kit-')); dirs.push(d); return d }
const beat = (file: string, n: number) => fs.writeFileSync(file, JSON.stringify({ pid: 7, gen: 'g', firstAt: 1000, at: 1000 + n, n }))
/** A machine whose every read fails, as an ssh channel that blipped. */
const broken: MachineIO = { where: 'broken', op: () => Promise.reject(new Error('channel closed')) } as unknown as MachineIO

describe('the placed plugin rehearsal\'s heartbeat readers (plugin-backend-remote-kit)', () => {
  it('counts a failed read, a missing file and an unreadable file apart, never as a beat', async () => {
    const dir = tmp()
    const file = path.join(dir, 'beat.json')
    const w = new BeatWatch(file)
    expect(await w.poll()).toBe(false)
    expect(w.missing).toBe(1)
    fs.writeFileSync(file, '{"gen":')
    expect(await w.poll()).toBe(false)
    expect(w.garbled).toBe(1)
    beat(file, 1); await w.poll()
    beat(file, 2)
    expect(await w.poll()).toBe(true)
    expect(w.found).toBe(2)
    const off = tmp()
    undo.push(registerMachineRoot(off, broken))
    const lost = new BeatWatch(path.join(off, 'beat.json'))
    expect(await lost.poll()).toBe(false)
    expect(lost.failures).toBe(1)
  })

  it('a sampling window whose reads failed does not vouch for "never two runners"', async () => {
    const dir = tmp()
    const file = path.join(dir, 'beat.json')
    const off = tmp()
    undo.push(registerMachineRoot(off, broken))
    const there = new BeatWatch(path.join(off, 'beat.json'))
    const sampled = sampleRunners(new BeatWatch(file), there, 20)
    // The baseline read and three samples, each a failed read there.
    await vi.waitFor(() => expect(there.failures).toBeGreaterThanOrEqual(4))
    const r = await sampled.stop()
    expect(r.both).toBe(0)
    expect(r.readFailures).toBeGreaterThan(0)
    expect(r.ok).toBe(false)
    expect(r.said).toMatch(/NOT ENOUGH GOOD READS/)
  })

  it('a window of good reads on both machines is ok, and one whose files were never found is not', async () => {
    const dir = tmp()
    const a = path.join(dir, 'a.json'); const b = path.join(dir, 'b.json')
    beat(a, 1); beat(b, 1)
    const wa = new BeatWatch(a); const wb = new BeatWatch(b)
    const good = sampleRunners(wa, wb, 20)
    for (let i = 2; i < 12; i++) { await new Promise((r) => setTimeout(r, 20)); beat(a, i) }
    const ok = await good.stop()
    expect(ok.ok).toBe(true)
    expect(ok.both).toBe(0)
    const x = new BeatWatch(path.join(dir, 'x.json'))
    const none = sampleRunners(x, new BeatWatch(path.join(dir, 'y.json')), 20)
    await vi.waitFor(() => expect(x.missing).toBeGreaterThanOrEqual(4))
    expect((await none.stop()).ok).toBe(false)
  })

  it('a phase of a scenario past its deadline stops where it stands', () => {
    expect(() => assertLive({ dead: false })).not.toThrow()
    expect(() => assertLive({ dead: true })).toThrow(/deadline/)
  })
})
