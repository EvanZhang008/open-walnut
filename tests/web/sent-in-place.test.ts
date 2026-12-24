/**
 * What he sent from a message's Reply is said once, and moves nothing: by the place he wrote it in, or by the box of the
 * message it was filed as, never both and never neither (web/src/components/org/sent-in-place.ts).
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread, OrgThreadMessage } from '../../web/src/api/org-threads'
import { boxesBesideSent, sentNow } from '../../web/src/components/org/sent-in-place'
import type { CardBox, CardBoxes } from '../../web/src/components/org/thread-card-boxes-model'

type Box = CardBox<OrgThreadMessage>
const message = (id: string, text: string) => ({ id, text, at: '2026-12-01T10:00:00.000Z' }) as OrgThreadMessage
const box = (id: string, text: string, more: Partial<Box> = {}): Box => ({ key: id, ackId: id, kind: 'waiting', messages: [message(id, text)], at: '', ack: null, ...more })
const card = (...open: Box[]): CardBoxes<OrgThreadMessage> => ({ decision: null, open, earlier: [] }) as unknown as CardBoxes<OrgThreadMessage>
const thread = { id: 'th-00000000000a', messages: [message('a', 'Water it.')] } as unknown as OrgThread
const old = box('a', 'Water it.')

describe('the words he sent from a Reply', () => {
  const s = sentNow(thread, ' Water it. ', 80, false)
  const cases: [string, Box[], string[], boolean][] = [
    ['not filed yet: the same words from before are another message', [old], ['a'], false],
    ['filed, nothing on them yet: their place says them', [old, box('b', 'Water it.')], ['a'], false],
    ['"on it" came: its box says them', [old, box('b', 'Water it.', { kind: 'holding', text: 'On it.' })], ['a', 'b'], true],
    ['the answer is being written', [old, box('b', 'Water it.', { live: true })], ['a', 'b'], true],
    ['answered', [old, box('b', 'Water it.', { kind: 'answer', text: 'Watered.' })], ['a', 'b'], true],
    ['told they wait no longer, the answer elsewhere on the thread', [old, box('b', 'Water it.', { waits: false })], ['a', 'b'], true],
    ['handed to a task', [old, box('b', 'Water it.', { handedTo: ['fig-1'] })], ['a', 'b'], true],
    ['one box with another message of his', [old, box('b', 'Water it.', { messages: [message('b', 'Water it.'), message('c', 'And the fern.')] })], ['a', 'b'], true],
  ]
  for (const [name, open, drawn, said] of cases) {
    it(name, () => {
      const beside = boxesBesideSent(card(...open), [s])
      expect(beside.boxes.open.map((b) => b.key)).toEqual(drawn)
      expect(beside.said.has(s)).toBe(said)
    })
  }
  it('pictures are drawn by their box as soon as it is there', () => {
    const p = sentNow(thread, '', 80, true)
    expect(boxesBesideSent(card(old, box('b', '')), [p]).said.has(p)).toBe(true)
  })
  it('words the server keeps clipped are still his', () => {
    const long = 'Peg it at the corners. '.repeat(500), l = sentNow(thread, long, 80, false)
    expect(boxesBesideSent(card(box('b', long.slice(0, 8000))), [l]).boxes.open).toEqual([])
  })
  it('the same boxes with nothing standing or nothing left out: nothing is drawn again', () => {
    const c = card(old)
    expect(boxesBesideSent(c, []).boxes).toBe(c)
    expect(boxesBesideSent(c, [s]).boxes).toBe(c)
  })
})
