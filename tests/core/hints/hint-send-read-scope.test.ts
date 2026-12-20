/**
 * A send's hints are one read (src/core/hints/hint-send.ts prepareHintedSend, core/read-scope.ts):
 * config.yaml is opened once for them, however many readers ask. Before, every reader opened it
 * again (getConfig for the hints, each experiment switch's on(), the letter language of a Threads
 * filing), one after another; on a host where every open of a file waited, a person's send to a task
 * that keeps Threads waited for each of those opens before it was queued (2026-12-19, real use).
 *
 * The counts are of opens, never of time: a slow open is modelled by a delay on each open of
 * config.yaml, and the send's cost is the number of those waits it sits through.
 *
 * The config kept in memory between reads (core/config-memory.ts), which the send's kept reads take,
 * is off here, as in a process with no config watch: these tests are of the read scope itself, which
 * bounds a send to one read wherever nothing is kept. A test process's default ('stat') would make
 * the counts depend on how long ago the file was written. tests/core/send-io-counts-ratchet.test.ts
 * counts a send with the memory on, as on the leader.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-hint-send-read-scope'))

import { CONFIG_FILE, WALNUT_HOME } from '../../../src/constants.js'
import { addTask, updateTask } from '../../../src/core/task-manager.js'
import { createSessionRecord, getSessionByClaudeId } from '../../../src/core/session-tracker.js'
import { prepareHintedSend } from '../../../src/core/hints/hint-send.js'
import { sendMessageToSession } from '../../../src/core/session-message-queue.js'
import { threadsJsonFile } from '../../../src/core/org/threads-sync.js'
import { inReadScope } from '../../../src/core/read-scope.js'
import { _setConfigMemoryForTest } from '../../../src/core/config-memory.js'
import { allFilingsSettled } from '../../../src/core/org/thread-filings.js'
import { readUserAsks } from '../../../src/core/sessions/user-asks.js'
import type { StepClock } from '../../../src/lib/step-clock.js'

const SID = '5a1c7e2d-3b4f-4a6e-9c8d-7e6f5a4b3c2d'
/** Each open of config.yaml waits this long, as an open on a host whose file pool is held. */
const SLOW_OPEN_MS = 20

let taskId = ''
let configOpens = 0
/** Opens, stats and reads of the task's threads file. */
let threadFileCalls = 0

beforeAll(async () => {
  _setConfigMemoryForTest('off')
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(path.dirname(CONFIG_FILE), { recursive: true })
  await fs.writeFile(CONFIG_FILE, 'org:\n  enabled: true\n')
  // A task with its Threads on: the user's words are filed as one of its Threads, so the send reads
  // the threads switches and the letter language as well as the hints' own config.
  taskId = (await addTask({ title: 'Greenhouse care', project: 'Orchard' })).task.id
  await updateTask(taskId, { threads_on: true })
  await createSessionRecord(SID, taskId, 'Orchard', WALNUT_HOME)
  const threadsFile = path.resolve(threadsJsonFile(taskId))
  const realOpen = fs.open.bind(fs)
  vi.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
    const at = path.resolve(String(args[0]))
    if (at === threadsFile) threadFileCalls++
    if (at === path.resolve(CONFIG_FILE)) {
      configOpens++
      await new Promise((r) => setTimeout(r, SLOW_OPEN_MS))
    }
    return realOpen(...args)
  })
  for (const name of ['stat', 'readFile'] as const) {
    const real = (fs[name] as (...a: unknown[]) => Promise<unknown>).bind(fs)
    vi.spyOn(fs, name as 'stat').mockImplementation((async (...args: unknown[]) => {
      if (path.resolve(String(args[0])) === threadsFile) threadFileCalls++
      return real(...args)
    }) as never)
  }
})

beforeEach(() => { configOpens = 0; threadFileCalls = 0 })

