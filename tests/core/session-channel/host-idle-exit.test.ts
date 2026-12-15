/**
 * A host that runs and judges its sessions applies the idle exit and the live limit to its own rows
 * (src/core/session-channel/host-resend.ts 'idle-exit': the health monitor in its 'reaps' mode).
 * 2026-12-10: clouddev kept 93 live CLIs, 74 of them idle (about 23 GB): 88 of its rows said
 * `judge: 'host'`, the leader leaves such a session's reaps to its host, the monitor runs on no
 * replica, and the host's process manager skips every session its Walnut server subscribes to. So
 * nobody ever stopped one.
 *
 * Real: a host replica's role, its own-row writer, rows it owns and a row the leader's copy brought,
 * the monitor's real idle and live-limit phases and its stop. Fakes: the session managers (the stop
 * lands on kill), the runner's exemptions, the task copy, the config copy.
 *
 * Ratchet: every phase of the leader's monitor whose work ends in an idle stop runs in the 'reaps'
 * tick, the host family starts that tick, and the full monitor stays off on every replica.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-idle-exit', { CLOUD_MODE: false }))

/** The session settings the host's config copy carries (no `local_*` key: those are the leader machine's). */
let sessionConfig: Record<string, unknown> = {}
vi.mock('../../../src/core/config-manager.js', () => ({
  getConfig: async () => ({ session: { ...sessionConfig } }),
  updateConfig: async () => undefined,
  seedConfigDefaults: async () => undefined,
}))

const exemptions = {
  pendingPermission: new Set<string>(),
  cronArmed: new Set<string>(),
  inTurn: new Set<string>(),
}
vi.mock('../../../src/providers/claude-code-session.js', () => ({
  sessionRunner: {
    isTeamActive: () => false,
    isCronArmed: (sid: string) => exemptions.cronArmed.has(sid),
    isBackgroundWorkActive: () => false,
    hasWorkOutlivingTurn: () => false,
    hasPendingPermission: (sid: string) => exemptions.pendingPermission.has(sid),
    isInTurn: (sid: string) => exemptions.inTurn.has(sid),
    markExpectedTeardown: vi.fn(),
  },
}))

interface FakeManager { lastEventAt: number; kill: ReturnType<typeof vi.fn>; isAlive: () => Promise<boolean>; cliState: 'running' | 'idle' }
const managers = new Map<string, FakeManager>()
vi.mock('../../../src/providers/session-manager.js', () => ({
  getRegisteredSessionManager: (sid: string) => managers.get(sid) ?? null,
}))
vi.mock('../../../src/utils/session-liveness.js', () => ({
  isSessionProcessAlive: async () => true,
  isLocalJsonlFresh: () => 'unknown' as const,
}))
const tasks = new Map<string, { id: string; title: string; phase: string }>()
vi.mock('../../../src/core/task-manager.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/task-manager.js')>()),
  listTasksByIds: async (ids: string[]) => ids.map((id) => tasks.get(id)).filter(Boolean),
  getTask: async (id: string) => { const t = tasks.get(id); if (!t) throw new Error('no task'); return t },
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { _resetServerRoleForTesting } from '../../../src/core/server-role.js'
import * as sessionDb from '../../../src/core/session-db.js'
import * as tracker from '../../../src/core/session-tracker.js'
import { HOST_MONITOR_PHASES, LIVE_LIMIT_WARN_MS, REAP_PHASES, SessionHealthMonitor } from '../../../src/core/session-health-monitor.js'
import { _setIsolatedServerForTesting, isLocalLiveProcess, isolatedServerOf, LIVE_GB_PER_SESSION } from '../../../src/core/sessions/live-sessions.js'
import { setHostStandsDown } from '../../../src/core/sessions/judge-of.js'
import { BOOT_POLICY } from '../../../src/core/boot-policy.js'

const KEY = 'devbox'
const COPY = 'leader-copy-quiet'
const MIN = 60_000
const PID = 999999999

const realNow = Date.now.bind(Date)
let offset = 0

