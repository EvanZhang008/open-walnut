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
import { mergeFullTold, normalizeFullTold, TOLD_WINDOW_MS, withoutFullTold } from '../../../src/core/org/card-full-told.js'
import { EARLIER_LABEL } from '../../../src/core/org/thread-reply-view.js'
import { cardFaceText, clearWholeVerdicts } from '../../../src/core/org/card-whole.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import { emptyThreads, mergeThreads, moveThreadIn, normalizeThreads, openThread, updateThread, type OrgThread } from '../../../src/core/org/threads-model.js'
import { markFullTold, readThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'

const AT = '2026-12-01T10:00:00.000Z'
const TASK = 'bakery-task'
const BY = `task:${TASK}`

let calls = 0
const GAPS = ['for which baker', 'by which courier', 'from which oven', 'on which tray']
let fullOn = true
beforeEach(async () => {
  fullOn = true
  setExperimentConfigReader(async () => ({ experimental: { threads_card_full: fullOn, threads_card_whole: true } }))
  calls = 0
  // Each read names another gap (card-full-told.ts sameGap: the same gap in other words is told once).
  setAuditReadOverride('whole', async () => { calls++; return `Cannot place: which ones\nMISSING: which orders, ${GAPS[calls % GAPS.length]}` })
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})
afterEach(() => { setAuditReadOverride('whole', null); clearWholeVerdicts(); clearCardFull() })
afterAll(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

/** The answered card with its first post read, so its summary stands alone. */
const answered = (reply: string): OrgThread => {
  const { opener: _read, ...t } = openThread(emptyThreads('vp'), { title: 'Bakery orders for the market', text: 'He asked what is left.', from: 'task', state: 'answered', reply }, BY, AT).thread
  return t
}

describe('the face the check reads: the earlier note is older words, apart from the summary', () => {
  const LINE = 'All four market orders shipped this morning: rye, sourdough, brioche and the baguettes.'
  const OLD = '3 orders still wait for the courier; one more came by mail.'

  it('splits the note a write left under the summary, in English and in Chinese', () => {
    // Literal heads, and the writer's own constant: the split follows whatever the writer writes.
    for (const head of ['**Earlier on this card:**', '**\u8fd9\u5f20\u5361\u4e4b\u524d\uff1a**', ...Object.values(EARLIER_LABEL)]) {
      const face = answeredFace(answered(`${LINE}\n\n${head} ${OLD}`))
      expect(face.summary).toBe(LINE)
      expect(face.earlier).toBe(OLD)
    }
    // No note: no earlier part, the summary as it was.
    expect(answeredFace(answered(LINE))).toEqual({ title: 'Bakery orders for the market', summary: LINE })
  })

  it('the model reads the note under its own label, after the summary', () => {
    const text = cardFaceText(answeredFace(answered(`${LINE}\n\n**Earlier on this card:** ${OLD}`)))
    expect(text).toBe(`Title: Bakery orders for the market\nSummary:\n${LINE}\nEarlier (older words, written before the summary):\n${OLD}`)
  })

  it('only a note of words the card held before is read apart: a head a node typed itself stays its summary', () => {
    const typed = answered(`${LINE}\n\n**Earlier on this card:** ${OLD}`)
    // Walnut's note: its words were the card's summary before the write.
    expect(answeredFace(typed, answered(OLD)).earlier).toBe(OLD)
    // A node's own head over new words: nothing was on the card before, or other words were.
    for (const before of [null, answered('The courier comes at noon.')]) {
      const face = answeredFace(typed, before)
      expect(face.earlier).toBeUndefined()
      expect(face.summary).toBe(`${LINE}\n\n**Earlier on this card:** ${OLD}`)
    }
    // A note withEarlier cut to its room (ending in an ellipsis) is still the card's older words.
    const long = `${OLD} ${'The rye waits for the second courier run. '.repeat(12).trim()}`
    const cut = `${Array.from(long).slice(0, 199).join('').trimEnd()}\u2026`
    expect(answeredFace(answered(`${LINE}\n\n**Earlier on this card:** ${cut}`), answered(long)).earlier).toBe(cut)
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

  it('two tellings that land in reverse order keep the higher count', async () => {
    const id = await storedCard()
    const later = new Date(Date.parse(AT) + 60_000).toISOString()
    await markFullTold(TASK, id, { count: 2, sigs: ['s1', 's2'], at: later })
    await markFullTold(TASK, id, { count: 1, sigs: ['s1'], at: AT })
    expect((await now(id)).fullTold).toEqual({ count: 2, sigs: ['s1', 's2'], at: later })
    // Pure: inside the window the larger count and the later time; past it, the newer record alone.
    expect(mergeFullTold({ count: 2, sigs: ['a'], at: later }, { count: 1, sigs: ['b'], at: AT })).toEqual({ count: 2, sigs: ['b', 'a'], at: later })
    const dayOn = new Date(Date.parse(AT) + TOLD_WINDOW_MS + 60_000).toISOString()
    expect(mergeFullTold({ count: 2, sigs: ['a'], at: AT }, { count: 1, sigs: ['b'], at: dayOn })).toEqual({ count: 1, sigs: ['b'], at: dayOn })
  })

  it('a stored record older than the window counts as none: the card is read and told again', async () => {
    const t = { ...answered('2 orders still wait.'), fullTold: { count: TELL_MAX, sigs: ['old'], at: AT } }
    const r = await readAnswered({ taskId: TASK, before: undefined, after: t, door: 'thread_update', now: Date.parse(AT) + TOLD_WINDOW_MS - 60_000 })
    expect(r).toEqual({ note: null, verdict: 'skipped' })
    expect(calls).toBe(0)
    // The window slides from the last telling: a day past it, the record is gone.
    const late = await readAnswered({ taskId: TASK, before: undefined, after: t, door: 'thread_update', now: Date.parse(AT) + TOLD_WINDOW_MS + 60_000 })
    expect(late.verdict).toBe('missing')
    expect(calls).toBe(1)
  })

  it('a merge keeps the target\'s record and drops the source\'s; a move to another node carries it', () => {
    const mark = (count: number) => ({ count, sigs: [`s${count}`], at: AT })
    let file = emptyThreads(TASK)
    const a = openThread(file, { title: 'Bakery orders', text: 'What is left?', from: 'task', state: 'answered', reply: 'Rye waits.' }, BY, AT)
    const b = openThread(a.file, { title: 'Bakery orders again', text: 'And the brioche?', from: 'task', state: 'answered', reply: 'Brioche shipped.' }, BY, AT)
    file = { ...b.file, threads: b.file.threads.map((t) => ({ ...t, fullTold: t.id === a.thread.id ? mark(1) : mark(2) })) }
    const merged = mergeThreads(file, b.thread.id, a.thread.id, 'human', AT).thread
    expect(merged.id).toBe(a.thread.id)
    expect(merged.fullTold).toEqual(mark(1))
    const moved = moveThreadIn(emptyThreads('bakery-other'), { ...a.thread, fullTold: mark(2) }, { task: TASK, title: 'Bakery' }, BY, AT).thread
    expect(moved.fullTold).toEqual(mark(2))
  })

  it('no read carries the record: it is taken off every thread a route answers with, the stored copy untouched', () => {
    const thread = { ...answered('Rye waits.'), fullTold: { count: 1, sigs: ['a'], at: AT } }
    const body = { task_id: TASK, thread, threads: [thread, answered('x')], n: 3 }
    const out = withoutFullTold(body)
    expect(JSON.stringify(out)).not.toMatch(/fullTold/)
    expect(out.thread.reply).toBe('Rye waits.')
    expect(thread.fullTold).toEqual({ count: 1, sigs: ['a'], at: AT })
    const plain = { a: [1, { b: 'c' }] }
    expect(withoutFullTold(plain)).toBe(plain)
  })

  it('every thread route answers through route(), the one place the record is taken off', async () => {
    for (const file of ['src/web/routes/org-threads-v1.ts', 'src/web/routes/thread-parents-v1.ts']) {
      const src = await fs.readFile(new URL(`../../../${file}`, import.meta.url), 'utf8')
      const handlers = src.split('\n').filter((l) => /Router\.(get|post|put|patch|delete|all|use)\(/.test(l))
      expect(handlers.length, file).toBeGreaterThan(0)
      for (const l of handlers) expect(l, file).toMatch(/, route\(async/)
    }
    expect(await fs.readFile(new URL('../../../src/web/routes/org-threads-v1.ts', import.meta.url), 'utf8')).toMatch(/res\.json = \(body: unknown\) => json\(drawn \? drawnBody\(withoutFullTold\(worded\(body\)\)\) : withoutFullTold\(worded\(body\)\)\)/)
  })

  it('the stored record is read strictly: a broken one is dropped, a good one survives a read from disk', () => {
    const good = { count: 2, sigs: ['a1', 'b2'], at: AT }
    expect(normalizeFullTold(good)).toEqual(good)
    for (const bad of [null, 'x', { count: 0, sigs: [], at: AT }, { count: 1.5, sigs: [], at: AT }, { count: 1, sigs: [], at: 'never' }]) expect(normalizeFullTold(bad)).toBeNull()
    expect(normalizeFullTold({ count: 1, sigs: [7, 'ok', 'x'.repeat(65)], at: AT })).toEqual({ count: 1, sigs: ['ok'], at: AT })
    const t = { ...answered('2 orders still wait.'), opener: { text: 'He asked what is left.', at: AT, from: 'task', by: BY } }
    const file = normalizeThreads({ version: 1, taskId: TASK, threads: [{ ...t, fullTold: good }, { ...t, id: 'th-000000000002', fullTold: { count: 'two' } }] }, TASK)
    expect(file.threads[0]!.fullTold).toEqual(good)
    expect(file.threads[1]!.fullTold).toBeUndefined()
  })
})
