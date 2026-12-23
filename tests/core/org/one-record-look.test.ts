/**
 * The run of the look at older threads (src/core/org/one-record-look-run.ts): it changes no thread, keeps
 * counts with no word of one, and is made once. What it counts: thread-one-record.test.ts and
 * thread-one-record-check.test.ts. Invented garden data, a temp home.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-one-record-look'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { log } from '../../../src/logging/index.js'
import { lookAtNode, type LookRow } from '../../../src/core/org/one-record-look.js'
import { lookAnswer, LOOK_RULES, readLook, runLook, startLook } from '../../../src/core/org/one-record-look-run.js'
import * as store from '../../../src/core/org/threads-store.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const NODE = 'node-look'
const NOW = Date.now()
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()

const POST = 'The frost is over, so the tomatoes can go out this week.'
const PICK = 'Which bed do the tomatoes go in? The north bed gets full sun and the south bed is nearer the tap.'
const SPROUT = 'Eleven of the twelve beans came up and the last pot was dry.'
const WORDS = ['frost', 'tomatoes', 'north', 'beans', 'sprout', 'gate', 'hinge', 'fence', 'Marigold']

const threads = (): OrgThread[] => [
  // A first post and a decision one write stored: drawn as two today.
  { id: 'th-00000000000a', title: 'Marigold bed', state: 'needs', by: 'agent', createdAt: ago(60), updatedAt: ago(60), needsAt: ago(60), ask: 'Which bed?', options: [{ id: 'north', label: 'North' }, { id: 'south', label: 'South' }], reply: PICK, replyAt: ago(60), opener: { from: 'node', text: POST, at: ago(60), by: 'agent' }, messages: [] },
  // An answer only the summary holds.
  { id: 'th-00000000000b', title: 'Beans', state: 'answered', by: 'human', createdAt: ago(50), updatedAt: ago(40), messages: [{ id: 'tm-00000000000b', at: ago(50), text: 'Did the beans sprout?' }], reply: SPROUT, replyAt: ago(40), replyBy: 'agent' },
  // Read in the old marks.
  { id: 'th-00000000000c', title: 'The gate', state: 'answered', by: 'human', createdAt: ago(30), updatedAt: ago(5), messages: [{ id: 'tm-00000000000c', at: ago(30), text: 'Is the gate mended?', readAt: ago(5), answer: { text: 'The hinge is new and the gate shuts.', at: ago(20) } }] },
] as unknown as OrgThread[]

describe('the run', () => {
  beforeEach(async () => {
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
    _forgetNumberMarks()
    await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads: threads() }))
  })
  afterAll(async () => { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

  it('changes no thread, and keeps counts with no word of one, in the report or the log', async () => {
    const stored = async () => JSON.stringify(await store.readThreads(NODE))
    const before = await stored()
    const lines: unknown[] = []
    const spies = (['info', 'warn', 'error', 'debug'] as const).map((l) => vi.spyOn(log.task, l).mockImplementation((...a: unknown[]) => { lines.push(a) }))
    // The third thread throws, and its error quotes its words.
    const report = await runLook(function* (file, marks, at) {
      yield* lookAtNode({ ...file, threads: file.threads.slice(0, 2) }, marks, at)
      throw new TypeError(`cannot read ${file.threads[2]!.messages[0]!.text}`)
    })
    spies.forEach((s) => s.mockRestore())
    expect(await stored()).toBe(before)
    expect(report!.rows).toHaveLength(2)
    expect(report!.failed).toEqual([{ thread: 'th-00000000000c', node: NODE, error: 'TypeError' }])
    expect(report!.rows.find((x) => x.thread === 'th-00000000000a')!.joined).toBe(1)
    expect(lookAnswer(report!).ready).toBe(false)

    const kept = await fsp.readFile(path.join(WALNUT_HOME, 'org', 'one-record-look.json'), 'utf8')
    expect(lines.length).toBeGreaterThan(0)
    const all = [kept, JSON.stringify(lines), JSON.stringify(lookAnswer(report!, true))].join('\n').toLowerCase()
    for (const w of WORDS) expect(all, w).not.toContain(w.toLowerCase())
  })

  it('answers its sums, and only the threads worth a look unless all are asked', async () => {
    const report = (await runLook())!
    const a = lookAnswer(report) as { totals: Record<string, unknown>; rows: LookRow[]; threads: number; notable: number }
    expect(a).toMatchObject({ threads: 3, notable: 0, ready: true, rows: [], totals: { messages: [5, 5], unread: [2, 1], gone: 0, back: 0, decisions: [1, 1], twice: [0, 0], joined: 1, joinedUnread: 1, added: 1, lost: 0, extra: 0 } })
    expect((lookAnswer(report, true) as typeof a).rows).toHaveLength(3)
  })

  it('is made once: a later start finds the counts and makes none, and an ephemeral server never does', async () => {
    startLook({ ephemeral: true, afterMs: 0 })
    startLook({ afterMs: 0 })
    await vi.waitFor(async () => expect((await readLook())?.rules).toBe(LOOK_RULES), 10_000)
    // The next start asks for the counts, finds them and is done: no node is read.
    const nodes = vi.spyOn(store, 'listThreadNodes')
    const asked = vi.fn(readLook)
    startLook({ afterMs: 0, read: asked })
    await vi.waitFor(() => expect(asked).toHaveResolved())
    expect(nodes).not.toHaveBeenCalled()
    nodes.mockRestore()
  })
})
