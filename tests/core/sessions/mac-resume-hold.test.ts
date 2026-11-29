/**
 * A resume Walnut makes by itself (restart, auto-recover, recovery, a folder that moved) of a session
 * whose task strongly needs a Mac's tools, on the server's own machine where that is no Mac, is held:
 * its messages wait and the session says why once (src/core/sessions/mac-resume-hold.ts). A person's
 * send, any other source, a Mac leader, a session on another host and words alone go on as before.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  tasks: new Map<string, { id: string; title: string; description?: string; tags?: string[]; cwd?: string }>(),
  sessions: new Map<string, { claudeSessionId: string; taskId?: string; host?: string; cwd?: string }>(),
  notes: [] as Array<{ sessionId: string; message: string }>,
}))

vi.mock('../../../src/core/task-manager.js', () => ({
  getTask: async (id: string) => { const t = h.tasks.get(id); if (!t) throw new Error('no task'); return t },
}))
vi.mock('../../../src/core/session-tracker.js', () => ({
  getSessionByClaudeId: async (id: string) => h.sessions.get(id) ?? null,
}))

import { bus, EventNames } from '../../../src/core/event-bus.js'
import { macToolsResumeHeld, macToolsResumeHold, WALNUT_RESUME_SOURCES } from '../../../src/core/sessions/mac-resume-hold.js'
import type { MacHostsDeps } from '../../../src/core/hosts/mac-tools-place.js'

const macs: MacHostsDeps = {
  hosts: async () => [['studio', { label: 'Studio' }]],
  tags: async () => ['macos'],
  loads: async () => [{ host: 'studio', label: 'Studio', known: true, running: 0, runningLimit: 7, busy: false, reasons: [], full: false, fullReasons: [], score: 1, weight: 50 }],
  weight: async () => 50,
}

beforeEach(() => {
  h.tasks.clear(); h.sessions.clear(); h.notes.length = 0
  h.tasks.set('t-ios', { id: 't-ios', title: 'Run xcodebuild for the share sheet' })
  h.tasks.set('t-words', { id: 't-words', title: 'Share card layout', description: 'Check it on the iOS app after it lands.' })
  h.sessions.set('s-ios', { claudeSessionId: 's-ios', taskId: 't-ios', host: '__local__' })
  h.sessions.set('s-words', { claudeSessionId: 's-words', taskId: 't-words', host: '__local__' })
  h.sessions.set('s-remote', { claudeSessionId: 's-remote', taskId: 't-ios', host: 'studio' })
  bus.subscribe('mac-resume-hold-test', (event) => {
    h.notes.push(event.data as { sessionId: string; message: string })
  }, { global: true, interest: [EventNames.SESSION_SYSTEM_EVENT] })
})
afterEach(() => { bus.unsubscribe('mac-resume-hold-test'); vi.unstubAllEnvs() })

describe('a resume Walnut makes by itself, of Mac-tools work, on a server that is no Mac', () => {
  it('is held with one sentence naming the Macs task_move takes it to', async () => {
    vi.stubEnv('WALNUT_LEADER_PLATFORM', 'linux')
    const why = await macToolsResumeHold({ host: '__local__', taskId: 't-ios' }, macs)
    expect(why).toBe('Walnut did not resume this on this computer by itself: it needs a Mac\'s tools (it mentions "xcodebuild"), and this computer, where Walnut runs now, is not a Mac. Its messages wait; a message of yours goes on with it here, or task_move takes it to a Mac: Studio.')
  })

  it('holds every Walnut resume source, says so once per session, and lets every other send through', async () => {
    vi.stubEnv('WALNUT_LEADER_PLATFORM', 'linux')
    expect([...WALNUT_RESUME_SOURCES].sort()).toEqual(['auto-recover', 'folder-moved', 'recovery', 'restart'])
    for (const source of WALNUT_RESUME_SOURCES) expect(await macToolsResumeHeld('s-ios', source)).toBe(true)
    expect(h.notes.filter((n) => n.sessionId === 's-ios')).toHaveLength(1)
    // A person's send, a retry of a message someone sent: delivered as before.
    for (const source of ['web-ui', 'retry', 'delivery-retry', undefined]) expect(await macToolsResumeHeld('s-ios', source)).toBe(false)
  })

  it('goes on as before: words alone, a session on another host, a Mac leader', async () => {
    vi.stubEnv('WALNUT_LEADER_PLATFORM', 'linux')
    expect(await macToolsResumeHeld('s-words', 'restart')).toBe(false)
    expect(await macToolsResumeHeld('s-remote', 'restart')).toBe(false)
    vi.stubEnv('WALNUT_LEADER_PLATFORM', 'darwin')
    expect(await macToolsResumeHeld('s-ios', 'restart')).toBe(false)
    expect(h.notes).toEqual([])
  })
})
