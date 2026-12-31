import { describe, expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { NO_STAYS, choiceWord, stayChose } from '../../web/src/components/org/ack-stay'
import { hisActSince } from '../../web/src/components/org/ack-stay-draw'
import { optionWithWords, pressSaid } from '../../web/src/components/org/option-words'
import { ownWords, pickedOf, typedOf, withSent } from '../../web/src/components/org/stay-sent'
import { filedAs, sentNow } from '../../web/src/components/org/sent-in-place'

/** An option he presses takes the words he had typed for the decision with it: both are said on the card from his press on, once each. */
const asked = { id: 'th-1', state: 'needs', askId: 'ask-1', ask: 'Which day?', needsAt: '2026-01-01T00:00:00Z', options: [{ id: 'd1', label: 'Sunday' }], messages: [] } as unknown as OrgThread
const BOTH = optionWithWords('Sunday', 'once it is dry')
const filed = (text: string) => ({ ...asked, state: 'working', messages: [{ id: 'tm-9', at: '2026-01-01T00:01:00Z', text, via: 'follow-up', chose: true }] }) as unknown as OrgThread
const press = (said: string) => withSent(stayChose(NO_STAYS, asked, 0, choiceWord(asked, 'choice', said), false, said), asked.id, { ...pressSaid(asked, 'choice', said), pictures: 0 })

describe('what his answer was (pressSaid)', () => {
  it('tells the option he clicked from the words of his own that went with it', () => {
    expect(pressSaid(asked, 'choice', 'Sunday')).toEqual({ text: 'Sunday', pick: true })
    expect(pressSaid(asked, 'choice', `${BOTH}\n\nand warm`)).toEqual({ text: 'Sunday', pick: true, words: 'once it is dry\n\nand warm' })
    // Typed, a label with a line under it is his own sentence; named as pressed, or alone, it is the option.
    expect(pressSaid(asked, 'answer', BOTH)).toEqual({ text: BOTH })
    expect(pressSaid(asked, 'answer', BOTH, true)).toEqual({ text: 'Sunday', pick: true, words: 'once it is dry' })
    expect(pressSaid(asked, 'answer', 'sunday')).toEqual({ text: 'Sunday', pick: true })
    expect(pressSaid(asked, 'answer', 'Sunday, Monday')).toEqual({ text: 'Sunday, Monday' })
    expect(pressSaid(asked, 'answer', 'Sunday, Monday', true)).toEqual({ text: 'Sunday, Monday', pick: true })
    expect(pressSaid(asked, 'reply', 'Monday\n\nor later')).toEqual({ text: 'Monday\n\nor later' })
    expect(pressSaid(asked, 'answer', 'Monday')).toEqual({ text: 'Monday' })
    // The options are the task's own, a letter's or a Board choice's: each is his pick (2026-12-25, a letter said "Replied").
    for (const held of ['letter', 'choice']) expect(pressSaid({ [held]: { options: [{ id: 'a', value: 'a', label: 'Sunday' }] } } as never, 'answer', 'Sunday'), held).toEqual({ text: 'Sunday', pick: true })
  })
})
describe('an option with words of his own', () => {
  it('says the option in its word and marks it, and keeps his words for the field\'s place', () => {
    expect(choiceWord(asked, 'choice', BOTH)).toBe(choiceWord(asked, 'choice', 'Sunday'))
    const m = press(BOTH)
    expect(pickedOf(m, asked.id)).toBe('Sunday')
    expect(ownWords(typedOf(m, asked.id)!)).toBe('once it is dry')
    expect(typedOf(press('Sunday'), asked.id), 'a click alone has none').toBeUndefined()
  })
  it('is his press when the server files it, never a second act of his', () => {
    expect(hisActSince(press(BOTH).stays.get(asked.id)!, filed(BOTH))).toBe(false)
  })
})
describe('the line under the field that says his words on their way', () => {
  it('knows the stored message of an option with his words as those words, and another as none of them', () => {
    const says = (words: string, had: string[] = ['tm-1']) => { const s = sentNow({ id: `th-${words}-${had}`, messages: had.map((id) => ({ id })) }, 'once it is dry', { from: 'answer' }); return filed(words).messages.some((m) => filedAs(s, m)) }
    expect(says(BOTH)).toBe(true)
    expect(says('once it is dry')).toBe(true)
    expect(says('Sunday')).toBe(false)
    expect(says(BOTH, ['tm-9']), 'one it had at his Send').toBe(false)
  })
})
