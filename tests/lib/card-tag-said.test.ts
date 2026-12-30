/**
 * A card line's word on its reply (src/lib/card-tag.ts, read with
 * CardReadOptions `said`): `continues` names the requests of his the reply is for, `replaces` the
 * request whose answer it corrects (and the reply there). Only their form is read here; whether each
 * number is a request of the thread is the store's check. With the switch off both are refused in
 * the words a line was refused before the switch existed, and the line goes to the status question
 * as any line that cannot be read (scenario C11). `state="update"` likewise: read as working with
 * `update` set when on, refused in today's words when off. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { CONTINUES_MAX, readCardTags } from '../../src/lib/card-tag.js'
import { ASKS_MAX, REQUEST_ABOUT_MAX } from '../../src/lib/card-said-places.js'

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
    for (const state of ['working', 'waiting', 'answered', 'done'] as const) expect(on(`state="${state}" continues="#3"`).cards[0]).toMatchObject({ state: state === 'done' ? 'answered' : state, continues: [3] })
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
    expect(read.errors[0]).toBe(`${BED}: replaces corrects a reply: give state="done", or needs="you" when the work goes on`)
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

  it('state="update" keeps working\'s rules: no decision fields; words of his may answer the decision that waits there', () => {
    expect(on('state="update" ask="Plant now?"').errors[0]).toBe(`${BED}: ask go with needs="you" only`)
    expect(on('state="update" words="bed three"')).toMatchObject({ errors: [], cards: [{ state: 'working', words: 'bed three' }] })
  })

  it('a state that is none names update among the states there are', () => {
    expect(on('state="planted"').errors).toEqual([`${BED}: state is wip, snoozed, done, not "planted"`])
  })

  it('a merge goes alone: continues beside it is refused as any other attribute is', () => {
    const read = on('merge="th-0f9e8d7c6b5a" continues="#3"')
    expect(read.cards).toEqual([])
    expect(read.errors[0]).toContain('merge goes alone')
  })

  it('same names his messages that ask one question, or none to take that off, on every state', () => {
    const same = (attrs: string) => readCardTags(line(attrs), { said: true, request: true })
    for (const [v, want] of [['#57', [57]], ['#56, #57 #57', [56, 57]], ['', []], [' ', []], ['none', []]] as const) {
      expect(same(`state="answered" same="${v}"`).cards, v).toEqual([{ thread: BED, state: 'answered', same: want }])
    }
    for (const state of ['working', 'waiting', 'done', 'update'] as const) expect(same(`state="${state}" same="#3"`).cards[0]).toMatchObject({ same: [3] })
    expect(same('state="needs" ask="Plant them now?" same="#3" continues="#2"').cards[0]).toMatchObject({ state: 'needs', same: [3], continues: [2] })
    // Extra words never cost the line its reply: a form nothing can read is left out, past the most the rest are.
    for (const v of ['57', '#0', 'the tulip one', '#5x']) expect(same(`state="answered" same="${v}"`), v).toMatchObject({ cards: [{ thread: BED, state: 'answered' }], errors: [] })
    expect(same(`state="answered" same="${Array.from({ length: CONTINUES_MAX + 1 }, (_, i) => `#${i + 1}`).join(' ')}"`).cards[0]!.same).toHaveLength(CONTINUES_MAX)
    expect(same('merge="th-0f9e8d7c6b5a" same="#3"').errors[0]).toContain('merge goes alone')
    // Its own switch: `said` not handed in, it is no attribute, and the line is refused as one naming any unknown word.
    expect(on('state="answered" same="#3"').errors[0]).toMatch(/^"same" is no attribute of a card line/)
  })

  it('follows names one message of his, or none; asks is one plain line, cut at a word', () => {
    const read = (attrs: string) => readCardTags(line(attrs), { said: true, request: true })
    expect(read('state="answered" follows="#57" asks=" How deep?  "').cards).toEqual([{ thread: BED, state: 'answered', follows: [57], asks: 'How deep?' }])
    for (const v of ['', 'none']) expect(read(`state="working" follows="${v}"`).cards[0], v).toMatchObject({ follows: [] })
    expect(read('state="answered" asks=" "').cards).toEqual([{ thread: BED, state: 'answered' }])
    expect(read('state="answered" follows="#1 #2"').cards[0]).toMatchObject({ follows: [1] })
    expect(read('state="answered" follows="57"')).toMatchObject({ cards: [{ thread: BED, state: 'answered' }], errors: [] })
    const long = read(`state="answered" asks="${'How deep do they go '.repeat(20)}"`).cards[0]!.asks!
    expect([...long].length).toBeLessThanOrEqual(ASKS_MAX)
    expect(long).toMatch(/(How|deep|do|they|go)\u2026$/)
    for (const attr of ['follows="#3"', 'asks="How deep?"']) expect(on(`state="answered" ${attr}`).errors[0], attr).toMatch(/is no attribute of a card line/)
  })

  it('request= names the Request its title and about are for; a title with none is the thread\'s, as with the switch off', () => {
    const read = (attrs: string) => readCardTags(line(attrs), { said: true, request: true }).cards[0]
    expect(read('state="answered" request="new" title=" Tulip  depth " about="How deep, for the wall bed"')).toEqual({ thread: BED, state: 'answered', request: 'new', requestTitle: 'Tulip depth', requestAbout: 'How deep, for the wall bed' })
    expect(read('state="answered" continues="#7" request="#7" title="Tulip depth"')).toEqual({ thread: BED, state: 'answered', continues: [7], request: 7, requestTitle: 'Tulip depth' })
    expect(read('state="needs" ask="Plant now?" request="new" title="Tulip depth"')).toMatchObject({ state: 'needs', request: 'new', requestTitle: 'Tulip depth' })
    expect(read('state="answered" request="seven" title="Tulip depth"'), 'no form of it: its title is no thread\'s either').toEqual({ thread: BED, state: 'answered', request: 0, requestTitle: 'Tulip depth' })
    expect(read('state="answered" continues="#7" title="Bulbs"')).toEqual({ thread: BED, state: 'answered', continues: [7], title: 'Bulbs' })
    expect(read('state="answered" title="Bulbs" asks="How deep?"')).toEqual({ thread: BED, state: 'answered', title: 'Bulbs', asks: 'How deep?' })
    expect(read('state="answered" request="new" title="The hose" apart="another matter"'), 'it names the thread it opens too').toEqual({ thread: BED, state: 'answered', request: 'new', requestTitle: 'The hose', title: 'The hose', apart: 'another matter' })
    expect([...read(`state="answered" request="new" title="x" about="${'how deep they go '.repeat(30)}"`)!.requestAbout!].length).toBeLessThanOrEqual(REQUEST_ABOUT_MAX)
    expect(on('state="answered" title="Bulbs"').cards[0]).toEqual({ thread: BED, state: 'answered', title: 'Bulbs' })
    expect(on('state="answered" request="new"').errors[0]).toMatch(/^"request" is no attribute of a card line/)
    expect(on('state="answered" about="How deep"').errors[0]).toMatch(/^"about" is no attribute of a card line/)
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
    expect(read.errors).toEqual([`${BED}: state is wip, snoozed, done, not "update"`])
    expect(read.cards).toEqual([])
    expect(read.unread).toEqual([{ thread: BED, needs: false, error: read.errors[0] }])
    // Under every other switch too: only `said` reads it.
    expect(readCardTags(line('state="update"'), { under: true, reply: true }).errors).toEqual(read.errors)
  })

  it('the list of attributes a refusal names is the one of before the switch', () => {
    const err = readCardTags(line('state="answered" mulch="deep"')).errors[0]!
    expect(err).toBe('"mulch" is no attribute of a card line (thread, state, needs, until, title, summary, merge, seen, ask, options, kind, why, since, decision, covers, words, apart, react, owed)')
  })
})

it('request= with a number or an id is read as continues=, marked as such, with a title for that Request beside it; "new" stays a word of its own', () => {
  const on = { said: true, request: true } as const, read = (more: string) => { const r = readCardTags(line(`state="answered" ${more}`), on); return [r.cards[0], r.errors] as const }
  for (const v of ['#57', 'tm-0a1b2c3d4e5f', '#56 #57']) {
    const [card, errors] = read(`request="${v}"`), [was, none] = read(`continues="${v}"`)
    expect([card, errors]).toEqual([{ ...was, viaRequest: true }, none])
  }
  expect(read('request="#57" title="Mend the hose"')[0]).toMatchObject({ continues: [57], viaRequest: true, request: 57, requestTitle: 'Mend the hose' })
  // No form that names a message: the line is kept, and the note says so.
  expect(read('request="57"')[0]).toMatchObject({ request: 0 })
  expect(read('request="new" title="Mend the hose"')[0]).toMatchObject({ request: 'new' })
  expect(read('request="new" title="Mend the hose"')[0]).not.toHaveProperty('continues')
  expect(read('continues="#56" request="#57"')[0]).toMatchObject({ continues: [56], request: 57 })
})
