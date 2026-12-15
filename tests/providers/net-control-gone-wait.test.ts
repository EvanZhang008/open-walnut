/**
 * A net.* request that finds walnut-net's control socket gone waits for the supervisor to start it
 * again (src/providers/net-core-commands.ts CONTROL_GONE_WAIT_MS), asking it to look now, instead of
 * failing at once.
 *
 * 2026-12-15 06:29Z: walnut-net's lease ran out 0.4 s after a wake from a 77-minute sleep, and every
 * forward for 7 s failed with "connect ENOENT .../ctl.sock" (each one a host read as offline) until the
 * next hold tick saw it gone; the new walnut-net was ready 3 s later. At 17:34Z on 12-14, seven
 * forwards in 25 ms failed with ECONNREFUSED while a hung walnut-net was being ended.
 *
 * Real pieces: the commands and the control call, over a real unix socket in a temp dir. The
 * supervisor is a stand-in: told to look, it finds walnut-net gone and starts a new one shortly after.
 *
 * MACHINE SAFETY: one unix socket in this test's own temp dir; no walnut-net, no process.
 */
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createNetCommands, type NetCore } from '../../src/providers/net-core-commands.js'

const PEER = 'a'.repeat(64)
const cleanups: Array<() => void> = []
afterEach(() => { for (const c of cleanups.splice(0).reverse()) c() })

/** A walnut-net that answers every request on `sock` with a forward port. */
function startNet(sock: string): Promise<net.Server> {
  const srv = net.createServer((c) => {
    c.setEncoding('utf8')
    c.on('data', () => c.end(JSON.stringify({ ok: true, port: 4242 }) + '\n'))
    c.on('error', () => {})
  })
  return new Promise((resolve) => srv.listen(sock, () => resolve(srv)))
}

/** The supervisor: walnut-net already gone; a look sees it and starts a new one after `restartMs`. */
function supervisor(sock: string, o: { restartMs: number; comesBack: boolean }) {
  let ready = true
  let looks = 0
  let waiters: Array<(ok: boolean) => void> = []
  const core = {
    control: sock,
    get ready() { return ready },
    waitReady: (ms: number) => ready ? Promise.resolve(true) : new Promise<boolean>((resolve) => {
      if (!o.comesBack) { resolve(false); return }
      const t = setTimeout(() => resolve(false), ms)
      waiters.push((ok) => { clearTimeout(t); resolve(ok) })
    }),
    lookNow: () => {
      looks += 1
      if (!ready || looks > 1) return
      ready = false
      if (!o.comesBack) return
      setTimeout(() => {
        void startNet(sock).then((srv) => {
          cleanups.push(() => srv.close())
          ready = true
          for (const w of waiters.splice(0)) w(true)
        })
      }, o.restartMs)
    },
  }
  return { core: core as unknown as NetCore, looks: () => looks }
}

function tempSock(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wn-ctl-'))
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  return path.join(dir, 'ctl.sock')
}

describe('a request when walnut-net\'s control socket is gone', () => {
  it('waits for the restarted walnut-net and gets its answer', async () => {
    const sock = tempSock()
    const s = supervisor(sock, { restartMs: 300, comesBack: true })
    const commands = createNetCommands(s.core)
    expect(await commands.forward({ to: PEER })).toEqual({ port: 4242 })
    // The supervisor was asked to look now, not left to its next hold.
    expect(s.looks()).toBeGreaterThanOrEqual(1)
  })

  it('a walnut-net that does not come back fails with the socket\'s own error', async () => {
    const sock = tempSock()
    const s = supervisor(sock, { restartMs: 0, comesBack: false })
    await expect(createNetCommands(s.core).forward({ to: PEER })).rejects.toMatchObject({ code: 'ENOENT' })
    expect(s.looks()).toBe(1)
  })
})
