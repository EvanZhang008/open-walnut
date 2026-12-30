/**
 * Router area session entry points: every way a conversation can start refuses an area task
 * before it touches anything, and no new start or resume path can skip the shared gates.
 *
 *   1. quickStartSession(existingTaskId = an area task) is refused after the host gate, before
 *      any task or session-record write and any SESSION_START event. A refused host gate
 *      reads no task (positive control, so the mocks are proven live).
 *   2. forkSessionToTask(area source) is refused before the target task is read, before any
 *      task or session record is made and before any event. An ordinary source passes the
 *      area check and stops at the next guard (positive control).
 *   3. A class ratchet over src/providers/claude-code-session.ts: it enumerates every CLI spawn
 *      site (send() with the spawn signature) and every ClaudeCodeSession construction, and
 *      fails when one appears in a method it does not know. A fresh start must be reached only
 *      from entries that run assertStartRouting first; a resume must resolve its launch policy
 *      through resolveResumeArgs before it spawns.
 *
 * ZERO real side effects: constants point at a temp home; tasks, session records, the area
 * file and the host gate are fakes; the transport factory is a stub that is asserted never to
 * run, so no daemon, CLI, socket or network is touched and no process is signalled.
 */
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { callsOf } from '../helpers/source-calls.js'
import type { RouterAreasFile } from '../../src/core/router/areas.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-router-session-entry'))

const h = vi.hoisted(() => ({
  tasks: new Map<string, Record<string, unknown>>(),
  records: new Map<string, Record<string, unknown>>(),
  areas: { value: null as unknown, error: null as Error | null },
  daemonMcp: true,
}))

const m = vi.hoisted(() => ({
  getTask: vi.fn(),
  addTask: vi.fn(async () => { throw new Error('addTask must not run') }),
  updateTask: vi.fn(async () => { throw new Error('updateTask must not run') }),
  updateTaskRaw: vi.fn(async () => { throw new Error('updateTaskRaw must not run') }),
  getSessionByClaudeId: vi.fn(),
  getSessionsForTask: vi.fn(async () => []),
  createSessionRecord: vi.fn(async () => { throw new Error('createSessionRecord must not run') }),
  updateSessionRecord: vi.fn(async () => { throw new Error('updateSessionRecord must not run') }),
  hostStartGate: vi.fn(async () => ({ error: 'host gate reached (test stop)' })),
  createSessionManager: vi.fn(() => { throw new Error('no transport may be made') }),
}))

vi.mock('../../src/core/task-manager.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getTask: m.getTask,
  addTask: m.addTask,
  updateTask: m.updateTask,
  updateTaskRaw: m.updateTaskRaw,
}))
vi.mock('../../src/core/session-tracker.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getSessionByClaudeId: m.getSessionByClaudeId,
  getSessionsForTask: m.getSessionsForTask,
  createSessionRecord: m.createSessionRecord,
  updateSessionRecord: m.updateSessionRecord,
}))
vi.mock('../../src/core/router/areas.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readRouterAreas: vi.fn(async () => {
    if (h.areas.error) throw h.areas.error
    return h.areas.value
  }),
}))
vi.mock('../../src/core/sessions/host-start-gate.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  hostStartGate: m.hostStartGate,
}))
// Never imported by the paths under test; mocked so an accidental spawn fails loudly, not for real.
vi.mock('../../src/providers/session-manager.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createSessionManager: m.createSessionManager,
  registerSessionManager: vi.fn(),
  unregisterSessionManager: vi.fn(),
}))

vi.mock('../../src/core/hosts/link.js', () => ({ link: vi.fn(async () => ({ hasCapability: () => h.daemonMcp })) }))

import { startSessionForTask } from '../../src/core/sessions/task-start.js'
import { bus } from '../../src/core/event-bus.js'
import { quickStartSession, QuickStartError } from '../../src/core/sessions/quick-start.js'
import { forkSessionToTask, SessionControlError } from '../../src/core/sessions/session-controls.js'
import { routerAreaProfile } from '../../src/core/router/session-policy.js'
import { WALNUT_HOME } from '../../src/constants.js'

