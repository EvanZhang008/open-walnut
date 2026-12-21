/**
 * Guard: the trigger clock's tick never writes a file on the event loop, and a stop writes what is
 * still queued.
 *
 * The incident (2026-12-09, the Mac's production logs and stall profiles): the two largest holds of
 * the server's event loop that day were the trigger tick's state writes, 6.6 s for 8 state files at
 * 03:03Z and 7.3 s for 11 at 10:24:08Z, 98% of the samples in writeFileSync/renameSync inside
 * persistTriggerState (daemon-trigger-store.ts) called from tickTriggers (daemon-trigger-runs.ts).
 * The kernel made opens and renames slow (a nearly full disk, swap, security agents); Walnut cannot
 * change that, so its loop must not wait on them. The writes now go through state-file-writer-core.ts.
 *
 * Here every async rename of node:fs waits at a gate (a disk that has not answered yet), and every
 * synchronous write under the test's dir is counted. On the code before the fix the tick wrote
 * synchronously, so the file was on disk when the tick returned and the count was not zero.
 */
import { describe, it, expect, afterAll, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as triggerCheck from '../../src/providers/trigger-check-core.js'
import * as triggerEnvelope from '../../src/providers/trigger-envelope-core.js'
import * as triggerClock from '../../src/providers/trigger-clock-core.js'
import * as clockSchedule from '../../src/providers/clock-schedule-core.js'
import { createWalnutScope } from '../../src/providers/walnut-scope-core.js'
import { createDaemonTriggerStore, type TriggerSocket } from '../../src/providers/daemon-trigger-store.js'
import { createDaemonTriggerRuns } from '../../src/providers/daemon-trigger-runs.js'
import type { HostTriggerJudge } from '../../src/providers/daemon-module-deps.js'
import type { TriggerDef } from '../../src/providers/trigger-check-core.js'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-trigger-offloop-'))
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))
afterEach(() => { vi.restoreAllMocks() })
let n = 0

const judge = { ...triggerCheck, ...triggerEnvelope, ...triggerClock, ...clockSchedule } as unknown as HostTriggerJudge
const HOME = '/fixture/walnut-home'

/** node:fs as a slow disk sees it, for files under `dir`: async renames wait at a gate; sync writes are counted. */
function slowDisk(dir: string) {
  let open: () => void = () => {}
  const gate = new Promise<void>((r) => { open = r })
  const syncWrites: string[] = []
  const held: string[] = []
  const under = (p: unknown) => String(p).startsWith(dir)
  for (const name of ['writeFileSync', 'renameSync', 'utimesSync', 'appendFileSync'] as const) {
    const real = fs[name] as (...a: unknown[]) => unknown
    vi.spyOn(fs, name).mockImplementation(((...a: unknown[]) => { if (under(a[0])) syncWrites.push(`${name} ${path.basename(String(a[a.length > 1 && name === 'renameSync' ? 1 : 0]))}`); return real.apply(fs, a) }) as never)
  }
  const realRename = fs.promises.rename.bind(fs.promises)
  vi.spyOn(fs.promises, 'rename').mockImplementation(async (a, b) => { if (under(b)) { held.push(String(b)); await gate }; return realRename(a, b) })
  // atGate: the tick's write has made its temp file and is waiting for the disk to answer the rename.
  return { syncWrites, release: () => open(), atGate: (n = 1) => vi.waitFor(() => expect(held).toHaveLength(n)) }
}

function rig() {
  const dir = path.join(root, `case-${++n}`)
  fs.mkdirSync(dir)
  const stateDir = path.join(dir, 'state')
  const ws: TriggerSocket = { data: { triggerScope: HOME } }
  const sent: Array<Record<string, unknown>> = []
  const store = createDaemonTriggerStore<TriggerSocket>({
    judge,
    daemonEnv: { WALNUT_TRIGGER_STATE_DIR: stateDir } as never,
    DAEMON_DIR: dir, HOME_DIR: dir, SERVICE_MODE: false, DAEMON_STATE_DIR: undefined, IS_PROD_DAEMON_DIR: false,
    walnutScope: createWalnutScope({ path, keyOf: (h) => Buffer.from(h).toString('hex').slice(0, 16) }),
    gatewayClientHomes: new WeakMap(), wsClients: new Set([ws]), isServerClient: () => true,
    sendEvent: (_ws, ev, fields) => { sent.push({ ev, ...fields }) },
    logMsg: () => {},
  })
  let tick: (() => void) | null = null
  const runs = createDaemonTriggerRuns({
    judge, daemonEnv: {} as never, triggerStore: store, demoQuiesce: { fenced: false },
    childUse: {} as never, checkCallers: triggerCheck.createCheckCallers(), GATEWAY_SOCK_PATH: '/fixture/sock', GATEWAY_SHIM_DIR: '/fixture/shim',
    followerTriggers: { deliver: async () => ({ ok: false, reason: 'no session' }) } as never,
    clockHostStart: { start: async () => ({ ok: false }) } as never,
    setInterval: ((fn: () => void) => { tick = fn; return 1 }) as never,
    clearInterval: (() => {}) as never,
    machineRecord: () => ({ sleeps: [] }), noteMachineClocks: () => {}, hostLoad: () => undefined,
    logMsg: () => {},
  })
  runs.startTriggers()
  return { dir, stateDir, ws, store, runs, sent, tick: () => tick!() }
}

