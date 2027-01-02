/**
 * A question of a task below that waits on him stands in the lists above that task for as long as it waits (src/core/org/undecided.ts),
 * whatever state its agent gives the card after asking: the task's own list, the lead's list and both counts say the same.
 * Through the store's own doors. Invented garden data in a temp home.
 */
import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-question-left-open-above'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { nodeThreadsView } from '../../../src/core/org/node-view.js'
import { threadCounts } from '../../../src/core/org/thread-groups.js'
import { poppedIndex } from '../../../src/core/org/thread-popup.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { openNodeThread, patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import type { Task } from '../../../src/core/types.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

const LEAD = 'lead-beds', SUB = 'sub-trays', BY = `task:${SUB}` as const
const task = (id: string, parent?: string): Task => ({ id, title: id, phase: 'IN_PROGRESS', status: 'todo', threads_on: true, ...(parent ? { parent_task_id: parent } : {}) }) as unknown as Task
const ALL = [task(LEAD), task(SUB, LEAD)]

beforeEach(async () => {
  closeThreadsDb(); _resetThreadsBackendForTesting(false)
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs(); setAnswerBeforeAsk(true)
})
afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

const ASKS = { title: 'Tomato trays', text: 'The trays need a bed.', from: 'node', reply: 'The south bed is free.', state: 'needs', ask: 'Which bed do the trays go to?', options: ['South bed', 'North bed'], user_kind: 'user_own', user_kind_why: 'It is your garden.' }
const asked = async (): Promise<string> => { const t = (await openNodeThread(SUB, ASKS as never, BY)) as never as { id?: string; thread?: { id: string } }; return (t.thread ?? t).id! }

/** The card's question, in the task's own list and in the lead's, with what each counts for him. */
async function seen(id: string) {
  const own = (await nodeThreadsView(SUB, { tasks: ALL })).threads.filter((t) => t.id === id)
  const above = (await poppedIndex({ all: ALL, onlyViewer: LEAD })).byViewer.get(LEAD)?.filter((t) => t.id === id) ?? []
  return { own: threadCounts(own, Date.now()).shown, above: threadCounts(above, Date.now()).shown, state: [own[0]?.state, above[0]?.state] }
}

it.each([
  ['nothing more', null],
  ['pending', { state: 'pending' }],
  ['working', { state: 'working' }],
  ['an answer to something else', { state: 'answered', reply: 'The trays are labelled.' }],
] as const)('asked, then the agent writes %s: both lists hold it', async (_name, patch) => {
  const id = await asked()
  if (patch) await patchThread(SUB, id, patch as never, BY)
  expect(await seen(id)).toMatchObject({ own: 1, above: 1 })
})

it.each([['in needs', null], ['worked on since', { state: 'working' }]] as const)('%s, its agent says the question no longer holds: no list asks it, and the card is written, so an open page sees who changed it', async (_name, patch) => {
  const id = await asked()
  if (patch) await patchThread(SUB, id, patch as never, BY)
  const before = (await readThreads(SUB)).threads.find((t) => t.id === id)!
  await vi.waitFor(() => expect(new Date().toISOString() > before.updatedAt).toBe(true)) // a later millisecond
  await patchThread(SUB, id, { outdated: 'The rain settled it.' } as never, 'task:lead-beds')
  const after = (await readThreads(SUB)).threads.find((t) => t.id === id)!
  expect({ newer: after.updatedAt > before.updatedAt, by: after.by, why: after.outdated?.why }).toEqual({ newer: true, by: 'task:lead-beds', why: 'The rain settled it.' })
  expect((await seen(id)).above).toBe(0)
})
