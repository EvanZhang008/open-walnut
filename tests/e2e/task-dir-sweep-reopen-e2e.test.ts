/**
 * A completed task whose directory the real sweep removed takes a forced task_send again.
 *
 * 2026-12-07: a lead reopened a task on a dev host with task_send force; the task had completed
 * more than 7 days before, the sweep (src/core/task-dir-sweep.ts) had removed its directory, and
 * the message never reached it until someone made the directory by hand. The bring-back
 * (task-dir-place.ts, task-dir-bring-back.ts) covers that, and session-folder-gone-e2e.test.ts
 * tests it with the directory removed by `fs.rm`. This file walks the whole path the user hit:
 * complete the task, let the sweep's own pick and the host's own removal (task-dir-core.ts
 * removeTaskDirs) take the directory, then reopen it the way a peer does (POST /api/v1/messages
 * with force), for a session in the directory itself and one in a folder inside it.
 *
 * What's real: server, routes, task store, queue, the sweep's pick, the host's list and removal,
 * task dirs, transcript files (under the test's fake HOME). Mocked: constants, the daemon's
 * session side (MockDaemon), the CLI.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-sweep-reopen'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { getSessionByClaudeId } from '../../src/core/session-tracker.js'
import { encodeProjectPath } from '../../src/core/session-file-reader.js'
import { localClaudeProjectsDir } from '../../src/core/claude-config-dir.js'
import { ensureTaskDirOnHost, localTaskDirRoot } from '../../src/core/sessions/task-dir-place.js'
import { sweepTaskDirsOnce } from '../../src/core/task-dir-sweep.js'
import { listTaskDirs, removeTaskDirs, taskDirInUse } from '../../src/providers/task-dir-core.js'
import { taskDirKeepDays } from '../../src/lib/task-dir.js'
import { folderGoneFixture, pathExists } from '../helpers/folder-gone-fixture.js'

const DAY_MS = 86_400_000

let server: Server
let daemon: MockDaemon
let port: number
const { startIn, writeTranscript, linesTo, mark } = folderGoneFixture(() => daemon)

/**
 * This host as the sweep sees it: the daemon's own list and removal (daemon-standalone.ts cmdTaskDirList,
 * cmdTaskDirRemove). Two stand-ins: `busy` sees no live work (the daemon asks hostWorkNow(); the session
 * here has exited) and git is the default runner (the daemon's taskDirGit; the directory holds no repo).
 */
function localHost() {
  const root = localTaskDirRoot()
  return {
    host: '__local__',
    hasCapability: (c: string) => c === 'task-dir-v1',
    send: async (cmd: string, params: Record<string, unknown>) => {
      if (cmd === 'taskdir.list') return { root, dirs: await listTaskDirs(root) }
      if (cmd === 'taskdir.remove') return removeTaskDirs(root, params.taskIds as unknown[], { busy: (dir, id) => taskDirInUse(dir, id, []) })
      throw new Error(`unexpected ${cmd}`)
    },
  }
}

/** One sweep round as if `days` had passed since now. */
const sweepAfter = (days: number) => sweepTaskDirsOnce({ conns: [localHost()] as never, now: Date.now() + days * DAY_MS, lowDisk: false })

async function forceSend(taskId: string, text: string): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}/api/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ to: taskId, text, force: true, reason: 'The disk filled again; clean it once more', expect_reply: false }),
  })
}

beforeAll(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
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
})

describe('a completed task the sweep emptied, reopened by task_send force (2026-12-07)', () => {
  for (const where of ['the directory itself', 'a folder inside it'] as const) {
    it(`${where}: the sweep removes it after the keep days, and the forced message reaches the session in the directory`, async () => {
      const taskId = (await addTask({ title: `Swept, then reopened (${where})`, project: 'Test' })).task.id
      const made = await ensureTaskDirOnHost(taskId, '__local__')
      if ('error' in made) throw new Error(made.error)
      const own = made.path
      const cwd = where === 'a folder inside it' ? path.join(own, 'orchard') : own
      await fs.mkdir(cwd, { recursive: true })
      const { sid } = await startIn(`Swept, then reopened (${where})`, cwd, taskId)
      await updateTaskRaw(taskId, { cwd }, { source: 'test' })
      await writeTranscript(sid, await fs.realpath(cwd))
      await updateTaskRaw(taskId, { phase: 'COMPLETE', completed_at: new Date().toISOString() } as never, { source: 'test' })

      // Within the keep days the directory stays; past them the sweep's own pick and removal take it.
      // The keep days the sweep itself reads, so an env that sets WALNUT_TASK_DIR_KEEP_DAYS moves both rounds.
      const keep = taskDirKeepDays(process.env)
      expect((await sweepAfter(keep - 1)).flatMap((r) => r.removed ?? [])).not.toContain(taskId)
      expect(await pathExists(own)).toBe(true)
      expect((await sweepAfter(keep + 1)).flatMap((r) => r.removed ?? [])).toContain(taskId)
      expect(await pathExists(own)).toBe(false)

      const since = mark()
      const res = await forceSend(taskId, 'Are you still there?')
      expect(res.status, await res.clone().text()).toBeLessThan(300)
      await vi.waitFor(() => {
        const start = daemon.getCommandHistoryFor('start').slice(since.start).find((c) => c.payload.sid === sid && c.payload.cwd === own)
        expect(start).toBeDefined()
        expect((start!.payload.args as string[]).join(' ')).toContain(`--resume ${sid}`)
        expect(linesTo(sid, since).some((l) => l.message.includes('Are you still there?'))).toBe(true)
      }, { timeout: 30_000 })

      expect((await getTask(taskId)).phase).not.toBe('COMPLETE')
      expect(await pathExists(own)).toBe(true)
      const record = await getSessionByClaudeId(sid)
      expect(record?.cwd).toBe(own)
      expect(record?.cwdGone).toBeUndefined()
      // The conversation is where a resume in the directory looks for it.
      expect(await pathExists(path.join(localClaudeProjectsDir(), encodeProjectPath(await fs.realpath(own)), `${sid}.jsonl`))).toBe(true)
    }, 120_000)
  }
})
