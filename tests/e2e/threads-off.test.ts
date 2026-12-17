/**
 * Threads are off for an install that never chose them (experimental.ts `threads`; 2026-12-16, the
 * user: "the thread thing should be disable for public customer, I think it is not ready will creat
 * so much confusing for people"). On a real server with no config.yaml and none of the test runs'
 * defaults: nobody keeps Threads, the CEO and a VP included; their prompts say nothing of Threads;
 * a person's read of their threads is empty, and a session's or any write answers 409 threads_off in
 * plain words. Turned on in Settings they work; turned
 * off again the file on disk is byte for byte what it was, and on again every thread is back. A
 * config that turned a Threads experiment on before the switch existed keeps them. Only the Claude
 * CLI is mocked.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-threads-off'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { addTask, getTask } from '../../src/core/task-manager.js'
import { ensureMainTask } from '../../src/core/org/org-store.js'
import { defaultInstructions } from '../../src/core/sessions/session-context.js'
import { setThreadsOn, threadsOnNow } from '../../src/core/org/keeps-threads.js'
import { ownReadbackText } from '../../src/core/sessions/own-readback.js'
import { toolListingOfTask } from '../../src/core/sessions/tool-listing-role.js'
import { listedForRole } from '../../src/ops/op-groups.js'
import { userAwayText } from '../../src/core/hints/hint-registry.js'
import { recheckBody } from '../../src/core/sessions/needs-recheck.js'
import { sweepClosedThreads } from '../../src/core/org/threads-store.js'

let base = ''
let mainId = ''
let leadId = ''
let taskId = ''
const runDefault = process.env.WALNUT_EXPERIMENTS_ON

const json = { 'content-type': 'application/json' }
/**
 * Every place a text speaks of a thread (the word in any case, the card markup, a thread op), the
 * plain uses aside. Those are listed here so a new sentence about Threads cannot hide among them.
 */
const PLAIN_USES = [
  // The plain word: a conversation somewhere else, or the one inbox thread his letters of an absence join.
  'the chat thread', 'a board thread', 'a mail thread', 'has not seen the thread', 'to one thread',
  // The team charter and the re-check note are one text for every Walnut. Four clauses of them speak
  // of a thread as one more place words can be; with Threads off there is none, and nothing is asked of the reader.
  'a thread summary', 'a thread message they wrote', 'A thread waiting on them', 'close the thread or set it answered',
]
const NAMES_THREADS = /.{0,60}(?:\bthreads?\b|walnut-card|\bthread_[a-z]+\b).{0,60}/gi
const namesThreads = (text: string): string[] =>
  [...PLAIN_USES.reduce((rest, use) => rest.split(use).join('·'), text).matchAll(NAMES_THREADS)].map((m) => m[0])
const threadsOf = (id: string) => fetch(`${base}/api/v1/tasks/${id}/threads`)
const threadsKept = async () => (await fetch(`${base}/api/v1/threads-kept`)).json() as Promise<{ on: boolean; kept: number }>
/** The same read as a session makes it (an op of an agent names its session). */
const threadsAsSession = (id: string) => fetch(`${base}/api/v1/tasks/${id}/threads`, { headers: { 'x-walnut-caller-sid': 'made-up-session' } })
/** A person's read of a node while Threads are off: none, and no error (an older phone app still asks). */
async function expectReadsNone(id: string): Promise<void> {
  const res = await threadsOf(id)
  expect(res.status, id).toBe(200)
  expect(await res.json(), id).toEqual({ threads: [], shown_count: 0, closed_count: 0, off: true })
}
const say = (id: string, text: string) => fetch(`${base}/api/v1/tasks/${id}/threads`, { method: 'POST', headers: json, body: JSON.stringify({ text }) })

/** Settings' own write of one switch, then the server's reading of it. */
async function setFlags(flags: Record<string, boolean>, on: boolean): Promise<void> {
  const res = await fetch(`${base}/api/config`, { method: 'PUT', headers: json, body: JSON.stringify({ experimental: flags }) })
  expect(res.status).toBe(200)
  await vi.waitFor(() => expect(threadsOnNow()).toBe(on), { timeout: 10_000 })
}

async function storedFlags(): Promise<Record<string, boolean>> {
  const answer = await (await fetch(`${base}/api/config`)).json() as { config: { experimental?: Record<string, boolean> } }
  return answer.config.experimental ?? {}
}

/** Every file under the org's threads, with its bytes. */
async function threadFiles(): Promise<Record<string, string>> {
  const dir = path.join(WALNUT_HOME, 'org')
  const out: Record<string, string> = {}
  const walk = async (d: string): Promise<void> => {
    for (const e of await fs.readdir(d, { withFileTypes: true }).catch(() => [])) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) await walk(p)
      else if (/threads/.test(path.relative(dir, p)) && p.endsWith('.json')) out[path.relative(dir, p)] = await fs.readFile(p, 'utf8')
    }
  }
  await walk(dir)
  return out
}

beforeAll(async () => {
  // The install a person has: no config.yaml, and none of the test runs' defaults (vitest.e2e.config.ts).
  delete process.env.WALNUT_EXPERIMENTS_ON
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  mainId = (await ensureMainTask()).id
  leadId = (await addTask({ title: 'Garden VP', project: 'Garden', source: 'local', org_role: 'lead' } as never)).task.id
  taskId = (await addTask({ title: 'Plant the south bed', project: 'Garden' })).task.id
  // He turned Threads on for it once (its menu's switch), in a Walnut where they were on.
  expect((await fetch(`${base}/api/tasks/${taskId}`, { method: 'PATCH', headers: json, body: JSON.stringify({ threads_on: true }) })).status).toBe(200)
  // A cold boot of the real server on a busy machine.
}, 240_000)

