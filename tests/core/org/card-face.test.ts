/**
 * The face the card read holds what the card draws that its words lean on (src/core/org/card-face.ts;
 * 2026-12-03: three of four false alarms of one day called something "not written on the card" that the
 * card shows: "your two sentences" were his own rows, a short name was spelled out in the parent thread's
 * title). The model is stubbed (the thread check's read seam `whole`); these tests hold what it is given.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-card-face'))

import { WALNUT_HOME } from '../../../src/constants.js'
import '../../../src/core/config-manager.js'
import { answeredFace, FULL_ANSWERED_RULES, readAnswered } from '../../../src/core/org/card-full.js'
import { clearWholeVerdicts, cardFaceText } from '../../../src/core/org/card-whole.js'
import { ROWS_MAX, ROW_CHARS_MAX } from '../../../src/core/org/card-face.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { emptyThreads, openThread, type OrgThread } from '../../../src/core/org/threads-model.js'
import { writeThreadsFor } from '../../../src/core/org/threads-store.js'

const AT = '2026-12-01T10:00:00.000Z'
const TASK = 'orchard-task'
const BY = `task:${TASK}`
const at = (min: number) => new Date(Date.parse(AT) + min * 60_000).toISOString()
const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }

const cardOf = (input: string): string => /<<[0-9a-f]+>> card\n([\s\S]*)\n<<[0-9a-f]+>> end/.exec(input)?.[1] ?? ''
const inputs: string[] = []
beforeEach(async () => {
  setExperimentConfigReader(async () => ({ experimental: { threads_card_full: true, threads_card_whole: true, threads_layers: true, threads_layers_auto: true } }))
  inputs.length = 0
  setAuditReadOverride('whole', async (input) => { inputs.push(input); return 'Cannot place: nothing\nWHOLE' })
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})
afterEach(() => { setAuditReadOverride('whole', null); clearWholeVerdicts(); inForce(false) })
afterAll(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

/** An answered card with his messages as rows: each answered by its own part, the newest answer its reply. */
function card(over: Record<string, unknown> = {}, texts = ['Plant the pears on the east side.', 'Water them twice a week.']): OrgThread {
  return {
    id: 'th-0000000a0001', title: 'Orchard plan', titled: true, createdAt: at(0), updatedAt: at(10), state: 'answered', by: 'agent',
    reply: 'I used your two sentences as the plan: pears east, water twice a week.', replyAt: at(9), replyIs: 'reply',
    messages: texts.map((text, i) => ({
      id: `tm-a000${i}`, at: at(1 + i), text, via: 'chat', readsNothing: i > 0,
      answer: { text: i === texts.length - 1 ? 'I used your two sentences as the plan: pears east, water twice a week.' : `Noted: ${text}`, at: at(5 + i), part: true },
    })),
    ...over,
  } as unknown as OrgThread
}

describe('his own messages on the card are in the face the model reads', () => {
  it('a summary that says "your two sentences" is read with the two messages that are rows on the card', () => {
    inForce(true)
    const face = answeredFace(card())
    expect(face.hisRows).toEqual(['Plant the pears on the east side.', 'Water them twice a week.'])
    const text = cardFaceText(face)
    expect(text).toContain('His messages (rows on the card):\n- Plant the pears on the east side.\n- Water them twice a week.')
    expect(text).toContain('your two sentences')
  })

  it('two messages answered at once are one exchange: both rows', () => {
    inForce(true)
    const t = card({}, ['Plant the pears on the east side.', 'Water them twice a week.'])
    const same = { text: 'Done: both.', at: at(6), part: true }
    t.messages = t.messages.map((m) => ({ ...m, answer: same }))
    expect(answeredFace(t).hisRows).toEqual(['Plant the pears on the east side.', 'Water them twice a week.'])
  })

  it('only while the card draws them as rows: with the experiment off, he reads them in the folded conversation', () => {
    expect(answeredFace(card()).hisRows).toBeUndefined()
    inForce(true)
    expect(answeredFace(card()).hisRows).toHaveLength(2)
  })

  it('the newest ROWS_MAX rows, each cut to ROW_CHARS_MAX', () => {
    inForce(true)
    const texts = Array.from({ length: ROWS_MAX + 3 }, (_, i) => `Message ${i} ${'x'.repeat(ROW_CHARS_MAX * 2)}`)
    const rows = answeredFace(card({}, texts)).hisRows!
    expect(rows).toHaveLength(ROWS_MAX)
    expect(rows[0]).toMatch(/^Message 3 /)
    for (const r of rows) {
      expect(r).toMatch(/x\u2026$/)
      expect(Array.from(r).length).toBeLessThanOrEqual(ROW_CHARS_MAX + 1)
    }
  })

  it('his first message, when no row holds it (he read its answer), is the card\'s "You asked" line, cut at 240', () => {
    inForce(true)
    const t = card({}, [`First ${'y'.repeat(500)}`, 'Water them twice a week.'])
    t.messages[0] = { ...t.messages[0]!, readAt: at(30) }
    const rows = answeredFace(t).hisRows!
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatch(/^First y+\u2026$/)
    expect(Array.from(rows[0]!).length).toBeLessThanOrEqual(241)
    expect(rows[1]).toBe('Water them twice a week.')
  })

  it('an answer shown under a row but covered by a newer summary is on the face too', () => {
    inForce(true)
    const face = answeredFace(card())
    expect(face.summary).toContain('Noted: Plant the pears on the east side.')
  })

  it('a card without rows reads exactly as before (the same signature)', () => {
    expect(answeredFace(card())).toEqual({ title: 'Orchard plan', summary: expect.any(String) })
  })
})

