/**
 * The daemon's sweep of what still works in a data home a leader switch handed over (daemon-handed-over-sweep.ts):
 * only a home that reads as handed over, one read per working folder, a failed stop counted out and logged, a pass
 * already running joined. The real runtimes (both daemon twins, a CLI and an ACP worker that outlived their runtime)
 * are in leader-switch-home-stop-twins-e2e.test.ts. The ratchet below: every kind of process the spawn guard refuses
 * in a marked home is one the sweep lists.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createHandedOverSweep, type HandedOverSweepDeps } from '../../src/providers/daemon-handed-over-sweep.js'
import { createDaemonSessionStop } from '../../src/providers/daemon-session-stop.js'
import { DaemonSessionGate } from '../../src/providers/daemon-cron-controller.js'

const REPO = path.resolve(__dirname, '../..')

function world(o: { live: ReturnType<HandedOverSweepDeps['live']>; marked: Record<string, string>; fail?: string[]; holdStop?: Promise<void> }) {
  const reads: string[] = []
  const stops: string[] = []
  const logs: Array<{ level: string; msg: string; data?: Record<string, unknown> }> = []
  const sweep = createHandedOverSweep({
    live: () => o.live,
    handedOverAt: async (cwd) => {
      reads.push(cwd)
      const home = Object.keys(o.marked).find((h) => cwd === h || cwd.startsWith(h + '/'))
      return home ? { home, to: o.marked[home], switchId: 'takeover-r3' } : null
    },
    stop: async (sid, _kind, _pid, stillMarked) => {
      stops.push(sid)
      await o.holdStop
      if (!(await stillMarked())) return { ok: false, left: true, detail: 'the home is no longer marked handed over' }
      return o.fail?.includes(sid) ? { ok: false, detail: 'stop: process did not exit after SIGTERM' } : { ok: true, detail: 'stopped' }
    },
    logMsg: (level, msg, data) => { logs.push({ level, msg, ...(data ? { data } : {}) }) },
  })
  return { sweep, reads, stops, logs }
}

describe('the handed-over sweep', () => {
  it('ends only what works in a handed-over home, reads each folder once, counts a failed stop out', async () => {
    const w = world({
      live: [
        { sid: 's-home', kind: 'claude', cwd: '/w/data', pid: 101 },
        { sid: 's-sub', kind: 'acp', cwd: '/w/data/plugins/x', pid: 102 },
        { sid: 's-home-2', kind: 'claude', cwd: '/w/data', pid: 103 },
        { sid: 's-next-door', kind: 'claude', cwd: '/w/data-c', pid: 104 },
        { sid: 's-no-cwd', kind: 'claude', cwd: '', pid: 105 },
      ],
      marked: { '/w/data': 'machine-b' },
      fail: ['s-home-2'],
    })
    expect(await w.sweep.sweep()).toBe(2)
    expect(w.stops).toEqual(['s-home', 's-sub', 's-home-2'])
    // One read per folder, and the stop's own read again right before each stop.
    expect(w.reads).toEqual(['/w/data', '/w/data', '/w/data/plugins/x', '/w/data/plugins/x', '/w/data', '/w/data-c'])
    const failed = w.logs.find((l) => l.data?.sid === 's-home-2' && l.level === 'warn' && /could not be ended/.test(l.msg))
    expect(failed?.data).toMatchObject({ home: '/w/data', detail: 'stop: process did not exit after SIGTERM' })
    expect(w.logs.find((l) => /still works/.test(l.msg) && l.data?.sid === 's-home')?.data).toMatchObject({ to: 'machine-b', switchId: 'takeover-r3', pid: 101 })
  })

  it('a host with no handed-over home stops nothing', async () => {
    const w = world({ live: [{ sid: 's1', kind: 'claude', cwd: '/w/a', pid: 7 }], marked: {} })
    expect(await w.sweep.sweep()).toBe(0)
    expect(w.stops).toEqual([])
    expect(w.logs).toEqual([])
  })

  it('a home no longer marked when its stop comes (the switch back) is left as it is, logged without a warning', async () => {
    const marked: Record<string, string> = { '/w/data': 'machine-b' }
    const w = world({ live: [{ sid: 's1', kind: 'claude', cwd: '/w/data', pid: 7 }], marked })
    const reads = w.reads
    const orig = reads.push.bind(reads)
    // The marker goes after the sweep's own read: the stop's read right before it (the second) finds none.
    reads.push = (...items: string[]) => { const n = orig(...items); if (reads.length === 2) delete marked['/w/data']; return n }
    expect(await w.sweep.sweep()).toBe(0)
    expect(w.logs.find((l) => /left as it is/.test(l.msg))).toMatchObject({ level: 'info', data: { sid: 's1', detail: 'the home is no longer marked handed over' } })
    expect(w.logs.some((l) => l.level === 'warn' && /could not be ended/.test(l.msg))).toBe(false)
  })

  it('a closing daemon starts no stop', async () => {
    let closed = false
    const stops: string[] = []
    const sweep = createHandedOverSweep({
      live: () => [{ sid: 's1', kind: 'claude', cwd: '/w/data', pid: 7 }, { sid: 's2', kind: 'claude', cwd: '/w/data', pid: 8 }],
      handedOverAt: async (cwd) => ({ home: cwd, switchId: 'takeover-r3' }),
      stop: async (sid) => { stops.push(sid); closed = true; return { ok: true, detail: 'stopped' } },
      closed: () => closed,
      logMsg: () => {},
    })
    expect(await sweep.sweep()).toBe(1)
    expect(stops).toEqual(['s1'])
    expect(await sweep.sweep()).toBe(0)
  })

  it('a pass already running is joined, never doubled', async () => {
    let release!: () => void
    const holdStop = new Promise<void>((r) => { release = r })
    const w = world({ live: [{ sid: 's1', kind: 'claude', cwd: '/w/data', pid: 7 }], marked: { '/w/data': 'machine-b' }, holdStop })
    const a = w.sweep.sweep()
    const b = w.sweep.sweep()
    release()
    expect(await a).toBe(1)
    expect(await b).toBe(1)
    expect(w.stops).toEqual(['s1'])
    // The next pass runs again (a stop that failed is tried there).
    expect(await w.sweep.sweep()).toBe(1)
    expect(w.stops).toEqual(['s1', 's1'])
  })
})

describe('the daemon\'s own stop of one (stopInHandedOverHome): nothing changes unless both checks hold under the gate', () => {
  // Only what stopInHandedOverHome touches before the process stop; a signal would throw (none may be sent here).
  function stopOf(o: { pid: number }) {
    const disabled: string[] = []
    const versions = new Map<string, number>()
    const signals: string[] = []
    const sessions = new Map([['s1', { pid: o.pid, state: 'running', cwd: '/w/data' }]])
    const stop = createDaemonSessionStop({
      sessions, sessionStartGate: new DaemonSessionGate(), sessionStopVersions: versions,
      cronRuntime: () => ({ get: () => ({ enabled: true }), disable: async (sid: string) => { disabled.push(sid) } }),
      acp: { heldBy: () => null, acpStop: async () => { throw new Error('no acp here') } },
      killProcessGroup: (pid: number, sig: string) => { signals.push(`${pid}:${sig}`); throw new Error('no signal in this test') },
      logMsg: () => {}, sendOk: () => {}, sendError: () => {}, wsId: () => 0, setTimeout,
    } as unknown as Parameters<typeof createDaemonSessionStop>[0])
    return { stop, disabled, versions, signals, sessions }
  }

  it('a home no longer marked by the time the gate runs: no version raised, supervision untouched, no signal', async () => {
    const t = stopOf({ pid: 4242 })
    let reads = 0
    // The sweep read the home as marked; by the time the gate runs, the switch back removed the marker.
    const r = await t.stop.stopInHandedOverHome('s1', 'claude', 4242, async () => { reads++; return false })
    expect(r).toEqual({ ok: false, left: true, detail: 'the home is no longer marked handed over' })
    expect(reads).toBe(1)
    expect(t.disabled).toEqual([])
    expect(t.versions.get('s1')).toBeUndefined()
    expect(t.signals).toEqual([])
  })

  it('another process runs the session now: left alone, nothing changed', async () => {
    const t = stopOf({ pid: 4242 })
    const r = await t.stop.stopInHandedOverHome('s1', 'claude', 1111, async () => true)
    expect(r).toMatchObject({ ok: false, left: true })
    expect(t.disabled).toEqual([])
    expect(t.versions.get('s1')).toBeUndefined()
  })
})

describe('ratchet: every start the spawn guard refuses in a marked home is a kind the sweep lists', () => {
  // The module that starts it, and the kind the daemon's sweep lists it as (daemon-standalone.ts handedOverSweep).
  const STARTERS: Record<string, 'claude' | 'acp' | 'the sweep'> = {
    'src/providers/daemon-session-start.ts': 'claude',
    'src/providers/acp-daemon.ts': 'acp',
    'src/providers/daemon-standalone.ts': 'the sweep',
  }

  function callers(dir: string): string[] {
    const out: string[] = []
    for (const e of fs.readdirSync(path.join(REPO, dir), { withFileTypes: true })) {
      const rel = path.join(dir, e.name)
      if (e.isDirectory()) out.push(...callers(rel))
      else if (/\.tsx?$/.test(e.name) && /\bhandedOverHomeAt\(/.test(fs.readFileSync(path.join(REPO, rel), 'utf8'))) out.push(rel)
    }
    return out
  }

  it('each caller of handedOverHomeAt is known, and the sweep lists each kind', () => {
    const found = callers('src').filter((f) => f !== 'src/lib/leader-home-gate.ts').sort()
    // A new caller is a new kind of process refused in a marked home: list it in the sweep's `live` and here.
    expect(found).toEqual(Object.keys(STARTERS).sort())
    const daemon = fs.readFileSync(path.join(REPO, 'src/providers/daemon-standalone.ts'), 'utf8')
    const at = daemon.indexOf('const handedOverSweep = createHandedOverSweep(')
    expect(at).toBeGreaterThan(0)
    const wiring = daemon.slice(at, daemon.indexOf('\n})\n', at))
    for (const kind of new Set(Object.values(STARTERS).filter((k) => k !== 'the sweep'))) expect(wiring).toContain(`kind: '${kind}' as const`)
  })
})
