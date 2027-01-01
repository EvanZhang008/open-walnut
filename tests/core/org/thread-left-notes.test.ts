/**
 * Step `left_notes` (src/core/org/thread-left-notes.ts): it counts his questions whose only answer is a merge's line on what is left open. Made-up samples.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-left-notes'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { runOneShape } from '../../../src/core/org/thread-one-shape-run.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'

type Any = any
const T0 = Date.parse('2026-12-28T09:00:00.000Z'), at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NODE = 'sample-a', T = 'th-00000000000a', file = path.join(WALNUT_HOME, 'org', 'threads', `${NODE}.json`)
const reply = (id: number, more: Any = {}): Any => ({ id: `rp-00000000000${id}`, name: `A${id}`, n: 10 + id, at: at(5), filedAt: at(5), from: 'summary', kind: 'answer', text: `Sample ${id} loads.`, placed: true, ...more })
const his = (k: number, min: number, replies: Any[] = []): Any => ({ id: `tm-00000000000${k}`, n: k, req: k, round: 'A', at: at(min), text: `Does sample ${k} load?`, via: 'chat', sid: 'sid-1', ownAnswer: true, ...(replies.length ? { replies } : {}) })
const card = (messages: Any[], more: Any = {}): Any => ({ id: T, title: 'Samples', state: 'answered', by: `task:${NODE}`, createdAt: at(0), updatedAt: at(600), reply: 'Sample 1 loads.', replyAt: at(5), nextN: 20, messages, ...more })
const lay = async (messages: Any[], more: Any = {}): Promise<void> => { await fsp.mkdir(path.dirname(file), { recursive: true }); await fsp.writeFile(file, JSON.stringify({ version: 1, taskId: NODE, threads: [card(messages, more)] })) }
const dry = () => runOneShape({ dryRun: true, step: 'left_notes' })

beforeAll(async () => { await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs() })
beforeEach(() => { _resetThreadsBackendForTesting(false) })
afterEach(async () => { closeThreadsDb(); await fsp.rm(path.join(WALNUT_HOME, 'org'), { recursive: true, force: true }) })
afterAll(async () => { _resetThreadsBackendForTesting(false); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })
/** A line on what is left open as it was filed until 2027-01-01: the mark of its merge, and nothing that says it answers none. */
const note = (id: number, more: Any = {}): Any => reply(id, { kind: 'update', text: 'How sample 1 loads is open.', mergeOf: 'th-00000000000b', ...more })

describe('lines merges left that were filed as answers', () => {
  it.each([
    ['his question with no other answer would wait', () => [his(1, 1, [note(1)])], {}, { notes: 1, waits: 1, closed: 0 }],
    ['on a closed card it is counted apart', () => [his(1, 1, [note(1)])], { closed: { at: at(700), by: 'human' } }, { notes: 1, waits: 0, closed: 1 }],
    ['one with an answer beside it does not', () => [his(1, 1, [reply(1), note(2, { at: at(9), filedAt: at(9) })])], {}, { notes: 1, waits: 0, closed: 0 }],
    ['a line that answers none is not counted', () => [his(1, 1, [note(1, { noAnswer: true })])], {}, { notes: 0, waits: 0, closed: 0 }],
    ['an answer is no such line', () => [his(1, 1, [reply(1)])], {}, { notes: 0, waits: 0, closed: 0 }],
  ] as Array<[string, () => Any[], Any, { notes: number; waits: number; closed: number }]>)('%s, and nothing is written', async (_what, messages, more, n) => {
    await lay(messages(), more)
    const was = await fsp.readFile(file, 'utf8'), plan = await dry(), { notes, waits_again, closed } = plan.left_notes!
    expect({ notes, waits: waits_again.count, closed: closed.count }).toEqual(n)
    for (const x of [...waits_again.first, ...closed.first]) expect(x).toEqual({ node: NODE, thread: T, message: 'tm-000000000001' })
    expect([plan.nodes.to_write, await fsp.readFile(file, 'utf8')]).toEqual([0, was])
  })
})
