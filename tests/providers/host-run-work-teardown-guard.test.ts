/**
 * A host-run session's work that runs on after the call that started it (a send's task side once
 * the host took the lines, a start's task link after its answer) ends before a test's teardown
 * removes the store (tests/helpers/background-work.ts), and so does a runner's drain nobody awaits
 * (claude-code-session.ts, after an ACP attach or a worker's death: src/lib/kept-work.ts).
 *
 * 2026-12-15, host-judged-send-attachments.test.ts in a container batch at load 79: the first test's
 * send handed its line to the fake host and ended; its task side (noteHostSessionSend) opened
 * sessions.sqlite while probeTeardown removed the folder ("session-db open failed ... disk I/O
 * error", "the task side of a send failed"), and the next test's setup failed with "The legacy
 * session history could not be read (disk I/O error)".
 *
 * The class: every test file that hands lines to a fake leader side and removes its store between
 * tests, waits for that work in its teardown, through probeTeardown (which does) or settleBackgroundWork;
 * no SessionRunner timer or next-turn callback starts a drain outside armKept; and a store that
 * fails to open as its folder goes fails the test (tests/setup/store-open-late.ts).
 *
 * 2026-12-15, the drain: host-resume-acp-attach.test.ts and acp-attach-mount-runner.test.ts logged
 * "session-db open failed ... disk I/O error" right after "acp: re-attached session from record":
 * with the drain held 300 ms, it read the store after probeTeardown removed it in every attach case.
 *
 * 2026-12-16, a land's guard run: a session's record write nobody awaits (saveLifecyclePid, set off
 * by a `started` frame) loaded the tracker after user-line-marker-rows.test.ts's test ended and
 * opened sessions.sqlite as its teardown removed the folder. Such writes are kept running
 * (keepStoreWork, src/lib/kept-work.ts; trackerLater in claude-code-session.ts), and every test
 * file that drives a session waits for kept work in a hook before it removes anything there
 * (endKeptWork, settleBackgroundWork or probeTeardown). The scans: tests/helpers/kept-work-scan.ts.
 */
import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-host-run-work-teardown-guard'))

import { WALNUT_HOME } from '../../src/constants.js'
import { probeSetup, probeTeardown, SID } from '../helpers/runner-probe-harness.js'
import { inOrder } from '../../src/providers/host-judged-send.js'
import { armKept, armWait, keptWork, storeWork } from '../../src/lib/kept-work.js'
import { noteStoreOpenFailure } from '../../src/lib/store-open-failures.js'
import { createStaleBuildSweep } from '../../src/core/sessions/stale-build-sweep.js'
import { ClaudeCodeSession, SessionRunner } from '../../src/providers/claude-code-session.js'
import { endKeptWork } from '../helpers/end-kept-work.js'
import { expectStoreOpenFailures, lateStoreOpens, storeOpenSeq } from '../helpers/store-open-failures.js'
import { bareRecordWrites, bareSessionStoreWork, linedStoreWork, removesInTeardown, unheldTrackerLaterCalls, unwaitedRemovals } from '../helpers/kept-work-scan.js'

const open = (ms: number) => new Promise<'open'>((r) => setTimeout(() => r('open'), ms))

function testFiles(repo: string): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) { walk(full); continue }
      if (entry.name.endsWith('.test.ts')) out.set(path.relative(repo, full).split(path.sep).join('/'), fs.readFileSync(full, 'utf8'))
    }
  }
  walk(path.join(repo, 'tests'))
  return out
}

/** Installs a fake leader side (anything but null), so lines go to a host through host-judged-send.ts. */
const FAKE_SIDE = /_setActiveLeaderSideForTesting\(\s*(?!null\s*\))\S/
/** Removes its store between tests: the harness teardown, or a removal of WALNUT_HOME in a test hook. */
const REMOVES_STORE_PER_TEST = (text: string) => /\bprobeTeardown\(/.test(text) || (/\b(?:beforeEach|afterEach)\(/.test(text) && /\brm\(\s*WALNUT_HOME\b/.test(text))
const WAITS = /\b(?:probeTeardown|settleBackgroundWork)\(/
function srcFiles(repo: string): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) { walk(full); continue }
      if (entry.name.endsWith('.ts')) out.set(path.relative(repo, full).split(path.sep).join('/'), fs.readFileSync(full, 'utf8'))
    }
  }
  walk(path.join(repo, 'src'))
  return out
}

/**
 * A host slice push on a link with no daemon behind it: its read (buildChangedHostSlice), the
 * leader's configure after its rounds and the handover before one each held or counted, and the
 * end of its rounds (where it clears its in-flight mark) awaited. Every wait is on the push's own
 * steps, never a clock.
 */