describe('the thread a card hangs under, asks again about or moved from is in the face', () => {
  async function seeded(extra: (child: OrgThread, parent: OrgThread) => Partial<OrgThread>): Promise<OrgThread> {
    const ids = await writeThreadsFor(TASK, (cur) => {
      const p = openThread(emptyThreads('vp'), { title: 'Orchard irrigation project', text: 'Start.', from: 'task', state: 'answered', reply: 'Plan is in.' }, BY, AT)
      const c = openThread(p.file, { title: 'Pump sizes', text: 'What size?', from: 'task', state: 'answered', reply: 'The AB build takes the 2 inch pump.' }, BY, at(1))
      const patch = extra(c.thread, p.thread)
      return { file: { ...c.file, threads: c.file.threads.map((t) => (t.id === c.thread.id ? { ...t, ...patch } : t)) }, out: { parent: p.thread.id, child: c.thread.id } }
    })
    const { readThreads } = await import('../../../src/core/org/threads-store.js')
    expect(ids.child).toBeTruthy()
    return (await readThreads(TASK)).threads.find((t) => t.id === ids.child)!
  }

  it('a branch card reads with its parent\'s title, as the card draws "Part of <title>"', async () => {
    let parentId = ''
    const t = await seeded((_c, p) => { parentId = p.id; return { branchOf: { id: p.id, by: 'agent', at: at(2), via: 'said' } } })
    expect(parentId).toBeTruthy()
    await readAnswered({ taskId: TASK, before: undefined, after: t, door: 'thread_update' })
    expect(inputs).toHaveLength(1)
    expect(inputs[0]).toContain('Part of: Orchard irrigation project')
    expect(inputs[0]).toContain(FULL_ANSWERED_RULES)
  })

  it('with threads_layers off the card draws no parent line, so the face has none', async () => {
    setExperimentConfigReader(async () => ({ experimental: { threads_card_full: true, threads_card_whole: true, threads_layers: false } }))
    const t = await seeded((_c, p) => ({ branchOf: { id: p.id, by: 'agent', at: at(2), via: 'said' } }))
    await readAnswered({ taskId: TASK, before: undefined, after: t, door: 'thread_update' })
    expect(cardOf(inputs[0]!)).not.toContain('Part of:')
  })

  it('the thread it asks again about, and where it moved from', async () => {
    const t = await seeded((_c, p) => ({ follows: p.id, movedFrom: { task: 'other-task', title: 'Cellar team', at: at(2), by: 'agent', why: 'its work is there now' } }))
    await readAnswered({ taskId: TASK, before: undefined, after: t, door: 'thread_update' })
    expect(inputs[0]).toContain('Asks again about: Orchard irrigation project')
    expect(inputs[0]).toContain('Moved here from: Cellar team: its work is there now')
  })

  it('a card with none of them is read as before: its face has no such part', async () => {
    const t = await seeded(() => ({}))
    await readAnswered({ taskId: TASK, before: undefined, after: t, door: 'thread_update' })
    expect(cardOf(inputs[0]!)).toBe('Title: Pump sizes\nSummary:\nThe AB build takes the 2 inch pump.')
  })
})
