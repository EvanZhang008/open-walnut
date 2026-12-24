/**
 * A session whose folder was its task's isolated workspace keeps working after the
 * completion cleanup removed that workspace (src/core/workspaces/remake.ts).
 *
 * 2026-11-16: two tasks on a dev host completed, their workspaces were cleaned up, and a
 * later message woke each one. Every resume stopped at "Working directory no longer
 * exists", the message stayed parked in the queue, and the work went to a new task. Now the
 * workspace is made again at the same path (same provider and name) and the message runs
 * there, the session told once that its folder was made again.
 *
 * What's real: server, queue, records, the workspace manager and its cleanup, the git
 * worktrees (MockDaemon runs the real workspace core), the transcript files. Mocked:
 * constants, the daemon's CLI side (mock-claude.mjs).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { untilSessionSettled } from '../helpers/session-settled.js'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-workspace-remade'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { addTask, completeTask, getTask, updateTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { getQueue, resetCache, sendMessageToSession } from '../../src/core/session-message-queue.js'
import { mutateStore } from '../../src/core/session-queue-store.js'
import { getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { encodeProjectPath } from '../../src/core/session-file-reader.js'
import { localClaudeProjectsDir } from '../../src/core/claude-config-dir.js'
import { requestWorkspace } from '../../src/core/workspaces/manager.js'
import { __setWorkspaceConnectionForTesting } from '../../src/core/workspaces/daemon-client.js'
import { kickRemake, remakeBringsBack, remakeForGoneFolder } from '../../src/core/workspaces/remake.js'
import { localTaskDirRoot } from '../../src/core/sessions/task-dir-place.js'
import { FOLDER_COMING_REASON } from '../../src/core/sessions/folder-gone-words.js'
import { getDirectDaemonConnection } from '../../src/providers/daemon-connection.js'
import type { Task } from '../../src/core/types.js'

let server: Server
let daemon: MockDaemon
let port: number
let scratch: string
let repo: string

const post = (p: string) => fetch(`http://127.0.0.1:${port}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
const exists = (p: string) => fs.stat(p).then(() => true, () => false)

function linesTo(sid: string, since: { start: number; send: number; fifo: number }): Array<{ cwd?: string; message: string }> {
  return [
    ...daemon.getCommandHistoryFor('start').slice(since.start).filter((c) => c.payload.sid === sid).map((c) => ({ cwd: c.payload.cwd as string, message: String(c.payload.message ?? '') })),
    ...daemon.getCommandHistoryFor('send').slice(since.send).filter((c) => c.payload.sid === sid).map((c) => ({ message: String(c.payload.message ?? '') })),
    ...daemon.getFifoWrites().slice(since.fifo).filter((w) => w.sid === sid).map((w) => ({ message: w.message })),
  ]
}
const mark = () => ({ start: daemon.getCommandHistoryFor('start').length, send: daemon.getCommandHistoryFor('send').length, fifo: daemon.getFifoWrites().length })

/** A task with a ready git worktree, its session stopped in it, its transcript on disk. */
async function taskInWorkspace(title: string, anchor = repo): Promise<{ taskId: string; sid: string; cwd: string; createdAt: string }> {
  const taskId = (await addTask({ title, project: 'Test', cwd: anchor })).task.id
  await requestWorkspace(taskId, { provider: 'git-worktree', host: '__local__', anchor })
  let ws: Task['workspace']
  await vi.waitFor(async () => {
    ws = (await getTask(taskId)).workspace
    expect(ws?.state).toBe('ready')
  }, { timeout: 30_000 })
  const cwd = ws!.cwd!
  const sid = (await sessionRunner.startSession({ taskId, cwd, message: 'Ready', project: 'Test', preassignedSessionId: randomUUID() })).claudeSessionId
  await untilSessionSettled(sid)
  daemon.simulateDeath(sid, 0)
  await updateSessionRecord(sid, { process_status: 'stopped' })
  const dir = path.join(localClaudeProjectsDir(), encodeProjectPath(cwd))
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${sid}.jsonl`), JSON.stringify({ type: 'user', cwd, sessionId: sid, message: { role: 'user', content: 'remember PINEAPPLE' } }) + '\n')
  return { taskId, sid, cwd, createdAt: ws!.created_at! }
}

/** Complete the task and wait for the cleanup to remove its workspace, folder and all. */
async function completeAndClean(taskId: string, cwd: string): Promise<void> {
  await completeTask(taskId)
  await vi.waitFor(async () => {
    expect((await getTask(taskId)).workspace?.state).toBe('removed')
  }, { timeout: 30_000 })
  expect(await exists(cwd)).toBe(false)
}

async function makeRepo(name: string): Promise<string> {
  const dir = path.join(scratch, name)
  await fs.mkdir(dir, { recursive: true })
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
  git('init', '-q', '-b', 'main')
  git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init')
  return dir
}

/**
 * The state a refusal leaves: the message parked on the gone folder, marked as waiting on it
 * (sessions/folder-wait.ts); `older`: as a Walnut before the mark parked it, which only a person's
 * press sends.
 */
async function parkOnGoneFolder(sid: string, cwd: string, message: string, o: { older?: true } = {}): Promise<void> {
  await mutateStore((s) => {
    s.queues[sid] = [{ id: `qm-${randomUUID()}`, sessionId: sid, message, status: 'parked', enqueuedAt: new Date().toISOString(), parkedAt: new Date().toISOString(), parkedReason: `Working directory no longer exists: ${cwd}`, ...(o.older ? {} : { folderWait: true as const }) }]
  })
  resetCache()
}

beforeAll(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'walnut-ws-remade-')))
  repo = await makeRepo('repo')
  daemon = await createMockDaemon()
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  __setWorkspaceConnectionForTesting(async () => getDirectDaemonConnection('__local__', `ws://127.0.0.1:${daemon.port}`))
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
}, 120_000)

