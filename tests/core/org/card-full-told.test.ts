/**
 * The answered half of the card-full read (src/core/org/card-full.ts) after the wrong tellings of
 * 2026-12-02: the earlier note stacked under a new line is read as older words, apart from the summary;
 * and a card's tellings are kept with the card (card-full-told.ts), so a restart never resets the cap
 * (one card was told the same gap three times with a cap of two). The model is stubbed through the
 * thread check's read seam `whole`.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-card-full-told'))

import { WALNUT_HOME } from '../../../src/constants.js'
import '../../../src/core/config-manager.js'
import { answeredFace, cardFullSettled, clearCardFull, opCardRead, readAnswered, TELL_MAX } from '../../../src/core/org/card-full.js'
import { normalizeFullTold } from '../../../src/core/org/card-full-told.js'
import { cardFaceText, clearWholeVerdicts } from '../../../src/core/org/card-whole.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import { emptyThreads, normalizeThreads, openThread, updateThread, type OrgThread } from '../../../src/core/org/threads-model.js'
import { readThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'

const AT = '2026-12-01T10:00:00.000Z'
const TASK = 'bakery-task'
const BY = `task:${TASK}`

let calls = 0
let fullOn = true
beforeEach(async () => {
  fullOn = true
  setExperimentConfigReader(async () => ({ experimental: { threads_card_full: fullOn, threads_card_whole: true } }))
  calls = 0
  setAuditReadOverride('whole', async () => { calls++; return `Cannot place: which ones\nMISSING: which orders, read ${calls}` })
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})
afterEach(() => { setAuditReadOverride('whole', null); clearWholeVerdicts(); clearCardFull() })
afterAll(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

const answered = (reply: string): OrgThread =>
  openThread(emptyThreads('vp'), { title: 'Bakery orders for the market', text: 'He asked what is left.', from: 'task', state: 'answered', reply }, BY, AT).thread

describe('the face the check reads: the earlier note is older words, apart from the summary', () => {
  const LINE = 'All four market orders shipped this morning: rye, sourdough, brioche and the baguettes.'
  const OLD = '3 orders still wait for the courier; one more came by mail.'

  it('splits the note a write left under the summary, in English and in Chinese', () => {
    for (const head of ['**Earlier on this card:**', '**\u8fd9\u5f20\u5361\u4e4b\u524d\uff1a**']) {
      const face = answeredFace(answered(`${LINE}\n\n${head} ${OLD}`))
      expect(face.summary).toBe(LINE)
      expect(face.earlier).toBe(OLD)
    }
    // No note: no earlier part, the summary as it was.
    expect(answeredFace(answered(LINE))).toEqual({ title: 'Bakery orders for the market', summary: LINE })
  })

  it('the model reads the note under its own label, after the summary', () => {
    const text = cardFaceText(answeredFace(answered(`${LINE}\n\n**Earlier on this card:** ${OLD}`)))
    expect(text).toBe(`Title: Bakery orders for the market\nSummary:\n${LINE}\nEarlier (older words the summary replaced):\n${OLD}`)
  })

  it('a card that asks him is read as before: no door but the answered read sets an earlier part', () => {
    expect(cardFaceText({ title: 'T', summary: `A\n\n**Earlier on this card:** B` })).toBe('Title: T\nSummary:\nA\n\n**Earlier on this card:** B')
  })
})

describe('a card\'s tellings are kept with the card', () => {
  async function storedCard(): Promise<string> {
    return writeThreadsFor(TASK, (cur) => {
      const r = openThread(cur, { title: 'Bakery orders for the market', text: 'He asked what is left.', from: 'task', state: 'answered', reply: '2 orders still wait.' }, BY, AT)
      return { file: r.file, out: r.thread.id }
    })
  }
  const now = async (id: string) => (await readThreads(TASK)).threads.find((t) => t.id === id)!
  async function write(id: string, reply: string): Promise<{ before: OrgThread; after: OrgThread }> {
    const before = await now(id)
    await writeThreadsFor(TASK, (cur) => ({ file: updateThread(cur, id, { reply }, BY, AT).file, out: null }))
    return { before, after: await now(id) }
  }

  it('a restart forgets the memory, never the count: after TELL_MAX tellings the card stays quiet', async () => {
    const id = await storedCard()
    for (const words of ['2 orders still wait. One.', '2 orders still wait. Two.']) {
      const w = await write(id, words)
      expect((await opCardRead({ taskId: TASK, by: BY, ...w, door: 'thread_update' })).card_note).toMatch(/which orders/)
      await cardFullSettled()
    }
    expect((await now(id)).fullTold).toMatchObject({ count: TELL_MAX })
    // The server restarts: memory is gone, the card keeps its count.
    clearCardFull()
    const n = calls
    const w = await write(id, '2 orders still wait. Three.')
    expect(await opCardRead({ taskId: TASK, by: BY, ...w, door: 'thread_update' })).toEqual({})
    expect(await readAnswered({ taskId: TASK, ...w, door: 'status_line' })).toEqual({ note: null, verdict: 'skipped' })
    expect(calls).toBe(n)
  })

  it('switch off: nothing is read and nothing is kept', async () => {
    fullOn = false
    const id = await storedCard()
    const w = await write(id, '2 orders still wait. Off.')
    expect(await opCardRead({ taskId: TASK, by: BY, ...w, door: 'thread_update' })).toEqual({})
    await cardFullSettled()
    expect(calls).toBe(0)
    expect((await now(id)).fullTold).toBeUndefined()
  })

  it('the stored record is read strictly: a broken one is dropped, a good one survives a read from disk', () => {
    const good = { count: 2, sigs: ['a1', 'b2'], at: AT }
    expect(normalizeFullTold(good)).toEqual(good)
    for (const bad of [null, 'x', { count: 0, sigs: [], at: AT }, { count: 1.5, sigs: [], at: AT }, { count: 1, sigs: [], at: 'never' }]) expect(normalizeFullTold(bad)).toBeNull()
    expect(normalizeFullTold({ count: 1, sigs: [7, 'ok', 'x'.repeat(65)], at: AT })).toEqual({ count: 1, sigs: ['ok'], at: AT })
    const t = answered('2 orders still wait.')
    const file = normalizeThreads({ version: 1, taskId: TASK, threads: [{ ...t, fullTold: good }, { ...t, id: 'th-000000000002', fullTold: { count: 'two' } }] }, TASK)
    expect(file.threads[0]!.fullTold).toEqual(good)
    expect(file.threads[1]!.fullTold).toBeUndefined()
  })
})
