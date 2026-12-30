/**
 * A resume Walnut makes by itself (auto-recover, recovery, a folder that moved, a leader switch's
 * restart or delivery) of a session whose task needs a Mac's tools, on the server's own
 * machine where that is no Mac, is held as the task's start_queue entry (src/core/sessions/
 * mac-resume-hold.ts): the task reads waiting for a Mac with why, every send but a person's waits,
 * a Mac that can take it takes the task (a move), a person's message or Restart goes on here saying
 * what it lacks, Start now and Cancel end the wait, and after 12 hours it ends. A person's Restart
 * starts no hold (2026-11-30 review). A Mac leader reads nothing; a brief that names a Mac command, a `host:local` tag
 * and a session on another host go on as before.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StartQueueEntry } from '../../../src/core/types.js'

type T = { id: string; title: string; description?: string; tags?: string[]; cwd?: string; phase?: string; start_queue?: StartQueueEntry | null }
const h = vi.hoisted(() => ({
  tasks: new Map<string, T>(),
  sessions: new Map<string, { claudeSessionId: string; taskId?: string; host?: string; cwd?: string; engine?: string }>(),
  current: new Map<string, string>(),
  events: [] as Array<{ name: string; data: Record<string, unknown>; source?: string }>,
  recordReads: 0,
}))

vi.mock('../../../src/core/task-manager.js', () => ({
  getTask: async (id: string) => { const t = h.tasks.get(id); if (!t) throw new Error('no task'); return { ...t } },
  updateTaskRaw: async (id: string, fn: (cur: T) => Partial<T> | null) => {
    const cur = h.tasks.get(id)
    const patch = cur ? fn(cur) : null
    if (!cur || !patch) return { changed: false }
    h.tasks.set(id, { ...cur, ...patch })
    return { changed: true }
  },
}))
vi.mock('../../../src/core/session-tracker.js', () => ({
  getSessionByClaudeId: async (id: string) => { h.recordReads++; return h.sessions.get(id) ?? null },
}))
vi.mock('../../../src/core/sessions/task-session-claim.js', () => ({
  taskConversation: async (taskId: string) => h.sessions.get(h.current.get(taskId) ?? ''),
}))

import { bus, EventNames } from '../../../src/core/event-bus.js'
import {
  endsHold, macToolsResumeHeld, MOVE_RETRY_MS, personEndsHold, resetMacHoldsForTest, serveMacHold, WALNUT_RESUME_SOURCES, type HoldDeps,
} from '../../../src/core/sessions/mac-resume-hold.js'
import { CAPABLE_HOST_WAIT_MS } from '../../../src/core/sessions/capable-host-wait.js'
import { queuedWaitingOn } from '../../../src/core/user-status.js'
import { taskExecution } from '../../../src/ops/task-execution.js'
import type { MacHostsDeps } from '../../../src/core/hosts/mac-tools-place.js'

const view = (host: string, known: boolean) => ({ host, label: host === 'home-pc' ? 'Home PC' : host, known, running: 0, runningLimit: 7, busy: false, reasons: [], full: false, fullReasons: [], score: 1, weight: 50 })
let homeUp = false
const macs: MacHostsDeps = {
  hosts: async () => [['home-pc', { label: 'Home PC' }]],
  tags: async () => ['macos'],
  loads: async () => [view('home-pc', homeUp)],
  weight: async () => 50,
}
let clock = Date.parse('2026-11-30T10:00:00Z')
const moves: Array<{ taskId: string; host: string; reason: string }> = []
let moveFails = false
const deps: HoldDeps = {
  macs,
  move: async (taskId, host, reason) => {
    moves.push({ taskId, host, reason })
    if (moveFails) throw new Error('the engine is not signed in on home-pc')
    // The move made a new session on the Mac: the task's conversation is it now.
    h.sessions.set('s-mac', { claudeSessionId: 's-mac', taskId, host })
    h.current.set(taskId, 's-mac')
    return { state: 'done' }
  },
  now: () => clock,
}
const flush = () => new Promise((r) => setTimeout(r, 0))
const said = () => h.events.filter((e) => e.name === EventNames.SESSION_SYSTEM_EVENT).map((e) => String(e.data.message))
const kicks = () => h.events.filter((e) => e.name === EventNames.SESSION_SEND)

beforeEach(() => {
  h.tasks.clear(); h.sessions.clear(); h.current.clear(); h.events.length = 0; h.recordReads = 0
  moves.length = 0; moveFails = false; homeUp = false; clock = Date.parse('2026-11-30T10:00:00Z')
  resetMacHoldsForTest()
  h.tasks.set('t-ios', { id: 't-ios', title: 'Run the share sheet tests', tags: ['mac-only'], phase: 'IN_PROGRESS' })
  h.tasks.set('t-words', { id: 't-words', title: 'Share card layout', description: 'Run xcodebuild, then check it on the iOS app.', phase: 'IN_PROGRESS' })
  h.tasks.set('t-here', { id: 't-here', title: 'Tidy the notes', tags: ['host:local'], phase: 'IN_PROGRESS' })
  h.sessions.set('s-ios', { claudeSessionId: 's-ios', taskId: 't-ios', host: '__local__' })
  h.sessions.set('s-words', { claudeSessionId: 's-words', taskId: 't-words', host: '__local__' })
  h.sessions.set('s-here', { claudeSessionId: 's-here', taskId: 't-here', host: '__local__' })
  h.sessions.set('s-remote', { claudeSessionId: 's-remote', taskId: 't-ios', host: 'devbox' })
  h.current.set('t-ios', 's-ios')
  bus.subscribe('mac-resume-hold-test', (event) => {
    h.events.push({ name: event.name, data: event.data as Record<string, unknown>, source: (event as { source?: string }).source })
  }, { global: true, interest: [EventNames.SESSION_SYSTEM_EVENT, EventNames.SESSION_SEND] })
  vi.stubEnv('WALNUT_LEADER_PLATFORM', 'linux')
})
afterEach(() => { bus.unsubscribe('mac-resume-hold-test'); vi.unstubAllEnvs() })

describe('a resume Walnut makes by itself, of Mac-tools work, on a server that is no Mac', () => {
  it('is held as the task\'s wait for a Mac: the status and task_get say why, the session says it once', async () => {
    expect(await macToolsResumeHeld('s-ios', 'auto-recover', deps)).toBe(true)
    const entry = h.tasks.get('t-ios')!.start_queue!
    expect(entry).toMatchObject({ held_session: 's-ios', host: '@macos', reason: 'home-pc is out of reach', wait_for_host: true, mac_why: 'it is tagged mac-only', params: {} })
    expect(queuedWaitingOn(entry)).toBe('Waiting for a machine with macos because it is tagged mac-only (home-pc is out of reach): Walnut starts it automatically when one is back')
    // Its session's CLI may be up (a leader switch restarts it idle): task_get still reads it queued.
    expect(taskExecution({ start_queue: entry, session_id: 's-ios', session_status: { process_status: 'idle' } })).toMatchObject({
      state: 'queued', waiting_for: 'a machine with macos to come back (home-pc is out of reach), because it is tagged mac-only', waits_for_host: '@macos',
    })
    expect(said()).toEqual(['Walnut did not resume this on this computer by itself: it needs a Mac\'s tools (it is tagged mac-only), and this computer, where Walnut runs now, is not a Mac. '
      + 'It waits for a Mac (home-pc is out of reach) and goes there when one can take it, for up to 12 hours; a message of yours goes on with it here.'])
    // Another resume of the same session: held, nothing said again, the entry kept.
    expect(await macToolsResumeHeld('s-ios', 'leader-switch-restart', deps)).toBe(true)
    expect(said()).toHaveLength(1)
    expect(h.tasks.get('t-ios')!.start_queue!.at).toBe(entry.at)
  })

  it('while held, every send but a person\'s waits: a lead\'s task_send, a subtask\'s reply, a trigger, a retry', async () => {
    await macToolsResumeHeld('s-ios', 'auto-recover', deps)
    for (const source of ['task-send', 'agent-ready', 'trigger', 'retry', 'delivery-retry', 'engine-switch', 'session-runner', 'web-ui', undefined]) {
      expect(await macToolsResumeHeld('s-ios', source, deps), String(source)).toBe(true)
    }
    expect(h.tasks.get('t-ios')!.start_queue?.held_session).toBe('s-ios')
  })

  it('a person\'s own message ends the hold and goes on here, saying what it lacks', async () => {
    await macToolsResumeHeld('s-ios', 'auto-recover', deps)
    expect(await macToolsResumeHeld('s-ios', 'ui', deps)).toBe(false)
    expect(h.tasks.get('t-ios')!.start_queue).toBeNull()
    expect(said().at(-1)).toBe('Walnut runs this on this computer, which is not a Mac, though it is tagged mac-only (a person continues it here): a Mac\'s tools (Xcode, simulators, the Keychain) are not there.')
    // Its send is on its way already: no second kick.
    expect(kicks()).toEqual([])
    // Nothing holds it now: an agent's send goes on too.
    expect(await macToolsResumeHeld('s-ios', 'task-send', deps)).toBe(false)
  })

  it('a person\'s Restart is no resume of Walnut\'s: it starts no hold, and it ends one', async () => {
    expect(WALNUT_RESUME_SOURCES.has('restart')).toBe(false)
    expect(endsHold('restart')).toBe(true)
    expect(await macToolsResumeHeld('s-ios', 'restart', deps)).toBe(false)
    expect(h.tasks.get('t-ios')!.start_queue ?? null).toBeNull()
    await macToolsResumeHeld('s-ios', 'leader-switch-restart', deps)
    expect(await macToolsResumeHeld('s-ios', 'restart', deps)).toBe(false)
    expect(h.tasks.get('t-ios')!.start_queue).toBeNull()
  })

  it('a Mac that can take it now takes the task at once (a move), and the entry goes once it is there', async () => {
    homeUp = true
    expect(await macToolsResumeHeld('s-ios', 'auto-recover', deps)).toBe(true)
    await vi.waitFor(() => expect(h.tasks.get('t-ios')!.start_queue).toBeNull())
    expect(moves).toEqual([{ taskId: 't-ios', host: 'home-pc', reason: 'it needs a Mac\'s tools (it is tagged mac-only), and Home PC is a Mac that can take it' }])
  })

  it('a Mac that comes back takes it on the queue\'s pass; a move that fails waits MOVE_RETRY_MS, then tries again', async () => {
    await macToolsResumeHeld('s-ios', 'auto-recover', deps)
    await flush()
    const entry = () => h.tasks.get('t-ios')!.start_queue!
    expect(await serveMacHold(h.tasks.get('t-ios') as never, entry(), deps)).toBe('held')
    expect(moves).toEqual([])
    homeUp = true; moveFails = true
    expect(await serveMacHold(h.tasks.get('t-ios') as never, entry(), deps)).toBe('moving')
    await vi.waitFor(() => expect(moves).toHaveLength(1))
    await flush(); await flush()
    expect(entry().held_session).toBe('s-ios')
    clock += MOVE_RETRY_MS - 1
    expect(await serveMacHold(h.tasks.get('t-ios') as never, entry(), deps)).toBe('held')
    clock += 1; moveFails = false
    expect(await serveMacHold(h.tasks.get('t-ios') as never, entry(), deps)).toBe('moving')
    await vi.waitFor(() => expect(h.tasks.get('t-ios')!.start_queue).toBeNull())
    expect(moves).toHaveLength(2)
  })

  it('a move refused for good ends the wait at once with its reason, never 12 hours on no Mac', async () => {
    homeUp = true
    let tries = 0
    const refusing = { ...deps, move: async () => { tries++; throw Object.assign(new Error('This conversation is too long to go along whole.'), { code: 'conversation_too_long' }) } }
    expect(await macToolsResumeHeld('s-ios', 'auto-recover', refusing)).toBe(true)
    await vi.waitFor(() => expect(h.tasks.get('t-ios')!.start_queue).toBeNull())
    await vi.waitFor(() => expect(said().at(-1)).toMatch(/^It did not resume on a Mac\. This conversation is too long to go along whole\. Its messages still wait/))
    expect(tries).toBe(1)
  })

  it('after 12 hours the wait ends, said in the session; its messages still wait', async () => {
    await macToolsResumeHeld('s-ios', 'auto-recover', deps)
    clock += CAPABLE_HOST_WAIT_MS
    expect(await serveMacHold(h.tasks.get('t-ios') as never, h.tasks.get('t-ios')!.start_queue!, deps)).toBe('ended')
    expect(h.tasks.get('t-ios')!.start_queue).toBeNull()
    await vi.waitFor(() => expect(said()).toHaveLength(2))
    expect(said().at(-1)).toMatch(/^It waited 12 hours for a Mac and did not resume: it needs a Mac's tools \(it is tagged mac-only\), .* No Mac can take it now: Home PC \(home-pc\): not connected now\..* Its messages still wait; a message of yours goes on with it here, or task_move takes it to a Mac\.$/)
    expect(kicks()).toEqual([])
  })

  it('a session that is no longer the task\'s drops the hold; a Mac leading again delivers it where it is', async () => {
    await macToolsResumeHeld('s-ios', 'auto-recover', deps)
    vi.stubEnv('WALNUT_LEADER_PLATFORM', 'darwin')
    expect(await serveMacHold(h.tasks.get('t-ios') as never, h.tasks.get('t-ios')!.start_queue!, deps)).toBe('dropped')
    expect(kicks().map((k) => k.source)).toEqual(['mac-hold-continue'])
    vi.stubEnv('WALNUT_LEADER_PLATFORM', 'linux')
    await macToolsResumeHeld('s-ios', 'auto-recover', deps)
    h.current.set('t-ios', 's-remote')
    expect(await serveMacHold(h.tasks.get('t-ios') as never, h.tasks.get('t-ios')!.start_queue!, deps)).toBe('dropped')
    expect(h.tasks.get('t-ios')!.start_queue).toBeNull()
  })

  it('Start now goes on here as the person\'s word; Cancel ends the wait and leaves its messages queued', async () => {
    await macToolsResumeHeld('s-ios', 'auto-recover', deps)
    expect(await personEndsHold(h.tasks.get('t-ios')!, true)).toEqual({ taskId: 't-ios', title: 'Run the share sheet tests', started: true, sessionId: 's-ios' })
    expect(kicks().map((k) => k.source)).toEqual(['mac-hold-continue'])
    expect(await macToolsResumeHeld('s-ios', 'mac-hold-continue', deps)).toBe(false)
    await macToolsResumeHeld('s-ios', 'auto-recover', deps)
    expect(await personEndsHold(h.tasks.get('t-ios')!, false)).toMatchObject({ started: false })
    expect(h.tasks.get('t-ios')!.start_queue).toBeNull()
    expect(said().at(-1)).toBe('The wait for a Mac was cancelled: it stays on this computer with its messages queued; a message of yours goes on with it here, or task_move takes it to a Mac.')
    expect(kicks()).toHaveLength(1)
  })

  it('goes on as before: a brief that names a Mac command, a host:local tag, a session on another host, a completed task', async () => {
    expect(await macToolsResumeHeld('s-words', 'auto-recover', deps)).toBe(false)
    expect(await macToolsResumeHeld('s-here', 'auto-recover', deps)).toBe(false)
    expect(await macToolsResumeHeld('s-remote', 'auto-recover', deps)).toBe(false)
    h.tasks.set('t-ios', { ...h.tasks.get('t-ios')!, phase: 'COMPLETE' })
    expect(await macToolsResumeHeld('s-ios', 'auto-recover', deps)).toBe(false)
    expect(said()).toEqual([])
  })

  it('a Mac leader reads nothing: the platform is asked before the session record', async () => {
    vi.stubEnv('WALNUT_LEADER_PLATFORM', 'darwin')
    for (const source of [...WALNUT_RESUME_SOURCES, 'ui', 'task-send']) expect(await macToolsResumeHeld('s-ios', source, deps)).toBe(false)
    expect(h.recordReads).toBe(0)
    expect(h.tasks.get('t-ios')!.start_queue ?? null).toBeNull()
  })
})