const AREA_ID = 'personal'
const AREAS: RouterAreasFile = {
  version: 1,
  areas: [{ id: AREA_ID, name: 'Personal', host: '__local__', taskIds: ['t-work', 't-router', 't-unmarked'], sources: [] }],
  routers: [{ taskId: 't-router', areaId: AREA_ID, paused: false }],
  items: [],
}

let emitSpy: ReturnType<typeof vi.spyOn> | undefined

beforeEach(() => {
  h.tasks.clear()
  h.records.clear()
  h.areas.value = structuredClone(AREAS)
  h.areas.error = null
  h.daemonMcp = true
  for (const fn of Object.values(m)) fn.mockClear()
  m.getTask.mockImplementation(async (id: string) => {
    const task = h.tasks.get(id)
    if (!task) throw new Error(`Task not found: ${id}`)
    return task
  })
  m.getSessionByClaudeId.mockImplementation(async (sid: string) => h.records.get(sid))
  emitSpy?.mockRestore()
  emitSpy = vi.spyOn(bus, 'emit')
  h.tasks.set('t-work', { id: 't-work', title: 'area work', source: 'local', router_area_id: AREA_ID, phase: 'IN_PROGRESS' })
  h.tasks.set('t-router', { id: 't-router', title: 'router', source: 'local', router_area_id: AREA_ID, org_role: 'router', phase: 'IN_PROGRESS' })
  h.tasks.set('t-unmarked', { id: 't-unmarked', title: 'listed, mark missing', source: 'local', phase: 'IN_PROGRESS' })
  h.tasks.set('t-plain', { id: 't-plain', title: 'ordinary', source: 'local', phase: 'IN_PROGRESS' })
})

/** Nothing outside the area check ran: no host gate, no write, no event, no transport. */
function expectUntouched(scopeTask?: string): void {
  expect(m.hostStartGate).not.toHaveBeenCalled()
  expect(m.addTask).not.toHaveBeenCalled()
  expect(m.updateTask).not.toHaveBeenCalled()
  expect(m.updateTaskRaw).not.toHaveBeenCalled()
  expect(m.createSessionRecord).not.toHaveBeenCalled()
  expect(m.updateSessionRecord).not.toHaveBeenCalled()
  if (scopeTask) expect(m.getSessionsForTask.mock.calls).toEqual([[scopeTask]])
  else expect(m.getSessionsForTask).not.toHaveBeenCalled()
  expect(m.createSessionManager).not.toHaveBeenCalled()
  expect(emitSpy!).not.toHaveBeenCalled()
}

function quick(existingTaskId: string) {
  return quickStartSession({ message: 'hello', cwd: WALNUT_HOME, existingTaskId, source: 'quick-start', hostGate: { checked: true } })
}

describe('area start prerequisites', () => {
  it('refuses missing daemon MCP support before writing a task or session', async () => {
    h.daemonMcp = false
    await expect(startSessionForTask({ taskIdPrefix: 't-router', idle: true, source: 'api-agent' }))
      .rejects.toMatchObject({ statusCode: 409, body: { code: 'area_tools_unavailable' } })
    expectUntouched()
  })
})