async function slicePushRig(opts: { connected?: boolean } = {}) {
  const hostSlice = await import('../../src/core/host-slice.js')
  vi.spyOn(hostSlice, 'ensureHostSliceSync').mockImplementation(() => {})
  let release: () => void = () => {}
  let gate = Promise.resolve()
  let hold = false
  let builds = 0
  let onBuild: () => void = () => {}
  vi.spyOn(hostSlice, 'buildChangedHostSlice').mockImplementation(async () => {
    builds++
    onBuild()
    if (hold) { hold = false; await gate }
    return null
  })
  const handovers = await import('../../src/core/offline-handover.js')
  let handover: Promise<never> | undefined
  let onHandover: () => void = () => {}
  const { DaemonConnection } = await import('../../src/providers/daemon-connection.js')
  const conn = new DaemonConnection('__local__', null)
  let named = 0
  let configured = 0
  let configureGate: Promise<void> = Promise.resolve()
  let onConfigure: () => void = () => {}
  // No handover due (a new link's first round has one) and the replica already pushed: a round goes
  // straight to its read, and after its rounds only the leader's configure runs.
  Object.assign(conn, {
    offlineDrainDue: false,
    replicaPushed: true,
    _connected: opts.connected === true,
    hasCapability: (c: string) => c === 'offline-host-v1',
    daemonNames: async () => { named++; return { keeper: 'mac', aliases: [] } },
    handoverConnection: async () => ({}),
    configureLeaderOnce: async () => { configured++; onConfigure(); await configureGate; return true },
  })
  let inFlight = false
  let onIdle: () => void = () => {}
  Object.defineProperty(conn, 'hostSlicePushInFlight', {
    configurable: true,
    get: () => inFlight,
    set: (v: boolean) => { inFlight = v; if (!v) onIdle() },
  })
  return {
    conn,
    builds: () => builds,
    named: () => named,
    configured: () => configured,
    inFlight: () => inFlight,
    release: () => release(),
    holdNext: () => { gate = new Promise<void>((r) => { release = r }); hold = true },
    nextBuild: () => new Promise<void>((r) => { onBuild = r }),
    roundsEnd: () => new Promise<void>((r) => { onIdle = r }),
    holdConfigure: (until: Promise<void>) => { configureGate = until },
    nextConfigure: () => new Promise<void>((r) => { onConfigure = r }),
    /** The next round runs a handover first, held until `until`: what it returns is the handover's promise. */
    holdHandover: (until: Promise<void>) => {
      Object.assign(conn, { offlineDrainDue: true })
      vi.spyOn(handovers, 'runOfflineHandover').mockImplementation(() => {
        handover = until.then(() => ({}) as never)
        onHandover()
        return handover
      })
      return () => handover!
    },
    nextHandover: () => new Promise<void>((r) => { onHandover = r }),
  }
}

