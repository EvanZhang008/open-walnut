/**
 * A full machine's stopped sessions wake one at a time (src/core/sessions/resume-pace.ts), on the real
 * clock: the server, the send route, the runner, its queue and the pacer's own loop are real; the
 * daemon and the CLI are the stand-ins every e2e uses, and the machine's load is the test's.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-e2e-paced-resume'))

import { WALNUT_HOME } from '../../src/constants.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { __setHostLoadProberForTesting } from '../../src/core/hosts/host-loads.js'
import { getQueue, sendMessageToSession } from '../../src/core/session-message-queue.js'

const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')
let server: HttpServer
let port = 0
let daemon: MockDaemon
const savedSwitch = process.env.WALNUT_HOST_RUNS_SESSIONS

function machine(full: boolean): void {
  const GB = 1024 ** 3
  __setHostLoadProberForTesting(async () => ({
    cpus: 14, load: [full ? 300 : 1, 1, 1], cpuBusy: 0.1, memTotalBytes: 64 * GB, memAvailBytes: 50 * GB,
    diskPath: '/', diskFreeBytes: 500 * GB, diskTotalBytes: 1000 * GB, at: new Date().toISOString(),
  }))
}

async function waitFor<T>(fn: () => T | undefined | null | false | Promise<T | undefined | null | false>, what: string, ms = 60_000): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > deadline) throw new Error(`timeout waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 50))
  }
}

let seq = 0
async function stopped(title: string, role?: 'lead'): Promise<{ sid: string; id: string }> {
  const { task } = await addTask({ title, project: 'Acme' })
  await updateTaskRaw(task.id, { phase: 'IN_PROGRESS', ...(role ? { org_role: role } : {}) } as never)
  const sid = `55555555-0000-4000-8000-${String(++seq).padStart(12, '0')}`
  await createSessionRecord(sid, task.id, 'Acme', WALNUT_HOME, { initialProcessStatus: 'stopped' } as never)
  return { sid, id: task.id }
}
async function tell(from: string, to: string, text: string): Promise<Record<string, any>> {
  const r = await fetch(`http://127.0.0.1:${port}/api/v1/messages`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': from },
    body: JSON.stringify({ to, text, expect_reply: false, wake: true }),
  })
  return await r.json() as Record<string, any>
}
/** The lines the daemon was given for `sid`, start or send, in order. */
const given = (sid: string): string[] => daemon.getCommandHistory()
  .filter((c) => (c.cmd === 'start' || c.cmd === 'send') && c.payload.sid === sid).map((c) => String(c.payload.message ?? ''))

beforeAll(async () => {
  process.env.WALNUT_HOST_RUNS_SESSIONS = '0'
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  daemon = await createMockDaemon()
  sessionRunner.setCliCommand(MOCK_CLI)
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  machine(true)
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  await updateConfig({ experimental: { paced_resumes: true } } as never)
}, 60_000)

afterAll(async () => {
  __setHostLoadProberForTesting(null)
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon.stop()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  if (savedSwitch === undefined) delete process.env.WALNUT_HOST_RUNS_SESSIONS
  else process.env.WALNUT_HOST_RUNS_SESSIONS = savedSwitch
}, 30_000)

describe('messages to stopped sessions of a full machine', () => {
  it('wait and say so; a person\'s goes at once with the held one before it; the rest go by themselves once there is room', async () => {
    const lead = await stopped('Harbour plan', 'lead')
    const [a, b] = [await stopped('Paint the boat'), await stopped('Mend the sail')]
    // The reserve and the drip are other tests': the first drip is 3 minutes away.
    const [ra, rb] = [await tell(lead.sid, a.id, 'word one for a'), await tell(lead.sid, b.id, 'word one for b')]
    for (const [r, ahead] of [[ra, 0], [rb, 1]] as const) {
      expect(r).toMatchObject({ delivery: 'queued', waits: { reason: 'load past 6 per CPU', ahead } })
    }
    // Before the message came the status said only that the session had stopped.
    expect((await waitFor(async () => { const w = (await getTask(a.id)).user_status?.waitingOn; return w?.startsWith('Its message waits') ? w : undefined }, 'its status'))).toMatch(/^Its message waits because .* is overloaded \(load past 6 per CPU\): it goes on by itself/)
    expect([given(a.sid), given(b.sid)]).toEqual([[], []])
    // A lead's own session waits for nothing.
    await tell(a.sid, lead.id, 'word for the lead')
    await waitFor(() => given(lead.sid).some((c) => c.includes('word for the lead')), 'the lead\'s message')

    await sendMessageToSession(b.sid, 'word two for b', { source: 'ui', taskId: b.id })
    const both = await waitFor(() => given(b.sid).length > 0 && given(b.sid).join('\n').includes('word two for b') && given(b.sid).join('\n'), 'the person\'s message')
    // One line: the held words go in with the person's (sessions/person-words-first.ts puts theirs first).
    expect(both.split('word one for b')).toHaveLength(2)
    expect(given(a.sid)).toEqual([])
    expect((await getQueue(a.sid)).map((r) => r.status)).toEqual(['pending'])

    machine(false)
    await waitFor(() => given(a.sid).some((c) => c.includes('word one for a')), 'the waiting message to go by itself', 90_000)
    expect(given(a.sid).filter((c) => c.includes('word one for a'))).toHaveLength(1)
    await waitFor(async () => !(await getTask(a.id)).start_queue, 'its status to stop saying it waits')
  }, 180_000)
})