describe('quickStartSession on an existing router task', () => {
  it('refuses a router task after host readiness, before any write or event', async () => {
    await expect(quick('t-router')).rejects.toBeInstanceOf(QuickStartError)
    await expect(quick('t-router')).rejects.toMatchObject({ statusCode: 409 })
    expectUntouched()
  })

  // Since 2026-11-14 only a router runs isolated: work an older build listed in an area is ordinary.
  it('does not refuse a non-router task an older build listed in the area', async () => {
    await expect(quick('t-unmarked')).resolves.toMatchObject({ id: 't-unmarked' })
  })

  it('fails closed for a router task when the area file cannot be read', async () => {
    h.areas.error = new Error('corrupt areas.json')
    await expect(quick('t-router')).rejects.toThrow()
    expectUntouched()
  })

  it('an ordinary task reaches a refused host gate before its task is read (control)', async () => {
    await expect(quickStartSession({ message: 'hello', cwd: WALNUT_HOME, existingTaskId: 't-plain', source: 'quick-start' })).rejects.toThrow('host gate reached')
    expect(m.hostStartGate).toHaveBeenCalledTimes(1)
    expect(m.getTask).not.toHaveBeenCalled()
    expect(m.addTask).not.toHaveBeenCalled()
    expect(emitSpy!).not.toHaveBeenCalled()
  })

  it('an unreadable area file does not precede a refused host gate', async () => {
    h.areas.error = new Error('corrupt areas.json')
    await expect(quickStartSession({ message: 'hello', cwd: WALNUT_HOME, existingTaskId: 't-plain', source: 'quick-start' })).rejects.toThrow('host gate reached')
    expect(m.hostStartGate).toHaveBeenCalledTimes(1)
    expect(m.getTask).not.toHaveBeenCalled()
  })

  it.each([
    ['No task found matching ID prefix "gone"', 404],
    ['Ambiguous ID prefix "t" matches 2 tasks. Be more specific.', 400],
  ])('preserves task lookup refusal %s without any writes', async (message, statusCode) => {
    m.getTask.mockRejectedValue(new Error(message))
    await expect(quick('gone')).rejects.toMatchObject({ statusCode })
    expectUntouched()
  })

  it('does not hide a task store failure as not found', async () => {
    m.getTask.mockRejectedValue(new Error('Task store unreadable'))
    await expect(quick('t-work')).rejects.toThrow('Task store unreadable')
    expectUntouched()
  })
})

describe('forkSessionToTask from an area source', () => {
  const SRC = 'src-session'

  it('refuses a source carrying a router profile, before the target task is read', async () => {
    h.records.set(SRC, { claudeSessionId: SRC, taskId: 't-router', cwd: WALNUT_HOME, profile: routerAreaProfile(AREA_ID) })
    await expect(forkSessionToTask(SRC, { task_id: 't-plain' })).rejects.toMatchObject({ statusCode: 409, extra: { code: 'area_scoped' } })
    expect(m.getTask).not.toHaveBeenCalled()
    expectUntouched()
  })

  it('refuses a router task\'s session with no profile (made before it became a router), into a new child task too', async () => {
    h.records.set(SRC, { claudeSessionId: SRC, taskId: 't-router', cwd: WALNUT_HOME })
    await expect(forkSessionToTask(SRC, { create_child_task: true, child_title: 'copy' }))
      .rejects.toBeInstanceOf(SessionControlError)
    expect(m.getTask.mock.calls.map(([id]) => id)).not.toContain('t-plain')
    expectUntouched('t-router')
  })

  it('fails closed on an unreadable area file, reading only the source task', async () => {
    h.areas.error = new Error('corrupt areas.json')
    h.records.set(SRC, { claudeSessionId: SRC, taskId: 't-work', cwd: WALNUT_HOME })
    // Said as what it is (not read, try again), never as a router's conversation.
    await expect(forkSessionToTask(SRC, { task_id: 't-plain' })).rejects.toMatchObject({ statusCode: 409, extra: { code: 'scope_unreadable' } })
    expect(m.getTask.mock.calls.map(([id]) => id)).not.toContain('t-plain')
    expectUntouched()
  })

  it('an ordinary source passes the area check and stops at the next guard (control)', async () => {
    // Codex sessions cannot fork: the guard right after the area check stops this one.
    h.records.set(SRC, { claudeSessionId: SRC, taskId: 't-plain', cwd: WALNUT_HOME, engine: 'codex' })
    await expect(forkSessionToTask(SRC, { task_id: 't-plain' })).rejects.toMatchObject({ statusCode: 409, extra: { code: 'ACP_FORK_UNSUPPORTED' } })
    expectUntouched('t-plain')
  })
})

// ── Class ratchet over the session runner's spawn sites ─────────────────────────────

