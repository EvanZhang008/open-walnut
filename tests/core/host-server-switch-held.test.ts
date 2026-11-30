/**
 * The new leader takes over the host service its switch left on the old machine as it runs (switch-held.ts,
 * manager.ts switchHeld): the old leader's own configure (host-follow.ts configureOldMachineHostService) gives the
 * program it set up, the promotion keeps it as this home's record of that host (keepSwitchService), and the manager
 * sends that same program: the same command, arguments, environment, dirs, port and fallback, so the daemon takes
 * only the new settings and restarts nothing (host-server-core.test.ts: "new settings are taken without a restart").
 * Before this (2026-11-30) the new leader's manager sent its own program at its first connect, and the daemon
 * stopped the switch's service and started another: the relay socket gone a moment, the sessions' door link cut.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHostServerManager } from '../../src/core/host-server/manager.js'
import { keepSwitchService, validSwitchServiceRun, type SwitchServiceRun } from '../../src/core/host-server/switch-held.js'
import { configureOldMachineHostService, OTHER_HOME_CAPABILITY } from '../../src/core/leader/switch/host-follow.js'
import { defaultFollowerBench, TURNED_ON } from '../helpers/host-server-default-bench.js'
import type { HostRecord } from '../../src/core/host-server/manager-types.js'

const b = defaultFollowerBench()
const W = 'cafe0000'.repeat(4)
/** The fields a daemon runs a spec by (host-server-core.ts runKey): equal, it keeps the process. */
const runOf = (s: Record<string, any>) => ({ walnutId: s.walnutId, command: s.command, args: s.args, cwd: s.cwd, env: s.env, log: s.log, port: s.port, fallback: s.fallback ?? null })

/** The old leader's configure on its own daemon (a stand-in that keeps what it was sent), and the service it reports. */
async function switchLeft(dir: string, leaderHome: string): Promise<{ sent: Record<string, any>; service: SwitchServiceRun }> {
  const sent: Array<Record<string, any>> = []
  const home = path.join(dir, 'a-home')
  fs.mkdirSync(home, { recursive: true })
  const r = await configureOldMachineHostService({
    daemon: { hasCapability: (n) => n === OTHER_HOME_CAPABILITY, send: async (cmd, p) => { if (cmd === 'server.configure') sent.push(p.spec as Record<string, any>); return { ok: true, status: { state: 'running' } } } },
    home, leaderHome, walnutId: W, hostKey: 'machine-a', port: 41_777, switchId: 'sw-1', dialLeaderDoor: true,
    dirs: { dataDir: path.join(dir, 'svc', 'data'), logFile: path.join(dir, 'svc', 'logs', 'server.log'), runDir: path.join(dir, 'svc', 'run') },
    program: { command: '/opt/walnut-a/walnut', prefix: [] },
  })
  if (!r.ok || !r.service) throw new Error(r.ok ? 'no service' : r.why)
  return { sent: sent[0]!, service: r.service }
}