afterAll(async () => {
  await stopServer()
  setThreadsOn(true)
  if (runDefault === undefined) delete process.env.WALNUT_EXPERIMENTS_ON; else process.env.WALNUT_EXPERIMENTS_ON = runDefault
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('an install that never chose Threads', () => {
  it('reads them off, with nothing written to its config', async () => {
    await vi.waitFor(() => expect(threadsOnNow()).toBe(false), { timeout: 10_000 })
    expect(await storedFlags()).not.toHaveProperty('threads')
    // It never had a thread: the page is told so, and says nothing about Threads.
    expect(await threadsKept()).toEqual({ on: false, kept: 0 })
  })

  it('nobody keeps Threads: the CEO, a VP and a task he once turned them on for read none, and a session is told threads_off in plain words', async () => {
    for (const id of [mainId, leadId, taskId]) {
      await expectReadsNone(id)
      for (const res of [await threadsAsSession(id), await say(id, 'When do the tomatoes go in?')]) {
        expect(res.status, id).toBe(409)
        const body = JSON.stringify(await res.json())
        expect(body).toContain('threads_off')
        expect(body).toContain('Threads are off in this Walnut')
      }
    }
    expect((await fetch(`${base}/api/v1/tasks/no-such-task/threads`)).status).toBe(404)
    expect(await threadFiles()).toEqual({})
  })

  it('no session is told anything of Threads: not its prompt, its readback, the notes on its messages or its tool list', async () => {
    for (const id of [mainId, leadId, taskId]) {
      const task = await getTask(id)
      expect(namesThreads(defaultInstructions(task)), id).toEqual([])
      expect(namesThreads(await ownReadbackText(task, 'startup')), id).toEqual([])
      const listing = toolListingOfTask(task)
      for (const op of ['thread_list', 'thread_update', 'thread_get']) expect(listing && listedForRole(listing, op), `${id} ${op}`).toBe(false)
      // What every role lists still is.
      expect(listing && listedForRole(listing, 'task_get'), id).toBe(true)
    }
    expect(namesThreads(userAwayText(null))).toEqual([])
    expect(namesThreads(recheckBody('Pick a spade', undefined, Date.now()))).toEqual([])
  })
})

describe('turned on in Settings, off again, on again', () => {
  let kept: Record<string, string> = {}

  it('on: the CEO, a VP and the task keep Threads, and their prompts say so', async () => {
    await setFlags({ threads: true }, true)
    for (const id of [mainId, leadId, taskId]) {
      expect((await threadsOf(id)).status, id).toBe(200)
      expect(defaultInstructions(await getTask(id)), id).toContain('Your Threads (')
    }
    expect((await say(leadId, 'When do the tomatoes go in?')).status).toBe(201)
    const list = await (await threadsOf(leadId)).json() as { threads: Array<{ title?: string; messages?: unknown[] }> }
    expect(list.threads).toHaveLength(1)
  })

  it('off: the routes refuse again and the file on disk is byte for byte what it was', async () => {
    await vi.waitFor(async () => expect(Object.keys(await threadFiles()).length).toBeGreaterThan(0), { timeout: 90_000, interval: 500 })
    kept = await threadFiles()
    expect(await threadsKept()).toEqual({ on: true, kept: 0 })
    await setFlags({ threads: false }, false)
    // This Walnut has threads on disk: the page is told, so it can say where they went.
    const offKept = await threadsKept()
    expect(offKept.on).toBe(false)
    expect(offKept.kept).toBeGreaterThanOrEqual(1)
    // A VP that has threads reads none of them back, and the sweep deletes and closes nothing.
    expect(namesThreads(await ownReadbackText(await getTask(leadId), 'compact'))).toEqual([])
    expect(await sweepClosedThreads()).toBe(0)
    await expectReadsNone(leadId)
    expect((await threadsAsSession(leadId)).status).toBe(409)
    expect((await say(leadId, 'And the beans?')).status).toBe(409)
    expect(namesThreads(defaultInstructions(await getTask(leadId)))).toEqual([])
    expect(await threadFiles()).toEqual(kept)
  }, 150_000)

  it('on again: every thread is back as it was', async () => {
    await setFlags({ threads: true }, true)
    const list = await (await threadsOf(leadId)).json() as { threads: Array<{ id: string }> }
    expect(list.threads).toHaveLength(1)
    expect(await threadFiles()).toEqual(kept)
  })
})

describe('a config from before the switch', () => {
  it('one that turned a Threads experiment on keeps Threads, with no `threads` of its own', async () => {
    await fs.writeFile(path.join(WALNUT_HOME, 'config.yaml'), 'experimental:\n  task_threads: true\n')
    await setFlags({ task_threads: true }, true)
    expect(await storedFlags()).not.toHaveProperty('threads')
    expect((await threadsOf(mainId)).status).toBe(200)
  })

  it('one that only turned Every experiment on keeps them too; one that chose nothing of Threads has none', async () => {
    await fs.writeFile(path.join(WALNUT_HOME, 'config.yaml'), 'experimental:\n  every_experiment: true\n')
    await setFlags({ every_experiment: true }, true)
    expect((await threadsOf(mainId)).status).toBe(200)
    await fs.writeFile(path.join(WALNUT_HOME, 'config.yaml'), 'experimental:\n  change_status: true\n')
    await setFlags({ change_status: true }, false)
    await expectReadsNone(mainId)
  })
})