const RUNNER_SRC = readFileSync(path.resolve(import.meta.dirname, '../../src/providers/claude-code-session.ts'), 'utf8')
const LINES = RUNNER_SRC.split('\n')
/** A class member's own line: two-space indent, optional modifiers, a name and "(". */
const METHOD_RE = /^ {2}(?:(?:private|public|protected|static|async|override)\s+)*([A-Za-z_$][\w$]*)\s*\(/

/** The class member whose body holds line `index`, with the line it starts on. */
function enclosingMethod(index: number): { name: string; start: number } {
  for (let i = index; i >= 0; i--) {
    const match = METHOD_RE.exec(LINES[i]!)
    if (match && !['if', 'for', 'while', 'switch', 'catch', 'return'].includes(match[1]!)) return { name: match[1]!, start: i }
  }
  throw new Error(`no enclosing method for line ${index + 1}`)
}

function linesMatching(re: RegExp): number[] {
  return LINES.flatMap((line, i) => (re.test(line) ? [i] : []))
}

function textBetween(from: number, to: number): string {
  return LINES.slice(from, to + 1).join('\n')
}

/** Every CLI spawn passes the session's permission_prompt setting in send()'s spawn signature. */
const SPAWN_SITE = /\.send\([^\n]*permission_prompt/
const FRESH_START = 'handleStart'
// performNativeReinitialize (Restart) spawns through restartThrough.
const RESUMES = new Set(['restartThrough', 'processNextNow'])
/** A cold resume's wrapper: it spawns nothing itself; the resume that sends through it is in RESUMES. */
const RESUME_WRAPPER = 'forResume'

describe('runner spawn sites stay behind the shared gates', () => {
  it('every spawn site lives in a known start or resume method', () => {
    const sites = linesMatching(SPAWN_SITE)
    expect(sites.length, 'the spawn-site pattern must still find spawns').toBeGreaterThan(0)
    const owners = new Set(sites.map((i) => enclosingMethod(i).name))
    // A new spawn site must be classified here (fresh start behind assertStartRouting, or a
    // resume behind resolveResumeArgs) before this test passes.
    expect([...owners].sort()).toEqual([FRESH_START, ...RESUMES].sort())
  })

  it('every ClaudeCodeSession construction lives in a known method', () => {
    const owners = new Set(linesMatching(/new ClaudeCodeSession\(/).map((i) => enclosingMethod(i).name))
    expect([...owners].sort()).toEqual(['attachToExisting', FRESH_START, RESUME_WRAPPER].sort())
  })

  it('a fresh start is reached only from entries that run assertStartRouting first', () => {
    const calls = linesMatching(new RegExp(`this\\.${FRESH_START}\\(`))
    expect(calls.length).toBeGreaterThan(0)
    const entries: string[] = []
    for (const call of calls) {
      const owner = enclosingMethod(call)
      entries.push(owner.name)
      // The bus entry: the SESSION_START case of init(), up to its handleStart call.
      const caseStart = owner.name === 'init'
        ? LINES.slice(owner.start, call + 1).map((l, k) => [l, owner.start + k] as const)
          .filter(([l]) => l.includes('case EventNames.SESSION_START:')).at(-1)?.[1]
        : owner.start
      expect(caseStart, `${owner.name} must call ${FRESH_START} from its SESSION_START case`).toBeDefined()
      const before = textBetween(caseStart!, call)
      // No other case label between the SESSION_START case and the call.
      expect(before.slice(before.indexOf('\n') + 1)).not.toMatch(/\bcase EventNames\./)
      expect(before, `${owner.name} must run the shared gate before ${FRESH_START}`).toMatch(/await this\.assertStartRouting\(/)
    }
    expect([...new Set(entries)].sort()).toEqual(['init', 'startSession'])
  })

  /** Every .ts file under src/ whose code matches `re`, as paths from src/. */
  function srcFilesMatching(re: RegExp): string[] {
    const src = path.resolve(import.meta.dirname, '../../src')
    const out: string[] = []
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (e.name.endsWith('.ts') && re.test(readFileSync(p, 'utf8'))) out.push(path.relative(src, p))
      }
    }
    walk(src)
    return out.sort()
  }

  it('a start is handed to the host that judges it only after the shared gate ran here, with what the gate read', () => {
    // The host takes the leader's read of a copied session's scope for what its own copies cannot
    // say yet (assertCopySource, `sourceScope`), so every hand-over comes after the gate and
    // carries the gate's own answer, never a word made up at the call.
    const calls = linesMatching(/startOnJudgingHost\(/)
    expect(calls.length).toBeGreaterThan(0)
    const entries: string[] = []
    for (const call of calls) {
      const owner = enclosingMethod(call)
      entries.push(owner.name)
      const caseStart = owner.name === 'init'
        ? LINES.slice(owner.start, call + 1).map((l, k) => [l, owner.start + k] as const)
          .filter(([l]) => l.includes('case EventNames.SESSION_START:')).at(-1)?.[1]
        : owner.start
      expect(caseStart, `${owner.name} must hand the start over from its SESSION_START case`).toBeDefined()
      const before = textBetween(caseStart!, call)
      expect(before.slice(before.indexOf('\n') + 1)).not.toMatch(/\bcase EventNames\./)
      expect(before, `${owner.name} must keep what the shared gate read before it hands the start to a host`).toMatch(/\brouted = await this\.assertStartRouting\(/)
      expect(LINES[call], `${owner.name} must hand the gate's own answer to the host`).toMatch(/, routed\)\s*$/)
    }
    expect([...new Set(entries)].sort()).toEqual(['init', 'startSession'])
    // Who starts a session on a host at all: the runner's start (above), and a resume, whose body
    // names the session it resumes and copies nothing. A new caller is a new way past the gate.
    expect(srcFilesMatching(/(?<!function )\bstartOnJudgingHost\(/)).toEqual(['providers/claude-code-session.ts'])
    expect(srcFilesMatching(/(?<!function )\bstartOnHostCatchingUp\(/)).toEqual(['providers/host-judged-runner.ts', 'providers/host-resume.ts'])
    // The leader's word is made in one place (the gate's answer), rides the start's bundle, and is
    // read by the host's start route: no other file writes or reads it.
    expect(srcFilesMatching(/\bsourceScope\b/)).toEqual([
      'core/session-channel/host-api.ts', 'core/session-channel/host-routes.ts',
      'providers/claude-code-session.ts', 'providers/host-judged-runner.ts', 'providers/host-start-bundle.ts',
    ])
  })

  it('every way a CLI is made to copy a conversation passes the copy check', () => {
    // Two ways exist: a fork's own start (the fresh start above, behind assertStartRouting, which
    // asks assertCopySource), and an untouched fork forked again from its parent on a later send
    // or Restart (untouched-fork.ts). 2026-12-23: the second asked nothing, so a copy the gate had
    // refused was made by the next message to its row. A third way is a new member of the class:
    // it must ask assertCopySource too, and be named here.
    const forkFlag = /['"]--fork-session['"]/
    const writers = srcFilesMatching(forkFlag).filter((f) => {
      const text = readFileSync(path.resolve(import.meta.dirname, '../../src', f), 'utf8')
      // A file that only reads the flag off a command line (includes, drop, a Set of flags) makes no copy.
      return text.split('\n').some((l) => forkFlag.test(l) && /\.push\(|\[\s*'--resume'/.test(l))
    })
    expect(writers).toEqual(['providers/claude-code-session.ts', 'providers/untouched-fork.ts'])
    expect(linesMatching(/\.push\(['"]--fork-session['"]\)/).map((i) => enclosingMethod(i).name)).toEqual(['send'])
    const again = linesMatching(/\bforkAgainArgs\(args,/)
    expect(again.length).toBe(2)
    for (const call of again) {
      const from = LINES.slice(0, call).map((l, k) => [l, k] as const).filter(([l]) => /\bforkAgainFrom\(/.test(l)).at(-1)![1]
      expect(textBetween(from, call), `line ${call + 1}: an untouched fork is forked again only after the copy check`)
        .toMatch(/await assertCopySource\(again\.parent, /)
    }
    // The fork's own start asks the same check, inside the shared gate.
    const gate = linesMatching(/private async assertStartRouting\(/)[0]
    const gateEnd = LINES.findIndex((l, k) => k > gate && /^ {2}\}$/.test(l))
    expect(textBetween(gate, gateEnd)).toMatch(/await assertCopySource\(data\.forkedFromSessionId, /)
  })

  it('every door that seeds a row for a copy asks the copy rule first', () => {
    // A row seeded for a copy the session runner then refused stayed behind as a fork of its
    // source, with a task made for it (2026-12-23). A new door that seeds one is a new member of
    // the class: it asks first (session-controls.ts assertMayCopy), and is named here.
    const text = (f: string): string => readFileSync(path.resolve(import.meta.dirname, '../../src', f), 'utf8')
    const seeders = srcFilesMatching(/\bcreateSessionRecord\(/).filter((f) => /\bforkedFromSessionId\b/.test(text(f)))
    const DOORS = ['core/sessions/lane-fork.ts', 'core/sessions/session-controls.ts', 'core/sessions/session-rewind.ts', 'core/sessions/side-thread-fork.ts']
    expect(seeders).toEqual([
      'core/session-tracker.ts', // where a row is made
      ...DOORS,
      'core/sessions/task-start.ts', // seeds the start its caller asked for; a copy's caller is one of the doors
      'providers/claude-code-session.ts', // the runner, behind assertStartRouting (above)
    ].sort())
    for (const f of DOORS) {
      const src = text(f)
      const asks = src.indexOf('await assertMayCopy(')
      const seeds = src.indexOf('await createSessionRecord(')
      expect(asks, `${f} asks the copy rule`).toBeGreaterThanOrEqual(0)
      expect(asks, `${f} asks before it seeds a row`).toBeLessThan(seeds)
      // A door that copies a session without reading its transcript asks what the copy is made of
      // (copy-source.ts): a session that holds no conversation is copied as what it shows, cut at
      // its rewind point (2026-12-23: three doors named or went past such a session, each its own
      // way). A rewind reads the transcript it goes back in, so a session with none is refused there.
      if (f !== 'core/sessions/session-rewind.ts') expect(src, `${f} asks what the copy is made of`).toMatch(/\bcopySourceFor\(/)
      // A door that keeps its source's profile (persona, tool list) on the row gives it to the start
      // too: the copy's first process reads the start, and ran with every tool (2026-12-30, a rewind).
      const starts = src.indexOf('bus.emit(EventNames.SESSION_START', seeds)
      const keeps = /\bprofile: \w+\.profile\b/
      expect(keeps.test(src.slice(starts)), `${f}: the row and the start agree on the profile`).toBe(keeps.test(src.slice(seeds, starts)))
    }
    // A task's move forks its old session's transcript through task-start.ts (engine-switch.ts, the
    // second tier). That is a copy of a session too: a session that went back in place and wrote no
    // line since is copied at the point it went back to, and the start names that point. Another
    // caller that starts a task's session as a fork is a new member of the class, and is named here.
    const forkStarters = srcFilesMatching(/\bstartSessionForTask\(/).filter((f) => /\bforkedFromSessionId\b/.test(text(f)))
    // web/routes/sessions.ts: its one start is a quick start in a pod of its own, which names no session to copy.
    expect(forkStarters).toEqual(['core/sessions/engine-switch.ts', 'core/sessions/task-start.ts', 'web/routes/sessions.ts'])
    expect(callsOf(text('web/routes/sessions.ts'), 'startSessionForTask').map((c) => /forkedFromSessionId/.test(c))).toEqual([false])
    expect(text('core/sessions/engine-switch.ts'), 'a move asks the point its old session went back to').toMatch(/\bpendingCutOf\(old\)/)
    expect(text('core/sessions/task-start.ts'), 'and the start it asks for names that point')
      .toMatch(/resumeSessionAtMessageUuid: params\.forkCut\.rewoundAtMessageUuid/)
  })

  it('every resume resolves its launch policy before it spawns', () => {
    for (const site of linesMatching(SPAWN_SITE)) {
      const owner = enclosingMethod(site)
      if (!RESUMES.has(owner.name)) continue
      expect(textBetween(owner.start, site), `${owner.name} must call resolveResumeArgs before line ${site + 1}`)
        .toMatch(/await this\.resolveResumeArgs\(sessionId\)/)
    }
  })
})
