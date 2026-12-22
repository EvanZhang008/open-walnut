/**
 * A line write the store does not make is accounted too, and a line with news opens again a thread
 * Walnut closed by itself (src/core/sessions/status-thread-line.ts withStoreRefusals,
 * threads-store.ts writeOwnThreads reopensSettled; status-threads.ts applyThreadLines).
 *
 * The planner plans a reopen for a line with news on a card Walnut closed itself as settled, as
 * updateThread does for a node's thread_update; the store's line write dropped every reopen, so the
 * card never moved and the session, told to give its line again, would loop. With
 * threads_line_words_current on, that reopen goes through: an answered line puts the card back in
 * his sight, a working or waiting line opens it hidden, its words on it. Every other reopen (a card
 * he closed himself) is never made. Off: dropped as before, `store_refused` in the outcomes only.
 * Through the real store, with invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-status-thread-line-store'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { applyThreadLines } from '../../../src/core/sessions/status-threads.js'
import { readThreads } from '../../../src/core/org/threads-store.js'
import { shownToHim } from '../../../src/core/org/thread-view.js'
import { setLineWordsCurrent, unwrittenOf, type LineOutcome, type StatusThreadLine } from '../../../src/core/sessions/status-thread-line.js'
import { refusal, refusalText, resetToldRefusals, unwrittenRefusals } from '../../../src/core/org/reply-card-told.js'
import { clearRiding, pendingRiding } from '../../../src/core/sessions/status-riding.js'
import { resetLineAsks } from '../../../src/core/sessions/status-thread-asked.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'

const TASK = 'garden-line-store-task'
const HOUR_AGO = new Date(Date.now() - 3600_000).toISOString()
const HALF_HOUR_AGO = new Date(Date.now() - 1800_000).toISOString()
const SETTLED = 'th-a1b2c3e1'
const HIS = 'th-a1b2c3e3'
const UNREAD = 'th-a1b2c3e5'
/** His question with no answer and a card with nothing to read yet. */
const EMPTY = 'th-a1b2c3e7'
const RESULT = 'Basil and thyme are on the rail.'
/** A result he has not read, too long to keep whole under a line's words. */
const LONG = `${'The rail planter holds basil, thyme and chives in a row. '.repeat(34)}End.`

/** His question, answered and read in the chat, then closed by Walnut (settled), or by him. */
function closed(id: string, title: string, close: OrgThread['closed']): OrgThread {
  return {
    id, title, titled: true, state: 'answered', reply: RESULT, replyAt: HOUR_AGO, reply_by: `task:${TASK}`,
    messages: [{ id: `tm-${id.slice(3)}`, at: HOUR_AGO, text: 'which herbs for the rail?', via: 'chat', answer: { text: 'Basil and thyme.', at: HOUR_AGO } }],
    known: { through: `tm-${id.slice(3)}`, by: 'human', at: HALF_HOUR_AGO },
    createdAt: HOUR_AGO, updatedAt: HALF_HOUR_AGO, closed: close,
  } as OrgThread
}

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  const file: ThreadsFile = { version: 1, taskId: TASK, threads: [
    closed(SETTLED, 'Balcony herbs', { how: 'acked', at: HALF_HOUR_AGO, by: 'agent', settled: 'chat' }),
    closed(HIS, 'Rail planter', { how: 'acked', at: HALF_HOUR_AGO, by: 'human' }),
    (() => { const { closed: _c, known: _k, ...t } = closed(UNREAD, 'Planter rows', undefined); return { ...t, reply: LONG } })(),
    { id: EMPTY, title: 'Window box', titled: true, state: 'working', createdAt: HOUR_AGO, updatedAt: HOUR_AGO,
      messages: [{ id: 'tm-a1b2c3e7', at: HOUR_AGO, text: 'which soil for the window box?', via: 'chat' }] } as OrgThread,
  ] }
  await fs.writeFile(path.join(dir, `${TASK}.json`), JSON.stringify(file))
})
afterEach(() => { setLineWordsCurrent(false); clearRiding(); resetLineAsks(); resetToldRefusals() })

const lineOf = (id: string, state: StatusThreadLine['state'], progress?: string): StatusThreadLine => ({ id, title: 'x', state, ...(progress ? { progress } : {}) })
async function apply(...lines: StatusThreadLine[]): Promise<{ changed: string[]; outcomes: LineOutcome[] }> {
  const out: { outcomes?: LineOutcome[] } = {}
  const changed = await applyThreadLines(TASK, { threads: lines }, undefined, 'reply card lines', undefined, undefined, out)
  return { changed, outcomes: out.outcomes ?? [] }
}
const get = async (id: string) => (await readThreads(TASK)).threads.find((t) => t.id === id)!

