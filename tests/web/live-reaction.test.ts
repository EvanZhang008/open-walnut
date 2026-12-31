/** The emoji of a reply still being written stands on the message the running turn read (web/src/components/sessions/live-reaction.ts). Invented data. */
import { describe, expect, it } from 'vitest'
import { afterTurn, liveEmoji, liveTarget, rowOfHis, withLive } from '../../web/src/components/sessions/live-reaction'

const UP = '\u{1F44D}', LINE = { type: 'text', content: `<walnut-card react="${UP}"/>` }
const row = (role: string, text: string, msgId: string) => ({ role, text, msgId })
const sent = (text: string, queueId: string, status = 'delivered') => ({ role: 'user', text, queueId, status })
const OLD = [row('user', 'Paint the fence', 'u1'), row('assistant', 'Done.', 'a1')]
const marks = (rows: readonly { text: string; reactions?: readonly { emoji: string }[] }[] | undefined) => (rows ?? []).filter((m) => m.reactions).map((m) => m.text)

describe('the live emoji', () => {
  it('reads the running turn only', () => {
    expect(liveEmoji([LINE], 0)).toEqual({ emoji: UP, block: 0 })
    expect(liveEmoji([LINE, { type: 'text', content: 'Digging.' }], 1)).toBeUndefined()
  })
  it('a new message that is only a bubble yet takes it, never the older row above the last answer', () => {
    const bubbles = [sent('Seeds are ordered', 'q2')], his = liveTarget(OLD, bubbles, OLD.length)!
    const on = withLive(OLD, bubbles, UP, his)
    expect(marks(on.rows)).toEqual([])
    expect(marks(on.sent)).toEqual(['Seeds are ordered'])
  })
  it('no bubble and no row of this turn: nowhere', () => {
    expect(liveTarget(OLD, [], OLD.length)).toBeUndefined()
    expect(liveTarget(OLD, [sent('Not read yet', 'q3', 'pending')], OLD.length)).toBeUndefined()
  })
  it('it follows its message from the bubble to its row, and a later message takes none', () => {
    const his = liveTarget(OLD, [sent('Seeds are ordered', 'q2')], OLD.length)!
    const rows = [...OLD, row('user', 'Seeds are ordered', 'u2')]
    const on = withLive(rows, [sent('And one more thing', 'q3')], UP, his)
    expect(marks(on.rows)).toEqual(['Seeds are ordered'])
    expect(marks(on.sent)).toEqual([])
  })
  it('a read that does not hold his message yet says nothing of it', () => {
    const his = liveTarget(OLD, [sent('Seeds are ordered', 'q2')], OLD.length)!
    expect(rowOfHis(OLD, his)).toBe(-1)
    expect(rowOfHis([...OLD, row('user', 'Seeds are ordered', 'u2')], his)).toBe(2)
    // A note of Walnut's that rode with his words is on the row and was never in the bubble.
    const noted = 'Seeds are ordered\n\n<walnut-message kind="notification" from="Walnut" note="status changes">\nA task moved.\n</walnut-message>'
    expect(rowOfHis([...OLD, row('user', noted, 'u2')], his)).toBe(2)
  })
  it('stays after the turn while a read has his row and no emoji yet, goes when the stored one is there, and never moves to the same words sent later', () => {
    const his = liveTarget(OLD, [sent('Seeds are ordered', 'q2')], OLD.length)!, mine = row('user', 'Seeds are ordered', 'u2')
    const kept = afterTurn({ emoji: UP, block: 0, his }, [...OLD, mine])!
    expect(kept).toMatchObject({ emoji: UP, his: { id: 'u2' } })
    const again = [...OLD, mine, row('user', 'Seeds are ordered', 'u3')]
    expect(rowOfHis(again, kept.his)).toBe(2)
    expect(afterTurn(kept, [...OLD, { ...mine, reactions: [{ emoji: UP, at: '2026-12-01T10:00:00.000Z' }] }])).toBeNull()
  })
  it('a first page read after the turn, his row in it: the row takes it though every row counts as old by then', () => {
    const his = liveTarget([], [sent('Seeds are ordered', 'q2')], 0)!
    const rows = [row('user', 'Seeds are ordered', 'u2')]
    expect(marks(withLive(rows, [], UP, his).rows)).toEqual(['Seeds are ordered'])
  })
  it('the same words said before the turn keep their row bare, whatever is read above them', () => {
    const his = liveTarget([row('user', 'Watered', 'u0'), ...OLD], [sent('Watered', 'q2')], 3)!
    const rows = [row('user', 'Watered', 'u-1'), row('user', 'Watered', 'u0'), ...OLD]
    expect(rowOfHis(rows, his)).toBe(-1)
    expect(rowOfHis([...rows, row('user', 'Watered', 'u9')], his)).toBe(4)
  })
})