afterAll(async () => {
  __setWorkspaceConnectionForTesting(null)
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon?.stop()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.rm(scratch, { recursive: true, force: true })
})

describe('a woken task whose workspace a cleanup removed', () => {
  it('a message makes the workspace again at the same path, and runs there, told once', async () => {
    const { taskId, sid, cwd, createdAt } = await taskInWorkspace('Remade on a message')
    await completeAndClean(taskId, cwd)

    // The lead's follow-up the incident lost.
    const before = mark()
    await sendMessageToSession(sid, 'Follow-up from the lead: also fix the flaky test', { source: 'user' })
    await vi.waitFor(() => {
      const start = daemon.getCommandHistoryFor('start').slice(before.start).find((c) => c.payload.sid === sid)
      expect(start).toBeDefined()
      expect(start!.payload.cwd).toBe(cwd)
      expect((start!.payload.args as string[]).join(' ')).toContain(`--resume ${sid}`)
      const msg = linesTo(sid, before).map((l) => l.message).find((m) => m.includes('also fix the flaky test'))
      expect(msg).toContain('outcome="workspace-remade"')
      expect(msg!.indexOf('outcome="workspace-remade"')).toBeLessThan(msg!.indexOf('also fix the flaky test'))
    }, { timeout: 60_000 })
    expect(await exists(cwd)).toBe(true)
    const ws = (await getTask(taskId)).workspace
    expect(ws).toMatchObject({ state: 'ready', cwd, remade: { from: createdAt } })
    await vi.waitFor(async () => { resetCache(); expect(await getQueue(sid)).toEqual([]) }, { timeout: 15_000 })
    const record = await getSessionByClaudeId(sid)
    // Nothing offered "continue in a new folder": the session stays where it was.
    expect(record?.cwdGone).toBeUndefined()
    expect(record?.cwd).toBe(cwd)
    expect(record?.workspaceTold).toBe(createdAt)

    // Told once: the next message carries no second notice.
    daemon.simulateDeath(sid, 0)
    await updateSessionRecord(sid, { process_status: 'stopped' })
    const next = mark()
    await sendMessageToSession(sid, 'And one more thing', { source: 'user' })
    await vi.waitFor(() => {
      const lines = linesTo(sid, next)
      expect(lines.some((l) => l.message.includes('And one more thing'))).toBe(true)
      expect(lines.some((l) => l.message.includes('outcome="workspace-remade"'))).toBe(false)
    }, { timeout: 30_000 })
  }, 150_000)

  it('a message an older Walnut parked on the gone folder goes out when "Continue" is pressed, in the workspace made again', async () => {
    const { taskId, sid, cwd } = await taskInWorkspace('Stuck before the fix')
    await completeAndClean(taskId, cwd)
    // The state the incident left on disk: a parked row and the gone folder recorded.
    await parkOnGoneFolder(sid, cwd, 'The deep test failed on your land: fix it forward', { older: true })
    await updateSessionRecord(sid, { cwdGone: { cwd, at: new Date().toISOString(), history: 'found' } })

    const before = mark()
    const res = await post(`/api/sessions/${sid}/continue-in-new-folder`)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ status: 'continued', sessionId: sid, cwd, sent: 1 })
    await vi.waitFor(() => {
      const msg = linesTo(sid, before).map((l) => l.message).find((m) => m.includes('fix it forward'))
      expect(msg).toContain('outcome="workspace-remade"')
      const start = daemon.getCommandHistoryFor('start').slice(before.start).find((c) => c.payload.sid === sid)
      expect(start?.payload.cwd).toBe(cwd)
    }, { timeout: 60_000 })
    const record = await getSessionByClaudeId(sid)
    expect(record?.cwd).toBe(cwd)
    expect(record?.cwdGone).toBeUndefined()
    expect((await getTask(taskId)).workspace?.state).toBe('ready')
  }, 150_000)

  it('Retry on a message parked on the gone folder makes the workspace again and sends it', async () => {
    const { taskId, sid, cwd } = await taskInWorkspace('Retried after the fix')
    await completeAndClean(taskId, cwd)
    await parkOnGoneFolder(sid, cwd, 'Please rebase and land again')
    const before = mark()
    const res = await post(`/api/sessions/${sid}/retry`)
    expect(res.status).toBe(200)
    expect((await res.json()).status).not.toBe('folder_gone')
    await vi.waitFor(() => {
      const start = daemon.getCommandHistoryFor('start').slice(before.start).find((c) => c.payload.sid === sid)
      expect(start?.payload.cwd).toBe(cwd)
      const msg = linesTo(sid, before).map((l) => l.message).find((m) => m.includes('rebase and land again'))
      expect(msg).toBeDefined()
    }, { timeout: 60_000 })
    expect(await exists(cwd)).toBe(true)
    await vi.waitFor(async () => { resetCache(); expect(await getQueue(sid)).toEqual([]) }, { timeout: 15_000 })
    expect((await getSessionByClaudeId(sid))?.cwdGone).toBeUndefined()
  }, 150_000)

  it('a remake the spawn stopped waiting for still sends the parked message when it is ready', async () => {
    const { taskId, sid, cwd } = await taskInWorkspace('Slow remake')
    await completeAndClean(taskId, cwd)
    await parkOnGoneFolder(sid, cwd, 'Ship the release notes too')
    // The spawn's wait ran out (no wait here): the remake goes on, marked for what waits.
    const before = mark()
    expect(await remakeForGoneFolder(taskId, cwd, '__local__', { waitMs: 0, resume: true })).toBe('pending')
    await vi.waitFor(() => {
      const start = daemon.getCommandHistoryFor('start').slice(before.start).find((c) => c.payload.sid === sid)
      expect(start?.payload.cwd).toBe(cwd)
      expect(linesTo(sid, before).some((l) => l.message.includes('Ship the release notes too'))).toBe(true)
    }, { timeout: 60_000 })
    await vi.waitFor(async () => { resetCache(); expect(await getQueue(sid)).toEqual([]) }, { timeout: 15_000 })
    await vi.waitFor(async () => expect((await getTask(taskId)).workspace?.remade?.resume).toBeUndefined(), { timeout: 15_000 })
  }, 150_000)

  it('"Continue" pressed while the remake is still on its way: its end sends every row that waited, as the press promised', async () => {
    // Review S1 (2026-11-24): the 409 said "the waiting messages go out when it is ready", and the
    // remake's end sent only the rows Walnut marked; a row an older Walnut parked stayed.
    const { taskId, sid, cwd, createdAt } = await taskInWorkspace('Pressed during the remake')
    await completeAndClean(taskId, cwd)
    await parkOnGoneFolder(sid, cwd, 'Parked before the fix, sent by the press', { older: true })
    await updateSessionRecord(sid, { cwdGone: { cwd, at: new Date().toISOString(), history: 'found' } })
    // A remake on its way that the press waits for in vain (its making never ends here).
    const removed = (await getTask(taskId)).workspace!
    await updateTaskRaw(taskId, { workspace: { ...removed, state: 'creating', remade: { from: createdAt, root: removed.root!, at: new Date().toISOString() } } } as never, { source: 'test' })
    const res = await post(`/api/sessions/${sid}/continue-in-new-folder`)
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('workspace_remaking')
    expect((await getTask(taskId)).workspace?.remade).toMatchObject({ resume: true, pressed: [sid] })
    // The making failed once and is tried again (the press stays on the remake), then succeeds.
    await updateTaskRaw(taskId, { workspace: { ...(await getTask(taskId)).workspace!, state: 'failed' } } as never, { source: 'test' })
    const before = mark()
    expect(await remakeForGoneFolder(taskId, cwd, '__local__', { waitMs: 0, resume: true })).toBe('pending')
    await vi.waitFor(() => {
      const start = daemon.getCommandHistoryFor('start').slice(before.start).find((c) => c.payload.sid === sid)
      expect(start?.payload.cwd).toBe(cwd)
      expect(linesTo(sid, before).some((l) => l.message.includes('Parked before the fix, sent by the press'))).toBe(true)
    }, { timeout: 60_000 })
    await vi.waitFor(async () => { resetCache(); expect(await getQueue(sid)).toEqual([]) }, { timeout: 15_000 })
    await vi.waitFor(async () => expect((await getTask(taskId)).workspace?.remade).not.toHaveProperty('pressed'), { timeout: 15_000 })
  }, 150_000)

  /** The folders `sid` was started in since `before`, and the last line with `text` that reached it. */
  const reached = (sid: string, before: ReturnType<typeof mark>, text: string) => {
    const lines = linesTo(sid, before)
    return { cwds: lines.flatMap((l) => l.cwd ? [l.cwd] : []), said: lines.map((l) => l.message).filter((m) => m.includes(text)).at(-1) ?? '' }
  }

  /** A finished task in a cleaned workspace whose repository is gone too: it cannot be made again. */
  async function doomed(title: string, name: string) {
    const own = await makeRepo(name)
    const t = await taskInWorkspace(title, own)
    await completeAndClean(t.taskId, t.cwd)
    await fs.rm(own, { recursive: true, force: true })
    return { ...t, own, taskDir: path.join(localTaskDirRoot(), t.taskId) }
  }

  it('a remake that fails: the message goes by itself, in the task directory, told why the code is not there (2026-12-24)', async () => {
    // On prod an expired sign-in stopped the checkout 27 s after the message came; it waited 2 h 55 min and was given up.
    const { sid, cwd, own, taskDir } = await doomed('Repo deleted too', 'doomed-repo')
    const before = mark()
    await sendMessageToSession(sid, 'Where did the parser go?', { source: 'user' })
    await vi.waitFor(() => {
      const { cwds, said } = reached(sid, before, 'Where did the parser go?')
      expect(cwds).toEqual([taskDir])
      expect(said).toContain('outcome="folder-moved"')
      expect(said).toContain('Walnut could not make the workspace again: ')
      expect(said).toContain(`It was made from ${own}`)
      expect(said).toContain('The code is not in this directory')
    }, { timeout: 60_000 })
    const row = await getSessionByClaudeId(sid)
    expect(row).toMatchObject({ cwd: taskDir, folderMoved: { from: cwd, to: taskDir, why: 'workspace', told: true } })
    expect(row?.cwdGone).toBeUndefined()
    resetCache()
    expect((await getQueue(sid)).filter((m) => m.status === 'parked')).toEqual([])
  }, 150_000)

  it('a remake nobody follows any more (a restart) after it failed: the delivery clock sends the message on', async () => {
    const { taskId, sid, cwd, createdAt, taskDir } = await doomed('Restarted while a message waits', 'doomed-repo-waiting')
    await parkOnGoneFolder(sid, cwd, 'Waits on the remake')
    await mutateStore((s) => { s.queues[sid]![0]!.parkedReason = FOLDER_COMING_REASON })
    await updateTask(taskId, { phase: 'IN_PROGRESS' }, { source: 'api' })
    // As a failed remake is left: no folder of its own yet, and the one it is made at again.
    const { root, ...removed } = (await getTask(taskId)).workspace!
    await updateTaskRaw(taskId, { workspace: { ...removed, state: 'failed', error: 'sign-in expired', remade: { from: createdAt, root: root!, at: new Date().toISOString(), resume: true } } } as never, { source: 'test' })
    expect(await remakeBringsBack(sid)).toBe(true)
    const before = mark()
    const { sweepDeliveryRetries } = await import('../../src/core/sessions/delivery-retry.js')
    await sweepDeliveryRetries(Date.now() + 10 * 60_000)
    await vi.waitFor(() => {
      const { cwds, said } = reached(sid, before, 'Waits on the remake')
      expect(cwds).toEqual([taskDir])
      expect(said).toContain('outcome="folder-moved"')
    }, { timeout: 60_000 })
  }, 150_000)

  it('a remake that fails with the history gone too: the waiting words end, and Continue is offered', async () => {
    const { sid, cwd } = await doomed('History deleted too', 'doomed-repo-no-history')
    await fs.rm(path.join(localClaudeProjectsDir(), encodeProjectPath(cwd), `${sid}.jsonl`), { force: true })
    await parkOnGoneFolder(sid, cwd, 'Nobody can carry this on')
    await mutateStore((s) => { s.queues[sid]![0]!.parkedReason = FOLDER_COMING_REASON })
    expect(await kickRemake((await getSessionByClaudeId(sid))!.taskId!, sid, cwd, '__local__')).toBe(true)
    await vi.waitFor(async () => {
      resetCache()
      expect((await getQueue(sid))[0]).toMatchObject({ status: 'parked', parkedReason: expect.stringContaining('no longer exists') })
      expect((await getQueue(sid))[0]!.folderWait).toBeUndefined()
      expect((await getSessionByClaudeId(sid))?.cwdGone).toMatchObject({ cwd, history: 'missing' })
    }, { timeout: 60_000 })
    expect(await remakeBringsBack(sid)).toBe(false)
  }, 150_000)

  it('a folder deleted behind Walnut (the workspace still reads ready) is made again too', async () => {
    const { taskId, sid, cwd } = await taskInWorkspace('Deleted by hand')
    await updateTaskRaw(taskId, { phase: 'IN_PROGRESS' }, { source: 'test' })
    execFileSync('git', ['worktree', 'remove', '--force', cwd], { cwd: repo, stdio: 'ignore' })
    expect((await getTask(taskId)).workspace?.state).toBe('ready')

    const before = mark()
    await sendMessageToSession(sid, 'Keep going on the parser', { source: 'user' })
    // The resume starts in the folder made again (a write into the dead process does not count).
    await vi.waitFor(() => {
      const start = daemon.getCommandHistoryFor('start').slice(before.start).find((c) => c.payload.sid === sid)
      expect(start?.payload.cwd).toBe(cwd)
      expect((start!.payload.args as string[]).join(' ')).toContain(`--resume ${sid}`)
    }, { timeout: 60_000 })
    expect(await exists(cwd)).toBe(true)
    expect((await getTask(taskId)).workspace).toMatchObject({ state: 'ready', cwd })
    expect((await getSessionByClaudeId(sid))?.cwdGone).toBeUndefined()
  }, 150_000)
})