/** A clock routine (no script to spawn) whose slot is due now. */
function dueClock(r: ReturnType<typeof rig>, id: string) {
  const now = Date.now()
  const def: TriggerDef = { id, name: 'Due clock', everyMs: 60_000, clock: { fromMs: now - 120_000, schedule: { kind: 'every', everyMs: 60_000, anchorMs: now - 120_000 } } } as TriggerDef
  const entry = r.runs.newArmedTrigger(HOME, def, judge.emptyHostState(now), now, 0, { keepSlot: false })
  entry.nextRunAtMs = now - 1
  r.store.armedTriggers.set(r.store.triggerKey(HOME, id), entry)
  r.store.triggerScopeOf(HOME).configured = [def]
  return entry
}

describe('the trigger tick writes no file on the event loop', () => {
  it('a due clock fires: the tick returns before its state is on disk, with no synchronous write; the fire waits for the write', async () => {
    const r = rig()
    const disk = slowDisk(r.dir)
    const entry = dueClock(r, 'clock-one')
    const file = r.store.triggerStatePath(HOME, 'clock-one')

    r.tick()
    await disk.atGate()
    expect(disk.syncWrites, 'the tick wrote synchronously on the event loop').toEqual([])
    expect(fs.existsSync(file), 'the tick waited for the disk').toBe(false)
    expect(entry.state.pendingFires).toHaveLength(1)
    // Reads see the newest state while it is still being written.
    expect(r.store.readTriggerState(HOME, 'clock-one', Date.now()).pendingFires.map((f) => f.seq)).toEqual([entry.state.pendingFires[0]!.seq])
    // Write-ahead: the fire is not on the wire before the state that holds it is on disk.
    expect(r.sent.filter((e) => e.ev === 'trigger.fired')).toEqual([])

    disk.release()
    await r.store.triggerWritesLanded()
    await vi.waitFor(() => expect(r.sent.some((e) => e.ev === 'trigger.fired')).toBe(true))
    const onDisk = JSON.parse(fs.readFileSync(file, 'utf8')) as { pendingFires: Array<{ seq: number }> }
    expect(onDisk.pendingFires.map((f) => f.seq)).toEqual([entry.state.pendingFires[0]!.seq])
    expect(r.sent.filter((e) => e.ev === 'trigger.fired').map((e) => e.seq)).toEqual([entry.state.pendingFires[0]!.seq])
    expect(disk.syncWrites).toEqual([])
  })

  it('a re-arm while the fire is still being written: no replay sends it early; it goes once, from the new holder, after the write', async () => {
    const r = rig()
    const disk = slowDisk(r.dir)
    const old = dueClock(r, 'clock-rearm')
    r.tick()
    await disk.atGate()
    const seq = old.state.pendingFires[0]!.seq
    // A push that briefly dropped the trigger and brought it back: a new entry, armed from the unsaved state.
    const key = r.store.triggerKey(HOME, 'clock-rearm')
    r.store.armedTriggers.delete(key)
    const again = r.runs.newArmedTrigger(HOME, old.def, r.store.readTriggerState(HOME, 'clock-rearm', Date.now()), Date.now(), Number.POSITIVE_INFINITY, { keepSlot: false })
    again.nextRunAtMs = Number.POSITIVE_INFINITY
    r.store.armedTriggers.set(key, again)
    expect(again.state.pendingFires.map((f) => f.seq)).toEqual([seq])
    // The next tick's replay holds it back: its state is not on disk yet.
    // The replay runs inside the tick itself, so nothing is left to wait for before this check.
    r.tick()
    expect(r.sent.filter((e) => e.ev === 'trigger.fired')).toEqual([])
    disk.release()
    await r.store.triggerWritesLanded()
    await vi.waitFor(() => expect(r.sent.some((e) => e.ev === 'trigger.fired')).toBe(true))
    expect(r.sent.filter((e) => e.ev === 'trigger.fired').map((e) => e.seq)).toEqual([seq])
  })

  it('the 12-09 shape: a tick that settles 11 kept check reports queues their 11 writes and returns', async () => {
    const r = rig()
    const disk = slowDisk(r.dir)
    const ids = Array.from({ length: 11 }, (_, i) => `settle-${i}`)
    const atMs = Date.now() - 5_000
    for (const id of ids) {
      const entry = r.runs.newArmedTrigger(HOME, { id, name: id, everyMs: 600_000, check: { run: 'true', timeoutSeconds: 10 } } as TriggerDef, judge.emptyHostState(Date.now()), Date.now(), Number.POSITIVE_INFINITY, { keepSlot: false })
      entry.state.unsentChecks = [{ type: 'trigger.checked', id, atMs, outcome: 'quiet', durationMs: 1 } as never]
      entry.checksOnWire = new Map([[atMs, { sentAt: atMs, to: [r.ws] }]])
      r.store.armedTriggers.set(r.store.triggerKey(HOME, id), entry)
    }
    // The socket the reports went on answered a later ping: the tick drops them from each file.
    r.ws.data!.readThroughAt = Date.now()
    r.tick()
    expect(disk.syncWrites).toEqual([])
    for (const id of ids) expect(fs.existsSync(r.store.triggerStatePath(HOME, id))).toBe(false)
    disk.release()
    await r.store.triggerWritesLanded()
    for (const id of ids) {
      const saved = JSON.parse(fs.readFileSync(r.store.triggerStatePath(HOME, id), 'utf8')) as { unsentChecks?: unknown[] }
      expect(saved.unsentChecks).toBeUndefined()
    }
  })
})

