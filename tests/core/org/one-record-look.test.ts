/**
 * The look at the coming conversion to one record per message (src/core/org/one-record-look.ts):
 * what it counts on made-up threads as they are stored today, that it changes nothing, and that no
 * word of a thread is in its report or its log.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-one-record-look'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { log } from '../../../src/logging/index.js'
import { converting, lookAtThread, notable, wordsLostAndExtra, type LookRow } from '../../../src/core/org/one-record-look.js'
import { lookAnswer, LOOK_RULES, readLook, runLook, startLook } from '../../../src/core/org/one-record-look-run.js'
import * as store from '../../../src/core/org/threads-store.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { sharedAnswers } from '../../../src/core/org/thread-view.js'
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
const by = <T extends { thread: string }>(rows: readonly T[], id: string) => rows.find((r) => r.thread === id)!
const looked = (t: OrgThread, convert?: typeof converting): LookRow => lookAtThread(t, { node: NODE, marks: { req: 1, tno: 1 } as never, at: ago(0), shared: sharedAnswers([t]) }, convert)

describe('what it counts', () => {
  it('a post and a decision of one write are drawn twice now, once after; the post\'s words are kept', () => {
    const r = looked(threads()[0]!)
    expect(r).toMatchObject({ messages: [2, 1], decisions: [1, 1], twice: [1, 0], joined: 1, joinedUnread: 1, unread: [1, 0], lost: 0, extra: 0 })
    expect(notable(r)).toBe(false)
  })
  it('an answer only the summary holds is one message, unread before and after', () => {
    expect(looked(threads()[1]!)).toMatchObject({ messages: [1, 2], unread: [1, 1], added: 1, twice: [0, 0], lost: 0, extra: 0 })
  })
  it('what he read stays read', () => {
    expect(looked(threads()[2]!)).toMatchObject({ messages: [2, 2], unread: [0, 0], gone: 0, back: 0, lost: 0, extra: 0 })
  })
  it('today\'s card is the judge of unread: a reply an older rule marked read, that the card still counts, is unread after', () => {
    const t = threads()[2]!
    const m = t.messages[0]!
    const numbered = { ...t, messages: [{ ...m, readAt: undefined, req: 1, round: 'A', n: 1, replies: [{ name: 'A1', at: m.answer!.at, filedAt: m.answer!.at, kind: 'answer', from: 'answer', text: m.answer!.text, acted: { at: ago(4), how: 'legacy' } }] }] } as unknown as OrgThread
    expect(looked(numbered)).toMatchObject({ unread: [1, 1], gone: 0, back: 0 })
  })
  it('a conversion that marks an unread one read, or a read one unread, is told', () => {
    const flip = (acted: unknown): typeof converting => (x, o) => {
      const c = converting(x, o)
      return { ...c, thread: { ...c.thread, messages: c.thread.messages.map((m) => ({ ...m, replies: m.replies?.map((r) => ({ ...r, acted })) })) } as OrgThread }
    }
    const gone = looked(threads()[1]!, flip({ at: ago(1), how: 'legacy' }))
    expect([gone.gone, gone.back, notable(gone)]).toEqual([1, 0, true])
    const back = looked(threads()[2]!, flip(undefined))
    expect([back.gone, back.back, notable(back)]).toEqual([0, 1, true])
  })
  it('a conversion that loses one text and adds another is told as one and one, though the count is the same', () => {
    const broken: typeof converting = (t, o) => {
      const c = converting(t, o)
      const messages = c.thread.messages.map((m) => ({ ...m, replies: m.replies?.map((r) => ({ ...r, text: 'A sentence nobody wrote about the garden shed.' })) }))
      return { ...c, thread: { ...c.thread, messages } as OrgThread }
    }
    const r = looked(threads()[2]!, broken)
    expect(r).toMatchObject({ messages: [2, 2], lost: 1, extra: 1, lostIn: { answer: 1 } })
    expect(notable(r)).toBe(true)
  })
  it('the same words said twice are two, and one of them gone is one lost', () => {
    const said = [{ field: 'reply', text: 'Done.' }, { field: 'reply', text: 'Done.' }, { field: 'answer', text: 'Done.' }]
    expect(wordsLostAndExtra(said, { messages: ['Done.', 'Done.'], beside: [] })).toMatchObject({ lost: 0, extra: 0 })
    expect(wordsLostAndExtra(said, { messages: ['Done.'], beside: [] })).toMatchObject({ lost: 1, extra: 0 })
    expect(wordsLostAndExtra(said, { messages: ['Done.', 'Done.', 'Done.'], beside: [] })).toMatchObject({ lost: 0, extra: 1 })
  })
})

describe('the run', () => {
  beforeEach(async () => {
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
    _forgetNumberMarks()
    await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads: threads() }))
  })
  afterAll(async () => { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

  it('changes no thread, and keeps counts with no word of one, in the report or the log', async () => {
    const before = await store.readThreads(NODE)
    const lines: unknown[] = []
    const spies = (['info', 'warn', 'error', 'debug'] as const).map((l) => vi.spyOn(log.task, l).mockImplementation((...a: unknown[]) => { lines.push(a) }))
    // One thread cannot be read, and its error quotes its words.
    const report = await runLook((t, o) => { if (t.id.endsWith('c')) throw new TypeError(`cannot read ${t.messages[0]!.text}`); return lookAtThread(t, o) })
    spies.forEach((s) => s.mockRestore())
    expect(await store.readThreads(NODE)).toEqual(before)
    expect(report!.rows).toHaveLength(2)
    expect(report!.failed).toEqual([{ thread: 'th-00000000000c', node: NODE, error: 'TypeError' }])
    expect(by(report!.rows, 'th-00000000000a').twice).toEqual([1, 0])

    const kept = await fsp.readFile(path.join(WALNUT_HOME, 'org', 'one-record-look.json'), 'utf8')
    expect(lines.length).toBeGreaterThan(0)
    const all = [kept, JSON.stringify(lines), JSON.stringify(lookAnswer(report!, notable, true))].join('\n').toLowerCase()
    for (const w of WORDS) expect(all, w).not.toContain(w.toLowerCase())
  })

  it('answers its sums, and only the threads worth a look unless all are asked', async () => {
    const report = (await runLook())!
    const a = lookAnswer(report, notable) as { totals: Record<string, unknown>; rows: LookRow[]; threads: number; notable: number }
    expect(a).toMatchObject({ threads: 3, notable: 0, rows: [], totals: { messages: [5, 5], unread: [2, 1], gone: 0, back: 0, decisions: [1, 1], threadsTwice: [1, 0], joined: 1, joinedUnread: 1, added: 1, lost: 0, extra: 0 } })
    expect((lookAnswer(report, notable, true) as typeof a).rows).toHaveLength(3)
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
