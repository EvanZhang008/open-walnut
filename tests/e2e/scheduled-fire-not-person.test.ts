/**
 * E2E: a /loop's prompt, fired again by Claude Code's scheduler, is not the person's message in
 * what the server answers (2026-12-20: one /loop typed once read as 20 `sentBy: "person"` rows in
 * task_history, 19 of them hourly fires; a person row is the word every task takes for the user's
 * go-ahead).
 *
 * The transcript is shaped as Claude Code 2.1.322 writes it: the typed prompt with
 * `turnOrigin: "sdk"`, each fire with `wakeupSource: "loop_wakeup"` and `turnOrigin: "scheduled"`
 * and no `origin`. Read through the two routes every reader goes through: the transcript route
 * task_history and the phone read (`sentBy`, `personText`), and the console's history route
 * (`agentOrigin`).
 *
 * What's real: the server, both routes, the JSONL read and both parsers, the projection.
 * What's mocked: constants.js (temp dir) and the local file reader's transport.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-scheduled-fire'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME, CLAUDE_HOME, SESSIONS_FILE, TRANSCRIPT_CACHE_DIR } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { encodeProjectPath } from '../../src/core/session-history.js'

const CWD = '/Users/test/mill-project'
const SID = '5c4ed01e-0000-4000-8000-00000000f1e5'
const TASK = 'scheduled-fire-task-001'
const PROMPT = 'check the mill, rate it with two agents until 8/10'
const LOOP = `/loop ${PROMPT}`
const COMMAND = `<command-message>loop</command-message>\n<command-name>/loop</command-name>\n<command-args>${PROMPT}</command-args>`
const SKILL = '# /loop — schedule a recurring or self-paced prompt\n\nParse the input below into an interval and a prompt.'
const PLAIN = 'yes, go ahead and ship the mill report'

let server: HttpServer
let port: number
const get = async (p: string) => {
  const res = await fetch(`http://localhost:${port}${p}`)
  return { status: res.status, body: await res.json() as Record<string, any> }
}

/** One prompt as the CLI writes it: enqueue, dequeue, the command line, the skill's line, the reply. */
function turn(n: number, minute: number, mark: Record<string, unknown>): unknown[] {
  const at = (s: number) => `2026-12-19T16:${String(minute).padStart(2, '0')}:${String(s).padStart(2, '0')}.000Z`
  const { turnOrigin: _turnOrigin, ...companion } = mark
  const base = { parentUuid: null, isSidechain: false, userType: 'external', entrypoint: 'sdk-cli', sessionId: SID, cwd: CWD }
  return [
    { type: 'queue-operation', operation: 'enqueue', timestamp: at(0), sessionId: SID, content: LOOP },
    { type: 'queue-operation', operation: 'dequeue', timestamp: at(0), sessionId: SID },
    { ...base, type: 'user', uuid: `u${n}`, promptId: `p${n}`, timestamp: at(1), message: { role: 'user', content: COMMAND }, ...mark },
    { ...base, type: 'user', uuid: `m${n}`, promptId: `p${n}`, timestamp: at(1), isMeta: true, turnCompanion: true, message: { role: 'user', content: [{ type: 'text', text: SKILL }] }, ...companion },
    { ...base, type: 'assistant', uuid: `a${n}`, timestamp: at(5), message: { id: `r${n}`, role: 'assistant', content: [{ type: 'text', text: `Round ${n}: nothing new yet.` }] } },
  ]
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(path.join(WALNUT_HOME, 'tasks'), { recursive: true })
  const now = new Date().toISOString()
  await fs.writeFile(path.join(WALNUT_HOME, 'tasks', 'tasks.json'), JSON.stringify({
    version: 1,
    tasks: [{
      id: TASK, title: 'Keep the mill checked', status: 'todo', priority: 'none', category: 'Test', project: 'Mill',
      session_ids: [SID], created_at: now, updated_at: now, description: '', summary: '', note: '', subtasks: [],
    }],
  }))
  await fs.mkdir(path.dirname(SESSIONS_FILE), { recursive: true })
  await fs.writeFile(SESSIONS_FILE, JSON.stringify({
    version: 2,
    sessions: [{
      claudeSessionId: SID, taskId: TASK, project: 'Mill', process_status: 'stopped', mode: 'bypass',
      startedAt: '2026-12-19T16:00:00.000Z', lastActiveAt: '2026-12-19T16:40:00.000Z', messageCount: 8, cwd: CWD,
    }],
  }))
  const dir = path.join(CLAUDE_HOME, 'projects', encodeProjectPath(CWD))
  await fs.mkdir(dir, { recursive: true })
  const lines = [
    ...turn(1, 10, { turnOrigin: 'sdk' }),
    ...turn(2, 20, { wakeupSource: 'loop_wakeup', turnOrigin: 'scheduled', queueSkipAttachments: true }),
    ...turn(3, 30, { wakeupSource: 'loop_wakeup', turnOrigin: 'scheduled', queueSkipAttachments: true }),
    // A cron job's fire, and then words the person really typed: the last row must stay his.
    ...turn(4, 40, { wakeupSource: 'schedule_wakeup', turnOrigin: 'scheduled' }),
    { parentUuid: null, isSidechain: false, type: 'user', uuid: 'u5', timestamp: '2026-12-19T16:50:00.000Z', turnOrigin: 'sdk', message: { role: 'user', content: PLAIN } },
    { type: 'assistant', uuid: 'a5', timestamp: '2026-12-19T16:50:05.000Z', message: { id: 'r5', role: 'assistant', content: [{ type: 'text', text: 'Shipping it.' }] } },
  ]
  await fs.writeFile(path.join(dir, `${SID}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  server = await startServer({ port: 0, dev: true })
  const address = server.address()
  port = typeof address === 'object' && address ? address.port : 0
}, 60_000)

const BACKUP = path.join(os.homedir(), `.walnut-test-sender-backup-${process.pid}`)
const post = async (p: string, body: unknown) => {
  const res = await fetch(`http://localhost:${port}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return { status: res.status, body: await res.json() as Record<string, any> }
}

afterAll(async () => {
  await stopServer()
  await fs.rm(BACKUP, { recursive: true, force: true }).catch(() => {})
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a scheduler fire in what the server answers', () => {
  it('the transcript route (task_history, the phone): one person row for the /loop, agent rows for its fires', async () => {
    const res = await get(`/api/v1/sessions/${SID}/transcript?fresh=1&ids=1`)
    expect(res.status, JSON.stringify(res.body).slice(0, 400)).toBe(200)
    const users = (res.body.messages as Array<{ role: string; text: string; sentBy?: string; personText?: string; timestamp: string }>)
      .filter((m) => m.role === 'user' && (m.text.includes(PROMPT) || m.text === PLAIN))
    expect(users.map((m) => [m.timestamp.slice(11, 16), m.sentBy])).toEqual([
      ['16:10', 'person'], ['16:20', 'agent'], ['16:30', 'agent'], ['16:40', 'agent'], ['16:50', 'person'],
    ])
    // The fires hold the same words as the typed one, and none of them is offered as his words.
    expect(users.slice(0, 4).map((m) => m.text)).toEqual([LOOP, LOOP, LOOP, LOOP])
    expect(users.filter((m) => m.sentBy === 'agent' && m.personText !== undefined)).toEqual([])
  }, 30_000)

  it('the console history route: the fires carry agentOrigin, the typed rows do not', async () => {
    const res = await get(`/api/sessions/${SID}/history`)
    expect(res.status, JSON.stringify(res.body).slice(0, 400)).toBe(200)
    const users = (res.body.messages as Array<{ role: string; text: string; agentOrigin?: boolean; injected?: boolean; timestamp: string }>)
      .filter((m) => m.role === 'user' && !m.injected && (m.text.includes(PROMPT) || m.text === PLAIN))
    expect(users.map((m) => [m.timestamp.slice(11, 16), m.agentOrigin === true])).toEqual([
      ['16:10', false], ['16:20', true], ['16:30', true], ['16:40', true], ['16:50', false],
    ])
  }, 30_000)
})

describe('a tail saved before the fix (POST /api/maintenance/archive-senders)', () => {
  const file = path.join(TRANSCRIPT_CACHE_DIR, `${SID}.json`)
  type Row = { role: string; text: string; sentBy?: string; timestamp: string }
  const senders = (rows: Row[]) => rows.filter((m) => m.role === 'user' && (m.text.includes(PROMPT) || m.text === PLAIN)).map((m) => m.sentBy)

  it('takes the sender the parse gives now for each fire, changes nothing else, and keeps the file as it was', async () => {
    // The tail as an older build saved it: the rows of today's read, every user row the person's.
    const now = (await get(`/api/v1/sessions/${SID}/transcript?fresh=1`)).body
    const old = { ...now, exportedAt: '2026-12-19T17:00:00.000Z', messages: (now.messages as Row[]).map((m) => (m.role === 'user' && m.sentBy ? { ...m, sentBy: 'person' } : m)) }
    const oldText = JSON.stringify(old, null, 2)
    await fs.mkdir(TRANSCRIPT_CACHE_DIR, { recursive: true })
    await fs.writeFile(file, oldText)
    expect(senders(old.messages)).toEqual(['person', 'person', 'person', 'person', 'person'])

    const refused = await post('/api/maintenance/archive-senders', { backup_dir: '/tmp/not-under-home' })
    expect(refused.status).toBe(400)
    expect(refused.body.error).toBe('bad_backup_dir')

    const dry = await post('/api/maintenance/archive-senders', { backup_dir: BACKUP, dry_run: true })
    expect(dry.status, JSON.stringify(dry.body)).toBe(200)
    expect(dry.body).toMatchObject({ dryRun: true, done: true, rowsChanged: 3, changed: [{ sessionId: SID }] })
    expect(await fs.readFile(file, 'utf8')).toBe(oldText)

    const real = await post('/api/maintenance/archive-senders', { backup_dir: BACKUP })
    expect(real.status, JSON.stringify(real.body)).toBe(200)
    expect(real.body).toMatchObject({ dryRun: false, done: true, rowsChanged: 3, unreadable: [], unmatchedPersonRows: 0 })
    expect(real.body.before.person - real.body.after.person).toBe(3)
    expect(real.body.after.agent - real.body.before.agent).toBe(3)

    const repaired = JSON.parse(await fs.readFile(file, 'utf8')) as { exportedAt: string; messages: Row[] }
    expect(senders(repaired.messages)).toEqual(['person', 'agent', 'agent', 'agent', 'person'])
    // Nothing but those three senders differs from what was saved.
    const expected = JSON.parse(oldText) as { messages: Row[] }
    for (const m of expected.messages) if (m.role === 'user' && m.text.includes(PROMPT) && !m.timestamp.startsWith('2026-12-19T16:10')) m.sentBy = 'agent'
    expect(repaired).toEqual(expected)
    expect(await fs.readFile(path.join(BACKUP, `${SID}.json`), 'utf8')).toBe(oldText)

    // The saved copy is what a read that asks for no live read gets.
    const savedRead = await get(`/api/v1/sessions/${SID}/transcript`)
    expect(savedRead.status).toBe(200)
    expect(senders(savedRead.body.messages)).toEqual(['person', 'agent', 'agent', 'agent', 'person'])
  }, 60_000)
})
