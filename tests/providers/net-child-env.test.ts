/**
 * walnut-net's congestion controller as the Walnut server starts it (net-config-core.ts
 * netChildEnv, net-core.ts spawn). walnut-net 0.3.1 ran BBR on every path unless its
 * environment said `WALNUT_NET_CC=cubic`, and BBR collapsed the Mac's reads of a dev host over
 * the relay (2026-12-10: 0.35 to 3.2 MB/s before, 130 to 290 KB/s after). The server passes
 * Cubic on unless the user named a controller, so a host still on 0.3.1 runs Cubic too.
 *
 * No walnut-net is needed: the spawn is a stand-in that records what it was given.
 */
import { afterAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, type SpawnOptions } from 'node:child_process'
import { createNetSupervisor } from '../../src/providers/net-core.js'
import { netChildEnv } from '../../src/providers/net-config-core.js'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wn-net-env-')))
afterAll(() => { if (root.includes('wn-net-env-')) fs.rmSync(root, { recursive: true, force: true }) })

describe('walnut-net congestion controller', () => {
  it('is Cubic unless the environment names one, and a named one is passed on as it is', () => {
    expect(netChildEnv({ PATH: '/bin' })).toEqual({ PATH: '/bin', WALNUT_NET_CC: 'cubic' })
    expect(netChildEnv({ WALNUT_NET_CC: '  ' }).WALNUT_NET_CC).toBe('cubic')
    expect(netChildEnv({ WALNUT_NET_CC: 'bbr' }).WALNUT_NET_CC).toBe('bbr')
    expect(netChildEnv({ WALNUT_NET_CC: 'cubic' }).WALNUT_NET_CC).toBe('cubic')
    // The server's own environment is never changed.
    const own: NodeJS.ProcessEnv = { HOME: '/h' }
    netChildEnv(own)
    expect(own).toEqual({ HOME: '/h' })
  })

  it('the walnut-net the server starts gets it, the rest of the environment with it', async () => {
    const dir = path.join(root, 'spawned')
    const stateDir = path.join(dir, 'net')
    fs.mkdirSync(stateDir, { recursive: true })
    const portFile = path.join(dir, 'daemon.port')
    fs.writeFileSync(portFile, '1\n')
    // A config on disk: the supervisor starts walnut-net on it.
    fs.writeFileSync(path.join(stateDir, 'config.json'), '{}\n')
    const seen: SpawnOptions[] = []
    const stand = ((_cmd: string, args: readonly string[], o: SpawnOptions) => {
      if (args[0] === 'run') seen.push(o)
      return spawn('sleep', ['30'], o)
    }) as unknown as typeof spawn
    const had = process.env.WALNUT_NET_CC
    delete process.env.WALNUT_NET_CC
    const s = createNetSupervisor({ spawn: stand, stateDir, portFile, bin: () => '/bin/false' })
    try {
      s.start()
      const end = Date.now() + 10_000
      while (seen.length === 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 50))
      expect(seen.length).toBeGreaterThan(0)
      expect(seen[0].env?.WALNUT_NET_CC).toBe('cubic')
      expect(seen[0].env?.PATH).toBe(process.env.PATH)
    } finally {
      await s.stop()
      if (had === undefined) delete process.env.WALNUT_NET_CC
      else process.env.WALNUT_NET_CC = had
    }
  }, 30_000)
})
