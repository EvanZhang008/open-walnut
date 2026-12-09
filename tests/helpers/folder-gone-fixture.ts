/**
 * Shared steps of the gone-folder e2e tests (tests/e2e/session-folder-gone-e2e.test.ts,
 * tests/e2e/task-dir-sweep-reopen-e2e.test.ts): a stopped session of a task in a folder, the
 * transcript Claude Code would keep for it, and the lines that reached its CLI since a mark.
 * Both files mock constants and run a real server against a MockDaemon.
 */
import { expect, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { MockDaemon } from './mock-daemon.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { addTask } from '../../src/core/task-manager.js'
import { getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { encodeProjectPath } from '../../src/core/session-file-reader.js'
import { localClaudeProjectsDir } from '../../src/core/claude-config-dir.js'

export type LineMark = { start: number; send: number; fifo: number }

export function folderGoneFixture(daemon: () => MockDaemon) {
  /** A session of the task (made when absent) that started in `cwd`, then stopped. */
  async function startIn(title: string, cwd: string, existingTaskId?: string): Promise<{ taskId: string; sid: string }> {
    const taskId = existingTaskId ?? (await addTask({ title, project: 'Test' })).task.id
    const sid = (await sessionRunner.startSession({ taskId, cwd, message: 'Ready', project: 'Test', preassignedSessionId: randomUUID() })).claudeSessionId
    await vi.waitFor(async () => {
      expect((await getSessionByClaudeId(sid))?.process_status).toMatch(/idle|stopped/)
    }, { timeout: 20_000 })
    daemon().simulateDeath(sid, 0)
    await updateSessionRecord(sid, { process_status: 'stopped' })
    return { taskId, sid }
  }

  /** The conversation Claude Code keeps for `sid` in `cwd`'s project dir, with a subagent beside it. */
  async function writeTranscript(sid: string, cwd: string): Promise<string> {
    const dir = path.join(localClaudeProjectsDir(), encodeProjectPath(cwd))
    await fs.mkdir(path.join(dir, sid, 'subagents'), { recursive: true })
    await fs.writeFile(path.join(dir, sid, 'subagents', 'agent-a.jsonl'), '{}\n')
    const file = path.join(dir, `${sid}.jsonl`)
    await fs.writeFile(file, JSON.stringify({ type: 'user', cwd, sessionId: sid, message: { role: 'user', content: 'remember PINEAPPLE' } }) + '\n')
    return file
  }

  /** Every line that reached `sid`'s CLI after the `since` mark: a resume's start line, a send, a FIFO write. */
  function linesTo(sid: string, since: LineMark): Array<{ cwd?: string; message: string }> {
    const d = daemon()
    return [
      ...d.getCommandHistoryFor('start').slice(since.start).filter((c) => c.payload.sid === sid).map((c) => ({ cwd: c.payload.cwd as string, message: String(c.payload.message ?? '') })),
      ...d.getCommandHistoryFor('send').slice(since.send).filter((c) => c.payload.sid === sid).map((c) => ({ message: String(c.payload.message ?? '') })),
      ...d.getFifoWrites().slice(since.fifo).filter((w) => w.sid === sid).map((w) => ({ message: w.message })),
    ]
  }

  const mark = (): LineMark => {
    const d = daemon()
    return { start: d.getCommandHistoryFor('start').length, send: d.getCommandHistoryFor('send').length, fifo: d.getFifoWrites().length }
  }

  return { startIn, writeTranscript, linesTo, mark }
}

export const pathExists = (p: string) => fs.stat(p).then(() => true, () => false)
