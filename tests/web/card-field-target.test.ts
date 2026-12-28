/**
 * Where a send from a thread card's one reply field goes is fixed at his first keystroke
 * (web/src/components/org/card-field-target.ts; 2026-12-20, review r2 finding 1: the target was read at
 * his send, so a follow-up he began went as the answer to a question that opened while he typed, and an
 * answer he began became a follow-up when the question was answered elsewhere). Both orders are guarded
 * here on the pure rule; the card itself is rendered in thread-card-one-reply-place.test.ts. Invented
 * garden data.
 */
import { describe, expect, it } from 'vitest'
import { GONE_LINE, REPLY_LINE, decisionOf, filesUnderOf, firstWords, lockOf, parsedLock, sendTargetOf, targetLineOf, type OpenDecision } from '../../web/src/components/org/card-field-target'
import type { CardBox } from '../../web/src/components/org/thread-card-boxes-model'

const box = (key: string, kind = 'answer'): CardBox => ({ key, kind, ackId: `tm-${key}`, at: '2026-12-20T10:00:00.000Z', messages: [], ack: null } as unknown as CardBox)
const OPEN: OpenDecision = { id: 'ask:i1', ask: 'Mulch the roses with pine bark or with cedar chips this week?', question: 'Mulch the roses with pine bark or with cedar chips this week?' }
const BOXES = { open: [box('k-old'), box('k-newest', 'waiting')] }

describe('the card field locks where his words go at his first keystroke', () => {
  it('with no lock (words with no keystroke: dictation) it goes where a keystroke would lock now', () => {
    expect(filesUnderOf(sendTargetOf(null, OPEN, BOXES))).toBe('decision')
    expect(filesUnderOf(sendTargetOf(null, null, BOXES))).toBe('k-newest')
    expect(filesUnderOf(sendTargetOf(null, null, { open: [] }))).toBe('card')
  })

  it('a question opens while he types a follow-up: his words still go as a reply to the newest message', () => {
    const lock = lockOf(null)
    expect(lock).toEqual({ to: 'reply' })
    const s = sendTargetOf(lock, OPEN, BOXES)
    expect(s).toMatchObject({ to: 'box', gone: false })
    expect(filesUnderOf(s)).toBe('k-newest')
    expect(targetLineOf(true, lock, OPEN, s)).toBe(REPLY_LINE)
  })

  it('the question he began answering is answered elsewhere while he types: the line says so and his words go as a reply', () => {
    const lock = lockOf(OPEN)
    expect(sendTargetOf(lock, OPEN, BOXES)).toEqual({ to: 'decision' })
    expect(targetLineOf(true, lock, OPEN, sendTargetOf(lock, OPEN, BOXES))).toBe('Answers: Mulch the roses with pine bark…')
    const gone = sendTargetOf(lock, null, BOXES)
    expect(gone).toMatchObject({ to: 'box', gone: true })
    expect(filesUnderOf(gone)).toBe('k-newest')
    expect(targetLineOf(true, lock, null, gone)).toBe(GONE_LINE)
    // No box takes words: the card's own Follow up, still never the decision's answer.
    expect(sendTargetOf(lock, null, { open: [] })).toEqual({ to: 'card', gone: true })
  })

  it('a different question opens in its place (another decision, or the same field asked anew): never an answer to it', () => {
    const lock = lockOf(OPEN)
    expect(sendTargetOf(lock, { ...OPEN, id: 'letter:l2' }, BOXES)).toMatchObject({ to: 'box', gone: true })
    expect(sendTargetOf(lock, { id: OPEN.id, ask: 'Prune the hedge now or in March?', question: 'Prune the hedge now or in March?' }, BOXES)).toMatchObject({ to: 'box', gone: true })
  })

  it('a decision is named by the thread\'s record of it: a held ask stays one decision a step behind and back, another kind is another', () => {
    const held = { title: 'Roses', ask: 'Mulch now?', heldAsk: { id: 'ask-1', ask: 'Mulch the roses now, or after the rain?' } }
    const lock = lockOf(decisionOf(held))
    expect(decisionOf(held)).toEqual({ id: 'ask:ask-1', ask: 'Mulch the roses now, or after the rain?', question: 'Mulch the roses now, or after the rain?' })
    // A step behind: drawn as another kind, the thread still holds the same ask.
    expect(sendTargetOf(lock, decisionOf({ ...held }), BOXES)).toEqual({ to: 'decision' })
    // The ask answered, the thread's own decision asked: another decision.
    expect(sendTargetOf(lock, decisionOf({ title: 'Roses', ask: 'Mulch the roses now, or after the rain?' }), BOXES)).toMatchObject({ to: 'box', gone: true })
    expect(decisionOf({ title: 'Roses', letter: { id: 'l1' } }).id).toBe('letter:l1')
    expect(decisionOf({ title: 'Roses', choice: { board: 'b', id: 'c1' } }).id).toBe('choice:b:c1')
  })

  // Review r3 finding 2: the question fell back to the title, so the node renaming the thread made the same open decision "no longer open".
  it('a decision with no words of its own stays the same open decision when the thread is renamed', () => {
    for (const rec of [{ letter: { id: 'l1' } }, { choice: { board: 'b', id: 'c1' } }, {}]) {
      const lock = lockOf(decisionOf({ title: 'Roses', ...rec }))
      const renamed = decisionOf({ title: 'Roses by the gate: mulch', ...rec })
      expect(sendTargetOf(lock, renamed, BOXES), JSON.stringify(rec)).toEqual({ to: 'decision' })
      // The line still shows words: the title, where the decision has none.
      expect(targetLineOf(true, lock, renamed, sendTargetOf(lock, renamed, BOXES))).toBe('Answers: Roses')
    }
    // The ask's own words still name it: asked anew in other words, another decision.
    const lock = lockOf(decisionOf({ title: 'Roses', ask: 'Mulch now?' }))
    expect(sendTargetOf(lock, decisionOf({ title: 'Roses', ask: 'Prune now?' }), BOXES)).toMatchObject({ to: 'box', gone: true })
    expect(sendTargetOf(lock, decisionOf({ title: 'Roses renamed', ask: 'Mulch now?' }), BOXES)).toEqual({ to: 'decision' })
  })

  it('no line while the field is empty; a lock read back only when well formed', () => {
    expect(targetLineOf(false, lockOf(OPEN), OPEN, sendTargetOf(lockOf(OPEN), OPEN, BOXES))).toBeNull()
    expect(parsedLock(JSON.parse(JSON.stringify(lockOf(OPEN))))).toEqual(lockOf(OPEN))
    expect(parsedLock({ to: 'reply' })).toEqual({ to: 'reply' })
    for (const bad of [null, 'reply', { to: 'decision' }, { to: 'decision', id: 3, ask: '', question: 'x' }, { to: 'decision', id: 'own', question: 'x' }, { to: 'box' }]) expect(parsedLock(bad)).toBeNull()
    expect(firstWords('Water   the *beans*  today')).toBe('Water the beans today')
    // Whatever markdown a message holds, its line reads as plain words.
    expect(firstWords('Merged in: [Fence paint \\[north\\]](th-0e5a1)')).toBe('Merged in: Fence paint [north]')
    expect(firstWords('## Beds\n- [x] **north** `bed_2`\n> see ![the plan](plan.png)', 20)).toBe('Beds: [x] north bed_2. see the plan')
    // A password he wrote never shows in the line that quotes his question.
    expect(firstWords('my password is Tr0ub4dor&3 for the shed')).not.toContain('Tr0ub4dor')
  })
})