async function own(sid: string, quietMs: number, o: { status?: 'idle' | 'running'; chatInputAgoMs?: number } = {}): Promise<FakeManager> {
  const mgr: FakeManager = { lastEventAt: Date.now() - quietMs, kill: vi.fn(), isAlive: async () => true, cliState: o.status === 'running' ? 'running' : 'idle' }
  managers.set(sid, mgr)
  tasks.set(`task-${sid}`, { id: `task-${sid}`, title: sid, phase: 'NEED_ACTION' })
  await tracker.createSessionRecord(sid, `task-${sid}`, 'Marina', '/tmp', { host: KEY, judge: 'host', pid: PID } as never)
  await tracker.updateSessionRecord(sid, {
    process_status: o.status ?? 'idle',
    last_status_change: new Date(Date.now() - quietMs).toISOString(),
    ...(o.chatInputAgoMs != null ? { chatInputAt: new Date(Date.now() - o.chatInputAgoMs).toISOString() } : {}),
  })
  return mgr
}
const stopped = (m: FakeManager) => m.kill.mock.calls.length > 0

/** The live limit announces on one tick and stops on the next. */
async function twoTicks(m = new SessionHealthMonitor({ phases: 'reaps' })): Promise<void> {
  await m.check()
  offset += LIVE_LIMIT_WARN_MS + 1000
  await m.check()
}

beforeAll(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  for (const k of ['WALNUT_ROLE', 'WALNUT_PLACEMENT', 'WALNUT_HOST_SERVER', 'WALNUT_HOST_KEY']) delete process.env[k]
  _resetServerRoleForTesting()
  // The leader's copy, as it reaches the host: a live row of the leader's, quiet for an hour.
  sessionDb.applySessionCopy({ rows: [{ claudeSessionId: COPY, taskId: '', project: 'p', process_status: 'idle', mode: 'default', startedAt: 'x', lastActiveAt: 'x', messageCount: 0, pid: PID } as never] })
  sessionDb.closeDb()
  tracker._resetSessionTrackerForTesting()
  process.env.WALNUT_ROLE = 'replica'
  process.env.WALNUT_HOST_KEY = KEY
  _resetServerRoleForTesting()
  sessionDb.allowOwnRowWrites(KEY)
}, 60_000)