describe('a host-run session\'s work ends before the store goes', () => {
  it('probeTeardown waits for a send\'s work still running, and the store is there until it ends', async () => {
    await probeSetup()
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    let storeAtEnd: boolean | null = null
    void inOrder('30000000-0000-4000-8000-0000000000e1', async () => { await gate; storeAtEnd = fs.existsSync(WALNUT_HOME) })
    const down = probeTeardown().then(() => 'down' as const)
    expect(await Promise.race([down, open(150)])).toBe('open')
    release()
    expect(await down).toBe('down')
    expect(storeAtEnd).toBe(true)
    expect(fs.existsSync(WALNUT_HOME)).toBe(false)
  })

  it('the shared teardown settles the host-run work before it removes the store', () => {
    const harness = fs.readFileSync(path.join(process.cwd(), 'tests/helpers/runner-probe-harness.ts'), 'utf8')
    const body = harness.slice(harness.indexOf('export async function probeTeardown'))
    expect(body.indexOf('await settleBackgroundWork()')).toBeGreaterThan(0)
    expect(body.indexOf('await settleBackgroundWork()')).toBeLessThan(body.indexOf('fs.rm(WALNUT_HOME'))
    const helper = fs.readFileSync(path.join(process.cwd(), 'tests/helpers/background-work.ts'), 'utf8')
    expect(helper).toMatch(/await _settleHostJudgedSendForTesting\(/)
    expect(helper).toMatch(/await hostStartWorkIdle\(left\(\), realClock\)/)
    expect(helper).toMatch(/await endKeptWork\(/)
  })

  it('every test file that hands lines to a fake host and removes its store between tests waits for that work', () => {
    const files = [...testFiles(process.cwd())].filter(([, text]) => FAKE_SIDE.test(text) && REMOVES_STORE_PER_TEST(text))
    // The scan finds the files it is about (12 on 2026-12-15): none found would prove nothing.
    expect(files.length).toBeGreaterThanOrEqual(8)
    const missing = files.filter(([, text]) => !WAITS.test(text)).map(([rel]) => rel)
    expect(missing, 'await settleBackgroundWork() (tests/helpers/background-work.ts) in the teardown, before the store goes').toEqual([])
  })

  it('probeTeardown cancels a runner\'s drain still waiting and waits out one running, before the store goes', async () => {
    await probeSetup()
    const work = keptWork('sessionRunner')
    let ran = false
    armKept(work, 60_000, async () => { ran = true })
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    let storeAtEnd: boolean | null = null
    armKept(work, null, async () => { await gate; storeAtEnd = fs.existsSync(WALNUT_HOME) })
    await new Promise((r) => setImmediate(r))
    const down = probeTeardown().then(() => 'down' as const)
    expect(await Promise.race([down, open(150)])).toBe('open')
    release()
    expect(await down).toBe('down')
    expect(storeAtEnd).toBe(true)
    expect(work.armed.size).toBe(0)
    expect(ran).toBe(false)
  })

  it('a runner\'s stale-build sweep still to come is cancelled, and one running is waited out, before the store goes', async () => {
    // 2026-12-15, the class run on trunk 8061dba583: a host's connect armed a runner's sweep 60 s out
    // (claude-code-session.ts, staleBuildSweep.soon); no test destroyed that runner, so it fired in a
    // later test's teardown and opened sessions.sqlite as the folder went (staleBuildTargets ->
    // getAllAliveSessionsByHost, named by the stack store-open-late.ts prints).
    await probeSetup()
    let swept = 0
    const later = createStaleBuildSweep({ targets: () => { swept++; return [] }, log: () => {} })
    later.soon(100, 'host devbox connected')
    expect(keptWork('staleBuildSweep').armed.size).toBe(1)
    await probeTeardown()
    await new Promise((r) => setTimeout(r, 300))
    expect(swept).toBe(0)
    expect(keptWork('staleBuildSweep').armed.size).toBe(0)

    await probeSetup()
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    let storeAtEnd: boolean | null = null
    const now = createStaleBuildSweep({ targets: async () => { await gate; storeAtEnd = fs.existsSync(WALNUT_HOME); return [] }, log: () => {} })
    void now.sweep('periodic')
    const down = probeTeardown().then(() => 'down' as const)
    expect(await Promise.race([down, open(150)])).toBe('open')
    release()
    expect(await down).toBe('down')
    expect(storeAtEnd).toBe(true)
  })

  it('a resume handed to a host is kept running until it ends', () => {
    // 2026-12-15, the class run on trunk 8061dba583: a resume handed after a switch catch-up
    // (host-start-machine.test.ts) ran dropDeadWrapper after its test ended and opened sessions.sqlite
    // as the folder went (resumeNow -> dropDeadWrapper -> judgingHostOf -> getDb, named by the stack
    // store-open-late.ts prints). With dropDeadWrapper held 300 ms it failed so every run before this.
    const src = fs.readFileSync(path.join(process.cwd(), 'src/providers/host-resume.ts'), 'utf8')
    expect(src).toMatch(/const resumeWork = keptWork\('hostResume'\)/)
    expect(src).toMatch(/const run = keepRunning\(resumeWork, /)
  })

  it('a session\'s record write nobody awaits is kept running, and a teardown waits it out before the store goes', async () => {
    await probeSetup()
    const session = new ClaudeCodeSession('kept-tracker-task', 'test', '/bin/true')
    Object.assign(session, { claudeSessionId: '30000000-0000-4000-8000-0000000000e2', _processStatus: 'running', _active: true, pid: 6262 })
    const work = keptWork('storeWork')
    // The frame that set off the write of 2026-12-16 (saveLifecyclePid's lineLifecyclePid).
    ;(session as unknown as { handleStreamLine(l: string): void })
      .handleStreamLine(JSON.stringify({ type: 'command_lifecycle', command_uuid: 'kept-tracker-line', state: 'started' }))
    expect(work.running.size).toBeGreaterThanOrEqual(1)
    await probeTeardown()
    expect(work.running.size).toBe(0)
  })

  it('a send\'s task side it does not await (the Recent touch, the humanInputAt stamp) is kept, and a teardown waits it out before the store goes', async () => {
    // 2026-12-18, Test (quick 1/8) on main CI: a Retry's send (cold-resume-cut-hold.test.ts, strict
    // Retry) ran syncPhaseAfterSend, kept; its touchLastSessionUpdate, called and not awaited, ran
    // past it and opened tasks.sqlite as the teardown removed the folder ("touchLastSessionUpdate
    // failed ... disk I/O error"). Each is held here until the test lets it go.
    await probeSetup()
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    const storeAtEnd: Record<string, boolean> = {}
    const held = (name: string) => (async () => { await gate; storeAtEnd[name] = fs.existsSync(WALNUT_HOME) })()
    const phase = await import('../../src/core/phase.js')
    vi.spyOn(phase, 'applySessionPhase').mockResolvedValue(undefined as never)
    const tasks = await import('../../src/core/task-manager.js')
    let touch: Promise<void> | undefined
    vi.spyOn(tasks, 'touchLastSessionUpdate').mockImplementation(() => (touch = held('touch')))
    const tracker = await import('../../src/core/session-tracker.js')
    const update = tracker.updateSessionRecordConditionally
    let stamp: Promise<void> | undefined
    vi.spyOn(tracker, 'updateSessionRecordConditionally').mockImplementation(((sid: string, patch: unknown, ...rest: unknown[]) =>
      typeof patch === 'function' && 'humanInputAt' in patch({}) ? (stamp = held('stamp')) : update(sid, patch as never, ...rest as [never])) as never)
    const runner = new SessionRunner('/bin/true')
    try {
      await (runner as unknown as { syncPhaseAfterSend(sid: string, source?: string): Promise<void> }).syncPhaseAfterSend(SID, 'ui')
      // The send's own work ended; what it set off and did not await is what a test's end waits for.
      expect(touch).toBeDefined()
      expect(stamp).toBeDefined()
      expect(storeWork().running.has(touch!)).toBe(true)
      expect(storeWork().running.has(stamp!)).toBe(true)
      const down = probeTeardown().then(() => 'down' as const)
      expect(await Promise.race([down, open(150)])).toBe('open')
      release()
      expect(await down).toBe('down')
      expect(storeAtEnd).toEqual({ touch: true, stamp: true })
    } finally {
      release()
      runner.destroy()
      vi.restoreAllMocks()
    }
  })

  it('every locked write of the task store and of the session store is kept work, whoever started it', async () => {
    await probeSetup()
    const { addTask, updateTaskRaw } = await import('../../src/core/task-manager.js')
    const { createSessionRecord, updateSessionRecord } = await import('../../src/core/session-tracker.js')
    const { task } = await addTask({ title: 'Sort the seed drawer', project: 'Garden' } as never)
    await createSessionRecord('loose-write-sid', task.id, 'Garden', '/work/repo')
    await endKeptWork()
    const kept = vi.spyOn(storeWork().running, 'add')
    try {
      await updateTaskRaw(task.id, { summary: 'Sorted by month.' } as never)
      expect(kept, 'a task write').toHaveBeenCalled()
      await endKeptWork()
      kept.mockClear()
      await updateSessionRecord('loose-write-sid', { title: 'Seeds' } as never)
      expect(kept, 'a session write').toHaveBeenCalled()
    } finally {
      kept.mockRestore()
      await probeTeardown()
    }
  })

  it('a host slice push\'s read still to come is cancelled by a test\'s end, also a round asked for while one reads', async () => {
    // 2026-12-18, cold-resume-cut-hold.test.ts (r5 gate N1), on main CI and on a dev host: the local
    // link pushed a copy, a round asked for meanwhile began after the teardown had waited out the
    // kept work, and its read (buildChangedHostSlice) opened sessions.sqlite as the folder went.
    const { endKeptWork } = await import('../helpers/end-kept-work.js')
    const r = await slicePushRig()
    try {
      // A round asked for, its test ended before its read began: never read, and nothing after its
      // rounds runs either (the leader's configure reads the stores too).
      let idle = r.roundsEnd()
      r.conn.pushHostSlice()
      expect(r.inFlight()).toBe(true)
      await endKeptWork()
      await idle
      // It went as far as its read (the daemon's names), and read nothing.
      expect(r.named()).toBe(1)
      expect(r.builds()).toBe(0)
      expect(r.configured()).toBe(0)
      // A round asked for while one reads: the test's end waits out the read and cancels the round to come.
      r.holdNext()
      idle = r.roundsEnd()
      let read = r.nextBuild()
      r.conn.pushHostSlice()
      await read
      r.conn.pushHostSlice()
      const end = endKeptWork()
      r.release()
      await end
      await idle
      expect(r.builds()).toBe(1)
      expect(r.configured()).toBe(0)
      // Outside a test's end nothing cancels: a push reads, and so does the round asked meanwhile.
      r.holdNext()
      idle = r.roundsEnd()
      read = r.nextBuild()
      r.conn.pushHostSlice()
      await read
      r.conn.pushHostSlice()
      expect(r.inFlight()).toBe(true)
      r.release()
      await idle
      expect(r.builds()).toBe(3)
    } finally {
      r.release()
      vi.restoreAllMocks()
    }
  })

  it('a host slice round asked for while the leader is configured still goes, the handover is kept, and a destroyed link arms none', async () => {
    // 2026-12-18 review of the round's arm: a push asked for once the rounds had ended (the leader's
    // configure after them) only set the rerun, and the round was lost with its read left armed.
    const r = await slicePushRig({ connected: true })
    try {
      let configure: () => void = () => {}
      r.holdConfigure(new Promise<void>((res) => { configure = res }))
      let idle = r.roundsEnd()
      const configuring = r.nextConfigure()
      r.conn.pushHostSlice()
      await configuring
      expect(r.builds()).toBe(1)
      r.conn.pushHostSlice()
      configure()
      await idle
      // The round asked for went at once, as its own push.
      expect(r.inFlight()).toBe(true)
      idle = r.roundsEnd()
      await idle
      expect(r.builds()).toBe(2)

      // The handover a round runs first reads and writes the stores: kept while it runs.
      let handed: () => void = () => {}
      const handover = r.holdHandover(new Promise<void>((res) => { handed = res }))
      idle = r.roundsEnd()
      const handing = r.nextHandover()
      r.conn.pushHostSlice()
      await handing
      expect(storeWork().running.has(handover())).toBe(true)
      handed()
      await idle
      expect(r.builds()).toBe(3)

      // A destroyed link: the round it was asked for is dropped, and no round reads.
      r.holdNext()
      idle = r.roundsEnd()
      const read = r.nextBuild()
      r.conn.pushHostSlice()
      await read
      r.conn.pushHostSlice()
      const asked = (r.conn as unknown as { hostSliceRead: { pending(): boolean } | null }).hostSliceRead!
      expect(asked.pending()).toBe(true)
      r.conn.disconnect()
      expect(asked.pending()).toBe(false)
      r.release()
      await idle
      expect(r.builds()).toBe(4)
    } finally {
      r.release()
      vi.restoreAllMocks()
    }
  })

  it('the scan finds store work put in a line of its own and kept nowhere, and passes the kept one', () => {
    const chain = (keep: string, end: string) => `const job = ${keep}(line.get(id) ?? Promise.resolve()).then(async () => {\n  const { getSessionByClaudeId } = await import('../session-tracker.js')\n  await getSessionByClaudeId(id)\n})${end}\nline.set(id, job)\n`
    expect(linedStoreWork(chain('', ''))).toEqual(['line 1: job'])
    expect(linedStoreWork(chain('keepStoreWork(', ')'))).toEqual([])
    expect(linedStoreWork("const job = (line.get(id) ?? Promise.resolve()).then(() => write(id))\nline.set(id, job)\n")).toEqual([])
  })

  it('the scans find each shape of record work nobody holds, and of a teardown that removes before it waits', () => {
    // 2026-12-16, review of the first cut: each of these passed it.
    expect(bareRecordWrites("void updateSessionRecord(sid, { acpControlCut: true }).catch(() => {})")).toHaveLength(1)
    expect(bareRecordWrites('removeProcessed(sid, ids).catch((err) => { warn(err) })')).toHaveLength(1)
    expect(bareRecordWrites('void keepStoreWork(removeProcessed(sid, ids)).catch((err) => { warn(err) })')).toEqual([])
    expect(bareRecordWrites("for (const id of due) {\n  updateSessionRecord(id, patch).catch(() => {})\n}")).toHaveLength(1)
    expect(bareRecordWrites("void import('../core/session-tracker.js').then(async ({ updateSessionRecord }) => { await updateSessionRecord(a, b) })")).toHaveLength(1)
    expect(bareRecordWrites("void sessionPort().records.loadTracker().then(({ getSessionByClaudeId }) => getSessionByClaudeId(a))")).toHaveLength(1)
    // An arrow is held only when the arrow is (2026-12-17 review): a timer's, or a chain dropped as a statement, is not.
    expect(bareRecordWrites('setTimeout(() => updateSessionRecord(a, b), 10)')).toHaveLength(1)
    expect(bareRecordWrites('x.then(() => updateSessionRecord(a, b)).catch(() => {})')).toHaveLength(1)
    expect(bareRecordWrites('Promise.resolve(updateSessionRecord(a, b))')).toHaveLength(1)
    expect(bareRecordWrites([
      'await x.then(() => updateSessionRecord(a, b))',
      'return Promise.resolve(updateSessionRecord(a, b))',
      'trackerLater((t) => t.updateSessionRecord(a, b))',
      'armKept(storeWork(), 10, () => updateSessionRecord(a, b))',
    ].join('\n'))).toEqual([])
    // Held: awaited, returned, kept, a declaration, a load that only subscribes.
    expect(bareRecordWrites([
      'export async function updateSessionRecord(id: string) {}',
      'const r = await sessionPort().records.loadTracker().then((t) => t.getSessionByClaudeId(a))',
      'return keepStoreWork(sessionPort().records.loadTracker().then(work))',
      'void keepStoreWork(updateSessionRecord(a, b)).catch(() => {})',
      "void import('../session-tracker.js').then(({ onSessionStoreWrite }) => onSessionStoreWrite(f))",
    ].join('\n'))).toEqual([])
    // A session provider's other store work: a task or queue load nobody holds, an async IIFE dropped.
    expect(bareSessionStoreWork("sessionPort().tasks.loadPhase().then(({ applySessionPhase }) => applySessionPhase(t)).catch(() => {})")).toHaveLength(1)
    expect(bareSessionStoreWork(";(async () => {\n  try { await this.persistSessionRecord(id) } catch {}\n})()")).toHaveLength(1)
    expect(bareSessionStoreWork('session.sessionReady.then((id) => this.drainQueuedAfterSpawn(id), () => {})')).toHaveLength(1)
    expect(bareSessionStoreWork('session.sessionReady.then((id) => later.run(() => this.drainQueuedAfterSpawn(id)), () => later.drop())')).toEqual([])
    // Work that loads a store's module by path (a check of the local daemon, a recovery).
    expect(bareSessionStoreWork("void (async () => {\n  const { listNonTerminalSessions } = await import('../core/session-tracker.js')\n})()")).toHaveLength(1)
    expect(bareSessionStoreWork("void keepStoreWork((async () => {\n  const { listNonTerminalSessions } = await import('../core/session-tracker.js')\n})())")).toEqual([])
    // A method of the file's own that writes the session store, dropped or void (2026-12-17: the result
    // handler's persistSessionRecord, every turn end); one that keeps its write, or waits on a host
    // between its steps and keeps its reads itself, is not.
    const owner = 'class S {\n  private async persist(id) {\n    const t = await load()\n    await t.createSessionRecord(id)\n  }\n'
    expect(bareSessionStoreWork(`${owner}  end() { this.persist(a).catch(() => {}) }\n}`)).toHaveLength(1)
    expect(bareSessionStoreWork(`${owner}  end() { void this.persist(a) }\n}`)).toHaveLength(1)
    expect(bareSessionStoreWork(`${owner}  end() { setTimeout(() => this.persist(a), 10) }\n}`)).toHaveLength(1)
    expect(bareSessionStoreWork([
      `${owner}  async end() { await this.persist(a) }`,
      '  more() { void keepStoreWork(this.persist(a)) }',
      '  private async kept(id) { await keepStoreWork(write(id).then(() => updateSessionRecord(id, p))) }',
      "  private async probe(id) { await this.send('status'); await updateSessionRecord(id, p) }",
      '  other() { this.kept(a); void this.probe(a) }',
      '}',
    ].join('\n'))).toEqual([])
    expect(bareSessionStoreWork([
      'void keepStoreWork(sessionPort().tasks.loadPhase().then(({ applySessionPhase }) => applySessionPhase(t))).catch(() => {})',
      'this._row = sessionPort().messages.loadMessageQueue().then((q) => q.enqueueMessage(a))',
      'void keepStoreWork((async () => { await this.persistSessionRecord(id) })())',
      'void (async () => { await this.refreshAppliedSettings() })()',
    ].join('\n'))).toEqual([])
    // A store function a load handed out by name, called as a statement of its own, whatever its name
    // (2026-12-18: a send's touchLastSessionUpdate, and its stamp renamed stampHuman).
    expect(bareSessionStoreWork([
      'async function f() {',
      '  const { touchLastSessionUpdate } = await sessionPort().tasks.loadTaskManager()',
      '  touchLastSessionUpdate(id).catch(() => {})',
      '  const { updateSessionRecord: stamp } = await sessionPort().records.loadTracker()',
      '  if (ok) { stamp(id, p).catch(() => {}) }',
      "  const { removeTaken } = await import('../core/session-message-queue.js')",
      '  void removeTaken(id, rows)',
      '  void keepStoreWork(sessionPort().tasks.loadTaskManager().then(({ linkSessionSlot }) => {',
      '    linkSessionSlot(id)',
      '  }))',
      '}',
    ].join('\n'))).toEqual(['line 3: touchLastSessionUpdate(', 'line 5: stamp(', 'line 7: removeTaken(', 'line 9: linkSessionSlot('])
    // Held: kept, awaited, its value taken, an argument, a condition; a name no load handed out; a declaration.
    expect(bareSessionStoreWork([
      'async function f() {',
      '  const { touchLastSessionUpdate, getTask, emitSessionStatusChanged } = await sessionPort().tasks.loadTaskManager()',
      '  void keepStoreWork(touchLastSessionUpdate(id)).catch(() => {})',
      '  await touchLastSessionUpdate(id)',
      '  const t = getTask(id)',
      '  if (getTask(id)) log(touchLastSessionUpdate(id))',
      '  return getTask(id)',
      '  emitSessionStatusChanged(record)',
      '  otherWork(id)',
      '}',
      'class C {',
      '  touchLastSessionUpdate(id) { return id }',
      '}',
    ].join('\n'))).toEqual([])
    expect(unheldTrackerLaterCalls('trackerLater(({ updateSessionRecord }) => { if (!ok) return; updateSessionRecord(a, b) })')).toHaveLength(1)
    expect(unheldTrackerLaterCalls('trackerLater(({ updateSessionRecord }) => void updateSessionRecord(a, b))')).toHaveLength(1)
    expect(unheldTrackerLaterCalls('trackerLater(async ({ updateSessionRecordConditionally }) => { void updateSessionRecordConditionally(a, b, c) })')).toHaveLength(1)
    expect(unheldTrackerLaterCalls('trackerLater(({ updateSessionRecord }) => { if (!ok) return; return updateSessionRecord(a, b) })')).toEqual([])
    // Hook names split, so this file's own scan does not read the examples as its hooks.
    const AFTER = 'after' + 'Each'
    const driven = 'const s = new SessionRunner(cli)\nconst tmpBase = WALNUT_HOME\n'
    expect(unwaitedRemovals(`${driven}${AFTER}(async () => { await fsp.rm(tmpBase, { recursive: true }) })`)).toHaveLength(1)
    expect(unwaitedRemovals(`${driven}${AFTER}(async () => { await fsp.rm(tmpBase); await endKeptWork() })`)).toHaveLength(1)
    expect(unwaitedRemovals(`${driven}${AFTER}(tearDown)\nasync function tearDown(): Promise<void> { await fsp.rm(tmpBase) }`)).toHaveLength(1)
    expect(unwaitedRemovals(`${driven}${AFTER}(tearDown)\nasync function tearDown(): Promise<void> { await endKeptWork(); await fsp.rm(tmpBase) }`)).toEqual([])
    // A removal inside a test is its own business: the test is still running.
    expect(unwaitedRemovals(`${driven}it('x', async () => { await fsp.rm(file) })`)).toEqual([])
  })

  it('no session record work runs where nobody holds it, and every file that drives a session waits for it before a removal', () => {
    const bare = [...srcFiles(process.cwd())].flatMap(([rel, src]) => [
      ...bareRecordWrites(src),
      ...linedStoreWork(src),
      ...(rel.startsWith('src/providers/') ? bareSessionStoreWork(src) : []),
    ].map((w) => `${rel} ${w}`))
    expect(bare, 'await or return it, or keepStoreWork (src/lib/kept-work.ts) it; in claude-code-session.ts, trackerLater').toEqual([])
    const session = fs.readFileSync(path.join(process.cwd(), 'src/providers/claude-code-session.ts'), 'utf8')
    expect(session).toMatch(/return keepStoreWork\(sessionPort\(\)\.records\.loadTracker\(\)\.then\(work\)\)/)
    expect(fs.readFileSync(path.join(process.cwd(), 'src/lib/kept-work.ts'), 'utf8')).toMatch(/return keepRunning\(storeWork\(\), work\)/)
    // A daemon link's work once it is up (2026-12-16: each opened a store tests later in
    // claude-code-session.test.ts) waits on the host between its store steps, so each keeps its reads
    // and is not kept whole (2026-12-17: a whole kept recovery ran past a test's end by 8 s): the
    // recovery, the redelivery and the stops it flushes, the push of the host's slice.
    const link = fs.readFileSync(path.join(process.cwd(), 'src/providers/daemon-connection.ts'), 'utf8')
    const src = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')
    expect(link).toMatch(/const sessions = judgedHereRecords\(await keepStoreWork\(listSessionsWhere\(/)
    expect(session).toMatch(/const pendingSessions = await keepStoreWork\(getAllSessionsWithPending\(\)\)/)
    expect(src('src/core/sessions/session-stop.ts')).toMatch(/for \(const record of await keepStoreWork\(this\.deps\.pending\(host\)\)\)/)
    expect(src('src/core/sessions/task-complete-stop.ts')).toMatch(/judgedHereRecords\(await keepStoreWork\(listTaskCompleteStops\(\{ state: 'undelivered', host: hostKey \}\)\)\)/)
    expect(src('src/providers/local-daemon.ts')).toMatch(/await keepStoreWork\(import\('\.\.\/core\/session-tracker\.js'\)\.then\(\(t\) => t\.listNonTerminalSessions\(\)\)\)/)
    expect(link).toMatch(/const built = await read\.run\(\(\) => buildChangedHostSlice\(/)
    expect(link).toMatch(/if \(!this\.hostSliceRead\?\.pending\(\)\) this\.hostSliceRead = armWait\(storeWork\(\)\)/)
    expect(session).not.toMatch(/keepStoreWork\(this\.redeliverPendingForHost\(/)
    // A callback's read or write is what the kept promise waits for: returned, awaited, or its arrow's value.
    expect(unheldTrackerLaterCalls(session), 'return the write from the callback (await it in an async one)').toEqual([])
    const files = [...testFiles(process.cwd())].filter(([, text]) => removesInTeardown(text))
    // The scan finds the files it is about (65 on 2026-12-16): none found would prove nothing.
    expect(files.length).toBeGreaterThanOrEqual(50)
    const missing = files.flatMap(([rel, text]) => unwaitedRemovals(text).map((l) => `${rel} ${l}`))
    expect(missing, 'await endKeptWork() (tests/helpers/end-kept-work.ts) at the start of that hook, before the removal').toEqual([])
  })

  it('work that waits for a session\'s id is cancelled by a test\'s end while it waits, and kept once it runs', async () => {
    const { endKeptWork } = await import('../helpers/end-kept-work.js')
    let ran = 0
    const waiting = armWait(storeWork())
    expect(storeWork().armed.size).toBe(1)
    await endKeptWork()
    expect(await waiting.run(async () => { ran++ })).toBeUndefined()
    expect(ran).toBe(0)
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    const run = armWait(storeWork()).run(async () => { await gate; ran++ })
    expect(storeWork().running.size).toBe(1)
    release()
    await run
    expect(ran).toBe(1)
    expect(storeWork().running.size).toBe(0)
  })

  it('no SessionRunner drain runs where nobody waits for it and no test end can see it', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'src/providers/claude-code-session.ts'), 'utf8')
    const bare: string[] = []
    const opener = /set(?:Timeout|Immediate)\(\s*(?:async\s*)?\(\)\s*=>\s*\{/g
    for (const m of src.matchAll(opener)) {
      let depth = 0
      let end = m.index! + m[0].length - 1
      for (; end < src.length; end++) {
        if (src[end] === '{') depth++
        else if (src[end] === '}' && --depth === 0) break
      }
      if (src.slice(m.index!, end).includes('drainAcpQueue(')) bare.push(`line ${src.slice(0, m.index!).split('\n').length}`)
    }
    expect(bare, 'arm it with armKept(runnerWork, ...) and keep its cancel in armedDrains (destroy cancels it)').toEqual([])
    // Every other drain is awaited or returned by its caller, or kept running (2026-12-15: one ran
    // after enqueueUntilStored in a bare .then, on a destroyed runner too). kept-work-owners.test.ts
    // shows each kept one does not run once its runner is destroyed.
    const loose = [...src.matchAll(/this\.drainAcpQueue\(/g)]
      .filter((m) => !/(?:await |return |keepRunning\(runnerWork, )$/.test(src.slice(Math.max(0, m.index! - 40), m.index!)))
      .map((m) => `line ${src.slice(0, m.index!).split('\n').length}`)
    expect(loose, 'await it, return it, or keepRunning(runnerWork, ...) it behind a destroyed check').toEqual([])
    // Every armed drain is one destroy cancels: kept in armedDrains, out of it once it runs or is cancelled.
    const armed = (src.match(/const cancel = armKept\(runnerWork, /g) ?? []).length
    expect(armed).toBeGreaterThanOrEqual(3)
    expect((src.match(/armKept\(runnerWork, /g) ?? []).length).toBe(armed)
    expect((src.match(/this\.armedDrains\.add\(cancel\)/g) ?? []).length).toBe(armed)
    expect((src.match(/\}, \(\) => this\.armedDrains\.delete\(cancel\)\)/g) ?? []).length).toBe(armed)
    expect(src.match(/for \(const cancel of this\.armedDrains\) cancel\(\)/g)?.length).toBe(2)
  })

  it('a store that fails to open as its folder goes is a late open; a test that breaks it on purpose says so', () => {
    const seen = storeOpenSeq()
    // Said first: the hook at this test's end reads these as this test's own.
    expectStoreOpenFailures()
    noteStoreOpenFailure('sessions', '/tmp/gone/sessions.sqlite', new Error('SQLiteError: disk I/O error'))
    noteStoreOpenFailure('tasks', '/tmp/x/tasks.sqlite', new Error('SQLiteError: file is not a database'))
    expect(lateStoreOpens(seen).map((f) => f.store)).toEqual(['sessions'])
    // It names who asked for the open, so the failure points at the work that outlived its test.
    expect(lateStoreOpens(seen)[0].stack).toContain('host-run-work-teardown-guard.test.ts')
    for (const p of ['src/core/session-db.ts', 'src/core/task-db.ts']) {
      expect(fs.readFileSync(path.join(process.cwd(), p), 'utf8'), p).toMatch(/open failed', \{ path: \w+, err: String\(err\) \}\);\n\s+noteStoreOpenFailure\(/)
    }
    for (const config of ['vitest.config.ts', 'vitest.e2e.config.ts']) {
      const text = fs.readFileSync(path.join(process.cwd(), config), 'utf8')
      // Listed before kept-work-end.ts, so it runs after it (vitest's "stack" hook order).
      expect(text.indexOf("'tests/setup/store-open-late.ts'"), config).toBeGreaterThan(0)
      expect(text.indexOf("'tests/setup/store-open-late.ts'"), config).toBeLessThan(text.indexOf("'tests/setup/kept-work-end.ts'"))
    }
  })

  it('a test\'s end waits on the real clock: kept work ends, and the hooks hold no faked timer', async () => {
    // 2026-12-15, a 62-file batch: session-command-gate-store.test.ts ends a test with fake timers on
    // (its file turns them off in beforeEach), and the end hooks waited on a faked setImmediate
    // until vitest's 120 s hook timeout.
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    vi.useFakeTimers()
    try {
      const work = keptWork('sessionRunner')
      armKept(work, null, async () => { await gate })
      vi.advanceTimersToNextTimer()
      expect(work.running.size).toBe(1)
      const { endKeptWork } = await import('../helpers/end-kept-work.js')
      // Work that never ends fails the test after its time on the real clock, never hangs it.
      await expect(endKeptWork(100)).rejects.toThrow(/kept work still ran 100 ms after this test ended: sessionRunner x1/)
      release()
      await endKeptWork()
      expect(work.running.size).toBe(0)
    } finally { release(); vi.useRealTimers() }
    for (const p of ['tests/setup/store-open-late.ts', 'tests/setup/kept-work-end.ts', 'tests/helpers/end-kept-work.ts']) {
      const code = fs.readFileSync(path.join(process.cwd(), p), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
      // Only the real ones taken at load: `const x = globalThis.setTimeout`, `const now = Date.now`.
      const calls = code.match(/(?<![\w.])(?:setTimeout|setImmediate|setInterval)\(|Date\.now\(/g) ?? []
      expect(calls, `${p}: call the real timer taken at load, never the global a test may have faked`).toEqual([])
    }
  })
})

describe('a test that ends with fake timers still on', () => {
  // Last in the file and nothing turns them off: the end hooks (tests/setup/) must end it anyway,
  // or this test fails on vitest's hook timeout.
  it('still ends', () => {
    vi.useFakeTimers()
    expect(vi.isFakeTimers()).toBe(true)
  })
})
