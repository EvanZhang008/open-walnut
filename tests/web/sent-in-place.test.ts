/**
 * What he sent from a message's Reply is drawn once, and moves nothing: the line in the field's place, or the message
 * it was filed as, never both and never neither (web/src/components/org/sent-in-place.ts).
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { sentNow, stillSent, withoutSent } from '../../web/src/components/org/sent-in-place'

const thread = (...messages: object[]) => ({ id: 'th-00000000000a', title: 'Fig tree', state: 'working', messages }) as unknown as OrgThread
const old = { id: 'a', text: 'Water it.', at: '2026-12-01T10:00:00.000Z' }
const filed = { id: 'b', text: 'Water it.', at: '2026-12-02T10:00:00.000Z' }
const answered = { ...filed, answer: { text: 'Watered.', at: '2026-12-02T11:00:00.000Z' } }
const holding = { ...filed, answer: { text: 'On it.', at: '2026-12-02T10:01:00.000Z', interim: true } }

describe('the words he sent from a Reply', () => {
  const s = sentNow(thread(old), ' Water it. ', 80)
  const cases: [string, OrgThread, boolean, string[]][] = [
    ['not filed yet: the same words from before are another message', thread(old), true, ['a']],
    ['filed, no answer yet', thread(old, filed), true, ['a']],
    ['only "on it" so far', thread(old, holding), true, ['a']],
    ['answered: the card draws them with the answer', thread(old, answered), false, ['a', 'b']],
  ]
  for (const [name, t, stands, drawn] of cases) {
    it(name, () => {
      expect(stillSent(t, s)).toBe(stands)
      const card = withoutSent(t, t, [s])
      expect(card.messages.map((m) => m.id)).toEqual(drawn)
      // Once: the line stands, or its message is drawn.
      expect(Number(stillSent(t, s)) + Number(card.messages.some((m) => m.id === 'b'))).toBe(1)
    })
  }
  it('the same thread object while nothing is left out, so nothing is drawn again', () => {
    const t = thread(old)
    expect(withoutSent(t, t, [])).toBe(t)
    expect(withoutSent(t, t, [s])).toBe(t)
  })
})
