/**
 * A session whose working folder is gone keeps working (src/core/sessions/folder-gone.ts).
 *
 * 2026-10-30: a task's session ran in a notes folder the user later reorganized away. A
 * peer task's message to it was parked as "Working directory no longer exists", Retry
 * failed the same way, and nothing offered a way on, although Claude Code had the
 * conversation. Now the refusal records the gone folder, and continuing moves the
 * conversation to the task's own directory (never recreating the old folder) and sends
 * what waited; with the history gone too, a new conversation for the task carries it.
 *
 * What's real: server, routes, queue, records, task dirs, the transcript files (under the
 * test's fake HOME). Mocked: constants, the daemon (MockDaemon), the CLI (mock-claude.mjs).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-folder-gone'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { getQueue, resetCache, sendMessageToSession } from '../../src/core/session-message-queue.js'
import { getCronService } from '../../src/web/routes/cron.js'
import { getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { encodeProjectPath } from '../../src/core/session-file-reader.js'
import { localClaudeProjectsDir } from '../../src/core/claude-config-dir.js'
import { localTaskDirRoot } from '../../src/core/sessions/task-dir-place.js'
import { sendWhereFoldersCameBack } from '../../src/core/sessions/folder-back.js'
import { folderGoneFixture, pathExists } from '../helpers/folder-gone-fixture.js'

let server: Server
let daemon: MockDaemon
let port: number
let scratch: string

const api = (p: string, init?: RequestInit) => fetch(`http://127.0.0.1:${port}${p}`, init)
const post = (p: string) => api(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })

const { startIn, writeTranscript, linesTo, mark } = folderGoneFixture(() => daemon)
const exists = pathExists

beforeAll(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'walnut-folder-gone-'))
  daemon = await createMockDaemon()
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
}, 120_000)

afterAll(async () => {
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon?.stop()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.rm(scratch, { recursive: true, force: true })
})

describe('the folder is gone, the conversation is not', () => {
  it('parks the message, records the gone folder, and continues in the task directory with the history', async () => {
    const oldCwd = path.join(scratch, 'Projects', 'garden')
    await fs.mkdir(oldCwd, { recursive: true })
    const { taskId, sid } = await startIn('Garden planner', oldCwd)
    await updateTaskRaw(taskId, { cwd: oldCwd }, { source: 'test' })
    const transcript = await writeTranscript(sid, oldCwd)
    await fs.rm(path.join(scratch, 'Projects'), { recursive: true, force: true })

    // The message the incident lost: refused on the folder, kept, and the folder recorded.
    await sendMessageToSession(sid, 'Please send me the planting list', { source: 'user' })
    await vi.waitFor(async () => {
      resetCache()
      const rows = await getQueue(sid)
      expect(rows.map((m) => m.status)).toEqual(['parked'])
      expect(rows[0].parkedReason).toMatch(/Working directory no longer exists/)
      expect((await getSessionByClaudeId(sid))?.cwdGone).toMatchObject({ cwd: oldCwd, history: 'found' })
    }, { timeout: 15_000 })
    const taskDir = path.join(localTaskDirRoot(), taskId)
    expect((await getSessionByClaudeId(sid))?.cwdGone?.newCwd).toBe(taskDir)
    // The session is not left claiming it runs (the start never happened).
    await vi.waitFor(async () => expect((await getSessionByClaudeId(sid))?.process_status).not.toBe('running'), { timeout: 10_000 })

    // Retry no longer spawns into the gone folder: it answers with the way on.
    const retry = await post(`/api/sessions/${sid}/retry`)
    expect(retry.status).toBe(200)
    expect(await retry.json()).toMatchObject({ status: 'folder_gone', sessionId: sid, cwdGone: { cwd: oldCwd, history: 'found' } })
    // Restart says the same instead of failing in the spawn.
    const restart = await post(`/api/sessions/${sid}/restart`)
    expect(restart.status).toBe(409)
    expect(await restart.json()).toMatchObject({ code: 'folder_gone' })

    const startsBefore = mark()
    const res = await post(`/api/sessions/${sid}/continue-in-new-folder`)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ status: 'continued', sessionId: sid, cwd: taskDir, from: oldCwd, history: 'kept', sent: 1 })

    // The conversation moved to where the CLI looks for the new folder; the old folder was not made again.
    // The CLI names a project dir by the folder's real path (the temp dir is a symlink on macOS).
    const realTaskDir = await fs.realpath(taskDir)
    const moved = path.join(localClaudeProjectsDir(), encodeProjectPath(realTaskDir), `${sid}.jsonl`)
    expect(await exists(moved)).toBe(true)
    expect(await exists(transcript)).toBe(false)
    expect(await exists(path.join(localClaudeProjectsDir(), encodeProjectPath(realTaskDir), sid, 'subagents', 'agent-a.jsonl'))).toBe(true)
    expect(await exists(oldCwd)).toBe(false)

    const record = await getSessionByClaudeId(sid)
    expect(record?.cwd).toBe(taskDir)
    expect(record?.cwdGone).toBeUndefined()
    expect(record?.folderMoved).toMatchObject({ from: oldCwd, to: taskDir, told: true })
    const task = await getTask(taskId)
    expect(task.cwd).toBe(taskDir)
    expect(task.cwd_missing).toBeFalsy()

    // The waiting message goes out in the new folder, as a resume of the same session, the notice first.
    await vi.waitFor(() => {
      const start = daemon.getCommandHistoryFor('start').slice(startsBefore.start).find((c) => c.payload.sid === sid)
      expect(start).toBeDefined()
      expect(start!.payload.cwd).toBe(taskDir)
      expect((start!.payload.args as string[]).join(' ')).toContain(`--resume ${sid}`)
      // A cold resume writes its first line in the start or right after the init.
      const msg = linesTo(sid, startsBefore).map((l) => l.message).find((m) => m.includes('Please send me the planting list'))
      expect(msg).toContain('outcome="folder-moved"')
      expect(msg).toContain(`Your working folder ${oldCwd} no longer exists`)
      expect(msg!.indexOf('outcome="folder-moved"')).toBeLessThan(msg!.indexOf('Please send me the planting list'))
    }, { timeout: 15_000 })
    await vi.waitFor(async () => { resetCache(); expect(await getQueue(sid)).toEqual([]) }, { timeout: 15_000 })

    // Told once: the next message carries no second notice.
    const before = mark()
    await sendMessageToSession(sid, 'And one more thing', { source: 'user' })
    await vi.waitFor(() => {
      const lines = linesTo(sid, before)
      expect(lines.some((l) => l.message.includes('And one more thing'))).toBe(true)
      expect(lines.some((l) => l.message.includes('outcome="folder-moved"'))).toBe(false)
    }, { timeout: 15_000 })

    // Pressing the button again is refused: the folder it runs in is there.
    const again = await post(`/api/sessions/${sid}/continue-in-new-folder`)
    expect(again.status).toBe(409)
    expect(await again.json()).toMatchObject({ code: 'folder_present' })
  }, 90_000)

  it('a session moved with nothing waiting tells its next message, once', async () => {
    const oldCwd = path.join(scratch, 'quiet')
    await fs.mkdir(oldCwd, { recursive: true })
    const { sid } = await startIn('Quiet one', oldCwd)
    await writeTranscript(sid, oldCwd)
    await fs.rm(oldCwd, { recursive: true, force: true })
    const res = await post(`/api/sessions/${sid}/continue-in-new-folder`)
    expect(await res.json()).toMatchObject({ status: 'continued', sent: 0 })
    expect((await getSessionByClaudeId(sid))?.folderMoved?.told).toBeFalsy()
    const before = mark()
    await sendMessageToSession(sid, 'hello again', { source: 'user' })
    await vi.waitFor(() => {
      const lines = linesTo(sid, before)
      const line = lines.find((l) => l.message.includes('hello again'))
      expect(line?.message).toContain('outcome="folder-moved"')
    }, { timeout: 15_000 })
    await vi.waitFor(async () => expect((await getSessionByClaudeId(sid))?.folderMoved?.told).toBe(true), { timeout: 10_000 })
  }, 60_000)
})

describe('the folder and the history are both gone', () => {
  it('starts a new conversation for the task in its directory, carrying what waited', async () => {
    const oldCwd = path.join(scratch, 'vanished')
    await fs.mkdir(oldCwd, { recursive: true })
    const { taskId, sid } = await startIn('History lost', oldCwd)
    await fs.rm(oldCwd, { recursive: true, force: true })
    await sendMessageToSession(sid, 'Where is the review?', { source: 'user' })
    await vi.waitFor(async () => {
      expect((await getSessionByClaudeId(sid))?.cwdGone).toMatchObject({ cwd: oldCwd, history: 'missing' })
      // The folder is recorded a moment before the message is parked: the press carries a parked row.
      resetCache()
      expect((await getQueue(sid)).map((m) => m.status)).toEqual(['parked'])
    }, { timeout: 15_000 })

    const before = daemon.getCommandHistoryFor('start').length
    const res = await post(`/api/sessions/${sid}/continue-in-new-folder`)
    expect(res.status).toBe(200)
    const taskDir = path.join(localTaskDirRoot(), taskId)
    expect(await res.json()).toMatchObject({ status: 'started', oldSessionId: sid, taskId, cwd: taskDir, history: 'fresh', carried: 1 })
    await vi.waitFor(() => {
      const start = daemon.getCommandHistoryFor('start').slice(before).find((c) => c.payload.sid !== sid)
      expect(start).toBeDefined()
      expect(start!.payload.cwd).toBe(taskDir)
      const msg = String(start!.payload.message)
      expect(msg).toContain('neither does that conversation\'s history')
      expect(msg).toContain('Where is the review?')
    }, { timeout: 15_000 })
    const old = await getSessionByClaudeId(sid)
    expect(old?.archived).toBe(true)
    resetCache()
    expect(await getQueue(sid)).toEqual([])
    expect(await exists(oldCwd)).toBe(false)
  }, 60_000)
})

describe('a working folder that is a link to another place (2026-11-20, the notes moved into one tree)', () => {
  it('delivers into a link, and what waited goes on the Retry once the folder answers again', async () => {
    // The old place is a link into the tree, as the move leaves notes/<folder>.
    const real = path.join(scratch, 'artifacts', 'projects', 'Cove', 'notes')
    await fs.mkdir(real, { recursive: true })
    const oldCwd = path.join(scratch, 'notes', 'cove')
    await fs.mkdir(path.dirname(oldCwd), { recursive: true })
    await fs.symlink(real, oldCwd)
    const { taskId, sid } = await startIn('Cove notes', oldCwd)
    await updateTaskRaw(taskId, { cwd: oldCwd }, { source: 'test' })
    await writeTranscript(sid, oldCwd)

    // A message into the link goes out, in that folder.
    let since = mark()
    await sendMessageToSession(sid, 'Through the link', { source: 'user' })
    await vi.waitFor(() => expect(linesTo(sid, since).some((l) => l.message.includes('Through the link'))).toBe(true), { timeout: 15_000 })
    await vi.waitFor(async () => { resetCache(); expect(await getQueue(sid)).toEqual([]) }, { timeout: 15_000 })
    daemon.simulateDeath(sid, 0)
    await updateSessionRecord(sid, { process_status: 'stopped' })

    // Between the move and the links the place is not there: the message waits, the folder is marked gone.
    await fs.unlink(oldCwd)
    await sendMessageToSession(sid, 'While the place was missing', { source: 'user' })
    await vi.waitFor(async () => {
      resetCache()
      expect((await getQueue(sid)).map((m) => m.status)).toEqual(['parked'])
      expect((await getSessionByClaudeId(sid))?.cwdGone).toMatchObject({ cwd: oldCwd })
    }, { timeout: 15_000 })

    // The user's status reads it not delivered (a folder of his own, which Walnut does not make
    // again): from then on it is his to send, never sent by itself (review round two, N2: words he
    // typed again would go twice). The link is made again; the start's look clears the folder's
    // mark and sends nothing; his Retry sends it, in the same folder.
    const { syncUserStatuses } = await import('../../src/core/user-status-sync.js')
    await syncUserStatuses(new Set([taskId]))
    await vi.waitFor(async () => { resetCache(); expect((await getQueue(sid))[0]?.folderWait).toBeUndefined() }, { timeout: 15_000 })
    await fs.symlink(real, oldCwd)
    since = mark()
    expect(await sendWhereFoldersCameBack()).toMatchObject({ sessions: [sid], messages: 0 })
    const { sendQueuedNow } = await import('../../src/core/sessions/send-now.js')
    resetCache()
    expect(await sendQueuedNow({ sessionId: sid, messageId: (await getQueue(sid))[0]!.id, source: 'web-ui-retry', unpark: true })).toMatchObject({ sent: true })
    await vi.waitFor(() => {
      const start = daemon.getCommandHistoryFor('start').slice(since.start).find((c) => c.payload.sid === sid)
      expect(start?.payload.cwd).toBe(oldCwd)
      expect(linesTo(sid, since).some((l) => l.message.includes('While the place was missing'))).toBe(true)
    }, { timeout: 15_000 })
    const record = await getSessionByClaudeId(sid)
    expect(record?.cwdGone).toBeUndefined()
    expect(record?.cwd).toBe(oldCwd)
    await vi.waitFor(async () => { resetCache(); expect(await getQueue(sid)).toEqual([]) }, { timeout: 15_000 })
    // Nothing more to send: a second look sends nothing.
    expect(await sendWhereFoldersCameBack()).toMatchObject({ sessions: [], messages: 0 })
  }, 90_000)
})

describe('the start\'s look takes back only what the gap stopped', () => {
  it('leaves an old mark, a finished task and a stop a person made alone, and arms a trigger stopped on its folder', async () => {
    const real = path.join(scratch, 'artifacts', 'projects', 'Ledger', 'notes')
    await fs.mkdir(real, { recursive: true })
    const place = path.join(scratch, 'notes', 'ledger')
    await fs.symlink(real, place)
    const mk = async (title: string) => {
      const s = await startIn(title, place)
      await fs.unlink(place)
      await sendMessageToSession(s.sid, `${title}: waiting`, { source: 'user' })
      await vi.waitFor(async () => { resetCache(); expect((await getSessionByClaudeId(s.sid))?.cwdGone).toBeDefined() }, { timeout: 15_000 })
      await fs.symlink(real, place)
      return s
    }
    const old = await mk('Old mark')
    const gone = (await getSessionByClaudeId(old.sid))!.cwdGone!
    await updateSessionRecord(old.sid, { cwdGone: { ...gone, at: new Date(Date.now() - 3 * 86_400_000).toISOString() } } as never)
    const done = await mk('Finished task')
    await updateTaskRaw(done.taskId, { phase: 'COMPLETE' } as never, { source: 'test' })

    // A trigger Walnut stopped because its folder was missing, and one a person paused.
    const service = getCronService()!
    const owner = (await addTask({ title: 'Ledger watcher', project: 'Test' })).task.id
    const base = { enabled: true, schedule: { kind: 'every', everyMs: 300_000 }, sessionTarget: 'main', payload: { kind: 'systemEvent', text: 'go' }, executor: { type: 'session', config: { target: owner } } }
    const stopped = await service.add({ ...base, name: 'Ledger watch', check: { run: 'echo \'{"fire": false}\'', host: '__local__', cwd: place } } as never)
    const paused = await service.add({ ...base, name: 'Paused watch', check: { run: 'echo \'{"fire": false}\'', host: '__local__', cwd: place } } as never)
    for (let i = 1; i <= 5; i++) {
      await service.applyTriggerChecked({ type: 'trigger.checked', id: stopped.id, atMs: Date.now(), outcome: 'error', error: `cwd does not exist: ${place}`, durationMs: 1, nextRunAtMs: Date.now() + 300_000, consecutiveErrors: i } as never)
    }
    expect((await service.list({ includeDisabled: true })).find((j) => j.id === stopped.id)?.enabled).toBe(false)
    await service.update(paused.id, { enabled: false })

    const report = await sendWhereFoldersCameBack()
    expect(report.sessions).not.toContain(old.sid)
    expect(report.sessions).not.toContain(done.sid)
    expect(report.triggers).toEqual([stopped.id])
    resetCache()
    expect((await getQueue(old.sid)).map((m) => m.status)).toEqual(['parked'])
    expect((await getQueue(done.sid)).map((m) => m.status)).toEqual(['parked'])
    const jobs = await service.list({ includeDisabled: true })
    expect(jobs.find((j) => j.id === stopped.id)?.enabled).toBe(true)
    expect(jobs.find((j) => j.id === paused.id)?.enabled).toBe(false)
    await service.remove(stopped.id); await service.remove(paused.id)
  }, 90_000)
})


describe('a folder of the user\'s own comes back by a way no remake knows of', () => {
  // 2026-11-24: rows parked on a gone folder stayed parked after the folder was back
  // (src/core/sessions/folder-wait.ts). A folder Walnut does not make again (not a task's workspace)
  // reads not delivered in the user's status, so the row then waits for his Retry instead of riding
  // along with his next message: he may have typed it again (review round two, N2). The ride itself
  // is pinned on a host's session in tests/e2e/host-judge-folder-back-e2e.test.ts and in
  // tests/core/sessions/folder-wait.test.ts.
  it('the row shown as not delivered waits for the Retry and goes once; a row an older Walnut parked waits too', async () => {
    const cwd = path.join(scratch, 'handmade', 'orchard')
    await fs.mkdir(cwd, { recursive: true })
    const { taskId, sid } = await startIn('Orchard planner', cwd)
    await writeTranscript(sid, cwd)
    await fs.rm(cwd, { recursive: true, force: true })

    // A row an older Walnut parked on the folder: the same words, no mark.
    const { enqueueParked } = await import('../helpers/park-at-birth.js')
    const older = await enqueueParked(sid, 'An older park', { reason: `Working directory no longer exists: ${cwd}`, code: 'cwd_missing' }, { sentBy: 'person', unmarked: true })

    await sendMessageToSession(sid, 'Sent while the folder was gone', { source: 'user' })
    await vi.waitFor(async () => {
      resetCache()
      expect((await getQueue(sid)).map((m) => `${m.message.includes('An older park') ? 'older' : 'waited'}:${m.status}`))
        .toEqual(['older:parked', 'waited:parked'])
    }, { timeout: 15_000 })
    // The user's status reads it not delivered: from then on it is his to send again.
    const { syncUserStatuses } = await import('../../src/core/user-status-sync.js')
    await syncUserStatuses(new Set([taskId]))
    await vi.waitFor(async () => {
      resetCache()
      expect((await getQueue(sid)).map((m) => m.folderWait === true)).toEqual([false, false])
    }, { timeout: 15_000 })
    const waited = (await getQueue(sid)).find((m) => m.message.includes('Sent while the folder was gone'))!

    // Made again by hand: no remake, no button, no host restart. His next message goes alone.
    await fs.mkdir(cwd, { recursive: true })
    await writeTranscript(sid, cwd)
    const since = mark()
    await sendMessageToSession(sid, 'Sent after the folder came back', { source: 'user' })
    await vi.waitFor(() => {
      expect(linesTo(sid, since).some((l) => l.message.includes('Sent after the folder came back'))).toBe(true)
    }, { timeout: 20_000 })
    expect(linesTo(sid, since).some((l) => l.message.includes('Sent while the folder was gone'))).toBe(false)
    resetCache()
    expect((await getQueue(sid)).filter((m) => m.status === 'parked').map((m) => m.id).sort()).toEqual([older.id, waited.id].sort())

    // His Retry on the bubble sends it, once.
    const { sendQueuedNow } = await import('../../src/core/sessions/send-now.js')
    expect(await sendQueuedNow({ sessionId: sid, messageId: waited.id, source: 'web-ui-retry', unpark: true })).toMatchObject({ sent: true })
    await vi.waitFor(() => {
      expect(linesTo(sid, since).filter((l) => l.message.includes('Sent while the folder was gone'))).not.toHaveLength(0)
    }, { timeout: 20_000 })
    const sends = daemon.getCommandHistoryFor('send').slice(since.send).filter((c) => c.payload.sid === sid)
    expect(new Set(sends.filter((c) => String(c.payload.message).includes('Sent while the folder was gone')).map((c) => c.payload.uuid)).size).toBe(1)
    expect(linesTo(sid, since).some((l) => l.message.includes('An older park'))).toBe(false)
  }, 90_000)
})

describe('a reopened task whose own directory the sweep removed (2026-12-07)', () => {
  // A completed task's directory is removed 7 days after completion (task-dir-sweep.ts). A task woken
  // later (a peer's forced send, a trigger) must still take its message: the directory is made again,
  // and a session that ran in a folder inside it (a clone it made there) goes on in the directory.
  // A mode that refuses mkdir stands for the full disk; root ignores modes.
  it.skipIf(process.getuid?.() === 0)('the directory itself: a refusal to make it (a full disk) keeps the message on its way, and the clock sends it once it is made', async () => {
    const { ensureTaskDirOnHost } = await import('../../src/core/sessions/task-dir-place.js')
    const taskId = (await addTask({ title: 'Swept and reopened', project: 'Test' })).task.id
    const made = await ensureTaskDirOnHost(taskId, '__local__')
    if ('error' in made) throw new Error(made.error)
    const own = made.path
    const { sid } = await startIn('Swept and reopened', own, taskId)
    await writeTranscript(sid, await fs.realpath(own))
    await fs.rm(own, { recursive: true, force: true })

    // The host will not make it now (its disk is full): the root takes no new directory.
    const root = path.dirname(own)
    await fs.chmod(root, 0o500)
    try {
      await sendMessageToSession(sid, 'Are you still there?', { source: 'user' })
      await vi.waitFor(async () => {
        resetCache()
        const rows = await getQueue(sid)
        expect(rows.map((m) => m.status)).toEqual(['parked'])
        expect(rows[0].folderWait).toBe(true)
      }, { timeout: 15_000 })
      // On its way, never "not delivered": Walnut brings this folder back by itself.
      const { waitsForFolderNow } = await import('../../src/core/sessions/folder-wait.js')
      expect(await waitsForFolderNow({ ...(await getQueue(sid))[0], sessionId: sid })).toBe(true)
    } finally {
      await fs.chmod(root, 0o700)
    }

    // The disk has room again: the delivery clock makes the directory and the message goes.
    const since = mark()
    const { sweepDeliveryRetries } = await import('../../src/core/sessions/delivery-retry.js')
    await sweepDeliveryRetries(Date.now() + 10 * 60_000)
    await vi.waitFor(() => {
      const line = linesTo(sid, since).find((l) => l.message.includes('Are you still there?'))
      expect(line).toBeDefined()
    }, { timeout: 20_000 })
    expect(await exists(own)).toBe(true)
    expect((await getSessionByClaudeId(sid))?.cwd).toBe(own)
    expect((await getSessionByClaudeId(sid))?.cwdGone).toBeUndefined()
  }, 90_000)

  it('a folder inside it: the session goes on in the directory with its history, by itself, the notice first', async () => {
    const { ensureTaskDirOnHost } = await import('../../src/core/sessions/task-dir-place.js')
    const taskId = (await addTask({ title: 'Clone in its directory', project: 'Test' })).task.id
    const made = await ensureTaskDirOnHost(taskId, '__local__')
    if ('error' in made) throw new Error(made.error)
    const own = made.path
    const clone = path.join(own, 'orchard')
    await fs.mkdir(clone, { recursive: true })
    const { sid } = await startIn('Clone in its directory', clone, taskId)
    await updateTaskRaw(taskId, { cwd: clone }, { source: 'test' })
    const transcript = await writeTranscript(sid, await fs.realpath(clone))
    await fs.rm(own, { recursive: true, force: true })

    const since = mark()
    await sendMessageToSession(sid, 'Pick up where you left off', { source: 'user' })
    await vi.waitFor(() => {
      const start = daemon.getCommandHistoryFor('start').slice(since.start).find((c) => c.payload.sid === sid && c.payload.cwd === own)
      expect(start).toBeDefined()
      expect((start!.payload.args as string[]).join(' ')).toContain(`--resume ${sid}`)
      // The last line that carries it: the first was the send the dead CLI refused, before the move.
      const msg = linesTo(sid, since).map((l) => l.message).filter((m) => m.includes('Pick up where you left off')).at(-1)
      expect(msg).toContain('outcome="folder-moved"')
      expect(msg).toContain(`Your working folder ${clone} was in this task's own directory`)
    }, { timeout: 20_000 })
    const record = await getSessionByClaudeId(sid)
    expect(record?.cwd).toBe(own)
    expect(record?.cwdGone).toBeUndefined()
    expect(record?.folderMoved).toMatchObject({ from: clone, to: own, why: 'task-dir', by: 'walnut:task-dir' })
    expect((await getTask(taskId)).cwd).toBe(own)
    // The conversation moved to where a resume in the directory looks; the clone was not made again.
    expect(await exists(path.join(localClaudeProjectsDir(), encodeProjectPath(await fs.realpath(own)), `${sid}.jsonl`))).toBe(true)
    expect(await exists(transcript)).toBe(false)
    expect(await exists(clone)).toBe(false)
  }, 90_000)

  // The row of a CLI that just left can still read idle: the move asks the process, never the row.
  it.each(['stopped', 'idle'] as const)('a folder inside it, the session at rest (its row says %s): moved before it starts, so its message goes straight out and nothing fails first (2026-12-23)', async (status) => {
    const { ensureTaskDirOnHost } = await import('../../src/core/sessions/task-dir-place.js')
    const taskId = (await addTask({ title: 'At rest in its clone', project: 'Test' })).task.id
    const made = await ensureTaskDirOnHost(taskId, '__local__')
    if ('error' in made) throw new Error(made.error)
    const own = made.path
    const clone = path.join(own, 'orchard')
    await fs.mkdir(clone, { recursive: true })
    const { sid } = await startIn('At rest in its clone', clone, taskId)
    await writeTranscript(sid, await fs.realpath(clone))
    // The last turn's own drain looked at the folder while it was there: let it end, or it takes the
    // message below past its look (a real sweep comes days after the turn).
    await (sessionRunner as unknown as { processNext(id: string): Promise<void> }).processNext(sid)
    await updateSessionRecord(sid, { process_status: status } as never)
    await fs.rm(own, { recursive: true, force: true })

    const failures: string[] = []
    bus.subscribe('test-moved-first', (e) => {
      const d = e.data as { sessionId?: string; exits?: Record<string, { step: string; why?: string }> }
      if (d.sessionId !== sid) return
      if (e.name === EventNames.SESSION_ERROR) failures.push('error')
      for (const x of Object.values(d.exits ?? {})) if (x.step === 'parked') failures.push(`parked: ${x.why}`)
    }, { global: true, interest: [EventNames.SESSION_ERROR, EventNames.SESSION_QUEUE_LEFT] })
    const since = mark()
    try {
      await sendMessageToSession(sid, 'Prune the pear tree', { source: 'user' })
      await vi.waitFor(() => {
        const starts = daemon.getCommandHistoryFor('start').slice(since.start).filter((c) => c.payload.sid === sid)
        expect(starts.map((c) => c.payload.cwd)).toEqual([own])
      }, { timeout: 20_000 })
      // Every try carried the notice: none went out before the move.
      const tries = linesTo(sid, since).map((l) => l.message).filter((m) => m.includes('Prune the pear tree'))
      expect(tries.filter((m) => !m.includes('outcome="folder-moved"'))).toEqual([])
    } finally {
      bus.unsubscribe('test-moved-first')
    }
    expect(failures).toEqual([])
    expect((await getSessionByClaudeId(sid))?.cwd).toBe(own)
  }, 90_000)

  it('a folder inside it whose history is gone too: nothing starts by itself, the folder is offered and the asker is told', async () => {
    const { ensureTaskDirOnHost } = await import('../../src/core/sessions/task-dir-place.js')
    const taskId = (await addTask({ title: 'Clone and history gone', project: 'Test' })).task.id
    const made = await ensureTaskDirOnHost(taskId, '__local__')
    if ('error' in made) throw new Error(made.error)
    const clone = path.join(made.path, 'grove')
    await fs.mkdir(clone, { recursive: true })
    const { sid } = await startIn('Clone and history gone', clone, taskId)
    await fs.rm(made.path, { recursive: true, force: true })

    const since = mark()
    await sendMessageToSession(sid, 'Anything new?', { source: 'user' })
    await vi.waitFor(async () => {
      expect((await getSessionByClaudeId(sid))?.cwdGone).toMatchObject({ cwd: clone, history: 'missing' })
      resetCache()
      expect((await getQueue(sid)).map((m) => m.status)).toEqual(['parked'])
    }, { timeout: 15_000 })
    // Walnut cannot bring it back by itself: the row is not "on its way", and no new conversation started.
    const { walnutBringsBack } = await import('../../src/core/sessions/folder-wait.js')
    expect(await walnutBringsBack(sid)).toBe(false)
    expect(daemon.getCommandHistoryFor('start').slice(since.start).filter((c) => c.payload.sid !== sid)).toEqual([])
    expect((await getSessionByClaudeId(sid))?.archived).toBeFalsy()
  }, 60_000)

  it('a folder inside it, noted before its refused batch is parked: the move waits for the park and sends it, the notice first', async () => {
    // 2026-12-08 on prod: the spawn's error noted the folder while the queue's settle had not yet parked
    // the batch; the move sent nothing, the row parked behind a folder that was back, its asker heard
    // it was not delivered, and only the delivery clock sent it, 90 s later and without the notice.
    const { ensureTaskDirOnHost } = await import('../../src/core/sessions/task-dir-place.js')
    const { parkMessages } = await import('../../src/core/session-message-queue.js')
    const { mutateStore } = await import('../../src/core/session-queue-store.js')
    const { noteFolderGone } = await import('../../src/core/sessions/folder-gone.js')
    const taskId = (await addTask({ title: 'Late park', project: 'Test' })).task.id
    const made = await ensureTaskDirOnHost(taskId, '__local__')
    if ('error' in made) throw new Error(made.error)
    const clone = path.join(made.path, 'meadow')
    await fs.mkdir(clone, { recursive: true })
    const { sid } = await startIn('Late park', clone, taskId)
    await writeTranscript(sid, await fs.realpath(clone))
    await fs.rm(made.path, { recursive: true, force: true })

    // The refused batch is still on its way to the CLI when the folder is noted (written as the
    // runner's take leaves it, so no send of this test's own picks it up).
    const row = { id: `qm-${randomUUID()}`, sessionId: sid, message: 'Is the meadow mowed?', status: 'processing' as const, enqueuedAt: new Date().toISOString() }
    await mutateStore((st) => { (st.queues[sid] ??= []).push(row as never) })
    const batch = [row as never]
    const since = mark()
    const noted = noteFolderGone(sid, { cwd: clone })
    await new Promise((r) => setTimeout(r, 400))
    await parkMessages(batch, `Working directory no longer exists: ${clone}`)
    await noted

    await vi.waitFor(() => {
      const msg = linesTo(sid, since).map((l) => l.message).filter((m) => m.includes('Is the meadow mowed?')).at(-1)
      expect(msg).toContain('outcome="folder-moved"')
      expect(msg!.indexOf('outcome="folder-moved"')).toBeLessThan(msg!.indexOf('Is the meadow mowed?'))
    }, { timeout: 15_000 })
    expect((await getSessionByClaudeId(sid))?.cwd).toBe(made.path)
  }, 60_000)
})
