/**
 * A card line's word on its reply (experiment threads_reply_said; src/lib/card-tag.ts, read with
 * CardReadOptions `said`): `continues` names the requests of his the reply is for, `replaces` the
 * request whose answer it corrects (and the reply there). Only their form is read here; whether each
 * number is a request of the thread is the store's check. With the switch off both are refused in
 * the words a line was refused before the switch existed, and the line goes to the status question
 * as any line that cannot be read (scenario C11). `state="update"` likewise: read as working with
 * `update` set when on, refused in today's words when off. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { CONTINUES_MAX, readCardTags } from '../../src/lib/card-tag.js'

const BED = 'th-1a2b3c4d5e6f'
const WORDS = 'The bulbs go 15 cm deep.'
const line = (attrs: string) => `${WORDS}\n\n<walnut-card thread="${BED}" ${attrs}/>`
const on = (attrs: string) => readCardTags(line(attrs), { said: true })

describe('with the switch on', () => {
  it.each([
    ['continues="#57"', { continues: [57] }],
    ['continues="#56 #57"', { continues: [56, 57] }],
    ['continues="#56, #57 #57"', { continues: [56, 57] }],
    ['replaces="#57"', { replaces: { req: 57 } }],
    ['replaces="#57 A2"', { replaces: { req: 57, name: 'A2' } }],
    ['continues="#12" replaces="#12 B3"', { continues: [12], replaces: { req: 12, name: 'B3' } }],
  ])('%s is read', (attrs, want) => {
    const read = on(`state="answered" ${attrs}`)
    expect(read.errors).toEqual([])
    expect(read.cards).toEqual([{ thread: BED, state: 'answered', ...want }])
  })

  it('continues rides every state, a decision too', () => {
    for (const state of ['working', 'waiting', 'answered', 'done'] as const) expect(on(`state="${state}" continues="#3"`).cards[0]).toMatchObject({ state, continues: [3] })
    expect(on('state="needs" ask="Plant them now?" continues="#3"').cards[0]).toMatchObject({ state: 'needs', continues: [3] })
  })

  it.each([
    ['continues="57"', 'continues names his requests by number'],
    ['continues=""', 'continues names his requests by number'],
    ['continues="#0"', 'continues names his requests by number'],
    ['continues="#5x"', 'continues names his requests by number'],
    [`continues="${Array.from({ length: CONTINUES_MAX + 1 }, (_, i) => `#${i + 1}`).join(' ')}"`, `at most ${CONTINUES_MAX} requests`],
    ['replaces="A2"', 'replaces names one request'],
    ['replaces="#57 a2"', 'replaces names one request'],
    ['replaces="#57 A2 B3"', 'replaces names one request'],
    ['replaces="#56 #57"', 'replaces names one request'],
  ])('%s is refused, naming the form', (attrs, says) => {
    const read = on(`state="answered" ${attrs}`)
    expect(read.cards).toEqual([])
    expect(read.errors).toHaveLength(1)
    expect(read.errors[0]).toContain(says)
    expect(read.unread).toEqual([{ thread: BED, needs: false, error: read.errors[0] }])
  })

  it.each(['working', 'waiting'] as const)('replaces never goes with %s: holding words correct nothing', (state) => {
    const read = on(`state="${state}" replaces="#57"`)
    expect(read.cards).toEqual([])
    expect(read.errors[0]).toBe(`${BED}: replaces goes with state="answered", "done" or "update" (the reply it corrects), not "${state}"`)
  })

  it('replaces never goes with a decision: a decision is asked again with decision="same|new"', () => {
    const read = on('state="needs" ask="Plant them now?" replaces="#57"')
    expect(read.cards).toEqual([])
    expect(read.unread).toEqual([{ thread: BED, needs: true, error: read.errors[0] }])
  })

  it('state="update" is read as working, the word kept as `update`: no reader meets a state it does not know', () => {
    expect(on('state="update"')).toMatchObject({ errors: [], cards: [{ thread: BED, state: 'working', update: true }] })
    expect(on('state="update" summary="Bed 3 planted." continues="#4"').cards).toEqual([{ thread: BED, state: 'working', update: true, summary: 'Bed 3 planted.', continues: [4] }])
    // A correction may be news too.
    expect(on('state="update" replaces="#4 A1"').cards).toEqual([{ thread: BED, state: 'working', update: true, replaces: { req: 4, name: 'A1' } }])
    // The other lines carry no `update` at all.
    for (const state of ['working', 'waiting', 'answered', 'done'] as const) expect(on(`state="${state}"`).cards[0]).not.toHaveProperty('update')
  })

  it('state="update" keeps working\'s rules: no decision fields, no words of his', () => {
    expect(on('state="update" ask="Plant now?"').errors[0]).toBe(`${BED}: ask go with state="needs" only`)
    expect(on('state="update" words="close it"').errors[0]).toContain('words="..." quotes him asking to close the thread')
  })

  it('a state that is none names update among the states there are', () => {
    expect(on('state="planted"').errors).toEqual([`${BED}: state is working, waiting, answered, done, needs, update, not "planted"`])
  })

  it('a merge goes alone: continues beside it is refused as any other attribute is', () => {
    const read = on('merge="th-0f9e8d7c6b5a" continues="#3"')
    expect(read.cards).toEqual([])
    expect(read.errors[0]).toContain('merge goes alone')
  })

  it('a line that says neither reads exactly as with the switch off', () => {
    for (const attrs of ['state="answered"', 'state="working" summary="Digging bed 3"', 'state="needs" ask="Oak or larch?" options="Oak; Larch"']) {
      expect(on(attrs)).toEqual(readCardTags(line(attrs)))
    }
  })
})

describe('with the switch off (C11)', () => {
  it.each(['continues="#57"', 'replaces="#57"'])('%s is refused in the words of before the switch, and the status question asks', (attrs) => {
    const read = readCardTags(line(`state="answered" ${attrs}`))
    const name = attrs.slice(0, attrs.indexOf('='))
    // The same words any attribute that is none gets, with the same list of the ones there are.
    const unknown = readCardTags(line('state="answered" mulch="#57"')).errors[0]!
    expect(read.errors).toEqual([unknown.replace('"mulch"', `"${name}"`)])
    const list = read.errors[0]!.slice(read.errors[0]!.indexOf('('))
    expect(list).not.toContain('continues')
    expect(list).not.toContain('replaces')
    expect(read.cards).toEqual([])
    // Not read: the thread it names goes to the status question, as before.
    expect(read.unread).toEqual([{ thread: BED, needs: false, error: read.errors[0] }])
  })

  it('state="update" is refused in the words of before the switch, and the status question asks', () => {
    const read = readCardTags(line('state="update"'))
    expect(read.errors).toEqual([`${BED}: state is working, waiting, answered, done, needs, not "update"`])
    expect(read.cards).toEqual([])
    expect(read.unread).toEqual([{ thread: BED, needs: false, error: read.errors[0] }])
    // Under every other switch too: only `said` reads it.
    expect(readCardTags(line('state="update"'), { under: true, reply: true }).errors).toEqual(read.errors)
  })

  it('the list of attributes a refusal names is the one of before the switch', () => {
    const err = readCardTags(line('state="answered" mulch="deep"')).errors[0]!
    expect(err).toBe('"mulch" is no attribute of a card line (thread, state, title, summary, merge, seen, ask, options, kind, why, since, decision, words, apart)')
  })
})
