/** A card line in the words its user sees reads as the older word that does the same (src/lib/card-line-words.ts), and an older line as before. */
import { describe, expect, it } from 'vitest'
import { statusLineState } from '../../src/lib/card-line-words.js'
import { CARD_SHOW_READ, readCardTags } from '../../src/lib/card-tag.js'

const TH = 'th-0000000fe001'
const read = (attrs: string, opts: object = CARD_SHOW_READ) => readCardTags(`The beans are in.\n\n<walnut-card thread="${TH}" ${attrs}/>`, opts as never)
const card = (attrs: string, opts?: object) => read(attrs, opts).cards[0]
const ASK = 'ask="Larch or oak?" options="Larch; Oak" kind="user_own" why="his garden"'

describe('a card line in the few words', () => {
  it.each([
    ['state="wip"', 'state="working"'],
    ['state="wip" needs="you"', 'state="update"'],
    ['state="snoozed"', 'state="waiting"'],
    // Forgotten, it costs him a press, never an answer he does not see.
    ['state="done"', 'state="answered"'],
    ['state="done" needs="you"', 'state="answered"'],
    ['state="done" needs="nothing"', 'state="done" needs="nothing"'],
    [`needs="you" ${ASK}`, `state="needs" ${ASK}`],
    [`state="wip" needs="you" ${ASK}`, `state="needs" ${ASK}`],
    [`state="snoozed" needs="you" ${ASK}`, `state="needs" ${ASK}`],
  ])('%s reads as %s', (few, older) => {
    expect(card(few)).toBeDefined()
    expect(card(few)).toEqual(card(older))
  })

  it('at work or snoozed with nothing for him says so of its words, and only there', () => {
    expect(card('state="wip" needs="nothing"')).toEqual({ ...card('state="working"')!, nothing: true })
    expect(card('state="snoozed" needs="nothing"')).toEqual({ ...card('state="waiting"')!, nothing: true })
    for (const line of ['state="wip"', 'state="working"', 'state="wip" needs="you"', 'state="done" needs="nothing"']) expect(card(line)).not.toHaveProperty('nothing')
  })

  it('a snoozed line he has to read is the same news, marked to wait once he has', () => {
    expect(card('state="snoozed" needs="you"')).toEqual({ ...card('state="update"')!, aside: true })
  })

  it('done with nothing for him, by the word or by his own quoted ones, is the older done', () => {
    expect(card('state="done" needs="nothing"')).toMatchObject({ state: 'done' })
    expect(card('state="done" words="close it"')).toMatchObject({ state: 'done' })
  })

  it('news beside work is an answer to a reader that knows no update', () => {
    expect(card('state="wip" needs="you"', {})).toEqual(card('state="answered"', {}))
  })

  it('needs="you" with nothing to show him is refused with the words to use', () => {
    const r = read('needs="you"')
    expect(r.cards).toHaveLength(0)
    expect(r.errors).toEqual([expect.stringContaining('where the thread stands')])
  })

  // 2026-12-30: one wrong word costs the line nothing else; the session is told the words to use, once.
  it.each([['needs="him" state="wip"', 'working', 'needs is you or nothing'], [`needs="nothing" ${ASK}`, 'needs', 'needs him'], ['state="open"', 'working', 'wip, snoozed, done']] as const)('%s is read as %s, with the words to use', (attrs, state, why) => {
    const r = read(attrs)
    expect([r.cards.map((c) => c.state), r.errors]).toEqual([[state], []])
    expect(r.left?.[0]?.error).toContain(why)
  })
})

describe('the status question\'s line says the same facts', () => {
  it.each([
    ['wip', 'working'], ['snoozed', 'waiting'], ['done', 'answered'], ['done, nothing for him', 'done'], ['**Done**', 'answered'],
    ['working', 'working'], ['waiting', 'waiting'], ['answered', 'answered'], ['someday', undefined],
  ])('%s reads as %s', (word, older) => { expect(statusLineState(word)).toBe(older) })
})

describe('until says when a snoozed line\'s wait ends', () => {
  it.each(['4h', '3d', '90m', '2026-12-25', '2026-12-25T09:00:00Z'])('%s is read and kept', (until) => {
    expect(card(`state="snoozed" until="${until}"`)).toMatchObject({ state: 'waiting', until })
    expect(card(`state="snoozed" needs="you" until="${until}"`)).toMatchObject({ update: true, aside: true, until })
  })
  it('on another state, a decision, or in words that are no time, the line comes back', () => {
    for (const attrs of ['state="wip" until="4h"', 'state="done" until="4h"', `state="snoozed" needs="you" until="4h" ${ASK}`]) expect(JSON.stringify(read(attrs)), attrs).toContain('when the wait ends')
    expect(JSON.stringify(read('state="snoozed" until="tomorrow"'))).toContain('a date or an ISO time')
  })
})
