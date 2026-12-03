/**
 * The leader's link to a machine as the handover gate reads it (src/core/plugins/backend-machine-link.ts): every row of
 * Walnut's that reaches that machine's daemon, taken together, because the machine's lease counts any socket bound to this
 * Walnut (daemon-standalone.ts heardFrom is per home, not per row). And the guard that the runner reads it so: a new way of
 * building the gate's link that counts one row alone fails here. Fake connections only.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { machineInWalnut, machineLinkOf, machineRows, mergeMachineLinks, type MachineLinkConn } from '../../../src/core/plugins/backend-machine-link.js'
import type { SessionLink } from '../../../src/core/plugins/backend-handover-gate.js'

const conn = (link: SessionLink | null, daemonInstanceId: string | null = null): MachineLinkConn => ({ sessionWriteBound: () => link, daemonInstanceId })

function deps(pool: Record<string, MachineLinkConn>, twins: Record<string, string[]> = {}) {
  return { peek: (k: string) => pool[k] ?? null, twins: (k: string) => twins[k] ?? [], hostKeys: () => Object.keys(pool) }
}

describe('a machine\'s rows taken together', () => {
  it('its own row up: that row, as it is', () => {
    expect(mergeMachineLinks({ open: true, epoch: 3 }, [{ open: false, downSince: 5 }])).toEqual({ open: true, epoch: 3 })
  })

  it('its own row down and another row up: up, through the other row, with its own row\'s epoch', () => {
    expect(mergeMachineLinks({ open: false, downSince: 10, epoch: 4 }, [{ open: true, epoch: 9 }])).toEqual({ open: true, other: true, epoch: 4 })
    // Its own row never came up in this process: up through the other row, no epoch (its views were never asked here).
    expect(mergeMachineLinks(null, [{ open: true }])).toEqual({ open: true, other: true })
  })

  it('every row down: down since the latest of them went down', () => {
    expect(mergeMachineLinks({ open: false, downSince: 10, epoch: 2 }, [{ open: false, downSince: 40 }, null])).toEqual({ open: false, downSince: 40, epoch: 2 })
    expect(mergeMachineLinks(null, [{ open: false, downSince: 7 }])).toEqual({ open: false, downSince: 7 })
  })

  it('no row ever up in this process: nothing known', () => {
    expect(mergeMachineLinks(null, [])).toBeNull()
    expect(mergeMachineLinks(null, [null])).toBeNull()
  })

  it('the rows of one machine: its recorded twins, and any row last up on the same daemon process; never another daemon', () => {
    const pool = {
      clouddev: conn({ open: false, downSince: 1 }, 'daemon-1'),
      newdev: conn({ open: true }, 'daemon-1'),
      olddev: conn({ open: true }, 'daemon-2'),
      found: conn(null),
    }
    expect(machineRows('clouddev', deps(pool))).toEqual(['newdev'])
    expect(machineRows('clouddev', deps(pool, { clouddev: ['found'] }))).toEqual(['found', 'newdev'])
    // A row with no hello yet matches no daemon by instance; only the record names its twins.
    expect(machineRows('found', deps(pool))).toEqual([])
    expect(machineLinkOf('clouddev', deps(pool))).toEqual({ open: true, other: true })
    expect(machineLinkOf('olddev', deps(pool))).toEqual({ open: true })
  })

  it('a row not pooled at all (never dialled here) with a recorded twin that is up: up through the twin', () => {
    expect(machineLinkOf('home-pc', deps({ 'home-pc-ssh': conn({ open: true }, 'd') }, { 'home-pc': ['home-pc-ssh'] }))).toEqual({ open: true, other: true })
  })

  it('one of Walnut\'s while any row of the machine is: a row removed or turned off with its twin still on is still dialled', () => {
    const pool = { 'home-pc-ssh': conn({ open: false, downSince: 1 }, 'd'), 'home-pc': conn({ open: false, downSince: 2 }, 'd'), olddev: conn({ open: true }, 'e') }
    const rows = deps(pool)
    expect(machineInWalnut('home-pc-ssh', rows, (k) => k === 'home-pc')).toBe(true)
    expect(machineInWalnut('home-pc-ssh', rows, (k) => k === 'olddev')).toBe(false)
    // Removed while still pooled: its last daemon process names the row still on.
    expect(machineInWalnut('gone', deps({ gone: conn({ open: false, downSince: 1 }, 'd'), 'home-pc': conn({ open: false, downSince: 2 }, 'd') }), (k) => k === 'home-pc')).toBe(true)
    // Removed and no longer pooled, with no twin recorded for it: nothing names its machine's other row (a known gap).
    expect(machineInWalnut('gone', deps({ 'home-pc': conn({ open: false, downSince: 2 }, 'd') }), (k) => k === 'home-pc')).toBe(false)
  })
})

describe('the runner reads every row of the machine', () => {
  const root = path.resolve(__dirname, '../../../src')
  it('the leader\'s runner builds the gate\'s link with machineLinkOf, and no other file hands the gate a link of one row', () => {
    const runner = fs.readFileSync(path.join(root, 'core/plugins/backend-runner.ts'), 'utf8')
    expect(runner).toMatch(/\blinkOf:\s*\(hostKey\)\s*=>\s*machineLinkOf\(hostKey,/)
    expect(runner).toMatch(/peek:\s*peekDaemonConnection,\s*twins:\s*daemonTwinsOfNow\b/)
    // A machine is one of Walnut's while any row of it is; a drop is delivered by what the daemon took, never by a respec that resolved.
    expect(runner).toMatch(/\binWalnut:\s*\(hostKey\)\s*=>\s*machineInWalnut\(hostKey,/)
    expect(runner).toMatch(/\bdelivered:\s*\(hostKey\)\s*=>\s*hosts\.hostServerBackendsTaken\(hostKey\)/)
    // The hosts are read again at each fresh look also with the experiment off: a lingering runner's wait ends when its machine goes.
    expect(runner).not.toMatch(/placed:\s*\(\)\s*=>\s*\(?\s*off\s*\?/)
    // Every `sessionWriteBound()` read in the source is the connection's own getter or the machine link's read of each row.
    const readers: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.tsx?$/.test(e.name) && /sessionWriteBound\(\)/.test(fs.readFileSync(p, 'utf8'))) readers.push(path.relative(root, p))
      }
    }
    walk(root)
    expect(readers.sort()).toEqual(['core/plugins/backend-machine-link.ts', 'providers/daemon-connection.ts'])
  })
})

describe('the gate, with only another row of the machine up', () => {
  it('no view of the placed row (it never came up in this process) says nothing: the leader never takes the plugin over', async () => {
    const os = await import('node:os')
    const { createHandoverGate } = await import('../../../src/core/plugins/backend-handover-gate.js')
    const { noteBackendNamed, noteBackendHostAsks, _forgetBackendRecordForTesting } = await import('../../../src/core/plugins/backend-record.js')
    _forgetBackendRecordForTesting()
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'machine-link-gate-'))
    try {
      // The machine asks before it starts a plugin again (its record says so): only the link decides here.
      noteBackendNamed('p', 'h', home)
      noteBackendHostAsks('h', true, home)
      let now = 1_000_000
      let link: SessionLink | null = { open: true, other: true }
      const gate = createHandoverGate({ strict: () => true, view: () => undefined, now: () => now, home, specNamed: () => 'p', away: () => true, look: () => {}, linkOf: () => link })
      for (let i = 0; i < 60; i++) { gate.gate(new Map([['p', 'h']])); now += 5_000 }
      expect(gate.fellBack('p')).toBeNull()
      expect(gate.silenceHeld('h')).toBe('link-up')
      // That row goes down too: the silence counts from then, and after the lease and its margin the plugin runs here.
      link = { open: false, downSince: now }
      for (let i = 0; i < 30; i++) { gate.gate(new Map([['p', 'h']])); now += 5_000 }
      expect(gate.fellBack('p')?.kind).toBe('silent')
    } finally {
      _forgetBackendRecordForTesting()
      fs.rmSync(home, { recursive: true, force: true })
    }
  })

  it('the placed row\'s own view (its server switch turned off there, which sends nothing while it is down) is never the machine\'s answer', async () => {
    const os = await import('node:os')
    const { createHandoverGate } = await import('../../../src/core/plugins/backend-handover-gate.js')
    const { noteBackendNamed, noteBackendHostAsks, _forgetBackendRecordForTesting } = await import('../../../src/core/plugins/backend-record.js')
    _forgetBackendRecordForTesting()
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'machine-link-off-'))
    try {
      noteBackendNamed('p', 'h', home)
      noteBackendHostAsks('h', true, home)
      let now = 1_000_000
      for (const phase of ['off', 'unsupported', 'not-eligible'] as const) {
        const gate = createHandoverGate({ strict: () => true, view: () => ({ phase, program: 'replica', server: null }) as never, now: () => now, home, specNamed: () => 'p', away: () => true, look: () => {}, linkOf: () => ({ open: true, other: true }) })
        for (let i = 0; i < 60; i++) { gate.gate(new Map([['p', 'h']])); now += 5_000 }
        expect(gate.fellBack('p'), phase).toBeNull()
        expect(gate.silenceHeld('h'), phase).toBe('link-up')
      }
    } finally {
      _forgetBackendRecordForTesting()
      fs.rmSync(home, { recursive: true, force: true })
    }
  })
})

describe('the gate reads the drop and the stop under every row of the machine', () => {
  it('a stop the machine confirms under its other row (the placed row reports no more) ends the wait; under the placed row alone it never would', async () => {
    const os = await import('node:os')
    const { createHandoverGate } = await import('../../../src/core/plugins/backend-handover-gate.js')
    const { noteBackendNamed, _forgetBackendRecordForTesting } = await import('../../../src/core/plugins/backend-record.js')
    for (const rowsKnown of [true, false]) {
      _forgetBackendRecordForTesting()
      const home = fs.mkdtempSync(path.join(os.tmpdir(), 'machine-rows-stop-'))
      try {
        // Named to the row `h` before a restart; picked back here. The machine's server is set up under its other row `h2`
        // (the keeper), which took a spec without the plugin and then reported it runs none.
        noteBackendNamed('p', 'h', home)
        const views: Record<string, unknown> = {
          h: { phase: 'off', program: 'replica', server: null },
          h2: { phase: 'running', program: 'replica', lastReportAt: 2_000, server: { pluginBackends: {}, pluginBackendsApplied: [] } },
        }
        const gate = createHandoverGate({
          strict: () => true, view: (k) => views[k] as never, now: () => 3_000, home, specNamed: () => '', away: () => true, look: () => {},
          delivered: (k) => (k === 'h2' ? { at: 1_000, asOf: 900, named: [] } : null),
          ...(rowsKnown ? { rowsOf: (k: string) => (k === 'h' ? ['h2'] : ['h']) } : {}),
        })
        gate.gate(new Map())
        expect(gate.stageOf('p'), `rows known: ${rowsKnown}`).toEqual(rowsKnown ? null : expect.objectContaining({ stage: 'confirming' }))
      } finally {
        _forgetBackendRecordForTesting()
        fs.rmSync(home, { recursive: true, force: true })
      }
    }
  })

  it('a spec built from settings read before the plugin was named, answered after: no drop until one built after lands', async () => {
    const os = await import('node:os')
    const { createHandoverGate } = await import('../../../src/core/plugins/backend-handover-gate.js')
    const { _forgetBackendRecordForTesting } = await import('../../../src/core/plugins/backend-record.js')
    _forgetBackendRecordForTesting()
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'machine-asof-'))
    try {
      let now = 1_000
      let taken: { at: number; asOf: number; named: string[] } | null = null
      const fresh = () => ({ phase: 'running', program: 'replica', lastReportAt: now, server: { pluginBackends: {}, pluginBackendsApplied: [] } })
      const gate = createHandoverGate({ strict: () => true, view: () => fresh() as never, now: () => now, home, specNamed: () => '', away: () => true, look: () => {}, delivered: () => taken })
      gate.named('h', new Set(['p']), new Set())
      // Named at 1 000; a configure whose settings were read at 900 (before) is answered at 1 500 without it.
      now = 1_500; taken = { at: 1_500, asOf: 900, named: [] }
      gate.named('h', new Set(), new Set(['p']))
      now = 2_000
      gate.gate(new Map())
      expect(gate.stageOf('p')).toEqual(expect.objectContaining({ stage: 'confirming' }))
      // One built after the drop lands: the next report confirms the stop.
      now = 2_500; taken = { at: 2_500, asOf: 1_600, named: [] }
      now = 3_000
      gate.gate(new Map())
      expect(gate.stageOf('p')).toBeNull()
    } finally {
      _forgetBackendRecordForTesting()
      fs.rmSync(home, { recursive: true, force: true })
    }
  })
})
