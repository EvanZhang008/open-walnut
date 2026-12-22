/**
 * threads_explicit_open: the store keeps a new thread's description on every door that opens one
 * (src/core/org/thread-label-check.ts): thread_create's own (threads-store.ts openNodeThread, as
 * the route calls it) stores what it was given, and a card line's decision="new" carries the old
 * thread's description onto the new decision (reply-card-decision.ts openNewDecision), since a line
 * holds none. Off: a decision line opens with none, as before. Invented garden data.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-label-store'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { addTask } from '../../../src/core/task-manager.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { applyNeedsCard } from '../../../src/core/org/reply-card-decision.js'
import { setAgentFiles, setChatFirst, setExplicitOpen } from '../../../src/core/org/thread-agent-files-switch.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import type { CardTag } from '../../../src/lib/card-tag.js'

const KIND = { user_kind: 'spending' as const, user_kind_why: 'the dearer choice costs twice the budget he set' }
const POT = 'One big pot or three small ones for the basil?'
const SPOT = 'Windowsill or balcony rail for the basil?'
const WHY = 'He asked where the basil should live this summer, so it gets the sun it needs.'
let NODE = ''
const BY = () => `task:${NODE}` as const
const one = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const clockPast = (iso: string) => vi.waitFor(() => expect(Date.now()).toBeGreaterThan(Date.parse(iso)), { interval: 1 })
/** The three switches of explicit open, set and as the config reads them: the decision path reads the config again (thread-agent-files-switch.ts explicitOpenOn). */
function on(x: boolean) {
  setExperimentConfigReader(async () => ({ experimental: { threads_agent_files: x, threads_chat_first: x, threads_explicit_open: x } }))
  setAgentFiles(x); setChatFirst(x); setExplicitOpen(x)
}

/** The node's card asked him the pot decision, with a description; he wrote in it since. */
async function asked(): Promise<string> {
  const old = await store.openNodeThread(NODE, { title: 'Basil pots', text: POT, reply: 'Both pots were priced this week: the big one costs less. Once you pick, I order the pots today.', from: 'node', state: 'needs', ask: POT, description: WHY, options: [{ label: 'One big pot', recommended: true }, { label: 'Three small pots' }], ...KIND }, BY())
  await clockPast(old.needsAt!)
  const at = new Date().toISOString()
  await store.fileThreadMessage(NODE, { text: 'Forget pots. Ask me where it should stand instead.', via: 'follow-up', threadId: old.id, at })
  await clockPast(at)
  return old.id
}
const spotCard = (old: string): CardTag => ({ thread: old, state: 'needs', title: 'Basil spot', ask: SPOT, summary: 'The rail gets six hours of sun, the sill three. Once you pick, I move the basil there today.', options: ['Balcony rail', 'Windowsill'], kind: KIND.user_kind, why: KIND.user_kind_why, since: 'Set the pot question aside, as you asked.', decision: 'new' } as CardTag)

let n = 0
beforeEach(async () => {
  closeThreadsDb()
  _resetThreadsBackendForTesting(false)
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  NODE = (await addTask({ title: `Balcony basil helper ${++n}`, project: 'Garden' })).task.id
})
afterEach(() => on(false))
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a new thread keeps its description', () => {
  it('thread_create\'s door stores the description it was given', async () => {
    on(true)
    const t = await store.openNodeThread(NODE, { title: 'Bean poles', text: 'Bamboo or hazel poles for the beans?', from: 'node', state: 'answered', reply: 'Hazel: it is free from the hedge.', description: 'He asked which poles to use for the runner beans.' }, BY())
    expect((await one(t.id)).description).toBe('He asked which poles to use for the runner beans.')
  })

  it('a decision="new" line carries the old thread\'s description onto the new decision; off, it opens with none', async () => {
    on(true)
    const old = await asked()
    const opened = (await applyNeedsCard(NODE, 'sess-garden-desc', spotCard(old))).opened!
    expect(opened).toBeTruthy()
    expect(opened).not.toBe(old)
    expect((await one(opened)).description).toBe(WHY)

    on(false)
    // A node of its own: the first node still asks its open decision, and one matter is asked in one place.
    NODE = (await addTask({ title: `Balcony basil helper ${++n}`, project: 'Garden' })).task.id
    const old2 = await asked()
    const opened2 = (await applyNeedsCard(NODE, 'sess-garden-desc', spotCard(old2))).opened!
    expect(opened2).toBeTruthy()
    expect((await one(opened2)).description).toBeUndefined()
  })
})
