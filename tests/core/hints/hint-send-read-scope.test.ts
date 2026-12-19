/**
 * A send's hints are one read (src/core/hints/hint-send.ts prepareHintedSend, core/read-scope.ts):
 * config.yaml is opened once for them, however many readers ask. Before, every reader opened it
 * again (getConfig for the hints, each experiment switch's on(), the letter language of a Threads
 * filing), one after another; on a host where every open of a file waited, a person's send to a task
 * that keeps Threads waited for each of those opens before it was queued (2026-12-19, real use).
 *
 * The counts are of opens, never of time: a slow open is modelled by a delay on each open of
 * config.yaml, and the send's cost is the number of those waits it sits through.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-hint-send-read-scope'))

import { CONFIG_FILE, WALNUT_HOME } from '../../../src/constants.js'
import { addTask, updateTask } from '../../../src/core/task-manager.js'
import { prepareHintedSend } from '../../../src/core/hints/hint-send.js'
import { inReadScope } from '../../../src/core/read-scope.js'
import { allFilingsSettled } from '../../../src/core/org/thread-filings.js'

const SID = '5a1c7e2d-3b4f-4a6e-9c8d-7e6f5a4b3c2d'
/** Each open of config.yaml waits this long, as an open on a host whose file pool is held. */
const SLOW_OPEN_MS = 20

let taskId = ''
let configOpens = 0

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(path.dirname(CONFIG_FILE), { recursive: true })
  await fs.writeFile(CONFIG_FILE, 'org:\n  enabled: true\n')
  // A task with its Threads on: the user's words are filed as one of its Threads, so the send reads
  // the threads switches and the letter language as well as the hints' own config.
  taskId = (await addTask({ title: 'Greenhouse care', project: 'Orchard' })).task.id
  await updateTask(taskId, { threads_on: true })
  const realOpen = fs.open.bind(fs)
  vi.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
    if (path.resolve(String(args[0])) === path.resolve(CONFIG_FILE)) {
      configOpens++
      await new Promise((r) => setTimeout(r, SLOW_OPEN_MS))
    }
    return realOpen(...args)
  })
})

beforeEach(() => { configOpens = 0 })

afterAll(async () => {
  vi.restoreAllMocks()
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
    // The filing it reserved goes in (thread-filings.ts), outside the prepare's read.
    await prepared.commit()
    await allFilingsSettled()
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
    expect(inReadScope()).toBe(false)
  })
})
