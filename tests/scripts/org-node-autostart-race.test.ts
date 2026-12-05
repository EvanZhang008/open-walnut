/**
 * The rehearsal's org node start (scripts/leader-switch/org-follow-rehearsal.ts startOrgNode): the org page starts a new VP
 * itself ("org start: starting", why created) and the rehearsal's own start follows 48 ms later. The second start is answered
 * 409 session_exists while the first one has not written its session record yet (13:21:36.724 against 13:21:37.033 in the
 * 2026-12-05 run), so the task has no session_id for a moment: the rehearsal waits for it, never fails on that moment.
 */
import { describe, expect, it } from 'vitest'
import { startOrgNode, type OrgKit } from '../../scripts/leader-switch/org-follow-rehearsal.js'

function kit(o: { sessionAppearsAfterReads: number }) {
  const calls: string[] = []
  let reads = 0
  const w = {
    api: async (_m: unknown, method: string, url: string, body?: unknown) => {
      calls.push(`${method} ${url}`)
      if (method === 'POST' && url === '/api/v1/org/vps') return { status: 201, json: { task: { id: 't1' } } }
      if (method === 'POST' && url === '/api/v1/tasks/t1/start') return { status: 409, json: { error: { code: 'session_exists', message: 'Task is already started or starting' } } }
      if (method === 'GET' && url === '/api/tasks/t1') { reads++; return { status: 200, json: { task: reads > o.sessionAppearsAfterReads ? { session_id: 's1' } : {} } } }
      if (method === 'POST' && url === '/api/v1/sessions/s1/messages') return { status: 200, json: { body } }
      return { status: 404, json: null }
    },
  }
  const k = {
    w,
    waitFor: async (_what: string, f: () => Promise<unknown>, ms: number, every = 1) => {
      const until = Date.now() + Math.min(ms, 2000)
      for (;;) { const v = await f(); if (v) return v; if (Date.now() > until) throw new Error('timed out'); await new Promise((r) => setTimeout(r, every)) }
    },
    transcriptHas: async () => true,
    sessionOn: async () => ({ host: null, cwd: '/x/tasks/t1' }),
  } as unknown as OrgKit
  return { k, calls }
}

describe('startOrgNode when org autostart started the task first', () => {
  it('waits for the autostarted session instead of failing on the 409 session_exists of the moment before its record', async () => {
    const { k, calls } = kit({ sessionAppearsAfterReads: 3 })
    const node = await startOrgNode(k, { id: 'm' } as never, null, 'hello', { name: 'VP' })
    expect(node.sid).toBe('s1')
    expect(node.answered).toBe(true)
    expect(node.why).toBe('')
    expect(calls.filter((c) => c === 'POST /api/v1/sessions/s1/messages')).toHaveLength(1)
  })

  it('still fails with the start answer when no session ever appears', async () => {
    const { k } = kit({ sessionAppearsAfterReads: 1e9 })
    const node = await startOrgNode(k, { id: 'm' } as never, null, 'hello', { name: 'VP' })
    expect(node.sid).toBe('')
    expect(node.why).toMatch(/start 409/)
  }, 60_000)
})