describe('with the switch on, a line with news opens again a card Walnut closed itself', () => {
  it('an answered line: open, answered, its words on the card, back in his sight; written', async () => {
    setLineWordsCurrent(true)
    const words = 'Mint went in the shade box too.'
    const r = await apply(lineOf(SETTLED, 'answered', words))
    expect(r.changed).toEqual([SETTLED])
    expect(r.outcomes).toEqual([{ id: SETTLED, why: 'written', news: true }])
    const t = await get(SETTLED)
    expect(t.closed).toBeUndefined()
    expect(t).toMatchObject({ state: 'answered', reply: words })
    // What he read stays read: his known mark is kept; only the new words are news.
    expect(t.known).toMatchObject({ by: 'human', at: HALF_HOUR_AGO })
    expect(shownToHim(t)).toBe(true)
  })

  it('a waiting line: open, hidden (pending), its words on the card', async () => {
    setLineWordsCurrent(true)
    const words = 'Waiting on the shade box, due on Friday.'
    const r = await apply(lineOf(SETTLED, 'waiting', words))
    expect(r.outcomes.map((o) => o.why)).toEqual(['written'])
    const t = await get(SETTLED)
    expect(t.closed).toBeUndefined()
    expect(t).toMatchObject({ state: 'pending', reply: words })
    expect(t.lineState).toBeTruthy()
    expect(shownToHim(t)).toBe(false)
  })

  // Review r1, item 3: he answered "ok thanks", Walnut settled the card, and a bare working line opened it again.
  it('a line with no words, or the card\'s own words again, leaves it closed: same, nothing written', async () => {
    setLineWordsCurrent(true)
    for (const state of ['working', 'waiting', 'answered'] as const) {
      for (const words of [undefined, RESULT, ` ${RESULT}\n`]) {
        const r = await apply(lineOf(SETTLED, state, words))
        expect(r.changed, `${state} ${words}`).toEqual([])
        expect(r.outcomes).toEqual([{ id: SETTLED, why: 'same', news: false }])
        expect((await get(SETTLED))).toMatchObject({ reply: RESULT, closed: { settled: 'chat' } })
      }
    }
  })

  it('a card he closed himself stays closed, and the line is accounted', async () => {
    setLineWordsCurrent(true)
    const r = await apply(lineOf(HIS, 'answered', 'The planter is screwed to the rail.'))
    expect(r.changed).toEqual([])
    expect(r.outcomes).toEqual([{ id: HIS, why: 'closed', news: true }])
    expect((await get(HIS)).closed).toMatchObject({ by: 'human', how: 'acked' })
  })
})

describe('with the switch off', () => {
  it('nothing is written: store_refused with the store\'s reason, listed as unwritten, not told', async () => {
    const r = await apply(lineOf(SETTLED, 'answered', 'Mint went in the shade box too.'))
    expect(r.changed).toEqual([])
    expect(r.outcomes).toEqual([{ id: SETTLED, why: 'store_refused', news: true, store: { code: 'hands_to_user', text: expect.any(String) } }])
    expect((await get(SETTLED))).toMatchObject({ reply: RESULT, closed: { settled: 'chat' } })
    expect(unwrittenOf(r.outcomes)).toEqual([{ thread: SETTLED, why: 'store_refused', store: 'hands_to_user' }])
    expect(unwrittenRefusals(r.outcomes)).toEqual([])
  })
})

// Review r1, item 5: the status answer's lines are told too, through the session that answered.
describe('the status answer\'s lines that wrote nothing', () => {
  const SID = 'garden-status-session'
  const status = async (l: StatusThreadLine) => {
    const out: { outcomes?: LineOutcome[] } = {}
    await applyThreadLines(TASK, { threads: [l] }, undefined, undefined, SID, undefined, out)
    return out.outcomes ?? []
  }
  const WORDS = 'Potting the chives now; the second planter comes on Friday, and the soil is already in.'

  // The status answer moves a thread's state alone (status-thread-line.ts stateOnlyLine): its words are
  // never written, so nothing about them is kept_result or told; the card stands whole.
  for (const on of [true, false]) {
    it(`its words over a result he has not read are written nowhere, nothing told (switch ${on ? 'on' : 'off'})`, async () => {
      setLineWordsCurrent(on)
      const o = await status(lineOf(UNREAD, 'working', WORDS))
      expect(o).toEqual([{ id: UNREAD, why: 'same', news: false }])
      expect(pendingRiding(SID)).toBeNull()
      expect((await get(UNREAD)).reply).toBe(LONG)
    })
  }

  it('a line that wrote nothing is told to its session once per thread and reason, whatever the switch says', async () => {
    // An answered line on a card with nothing to read: not marked answered (nothing_to_read), told.
    const o = await status(lineOf(EMPTY, 'answered', WORDS))
    expect(o.map((x) => x.why)).toEqual(['nothing_to_read'])
    expect((await get(EMPTY)).state).toBe('working')
    const ride = pendingRiding(SID)
    expect(ride?.text).toContain(EMPTY)
    expect(ride?.text).toContain('status answer')
    ride!.markTold()
    // The same line next time: the reason still stands, so it is not said again.
    await status(lineOf(EMPTY, 'answered', WORDS))
    expect(pendingRiding(SID)).toBeNull()
  })
})

describe('what a store refusal is told', () => {
  it('a reopen or a needs the store never makes says what stands, never to give the line again', async () => {
    const text = await refusalText(refusal.unwritten(SETTLED, 'store_refused', { code: 'hands_to_user', text: 'x' }))
    expect(text).toContain('its card stands as it was')
    expect(text).toContain(`thread_update {"id":"${SETTLED}","reopen":true}`)
    expect(text).not.toMatch(/line again/)
    // Any other refusal of the store: its own words, then the fix.
    const other = await refusalText(refusal.unwritten(SETTLED, 'store_refused', { code: 'reply_pending', text: 'His reply has not reached you yet.' }))
    expect(other).toContain('(His reply has not reached you yet)')
    expect(other).toContain('give its line again with that fixed')
  })
})
