/**
 * The tracker plugin's writes on a host replica that runs it for its leader: each push of a task
 * is one counted send under a stable id (a create keyed by the Walnut task, an update by the task's
 * revision), so a retry, or the same task pushed twice, never creates a second issue. The requests
 * go to a local stand-in server; the leader's side is the real route module on a fake permit.
 * With the sender not installed a push is exactly what it was.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-jira-placed-send'))

const hits: string[] = []
let server: http.Server
let baseUrl = ''
vi.mock('../../src/core/config-manager.js', () => ({
  getConfig: async () => ({ plugins: { jira: { base_url: baseUrl, project_key: 'PRJ', project: 'Tracker', auth: { type: 'pat', token: 'fake-token' } } } }),
}))

const doors = await import('../../src/core/leader/switch/doors.js')
const { answerBackendLeader } = await import('../../src/core/plugins/backend-leader-door.js')
const { installBackendLeaderSends } = await import('../../src/core/plugins/backend-leader-sends.js')
const { setPluginBackendAnswers } = await import('../../src/core/plugins/backend-elsewhere.js')
const { installReplicaLeaderSends } = await import('../../src/replica/leader-sends.js')
const { openSendJournal, sendJournalFile } = await import('../../src/replica/send-journal.js')
/** A journal of this test's own: none of an earlier test's sends is left over in it. */
let journalSeq = 0
const freshJournal = () => openSendJournal(`${sendJournalFile()}.${process.pid}.${++journalSeq}`)
const { LeaderAway } = await import('../../src/replica/backend-leader-client.js')
const { BACKEND_LEADER_PREFIX } = await import('../../src/lib/plugin-backend-names.js')
const { autoPushTask, isJiraPushSuccess } = await import('../../src/integrations/jira/sync.js')
type SendPermit = import('../../src/core/plugins/backend-leader-sends.js').SendPermit

const states = new Map<string, string>()
const permit: SendPermit = {
  trial: false,
  runtime: {
    async beginSend(_kind, opId) {
      const known = states.get(opId)
      if (known) throw doors.doorRefusal(`op ${opId} is ${known} already: never sent again`, known as 'sent')
      states.set(opId, 'sending')
    },
    reportSend(opId, outcome) { states.set(opId, outcome) },
    sendStatus(opId) { return (states.get(opId) ?? 'free') as never },
  },
}
let away = false
const client = {
  async call(route: string, body: Record<string, unknown>) {
    if (away) throw new LeaderAway('no link')
    const a = await answerBackendLeader({ hostKey: 'host-a', machineId: 'm' }, 'POST', `${BACKEND_LEADER_PREFIX}${route}`, async () => body)
    return { status: a.status, json: a.json as Record<string, unknown> }
  },
}

const task = (over: Record<string, unknown> = {}) => ({
  id: 'task-0001', title: 'Write the report', description: '', phase: 'TODO', priority: 'none',
  updated_at: '2026-01-01T00:00:00.000Z', ext: {}, ...over,
}) as never

beforeAll(async () => {
  server = http.createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`)
    res.setHeader('content-type', 'application/json')
    if (req.method === 'POST' && req.url === '/rest/api/3/issue') res.end(JSON.stringify({ id: '10001', key: 'PRJ-1' }))
    else if (req.method === 'GET') res.end(JSON.stringify({ id: '10001', key: 'PRJ-1', fields: { updated: '2026-01-02T00:00:00.000Z' } }))
    else res.end('{}')
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => { server.close() })

let removeRoutes: () => void
let replica: ReturnType<typeof installReplicaLeaderSends> | null = null
beforeEach(() => {
  hits.length = 0; states.clear(); away = false
  setPluginBackendAnswers({ elsewhere: () => null, heldOn: (id) => (id === 'jira' ? 'host-a' : null) })
  removeRoutes = installBackendLeaderSends({ permit: async () => permit })
})
afterEach(() => { replica?.uninstall(); replica = null; removeRoutes(); setPluginBackendAnswers(null) })

const creates = () => hits.filter((h) => h === 'POST /rest/api/3/issue').length

describe('a tracker push on a host replica', () => {
  it('creates an issue once however often the same task is pushed', async () => {
    replica = installReplicaLeaderSends(client, { retryMs: [0], journal: freshJournal() })
    const first = await autoPushTask(task())
    expect(isJiraPushSuccess(first)).toBe(true)
    await replica.settled()
    expect(states.get('plugin-backend:jira:jira-create:task-0001')).toBe('sent')
    // The task came back with no issue key (the write of the key was lost): pushed again, it is not created again.
    const second = await autoPushTask(task())
    expect(isJiraPushSuccess(second)).toBe(false)
    expect((second as { error: string }).error).toMatch(/never sent again/)
    expect(creates()).toBe(1)
  })

  it('sends nothing while the leader is away, and says so', async () => {
    replica = installReplicaLeaderSends(client, { retryMs: [0], journal: freshJournal() })
    away = true
    const r = await autoPushTask(task())
    expect((r as { error: string }).error).toMatch(/leader is away.*nothing was sent/i)
    expect(hits).toEqual([])
    away = false
    expect(isJiraPushSuccess(await autoPushTask(task()))).toBe(true)
    expect(creates()).toBe(1)
  })

  it('counts an update once per revision of the task, and a new revision as a new send', async () => {
    replica = installReplicaLeaderSends(client, { retryMs: [0], journal: freshJournal() })
    const withKey = (rev: string) => task({ updated_at: rev, ext: { jira: { issue_key: 'PRJ-1', issue_id: '10001' } } })
    expect(isJiraPushSuccess(await autoPushTask(withKey('r1')))).toBe(true)
    await replica.settled()
    const puts = () => hits.filter((h) => h.startsWith('PUT ')).length
    expect(puts()).toBe(1)
    expect(isJiraPushSuccess(await autoPushTask(withKey('r1')))).toBe(false)
    expect(puts()).toBe(1)
    expect(isJiraPushSuccess(await autoPushTask(withKey('r2')))).toBe(true)
    expect(puts()).toBe(2)
  })

  it('with no sender installed a push is what it was: it creates, and again on the next push, and asks nobody', async () => {
    expect(doors.replicaSendPathInstalled()).toBe(false)
    expect(isJiraPushSuccess(await autoPushTask(task()))).toBe(true)
    expect(isJiraPushSuccess(await autoPushTask(task()))).toBe(true)
    expect(creates()).toBe(2)
    expect(states.size).toBe(0)
  })
})
