/**
 * The proof of the step `read_by_time` (src/core/org/thread-read-by-time.ts, tests/helpers/read-by-time.ts): with the time rule gone, each
 * card it was made on reads as it did with the rule, for him and for every reader of Walnut's own, now and after what comes next. Every
 * card by hand and made-up ones from a seed, with the Threads switches off and as a Walnut in daily use has them.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-read-by-time-proof'))

import { countThread } from '../../../src/core/org/thread-one-shape.js'
import { setChoiceReadsRead, setEachMessageRead, setReadsNothingRead, setStatusReads } from '../../../src/core/org/reads-nothing.js'
import { threadStatus } from '../../../src/core/org/thread-status5.js'
import { hasThreadNews, shownToHim, withoutTimeRule } from '../../../src/core/org/thread-view.js'
import { afterNextWrite, outlastsNextWrite } from '../../../src/core/org/thread-step-check.js'
import { at, cards, proof, readOne, th, type Raw } from '../../helpers/read-by-time.js'
import { MADE_UP_NOW, madeUpThread, seeded } from '../../helpers/made-up-threads.js'

const SWITCHES = [setChoiceReadsRead, setEachMessageRead, setReadsNothingRead, setStatusReads]

describe.each([['off', false], ['on', true]] as const)('the Threads switches %s', (_name, live) => {
  beforeAll(() => { for (const set of SWITCHES) set(() => live) })
  afterAll(() => { for (const set of SWITCHES) set(() => false) })

  it('each card by hand', () => {
    const open: string[] = []
    for (const kept of cards().map((t) => JSON.parse(JSON.stringify(t)) as Raw)) {
      const p = proof(kept, Date.parse(at(90)))
      expect.soft([p.faults, p.b.left, p.wrong], kept.id).toEqual([[], undefined, []])
      expect([p.by_known, p.note_back], kept.id).toEqual([[], []])
      if (p.stays_open.length) open.push(kept.id)
      // What he sees of one Walnut leaves open: Done, and in no list of what needs him.
      if (p.stays_open.length) expect(withoutTimeRule(() => { const t = readOne(p.made); return [threadStatus(t as never, Date.parse(at(90))), shownToHim(t, undefined, Date.parse(at(90))), hasThreadNews(t)] }), kept.id).toEqual(['done', false, false])
    }
    // Each has a summary: whether he read that, the close asks the rule itself and no mark (thread-settle.ts settleVerdict).
    expect(open).toEqual([24, 25].map(th))
  })

  it('made-up cards', async () => {
    const random = seeded(live ? 31 : 29), kinds: Record<string, number> = {}, left: Record<string, number> = {}, n = { marked: 0, closed: 0, his_close: 0, by_record: 0, files: 0, held: 0, stays_open: 0, by_known: 0, note_back: 0 }
    for (let i = 0; i < 400; i++) {
      if (i % 10 === 0) await new Promise((r) => setImmediate(r))
      const kept: Raw = JSON.parse(JSON.stringify(madeUpThread(random, i, i % 2 === 0))), ago = () => new Date(MADE_UP_NOW - 60_000 * Math.ceil(random() * 100)).toISOString()
      // His last word long after all of it on some, so the rule has something to read; and answers filed late, merged in, never marked as filed, or put aside.
      if (kept.messages.length && random() < 0.6) kept.messages.push({ id: 'tm-0000000000ff', at: new Date(MADE_UP_NOW - 90_000).toISOString(), text: 'And the hedge?' })
      for (const m of kept.messages) if (m.answer && random() < 0.15) { if (random() < 0.5) m.answer.filedAt = ago(); else Object.assign(m, { mergedFrom: th(5), mergedAt: ago() }) }
      for (const m of kept.messages) if (m.req !== undefined && m.answer && random() < 0.4) { delete m.replies; if (random() < 0.5) delete m.answerFiled }
      if (random() < 0.1) kept.snoozed = { until: new Date(MADE_UP_NOW + 3_600_000).toISOString(), at: new Date(MADE_UP_NOW - 30_000).toISOString(), by: random() < 0.5 ? 'human' : 'agent' }
      if (random() < 0.15) kept.closed = { how: 'acked', at: new Date(MADE_UP_NOW - 60_000).toISOString(), by: 'human', ...(random() < 0.5 ? { reacted: true } : {}) }
      const read = (t: unknown) => readOne(t, 'orchard'), p = proof(kept, MADE_UP_NOW, 'orchard'), was = read(kept), is = read(p.made)
      expect.soft([p.faults, p.wrong], String(i)).toEqual([[], []])
      expect([countThread(p.made, is, MADE_UP_NOW), is.closed], String(i)).toEqual([countThread(kept, was, MADE_UP_NOW), was.closed])
      if (p.b.left) { left[p.b.left] = (left[p.b.left] ?? 0) + 1; expect(p.made, String(i)).toBe(kept); continue }
      expect(outlastsNextWrite(was, is, MADE_UP_NOW), String(i)).toBe(true)
      expect(proof(p.made, MADE_UP_NOW, 'orchard').b, String(i)).toMatchObject({ marked: [], unread_by_record: p.b.unread_by_record })
      // Each answer the report says the next write files is a new reply then, his to read, and with the step as without it.
      const files = (t: Raw) => (afterNextWrite(t as never, MADE_UP_NOW) as Raw).messages.filter((m: Raw) => p.b.next_write_files.includes(m.id)).map((m: Raw) => (m.replies ?? []).length > 0)
      expect([files(was), files(is)], String(i)).toEqual([files(is), p.b.next_write_files.map(() => true)])
      n.marked += p.b.marked.length; n.by_record += p.b.unread_by_record.length; n.files += p.b.next_write_files.length; n.held += p.held; n.stays_open += p.stays_open.length ? 1 : 0; n.by_known += p.by_known.length ? 1 : 0; n.note_back += p.note_back.length ? 1 : 0
      if (kept.closed) n[kept.closed.by === 'human' ? 'his_close' : 'closed'] += p.b.marked.length
      for (const k of p.b.marked) { const kind = k.startsWith('tm-') ? 'answer' : k; kinds[kind] = (kinds[kind] ?? 0) + 1 }
    }
    expect(left).toEqual({})
    const enough = { marked: n.marked > 100, closed: n.closed > 3, his_close: n.his_close > 10, by_record: n.by_record > 5, files: n.files > 5, answer: kinds.answer! > 20, opener: kinds.opener! > 20, description: kinds.description! > 20 }
    expect(enough, JSON.stringify({ ...n, kinds })).toEqual(Object.fromEntries(Object.keys(enough).map((k) => [k, true])))
  }, 240_000)
})