describe('the host service a switch left on the old machine', () => {
  it('the old leader\'s configure says the program it set up, a valid run for the ticket', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-held-'))
    try {
      const { sent, service } = await switchLeft(dir, '/b/home')
      expect(validSwitchServiceRun(service)).toBe(true)
      expect({ ...runOf({ ...service, walnutId: W }) }).toEqual(runOf(sent))
      expect(service.settings).toMatchObject({ leaderRelay: true, dialLeaderDoor: true })
      expect(validSwitchServiceRun({ ...service, port: 0 })).toBe(false)
      expect(validSwitchServiceRun({ ...service, args: 'web' })).toBe(false)
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  it('the new leader sends it as it runs: the same program, the switch\'s words in its settings, nothing installed', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-held-'))
    try {
      const leaderHome = path.join(dir, 'b-home')
      const { sent, service } = await switchLeft(dir, leaderHome)
      const stateFile = path.join(leaderHome, 'host-servers.json')
      keepSwitchService(stateFile, 'machine-a', 'sw-1', service)
      b.settings = TURNED_ON
      const m = createHostServerManager(b.deps({
        home: leaderHome, walnutId: async () => W, stateFile,
        // This server's own build is the one the old leader ran (one release on both machines).
        hostFile: { ...b.files(), buildId: async () => ({ id: service.id, version: '0', commit: null }) },
      }))
      const h = b.host('machine-a')
      // A daemon that runs the full replica (every daemon a switch configures: host-server-other-home-v1 came after it).
      h.caps.add('replica-host-v1')
      h.daemonState = 'running'
      await m.connected(h)
      expect(m.view('machine-a').phase).toBe('running')
      expect(h.specs).toHaveLength(1)
      expect(runOf(h.specs[0]!)).toEqual(runOf(sent))
      expect(h.specs[0]!.settings).toMatchObject({ leaderRelay: true, dialLeaderDoor: true, exposeRetry: 0 })
      expect(h.uploads).toEqual([])
      expect(h.calls).not.toContain('launch')
      // Its record keeps it as the switch left it.
      expect((JSON.parse(fs.readFileSync(stateFile, 'utf8')) as Record<string, HostRecord>)['machine-a']).toMatchObject({ publicPort: 41_777, fromSwitch: { switchId: 'sw-1' } })
      // A reconnect sends it again the same way.
      await m.connected(h)
      expect(runOf(h.specs.at(-1)!)).toEqual(runOf(sent))
      m.stop()
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  it('a machine whose one Walnut service is that host service (it runs the sessions and dials the door) keeps it as it runs; with no record the manager sent its own program, a restart of the whole service', async () => {
    for (const kept of [true, false]) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-held-'))
      try {
        const leaderHome = path.join(dir, 'b-home')
        const { sent, service } = await switchLeft(dir, leaderHome)
        const stateFile = path.join(leaderHome, 'host-servers.json')
        if (kept) keepSwitchService(stateFile, 'machine-a', 'sw-1', service)
        b.settings = TURNED_ON
        // Another build of this server than the one the old leader ran: the one service keeps its program anyway.
        const m = createHostServerManager(b.deps({ home: leaderHome, walnutId: async () => W, stateFile }))
        const h = b.host('machine-a')
        h.caps.add('replica-host-v1')
        h.servesAs = () => ({ serves: 'walnut-serve', serviceHome: leaderHome })
        h.daemonState = 'running'
        await m.connected(h)
        if (kept) {
          expect(runOf(h.specs.at(-1)!)).toEqual(runOf(sent))
          expect(h.specs.at(-1)!.settings).toMatchObject({ leaderRelay: true, dialLeaderDoor: true })
          expect(h.uploads).toEqual([])
        } else {
          // The control: what the takeover prevents (host-server-core.ts restarts a spec that runs differently).
          expect(runOf(h.specs.at(-1)!)).not.toEqual(runOf(sent))
          expect(h.specs.at(-1)!.settings).not.toHaveProperty('dialLeaderDoor')
        }
        m.stop()
      } finally { fs.rmSync(dir, { recursive: true, force: true }) }
    }
  })

  it('another build of this server waits for its quiet window as any held build does; Retry installs it and the record is this server\'s own', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-held-'))
    try {
      const leaderHome = path.join(dir, 'b-home')
      const { sent, service } = await switchLeft(dir, leaderHome)
      const stateFile = path.join(leaderHome, 'host-servers.json')
      keepSwitchService(stateFile, 'machine-a', 'sw-1', { ...service, id: '0.6.6-old1234' })
      b.settings = TURNED_ON
      const m = createHostServerManager(b.deps({ home: leaderHome, walnutId: async () => W, stateFile, servingSince: Date.now(), updateQuietMs: 3_600_000 }))
      const h = b.host('machine-a')
      // A daemon that runs the full replica (every daemon a switch configures: host-server-other-home-v1 came after it).
      h.caps.add('replica-host-v1')
      h.daemonState = 'running'
      h.reportBuild = { version: '0.6.6', commit: 'old1234' }
      await m.connected(h)
      expect(runOf(h.specs.at(-1)!)).toEqual(runOf(sent))
      expect(h.uploads).toEqual([])
      await m.reconcile('machine-a', { retry: true })
      expect(h.specs.at(-1)!.command).not.toBe('/opt/walnut-a/walnut')
      expect(h.uploads.length).toBeGreaterThan(0)
      const rec = (JSON.parse(fs.readFileSync(stateFile, 'utf8')) as Record<string, HostRecord>)['machine-a']!
      expect(rec.fromSwitch).toBeUndefined()
      expect(rec.working?.id).toBe('0.6.7-abc1234')
      // The switch's words went with its program.
      expect(h.specs.at(-1)!.settings).not.toHaveProperty('leaderRelay')
      m.stop()
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })
})