describe('a stop writes what is still queued', () => {
  it('state written before the stop is on disk after it, and the write still in flight never lands over it', async () => {
    const r = rig()
    const disk = slowDisk(r.dir)
    const entry = dueClock(r, 'clock-stop')
    const file = r.store.triggerStatePath(HOME, 'clock-stop')
    r.tick()
    await disk.atGate()
    expect(fs.existsSync(file)).toBe(false)

    // The runtime's stop (daemon-standalone.ts cleanup): the clock stops, then the queued writes go now.
    r.runs.stopTriggers()
    expect(r.store.flushTriggerWrites()).toBeGreaterThan(0)
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { pendingFires: Array<{ seq: number }>; epoch: string }
    expect(saved.epoch).toBe(entry.state.epoch)
    expect(saved.pendingFires.map((f) => f.seq)).toEqual(entry.state.pendingFires.map((f) => f.seq))
    // A stopping daemon sends nothing it saved at the stop: the next daemon replays it.
    // The save answered at the stop: the fire's callback has run once the fire is no longer marked as being saved.
    await vi.waitFor(() => expect(r.store.fireBeingSaved(HOME, 'clock-stop', entry.state.pendingFires[0]!.seq)).toBe(false))
    expect(r.sent.filter((e) => e.ev === 'trigger.fired')).toEqual([])

    // The disk answers the async write now: given up for the synchronous one, it moves nothing.
    disk.release()
    await vi.waitFor(() => expect(r.store.pendingTriggerWrites()).toBe(0))
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(saved)
    expect(fs.readdirSync(path.dirname(file)).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })

  it('the runtime flushes the trigger files at its stop, at exit and in saveNow, only while the dir is its own', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/providers/daemon-standalone.ts'), 'utf8')
    const at = src.indexOf('function cleanup(')
    const cleanup = src.slice(at, src.indexOf('\n}\n', at))
    expect(cleanup.indexOf('triggerRuns.stopTriggers()')).toBeGreaterThan(-1)
    expect(cleanup).toMatch(/if \(ownsFiles\) \{\s*\n\s*try \{\s*\n\s*const flushed = flushTriggerWrites\(\)/)
    expect(cleanup.indexOf('flushTriggerWrites()')).toBeGreaterThan(cleanup.indexOf('triggerRuns.stopTriggers()'))
    expect(src).toMatch(/options\.onExitFlush\?\.\(\(\) => \{ try \{ if \(triggerWritesOurs\) flushTriggerWrites\(\) \}/)
    // A zombie (the dir is its successor's) writes none of it, now or at exit.
    expect(cleanup).toMatch(/\} else \{[\s\S]*?triggerWritesOurs = false[\s\S]*?abandonTriggerWrites\(\)/)
    const save = src.slice(src.indexOf('saveNow: () => {'), src.indexOf('requestStop:'))
    expect(save).toContain('if (triggerWritesOurs) { try { flushTriggerWrites() }')
  })
})
