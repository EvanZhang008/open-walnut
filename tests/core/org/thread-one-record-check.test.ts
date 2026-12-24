/**
 * The check of what older threads are read as (src/core/org/thread-one-record-check.ts, one-record-look.ts
 * `bad`) must see every way we know of getting it wrong. Each break below is done to the outcome, on
 * made-up threads of every shape; every thread it changed must be told, and with nothing broken none is.
 */
import { describe, expect, it } from 'vitest'
import { bad, lookAtNode, lookTotals, standsInside, type LookRow } from '../../../src/core/org/one-record-look.js'
import { oneRecordSteps } from '../../../src/core/org/thread-one-record.js'
import { checkThread } from '../../../src/core/org/thread-one-record-check.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'
import { MADE_UP_WORDS } from '../../helpers/made-up-threads.js'
import { AT, BREAKS, files, look, MARKS, NODE_BREAKS, SHAPES } from '../../helpers/one-record-breaks.js'

const NEVER = 'th-0000000000ff'

describe('what the check sees', () => {
  it('nothing broken: nothing told, and what became of each text is counted, with no word of one', () => {
    const { rows } = look()
    expect(rows.filter(bad).slice(0, 5)).toEqual([])
    expect(rows.length).toBeGreaterThan(600)
    const totals = lookTotals(rows)
    expect(totals).toMatchObject({ bad: 0, faults: {}, lost: 0, gone: 0, back: 0 })
    const left = totals.left as Record<string, number>
    for (const k of ['summary: the same words are another message, open', 'first post: moved to the Description, open']) expect(left[k], `${k} in ${JSON.stringify(left)}`).toBeGreaterThan(0)
    const told = JSON.stringify(rows).toLowerCase()
    for (const w of MADE_UP_WORDS) expect(told).not.toContain(w)
  })
  it.each(Object.entries(BREAKS))('%s', (_name, brk) => {
    const { rows, broken } = look(brk)
    expect(broken.size).toBeGreaterThan(0)
    const told = new Set(rows.filter(bad).map((r) => `${r.node} ${r.thread}`))
    const missed = [...broken].filter((id) => !told.has(id))
    expect({ broken: broken.size, missed: missed.length, first: missed.slice(0, 3) }).toEqual({ broken: broken.size, missed: 0, first: [] })
  })
  it.each(Object.entries(NODE_BREAKS))('%s', (_name, brk) => {
    let broken = 0, told = 0
    for (const f of files) {
      const rows = [...lookAtNode({ ...f }, MARKS, AT, function* (file, marks) { const xs = [...oneRecordSteps(file, marks)]; const left = brk(file.threads); for (const t of left) yield xs.find((x) => x?.was.id === t.id)!; if (left.length !== file.threads.length) broken++ })]
      if (rows.some((r) => typeof r === 'object' && r?.faults?.['threads gone, new or in another order'])) told++
    }
    expect(broken).toBeGreaterThan(0)
    expect(told).toBe(broken)
  })
  // Where it takes words as said by another text, the same with those words gone, or only alike, is told.
  const FELT = 'The roof felt is on order and comes on the first dry day.', BENCH = 'The bench stands under the leak, so it moves to the other wall first.', NAILS = 'Forty nails are left in the tin, enough for one side of the roof.'
  const HEAD = '**Earlier on this card:**'
  const reply = (n: number, text: string, more = {}) => ({ id: `rp-00000000000${n}`, name: `A${n}`, at: AT, filedAt: AT, kind: 'update', from: 'summary', text, ...more })
  const thread = (replies: object[], more = {}) => ({ id: 'th-0000000000fa', title: 'The shed', state: 'working', messages: [{ id: 'tm-0000000000fa', at: AT, text: 'How is the shed?', req: 1, replies }], reply: 'The felt came.', replyAt: AT, ...more })
  const told = (was: object, now: object, drawn?: string[]) => Object.keys(checkThread(was as Record<string, unknown>, now as Record<string, unknown>, drawn).faults)
  it.each([
    ['a note the store cut in its last paragraph, its whole a message', `${FELT}\n\n${BENCH.slice(0, 50)}\u2026`, `${FELT}\n\n${BENCH}`, `${FELT}\n\n${NAILS}`],
    ['a paragraph cut short in the middle of a note, its whole a paragraph of a message; other words after the same start are not it', `${BENCH.slice(0, 50)}\u2026\n\n${FELT}`, `${FELT}\n\n${BENCH}`, `${FELT}\n\n${BENCH.slice(0, 45)} and other words follow here.`],
    ['the same, and a message that ends before the cut is not it', `${BENCH.slice(0, 50)}\u2026\n\n${FELT}`, `${FELT}\n\n${BENCH}`, `${FELT}\n\n${BENCH.slice(0, 44)}`],
    ['sentences inside a longer paragraph', BENCH, `${FELT} ${BENCH} ${NAILS}`, `${FELT} ${BENCH.slice(0, -1)} for now. ${NAILS}`],
    ['a sentence that speaks of the head of a note', `The label ${HEAD} stands over the older words.`, `The label ${HEAD} stands over the older words.`, 'The label'],
  ])('%s: said, and told when it is not', (_name, note, holds, alike) => {
    const was = (x: string) => thread([reply(1, x)], { reply: `The felt came.\n\n${HEAD} ${note}` })
    const now = (x: string) => thread([reply(1, x), reply(2, 'The felt came.')], { reply: `The felt came.\n\n${HEAD} ${note}` })
    expect(told(was(holds), now(holds))).toEqual([])
    expect(told(was(alike), now(alike))).toContain('words left out, not found word for word')
  })
  it('a letter that is over, or has nothing to pick, waits on no decision; a live one with buttons does', () => {
    const letter = (more: object) => ({ letter: { id: 'lt-shed', options: [{ value: 'a', label: 'Felt' }], ...more }, state: 'needs' })
    const r = [reply(1, 'The felt came.')]
    for (const more of [{ done: true }, { off: true }, { options: [] }]) expect(told(thread(r, letter(more)), thread(r, letter(more)))).toEqual([])
    expect(told(thread(r, letter({})), thread(r, { ...letter({}), state: 'working' }))).toContain('a decision no longer waits')
  })
  it('an answer he read is told when it is unread, but for one made one with a part he has not read', () => {
    const his = (acted: object, more = {}) => ({ ...thread([]), reply: `${FELT}\n\n${BENCH}`, messages: [{ id: 'tm-0000000000fa', at: AT, text: 'How is the shed?', req: 1, readAt: AT, answer: { text: `${FELT}\n\n${BENCH}`, at: AT }, replies: [reply(1, `${FELT}\n\n${BENCH}`, { from: 'answer', kind: 'answer', ...acted })], ...more }] })
    const read = { acted: { at: AT, how: 'legacy' } }
    expect(told(his(read), his(read))).toEqual([])
    expect(told(his(read), his({}))).toContain('an answer he read is unread')
    // Drawn unread in another place too, they are his to read; other words drawn unread are no reason.
    expect(told(his(read), his({}), [`${FELT}\n\n${BENCH}`])).not.toContain('an answer he read is unread')
    expect(told(his(read), his({}), [NAILS])).toContain('an answer he read is unread')
  })
  it('a thread that cannot be read so is told, and the node\'s others are read', () => {
    const odd = { ...SHAPES[0]!, id: NEVER, opener: { from: 'node', at: AT, text: 5 } } as unknown as OrgThread
    const rows = [...lookAtNode({ version: 1, taskId: 'node-x', threads: [odd, SHAPES[1]!] } as ThreadsFile, MARKS, AT)].filter((r): r is LookRow => !!r && typeof r === 'object')
    expect(rows.map((r) => [r.thread, bad(r)])).toEqual([[NEVER, true], [SHAPES[1]!.id, false]])
  })
  it('a thread that worked and has words he has not read comes to Needs you, counted by node', () => {
    const at = (min: number) => new Date(Date.parse(AT) - min * 60_000).toISOString()
    const said = (name: string, min: number, text: string, more: object = {}) => ({ name, at: at(min), filedAt: at(min), kind: 'update', from: 'summary', text, sid: 's1', ...more })
    // An update, and one that stands whole in the next, under one message of his: one message.
    const t = { id: NEVER, title: 'The pump', state: 'working', by: 'agent', createdAt: at(90), updatedAt: at(20), reply: 'The hose is dry. Both are done.', replyAt: at(20),
      messages: [{ id: 'tm-0000000000ff', at: at(80), text: 'How is the pump?', req: 1, round: 'A', replies: [said('A1', 40, 'Both are done.', { placed: true }), said('A2', 20, 'The hose is dry. Both are done.', { placed: true })] }] } as unknown as OrgThread
    const rows = [...lookAtNode({ version: 1, taskId: 'node-y', threads: [t] } as ThreadsFile, MARKS, AT)].filter((r): r is LookRow => !!r && typeof r === 'object')
    expect(rows[0]).toMatchObject({ messages: [3, 2], unread: [2, 1] })
    expect(rows[0]!.inside).toBeUndefined()
    expect(rows.filter(bad)).toEqual([])
    expect(rows[0]!.moved).toEqual(['working', 'read'])
    expect(lookTotals([{ ...rows[0]!, moved: ['working', 'read'] }, { ...rows[0]!, moved: ['waiting', 'needs'] }, { ...rows[0]!, moved: ['known', 'read'] }])).toMatchObject({ toNeedsYou: { count: 2, nodes: { 'node-y': 2 } }, inside: 0 })
    // Two updates in a row of which the card drew the last: the one before is new to him.
    const seen = said('A2', 20, 'The hose is dry.', { placed: true, acted: { at: at(10), how: 'ack' } });
    const why = (more: object, first = {}) => { const x = { ...t, ...more, reply: 'The hose is dry.', messages: [{ ...t.messages[0], replies: [said('A1', 40, 'The seal is new.', { placed: true, ...first }), seen] }] } as unknown as OrgThread; return [...lookAtNode({ version: 1, taskId: 'node-y', threads: [x] } as ThreadsFile, MARKS, AT)].flatMap((r) => (r && typeof r === 'object' ? [[r.moved, r.movedWhy]] : [])) }
    expect(why({ state: 'pending' })).toEqual([[['waiting', 'read'], 'waiting (pending) > read: new to him: no card shows it today']])
    expect(why({ state: 'pending' }, { snoozed: { until: at(-60), at: at(5), by: 'human' } })).toEqual([[undefined, undefined]])
  })
  it('a text stands inside another only as whole sentences', () => {
    expect(standsInside('Both are done.', 'The hose is dry. Both are done.')).toBe(true)
    expect(standsInside('P', 'Both are done.\n\nP\n\nG')).toBe(true)
    expect(standsInside('No', 'Nothing changed. No frost either.')).toBe(false)
    expect(standsInside('done.', 'Both are done.')).toBe(false)
    expect(standsInside('Both are done.', 'Both are done.')).toBe(false)
  })
})
