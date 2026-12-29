/**
 * What a greyed box or card says and keeps while it stays (2026-12-07, leavestay):
 *  - a box he acknowledged as of a time he saw stays greyed as he saw it, also once the node filed
 *    its entry anew (ack-stay.ts Stay.seen, settleStays); its picture keeps the place it stood in, the
 *    new words a live box of their own where the card draws them (thread-box-pictures.ts);
 *  - a card the node took from where he read it says where it went (thread-went.ts wentOf):
 *    merged, closed, or moved to another group by that group's own label; nothing to say for a card
 *    gone from the list or still in the group it left.
 * Invented garden data.
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

import { NO_STAYS, boxGreyed, stayBoxes } from '../../web/src/components/org/ack-stay'
import { settleStays } from '../../web/src/components/org/ack-stay-draw'
import { boxElements, elementOf, withStayPictures } from '../../web/src/components/org/thread-box-pictures'
import { wentOf } from '../../web/src/components/org/thread-went'
import { CLOSED_WORD, MERGED_WORD, MOVED_WORD } from '../../web/src/components/org/stay-words'
import { groupLabel } from '../../src/core/org/thread-groups'
import type { OrgThread } from '../../web/src/api/org-threads'
import type { CardBox } from '../../web/src/components/org/thread-card-boxes-model'

const at = (min: number) => new Date(Date.UTC(2026, 11, 7, 17, min)).toISOString()
const T0 = Date.UTC(2026, 11, 7, 18, 0)
const card = (reply: string, replyAt: string): OrgThread => ({
  id: 'th-0000000be001', title: 'The raised beds', titled: true, state: 'answered', createdAt: at(0), updatedAt: replyAt, reply, replyAt,
  messages: [{ id: 'tm-0000be0011', at: at(2), text: 'Shall we net the berries?', via: 'chat', answer: { text: 'Yes, two rolls in the shed.', at: at(4) } }],
} as unknown as OrgThread)
const listed = (rows: readonly OrgThread[]) => new Set(rows.map((t) => t.id))
type Box = CardBox<OrgThread['messages'][number]>
const box = (key: string, ackId: string, when: string, text: string): Box => ({ key, ackId, kind: ackId === 'description' ? 'update' : 'answer', messages: [], text, at: when, ack: { id: ackId, at: when } } as Box)

describe('a box pressed as of a time he saw stays greyed as he saw it', () => {
  const before = card('The beds are mulched.', at(10))
  const after = card('The beds are mulched; the left one has new compost.', at(20))

  it('his press on the update box of minute 10, then the node rewrites it: the box stays greyed, as of minute 10 only', () => {
    let m = stayBoxes(NO_STAYS, before, ['description'], T0, false, { description: at(10) })
    m = settleStays(m, [after], listed([after]))
    expect(boxGreyed(m, before.id, 'description', at(10))).toBe(true)
    // The update of minute 20 is the node's new words: live.
    expect(boxGreyed(m, before.id, 'description', at(20))).toBe(false)
  })

  it('a press with no time known keeps the old rule: news on the box ends its grey', () => {
    let m = stayBoxes(NO_STAYS, before, ['description'], T0)
    m = settleStays(m, [after], listed([after]))
    expect(boxGreyed(m, before.id, 'description')).toBe(false)
  })

  it('the picture of the box as he saw it keeps the place it stood in; nothing is added when the card still draws it so', () => {
    const stay = { whole: false, boxes: new Set(['description']), seen: new Map([['description', at(10)]]) }
    const old = [box('tm-0000be0011', 'tm-0000be0011', at(4), 'Yes, two rolls in the shed.'), box('description', 'description', at(10), 'The beds are mulched.')]
    const now = [old[0]!, box('description', 'description', at(20), 'The beds are mulched; the left one has new compost.')]
    const drawn = withStayPictures(now, stay, () => old)
    expect(drawn.map((b) => `${b.ackId}@${b.at}`)).toEqual([`tm-0000be0011@${at(4)}`, `description@${at(10)}`, `description@${at(20)}`])
    expect(new Set(drawn.map((b) => b.key)).size).toBe(3)
    expect(withStayPictures(old, stay, () => { throw new Error('not read') })).toBe(old)
    // The update was above his question when he pressed; its new words come after the question: the
    // picture keeps its place at the top, nothing of it moves down.
    const q = box('tm-0000be0012', 'tm-0000be0012', at(12), 'And the netting?')
    const before = [box('description', 'description', at(10), 'The beds are mulched.'), q]
    const later = [q, box('description', 'description', at(20), 'The beds are mulched; the left one has new compost.')]
    expect(withStayPictures(later, stay, () => before).map((b) => `${b.ackId}@${b.at}`)).toEqual([`description@${at(10)}`, `tm-0000be0012@${at(12)}`, `description@${at(20)}`])
    // 2026-12-08, ack-stays spec: his reply read the box (it left the open boxes for Earlier): no
    // picture of it, nothing greyed is left on the card.
    expect(withStayPictures([old[0]!], stay, () => old)).toEqual([old[0]!])
    expect(withStayPictures(now, undefined, () => old)).toBe(now)
    expect(withStayPictures(now, { ...stay, whole: true }, () => old)).toBe(now)
  })

  it('the box he pressed keeps its element, and its new words get one of their own, however often it is rewritten', () => {
    const had = boxElements(), old = box('description', 'description', at(10), 'The beds are mulched.')
    expect(elementOf([old], had)(old)).toBe('description')
    const stay = { whole: false, boxes: new Set(['description']), seen: new Map([['description', at(10)]]) }
    const now = [box('description', 'description', at(20), 'The beds are mulched; the left one has new compost.')]
    const drawn = withStayPictures(now, stay, () => [old]), names = drawn.map(elementOf(drawn, had))
    expect(drawn.map((b) => b.at)).toEqual([at(10), at(20)])
    expect(names[0], 'the greyed one is where he pressed').toBe('description')
    expect(names[1]).not.toBe('description')
    expect(drawn.map(elementOf(drawn, had)), 'drawn again: the same').toEqual(names)
    expect(now.map(elementOf(now, had)), 'the greyed one let go: the new words stay in theirs').toEqual([names[1]])
    // He reads the new words too, and it is rewritten once more.
    const third = [box('description', 'description', at(30), 'The beds are mulched and watered.')]
    const again = withStayPictures(third, { ...stay, seen: new Map([['description', at(20)]]) }, () => now), last = again.map(elementOf(again, had))
    expect(last[0], 'what he pressed second is where it stood').toBe(names[1])
    expect(new Set([...names, ...last]).size).toBe(3)
  })
})

describe('where the node took a card he was reading', () => {
  const t = card('The beds are mulched.', at(10))
  const now = new Map([[t.id, 'needs' as const], ['th-0000000be002', 'read' as const]])
  const shown: string[] = []
  const show = (id: string) => { shown.push(id) }

  it('moved to another group: that group\'s own label, a link to the card there', () => {
    const w = wentOf(t, 'read', now, show)!
    expect(w).toMatchObject({ word: MOVED_WORD, name: groupLabel('needs') })
    w.show!()
    expect(shown).toEqual([t.id])
  })

  it('merged into another thread: its title, a link to it; closed: says so', () => {
    const merged = { ...t, mergedInto: { id: 'th-0000000be002', title: 'Netting the berries', at: at(30), by: 'task:lead' } } as OrgThread
    const w = wentOf(merged, 'read', now, show)!
    expect(w).toMatchObject({ word: MERGED_WORD, name: 'Netting the berries' })
    w.show!()
    expect(shown.at(-1)).toBe('th-0000000be002')
    expect(wentOf({ ...t, closed: { how: 'done', at: at(30), by: 'task:lead' } } as unknown as OrgThread, 'read', now, show)).toEqual({ word: CLOSED_WORD })
  })

  it('gone from the list, or still in the group it left, or no group known: nothing to say', () => {
    expect(wentOf(undefined, 'read', now, show)).toBeNull()
    expect(wentOf(t, 'needs', now, show)).toBeNull()
    expect(wentOf(t, null, now, show)).toBeNull()
    expect(wentOf(t, 'read', new Map(), show)).toBeNull()
  })
})