/** The person's words have reached the task's asks file (user-asks.ts), which its commit writes unawaited. */
async function askFiled(text: string): Promise<void> {
  await vi.waitFor(async () => {
    expect((await readUserAsks(taskId)).asks.map((a) => a.text)).toContain(text)
  }, { timeout: 10_000, interval: 20 })
}

afterAll(async () => {
  vi.restoreAllMocks()
  _setConfigMemoryForTest(null)
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

const record = () => ({ claudeSessionId: SID, taskId, output_mode: undefined, output_mode_injected: undefined, hintState: undefined, lastCompactUuid: undefined, lastCompactAt: undefined }) as never

describe('the hints of one send are one read', () => {
  it('a person\'s send to a task that keeps Threads opens config.yaml once', async () => {
    // A first send loads the modules and the threads store; the second is the one a person waits on.
    await prepareHintedSend(SID, record(), 'Water the seedlings at six', { sentBy: 'person', threads: false })
    configOpens = 0
    const prepared = await prepareHintedSend(SID, record(), 'And open the vents at noon', { sentBy: 'person' })
    expect(prepared.enqueueText).toContain('And open the vents at noon')
    expect(configOpens).toBe(1)
    // Its commit files the thread it reserved (thread-filings.ts) and, not awaited there, the ask
    // the task now owes (user-asks.ts): both land before the next test counts or the home goes.
    await prepared.commit()
    await allFilingsSettled()
    await askFiled('And open the vents at noon')
  })

  it('each send reads config.yaml afresh: nothing is kept from one send to the next', async () => {
    await prepareHintedSend(SID, record(), 'Check the soil', { sentBy: 'person', threads: false })
    await prepareHintedSend(SID, record(), 'Check the soil again', { sentBy: 'person', threads: false })
    expect(configOpens).toBe(2)
  })

  it('two sends at once each open it once: one send never reads through another\'s scope', async () => {
    await Promise.all([
      prepareHintedSend(SID, record(), 'Shade the east bed', { sentBy: 'person', threads: false }),
      prepareHintedSend(SID, record(), 'Shade the west bed', { sentBy: 'person', threads: false }),
    ])
    expect(configOpens).toBe(2)
  })

  it('the read scope is live while the prepare runs and ends when it answers', async () => {
    // A reaction registered inside the prepare runs in its async context: once the prepare has
    // answered, that context's scope must be over, so work the prepare left behind reads afresh.
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const seen: { during?: boolean; after?: boolean } = {}
    const clock: StepClock = {
      mark: (name) => {
        if (name !== 'hints.config') return
        seen.during = inReadScope()
        void gate.then(() => { seen.after = inReadScope() })
      },
      slow: () => undefined,
    }
    await prepareHintedSend(SID, record(), 'Tie up the tomatoes', { sentBy: 'person', threads: false, clock })
    release()
    await gate
    expect(seen).toEqual({ during: true, after: false })
  })

  it('the whole send, from its prepare to its stored row, opens config.yaml once, and its queueing reads no threads file', async () => {
    // The route's steps (web/routes/session-chat.ts): the hints, then the queue with its notes, then the commit.
    const send = async (text: string) => {
      configOpens = 0
      threadFileCalls = 0
      const prepared = await prepareHintedSend(SID, await getSessionByClaudeId(SID), text, { sentBy: 'person' })
      const prepare = configOpens
      threadFileCalls = 0
      await sendMessageToSession(SID, text, {
        source: 'ui', taskId, enqueueMessage: prepared.enqueueText, hinted: true, ...(prepared.rowId ? { messageId: prepared.rowId } : {}),
      })
      const counts = { prepare, queue: configOpens - prepare, queueThreadFiles: threadFileCalls }
      await prepared.commit()
      await allFilingsSettled()
      await askFiled(text)
      return counts
    }
    // The first queueing loads its modules and reads each switch it keeps once; the second is the one a person waits on.
    await send('Close the vents at dusk')
    expect(await send('And water the beans')).toEqual({ prepare: 1, queue: 0, queueThreadFiles: 0 })
  })
})
