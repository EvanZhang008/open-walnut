/**
 * lookNow on a walnut-net taken over (src/providers/net-adopt.ts) asks only whether its pid is still
 * there. A request that finds the control socket gone calls it every 250 ms (net-core-commands.ts),
 * and so does a network change that got no answer: a walnut-net that is only slow after a wake must
 * never be judged hung by those calls (its end drops every host link). The hold's own looks, holdMs
 * apart, alone count missed hellos.
 *
 * Real pieces: adoptNet against a unix socket that takes requests and never answers (a slow
 * walnut-net). The process table is a stand-in.
 *
 * MACHINE SAFETY: one unix socket in this test's own temp dir; no process is signalled (the stand-in
 * records it).
 */
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { adoptNet, type AdoptIo } from '../../src/providers/net-adopt.js'

const START = { id: 'boot-1:start-1', ms: 1_000 }
const cleanups: Array<() => void> = []
afterEach(() => { for (const c of cleanups.splice(0).reverse()) c() })

/** A walnut-net that takes every request on its socket and answers none; the ops it was asked. */
async function slowNet(): Promise<{ sock: string; ops: string[] }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wn-look-'))
  const sock = path.join(dir, 'ctl.sock')
  const ops: string[] = []
  const srv = net.createServer((c) => {
    c.setEncoding('utf8')
    c.on('data', (d: string) => { try { ops.push(String((JSON.parse(d.trim()) as { op?: unknown }).op)) } catch { ops.push('?') } })
    c.on('error', () => {})
  })
  await new Promise<void>((r) => srv.listen(sock, () => r()))
  cleanups.push(() => { srv.close(); fs.rmSync(dir, { recursive: true, force: true }) })
  return { sock, ops }
}

function io(alive: () => boolean) {
  const looks = { n: 0 }
  const signals: string[] = []
  const stand: AdoptIo = {
    alive: () => alive(),
    startOf: async () => { looks.n += 1; return START },
    signal: (_pid, sig) => { signals.push(sig) },
    sha256: async () => null,
  }
  return { stand, looks, signals }
}

describe('lookNow on a walnut-net taken over', () => {
  it('a slow walnut-net asked many times is never sent a hello or a stop, nor signalled', async () => {
    const { sock, ops } = await slowNet()
    const w = io(() => true)
    const proc = adoptNet({ control: sock, pid: 4242, start: START, holdMs: 60_000, io: w.stand })
    cleanups.push(() => proc.release())
    let exited = false
    proc.on('exit', () => { exited = true })
    for (let i = 0; i < 20; i++) proc.lookNow()
    // Each look read the pid's start, and nothing else.
    await vi.waitFor(() => expect(w.looks.n).toBe(20), { timeout: 5_000, interval: 20 })
    expect(ops).toEqual([])
    expect(w.signals).toEqual([])
    expect(exited).toBe(false)
  })

  it('one whose process is gone is told ended at once, by its pid', async () => {
    const { sock, ops } = await slowNet()
    const w = io(() => false)
    const proc = adoptNet({ control: sock, pid: 4243, start: START, holdMs: 60_000, io: w.stand })
    cleanups.push(() => proc.release())
    const exit = new Promise<string | null>((r) => proc.once('exit', () => r(proc.endedWhy)))
    proc.lookNow()
    expect(await exit).toBe('its process is gone')
    expect(ops).toEqual([])
  })
})