afterAll(async () => {
  _setIsolatedServerForTesting(undefined)
  sessionDb.allowOwnRowWrites(null)
  sessionDb.closeDb()
  tracker._resetSessionTrackerForTesting()
  for (const k of ['WALNUT_ROLE', 'WALNUT_HOST_KEY']) delete process.env[k]
  _resetServerRoleForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

beforeEach(() => {
  managers.clear()
  tasks.clear()
  for (const s of Object.values(exemptions)) s.clear()
  // What the user's config copy carries to the host: the plain idle timeout, no local_* key.
  sessionConfig = { idle_timeout_minutes: 120 }
  offset = 0
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset)
  // A real host's own Walnut server (isolatedServerOf below says why it is never isolated).
  _setIsolatedServerForTesting(false)
  managers.set(COPY, { lastEventAt: Date.now() - 60 * MIN, kill: vi.fn(), isAlive: async () => true, cliState: 'idle' })
})

afterEach(async () => {
  vi.restoreAllMocks()
  setHostStandsDown(false)
  // Out of the way of the next test's live count: the own rows go (the copied row stays).
  const ownIds = (await tracker.listSessions()).map((s) => s.claudeSessionId).filter((sid) => sid !== COPY)
  if (ownIds.length) await tracker.deleteSessionRecords(ownIds, 'test')
})

describe('the idle exit of a host\'s own sessions', () => {
  it('a quiet own session exits after the default idle exit through its own manager; the row says why; a copied row is never touched', async () => {
    const quiet = await own('own-quiet-31', 31 * MIN)
    const young = await own('own-young-20', 20 * MIN)
    await new SessionHealthMonitor({ phases: 'reaps' }).check()
    expect(quiet.kill).toHaveBeenCalledWith('idle')
    expect(stopped(young)).toBe(false)
    expect(stopped(managers.get(COPY)!)).toBe(false)
    // The host's own row write (it reaches the leader on the channel as any own-row write does).
    const rec = await tracker.getSessionByClaudeId('own-quiet-31')
    expect(rec).toMatchObject({ process_status: 'stopped', status_reason: 'idle_timeout', host: KEY, judge: 'host' })
    expect((await tracker.getSessionByClaudeId(COPY))?.process_status).toBe('idle')
  })

  // A session in a turn is spared here by its own clock (its turn is not over, so the short exit does not
  // apply and 40 min is under the plain timeout); past that, the host's process manager refuses the stop
  // of a turn that is open (its quiet check), which a fake manager cannot show.
  it('spares a session in a turn (plain timeout only), at a permission prompt, with a /loop, or whose chat the user is in', async () => {
    const turn = await own('own-turn', 40 * MIN, { status: 'running' }); exemptions.inTurn.add('own-turn')
    const prompt = await own('own-prompt', 40 * MIN); exemptions.pendingPermission.add('own-prompt')
    const loop = await own('own-loop', 40 * MIN); exemptions.cronArmed.add('own-loop')
    const here = await own('own-here', 40 * MIN, { chatInputAgoMs: 5 * MIN })
    const gone = await own('own-gone', 40 * MIN, { chatInputAgoMs: 35 * MIN })
    await new SessionHealthMonitor({ phases: 'reaps' }).check()
    expect([stopped(turn), stopped(prompt), stopped(loop), stopped(here)]).toEqual([false, false, false, false])
    expect(stopped(gone)).toBe(true)
  })

  it('past the live limit of this host\'s memory, the longest-quiet own sessions go first', async () => {
    // A host of 4 sessions' memory: limit 4. Every one is quiet less than the idle exit.
    vi.spyOn(os, 'totalmem').mockReturnValue(Math.ceil(4 * LIVE_GB_PER_SESSION * 1024 ** 3))
    const q25 = await own('lim-25', 25 * MIN)
    const q20 = await own('lim-20', 20 * MIN)
    const rest = await Promise.all([own('lim-15', 15 * MIN), own('lim-10', 10 * MIN), own('lim-8', 8 * MIN), own('lim-2', 2 * MIN)])
    await twoTicks()
    expect([stopped(q25), stopped(q20)]).toEqual([true, true])
    expect(rest.map(stopped)).toEqual([false, false, false, false])
    expect((await tracker.getSessionByClaudeId('lim-25'))?.errorMessage).toMatch(/6 sessions were live on this machine \(limit 4\)/)
  })

  it('before the boot attach is done nothing is stopped, and a row the leader took back is never stopped', async () => {
    const taken = await own('gate-taken', 40 * MIN)
    const quiet = await own('gate-quiet', 40 * MIN)
    let ready = false
    const gate = { ready: () => ready, excluded: () => new Set(['gate-taken']) }
    await new SessionHealthMonitor({ phases: 'reaps', gate }).check()
    expect([stopped(taken), stopped(quiet)]).toEqual([false, false])
    ready = true
    await new SessionHealthMonitor({ phases: 'reaps', gate }).check()
    expect([stopped(taken), stopped(quiet)]).toEqual([false, true])
  })

  it('an isolated server (ephemeral, a test) stops nothing on the defaults, and a host that stands down judges nothing', async () => {
    vi.spyOn(os, 'totalmem').mockReturnValue(Math.ceil(4 * LIVE_GB_PER_SESSION * 1024 ** 3))
    _setIsolatedServerForTesting(true)
    const all = await Promise.all(['iso-a', 'iso-b', 'iso-c', 'iso-d', 'iso-e', 'iso-f'].map((sid) => own(sid, 40 * MIN)))
    await twoTicks()
    expect(all.map(stopped)).toEqual(all.map(() => false))

    _setIsolatedServerForTesting(false)
    setHostStandsDown(true)
    await twoTicks()
    expect(all.map(stopped)).toEqual(all.map(() => false))
  })
})

describe('which server is isolated, and which rows are this machine\'s', () => {
  const real = { env: { HOME: '/home/elsewhere' }, isEphemeral: false, walnutHome: '/home/dev/.open-walnut-host/walnuts/w1/data', accountHome: '/home/dev' }
  it('a host\'s own Walnut server is a real install whatever HOME its process manager handed it; only throwaway kinds are isolated', () => {
    expect(isolatedServerOf({ ...real, hostReplica: true })).toBe(false)
    // The same reads on the leader's machine: a fake HOME is a throwaway server there.
    expect(isolatedServerOf({ ...real, hostReplica: false })).toBe(true)
    expect(isolatedServerOf({ ...real, hostReplica: true, isEphemeral: true })).toBe(true)
    expect(isolatedServerOf({ ...real, hostReplica: true, env: { ...real.env, VITEST: 'true' } })).toBe(true)
    expect(isolatedServerOf({ ...real, hostReplica: true, walnutHome: path.join(os.tmpdir(), 'w1', 'data') })).toBe(true)
  })

  it('a host\'s own row is this machine\'s live process there; a copied row naming a host is not', () => {
    const live = { process_status: 'idle' as const, pid: PID, archived: false }
    expect(isLocalLiveProcess({ ...live, host: KEY, judge: 'host' })).toBe(true)
    expect(isLocalLiveProcess({ ...live, host: 'otherbox', judge: 'host' })).toBe(false)
    expect(isLocalLiveProcess({ ...live, host: KEY })).toBe(false)
  })
})

describe('ratchet: every reap the leader\'s monitor runs also runs on a host for its own rows', () => {
  const ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
  const code = (f: string): string => fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')

  /** The monitor class's methods: name -> body, and the `this.<method>(` calls in each. */
  function methods(): Map<string, { body: string; calls: Set<string> }> {
    const src = code('src/core/session-health-monitor.ts')
    const cls = src.slice(src.indexOf('export class SessionHealthMonitor'))
    const head = /^ {2}(?:private |public |protected )?(?:async )?([A-Za-z_]\w*)\s*(?:<[^>\n]*>)?\(/gm
    const starts = [...cls.matchAll(head)].map((m) => ({ name: m[1], at: m.index! }))
    const out = new Map<string, { body: string; calls: Set<string> }>()
    starts.forEach((s, i) => {
      const body = cls.slice(s.at, starts[i + 1]?.at ?? cls.length)
      const calls = new Set([...body.matchAll(/this\.(\w+)\(/g)].map((m) => m[1]).filter((n) => n !== s.name))
      out.set(s.name, { body, calls })
    })
    return out
  }
  function reach(from: string, all: ReturnType<typeof methods>): Set<string> {
    const seen = new Set<string>()
    const todo = [from]
    while (todo.length) {
      const m = todo.pop()!
      for (const c of all.get(m)?.calls ?? []) if (!seen.has(c) && all.has(c)) { seen.add(c); todo.push(c) }
    }
    return seen
  }

  it('each method whose work ends in an idle stop, reached from the full tick, is reached from the reaps tick too', () => {
    const all = methods()
    const reapers = [...all].filter(([, m]) => /this\.reapIdleSession\(/.test(m.body)).map(([n]) => n)
    expect(reapers.length, 'the stop the reaps share').toBeGreaterThan(0)
    const full = reach('checkInner', all)
    const reaps = reach('reapsInner', all)
    const missing = reapers.filter((r) => full.has(r) && !reaps.has(r))
    expect(missing, 'a new reaping phase of the leader\'s monitor: run it in reapsInner (and REAP_PHASES), so a host stops its own idle sessions too').toEqual([])
    // The reaps tick runs exactly REAP_PHASES, then the own rows' status pull (no other server pulls
    // a host-judged row: 2026-12-15), and lists only the rows this server judges.
    const body = all.get('reapsInner')!.body
    expect([...body.matchAll(/this\.phase\('(\w+)'/g)].map((m) => m[1])).toEqual([...HOST_MONITOR_PHASES])
    expect(HOST_MONITOR_PHASES.slice(0, REAP_PHASES.length)).toEqual([...REAP_PHASES])
    expect(body).toMatch(/judgedHereRecords\(/)
    // The full tick leaves a host-judged session to its host (no double stop).
    expect(all.get('checkInner')!.body).toMatch(/judgedHereRecords\(/)
  })

  it('a host that runs its sessions starts the reaps tick, and the full monitor stays off on every replica', () => {
    const family = code('src/core/session-channel/host-resend.ts')
    const fn = family.slice(family.indexOf('export async function startHostResendFamily'))
    expect(fn).toMatch(/step\('idle-exit'[\s\S]{0,400}new SessionHealthMonitor\(\{ phases: 'reaps'[\s\S]{0,200}\.start\(\)/)
    // The host's boot hands it the gate: no reap before the own sessions' boot attach, none of a row the leader took back.
    const boot = code('src/core/session-channel/host-boot.ts')
    expect(boot).toMatch(/startHostResendFamily\(\{[^}]*reapsGate/)
    expect(boot).toMatch(/ownPassesFrom = Date\.now\(\)/)
    // Stopped first when the session side goes.
    const stop = boot.slice(boot.indexOf('export async function stopHostSessions'))
    expect(stop.indexOf('c.resend.stopReaps?.()')).toBeGreaterThan(-1)
    expect(stop.indexOf('c.resend.stopReaps?.()')).toBeLessThan(stop.indexOf('c.emitter.stop()'))
    const row = BOOT_POLICY.find((r) => r.job === 'session-health-monitor')
    expect(row).toMatchObject({ leader: true, replica: false })
  })
})
