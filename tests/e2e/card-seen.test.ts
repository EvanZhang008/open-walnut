/**
 * A card's seen mark on a real server (src/web/routes/card-seen-v1.ts, core/org/card-seen-store.ts):
 * the person marks one card of a node's thread seen and reads it back (the server keeps it); a card
 * keeps its newest mark; a session marks one too, recorded as its task; his Undo takes it off, and
 * after SEEN_UNDO_MS it is refused 409 undo_gone with the mark kept; refusals for a card not named
 * whole, a `how` other than acknowledged, a thread the node does not hold; a thread merged away is
 * marked under the thread it went into; every replica answers 503 primary_only. The mark never
 * changes the thread. Only the Claude CLI is mocked (no CLI runs). Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-card-seen'))
// Which replica this server plays for one case (null: the primary), as tests/e2e/org-threads-read.test.ts.
const role = vi.hoisted(() => ({ kind: null as null | 'companion' | 'host' }))
vi.mock('../../src/core/server-role.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/server-role.js')>()
  return {
    ...real,
    isCompanion: () => role.kind === 'companion',
    isFollower: () => role.kind !== null,
    followerName: () => real.followerNameOf(role.kind, { WALNUT_HOST_LABEL: 'Test Box' }),
  }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { mergeThread } from '../../src/core/org/threads-store.js'
import { SEEN_UNDO_MS } from '../../src/core/org/card-seen.js'
import { cardSeenFile } from '../../src/core/org/card-seen-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

const LEAD_SID = '77777777-6666-4777-8888-999999999990'
let base = ''
let leadId = ''

async function api(method: string, p: string, body?: unknown, sid?: string): Promise<{ status: number; json: any }> {
  const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, json: await res.json().catch(() => null) }
}
const seenPath = () => `/api/v1/tasks/${leadId}/card-seen`
const undoPath = (thread: string, row: string) => `${seenPath()}?${new URLSearchParams({ thread, row }).toString()}`
const threadOf = async (id: string): Promise<OrgThread> => ((await api('GET', `/api/v1/tasks/${leadId}/threads`)).json.threads as OrgThread[]).find((t) => t.id === id)!
const newThread = async (text: string): Promise<string> => {
  const made = await api('POST', `/api/v1/tasks/${leadId}/threads`, { text })
  expect(made.status).toBe(201)
  return made.json.thread.id
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  leadId = (await ensureProjectLead('Garden')).id
  await createSessionRecord(LEAD_SID, leadId, 'Garden', WALNUT_HOME)
  await updateSessionRecord(LEAD_SID, { process_status: 'stopped' })
})

afterAll(async () => {
  role.kind = null
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a card\'s seen mark', () => {
  let threadId = ''

  it('the person marks one card seen; a new read has it; the thread is unchanged', async () => {
    threadId = await newThread('How is the squash doing?')
    const before = await threadOf(threadId)
    expect((await api('GET', seenPath())).json.marks).toEqual([])

    const r = await api('POST', seenPath(), { thread: threadId, row: 'msg-garden-1' })
    expect(r.status).toBe(201)
    expect(r.json).toMatchObject({ task_id: leadId, mark: { thread: threadId, row: 'msg-garden-1', how: 'acknowledged', by: 'human' } })
    const read = await api('GET', seenPath())
    expect(read.status).toBe(200)
    expect(read.json.marks).toEqual([r.json.mark])

    const after = await threadOf(threadId)
    expect(after.state).toBe(before.state)
    expect(after.closed).toEqual(before.closed)
    expect(after.messages).toEqual(before.messages)
  })

  it('a mark again on the same card keeps one mark, the newest', async () => {
    const r = await api('POST', seenPath(), { thread: threadId, row: 'msg-garden-1', how: 'acknowledged' })
    expect(r.status).toBe(201)
    const marks = (await api('GET', seenPath())).json.marks
    expect(marks).toEqual([r.json.mark])
  })

  it('a session marks a card too, recorded as its task', async () => {
    const r = await api('POST', seenPath(), { thread: threadId, row: 'msg-garden-2' }, LEAD_SID)
    expect(r.status).toBe(201)
    expect(r.json.mark.by).toBe(`task:${leadId}`)
    expect((await api('GET', seenPath())).json.marks.map((m: { row: string }) => m.row)).toEqual(['msg-garden-1', 'msg-garden-2'])
  })

  it('a session\'s mark of his card is kept beside his, and its Undo takes off only its own (review r2 S1)', async () => {
    const r = await api('POST', seenPath(), { thread: threadId, row: 'msg-garden-1' }, LEAD_SID)
    expect(r.status).toBe(201)
    const both = (await api('GET', seenPath())).json.marks.filter((m: { row: string }) => m.row === 'msg-garden-1').map((m: { by: string }) => m.by)
    expect(both.sort()).toEqual(['human', `task:${leadId}`].sort())
    const undo = await api('DELETE', undoPath(threadId, 'msg-garden-1'), undefined, LEAD_SID)
    expect(undo.status).toBe(200)
    expect(undo.json.mark.by).toBe(`task:${leadId}`)
    expect((await api('GET', seenPath())).json.marks.filter((m: { row: string }) => m.row === 'msg-garden-1').map((m: { by: string }) => m.by)).toEqual(['human'])
  })

  it('his Undo takes the mark off that card alone; again, no_mark', async () => {
    const r = await api('DELETE', undoPath(threadId, 'msg-garden-1'))
    expect(r.status).toBe(200)
    expect(r.json.mark).toMatchObject({ thread: threadId, row: 'msg-garden-1' })
    expect((await api('GET', seenPath())).json.marks.map((m: { row: string }) => m.row)).toEqual(['msg-garden-2'])
    // The session's mark of msg-garden-2 is its own: his Undo of that card finds none of his.
    expect((await api('DELETE', undoPath(threadId, 'msg-garden-2'))).json.error.code).toBe('no_mark')
    const again = await api('DELETE', undoPath(threadId, 'msg-garden-1'))
    expect(again.status).toBe(404)
    expect(again.json.error.code).toBe('no_mark')
  })

  it('an Undo after its window is refused 409 undo_gone, and the mark stays', async () => {
    // Age the mark past the window in the store itself: the server's clock decides.
    const file = JSON.parse(await fs.readFile(cardSeenFile(), 'utf8'))
    const old = new Date(Date.now() - SEEN_UNDO_MS - 60_000).toISOString()
    for (const m of file.marks) if (m.row === 'msg-garden-2') m.at = old
    await fs.writeFile(cardSeenFile(), JSON.stringify(file))
    const r = await api('DELETE', undoPath(threadId, 'msg-garden-2'), undefined, LEAD_SID)
    expect(r.status).toBe(409)
    expect(r.json.error.code).toBe('undo_gone')
    expect((await api('GET', seenPath())).json.marks).toEqual([expect.objectContaining({ row: 'msg-garden-2', at: old })])
  })

  it('refusals: a card not named whole, a how other than acknowledged, a thread the node does not hold', async () => {
    const before = (await api('GET', seenPath())).json.marks
    for (const b of [{}, { thread: threadId }, { row: 'msg-garden-1' }, { thread: 'bed-3', row: 'msg-garden-1' }, { thread: threadId, row: '' }, { thread: threadId, row: 'a\nb' }]) {
      const r = await api('POST', seenPath(), b)
      expect(r.status, JSON.stringify(b)).toBe(400)
      expect(r.json.error.code).toBe('bad_request')
    }
    for (const how of ['chose', 'replied', 'glanced', 1]) {
      const r = await api('POST', seenPath(), { thread: threadId, row: 'msg-garden-1', how })
      expect(r.status, String(how)).toBe(400)
      expect(r.json.error.code).toBe('bad_request')
    }
    const unknown = await api('POST', seenPath(), { thread: 'th-00000000dead', row: 'msg-garden-1' })
    expect(unknown.status).toBe(404)
    expect(unknown.json.error.code).toBe('unknown_thread')
    expect((await api('GET', seenPath())).json.marks).toEqual(before)
  })

  it('a thread merged away: a mark keeps the id its card named and is read while that id lives in the thread it went into', async () => {
    const beans = await newThread('Are the beans climbing the netting yet?')
    const peas = await newThread('Did the peas come up along the fence?')
    const early = await api('POST', seenPath(), { thread: beans, row: 'msg-beans-1' })
    expect(early.status).toBe(201)
    await mergeThread(leadId, beans, peas, 'human')

    const r = await api('POST', seenPath(), { thread: beans, row: 'msg-beans-2' })
    expect(r.status).toBe(201)
    expect(r.json.mark.thread).toBe(beans)
    const stored = JSON.parse(await fs.readFile(cardSeenFile(), 'utf8')).marks as Array<{ thread: string; row: string; node: string }>
    expect(stored.find((m) => m.row === 'msg-beans-2')).toMatchObject({ thread: beans, node: leadId })
    const read = (await api('GET', seenPath())).json.marks as Array<{ thread: string; row: string }>
    expect(read.filter((m) => m.row.startsWith('msg-beans')).map((m) => `${m.thread}/${m.row}`)).toEqual([`${beans}/msg-beans-1`, `${beans}/msg-beans-2`])
    // His Undo by the id the card named finds the same card.
    const undo = await api('DELETE', undoPath(beans, 'msg-beans-1'))
    expect(undo.status).toBe(200)
    expect(undo.json.mark.thread).toBe(beans)
  })

  it.each([
    ['the companion', 'companion', 'The cloud companion could not reach your Mac just now.'],
    ['a host replica', 'host', 'The Walnut server on Test Box could not reach your Mac just now.'],
  ] as const)('%s answers 503 primary_only for reads and writes', async (_name, kind, sentence) => {
    role.kind = kind
    try {
      for (const r of [await api('GET', seenPath()), await api('POST', seenPath(), { thread: threadId, row: 'msg-garden-3' }), await api('DELETE', undoPath(threadId, 'msg-garden-2'))]) {
        expect(r.status).toBe(503)
        expect(r.json.error.code).toBe('primary_only')
        expect(r.json.error.message).toBe(sentence)
      }
    } finally {
      role.kind = null
    }
    expect((await api('GET', seenPath())).json.marks.some((m: { row: string }) => m.row === 'msg-garden-3')).toBe(false)
  })
})
