/**
 * Where a long answer on the lighter card is cut, and what of a card no press reads that does not name it (web/src/components/org/
 * long-answer.ts; threads_light_card, 2026-12-27). The page itself is tests/e2e/browser/thread-light-long.spec.ts. Invented data.
 */
import { describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { LongAnswers, UNOPENED, cutOf, isToRead, isUnopened, kindsIn, moreWords, staysUnread, type Block } from '../../web/src/components/org/long-answer'
import { sweepAckOf, unopenedLeft } from '../../web/src/components/org/thread-sweep-frame'
import { holdsOf, leftIn } from '../../web/src/components/org/request-pieces'
import { status5Of } from '../../src/core/org/thread-status5'
import type { OrgThread } from '../../web/src/api/org-threads'
import type { CardBox } from '../../web/src/components/org/thread-card-boxes-model'

/** Blocks of so many lines each, 20 px a line. */
const blocks = (...list: Array<number | [number, Partial<Block>]>): Block[] => { let y = 0; return list.map((x) => { const [n, more] = typeof x === 'number' ? [x, {}] : x; y += n * 20; return { bottom: y, words: true, ...more } }) }
const cut = (...list: Parameters<typeof blocks>) => cutOf(blocks(...list), 0, 20)

describe('where an answer is cut', () => {
  it('after whole blocks: the first, and those that end within the first lines', () => {
    expect(cut(2, 6)).toMatchObject({ shown: 1, left: 6 })
    expect(cut(1, 1, 1, 6)).toMatchObject({ shown: 3, left: 6 })
    expect(cut(9, 6), 'a long first one is never cut in two').toMatchObject({ shown: 1, left: 6 })
  })
  it('stands whole with no place to cut, or with too little to leave out', () => {
    for (const x of [cut(40), cut(3, 3), cut(1, 1, 1)]) expect(x).toBeNull()
  })
  it('never right after words that lead to the next: they go with it, or it comes with them', () => {
    expect(cut([2, {}], [1, { leads: true }], [8, { kinds: ['a table'], words: false }], 2)).toMatchObject({ shown: 1, left: 11, has: ['a table'] })
    expect(cut([1, { leads: true, words: false }], 5, 9), 'a heading alone is no opening').toMatchObject({ shown: 2, left: 9 })
    expect(cut([1, { leads: true }], [5, { kinds: ['a list'], words: false }], 6)).toMatchObject({ shown: 2, left: 6, has: [] })
    expect(cut([1, { leads: true }], [6, { kinds: ['a list'], words: false }])).toBeNull()
  })
  it('one line alone has the paragraph after it with it: the answer may be in that', () => {
    expect(cut(1, 5, 9)).toMatchObject({ shown: 2, left: 9 })
    expect(cut(1, [6, { kinds: ['a table'], words: false }], 9)).toMatchObject({ shown: 1, left: 15 })
  })
  it('says how much is left, and what of it is no plain words', () => {
    expect(moreWords(cut(2, [5, { kinds: ['a list'], words: false }], [8, { kinds: ['a table'], words: false }], 1)!)).toBe('14 more lines \u00b7 a table, a list')
    expect(moreWords({ shown: 1, left: 5, has: [] })).toBe('5 more lines')
    expect(moreWords(cut(2, 9, [8, { kinds: ['code'], words: false }])!)).toBe('17 more lines, with code')
    expect(moreWords(cut(2, [9, { kinds: ['a picture', 'code'], words: false }], [8, { kinds: ['a table'], words: false }])!)).toBe('17 more lines, with code \u00b7 a table, a picture')
    expect(moreWords(cut([2, { kinds: ['code'], words: false }], 9)!), 'what stands in sight is not named').toBe('9 more lines')
    expect([staysUnread(1), staysUnread(2)]).toEqual(['1 long answer you have not opened stays unread', '2 long answers you have not opened stay unread'])
  })
})

describe('what a block holds', () => {
  const said = (html: string) => kindsIn(parseHTML(`<div>${html}</div>`).document.querySelector('div')!.firstElementChild as unknown as HTMLElement)
  it('code, a table and a picture wherever they stand in it; a word in code type is no code', () => {
    expect(said('<pre><code>ls</code></pre>')).toEqual(['code'])
    expect(said('<div class="code"><button>Copy</button><pre>ls</pre></div>')).toEqual(['code'])
    expect(said('<ol><li>First<pre>ls</pre><table></table></li></ol>')).toEqual(['a table', 'a list', 'code'])
    expect(said('<p>See <img src="x"></p>')).toEqual(['a picture'])
    expect(said('<p>Run <code>ls</code> once.</p>')).toEqual([])
  })
})

describe('which answers are cut', () => {
  const each = { status: 'read' as const, acks: [{ id: 'a', at: '1' }] }
  it('one he is to read, and none that asks him, was decided, is put aside or handled', () => {
    expect(isToRead({}, each, {})).toBe(true)
    for (const [e, p] of [[{ status: 'acknowledged', acks: [] }, {}], [{ status: 'wait', acks: [] }, {}], [{ status: 'decide', acks: [] }, {}], [{ ...each, ask: 'Which?' }, {}], [each, { asks: true }], [each, { decided: 'Which?' }], [each, { chose: {} }], [each, { over: 'taken back' }]] as const) expect(isToRead({}, e as never, p)).toBe(false)
    expect(isToRead({ closed: { by: 'you' } } as never, each, {})).toBe(false)
  })
  it('a card says of each whether he has opened it, and tells who asks only of those he has not', () => {
    const of = new LongAnswers('th-1'), told: number[] = []
    of.on(() => told.push(of.version))
    const off = of.say('rp-1', 'unopened')
    of.say('rp-2', 'whole')
    expect([[...of.unopened], [...of.whole], told]).toEqual([['rp-1'], ['rp-2'], [1]])
    off()
    expect([of.unopened.size, told]).toEqual([0, [1, 2]])
  })
})

describe('what a key for the whole card names', () => {
  const at = (min: number) => new Date(Date.UTC(2026, 0, 5, 8) + min * 60_000).toISOString()
  const reply = (n: number, min: number, text: string) => ({ id: `rp-${n}`, name: `A${n}`, at: at(min), filedAt: at(min), kind: 'answer', from: 'answer', placed: true, text })
  const base = { id: 'th-1', title: 'Bench', createdAt: at(0), updatedAt: at(9), state: 'answered', messages: [{ id: 'tm-1', at: at(1), text: 'Which wood?', via: 'chat', req: 1, round: 'A', readsNothing: true, answer: { text: 'The boards are cut.', at: at(4) }, replies: [reply(1, 2, 'Take cedar.\n\nThe long rest.'), reply(2, 4, 'The boards are cut.')] }] }
  const t = { ...base, status5: status5Of(base as never, Date.now()) } as unknown as OrgThread
  const box = { key: 'tm-1', ackId: 'tm-1', kind: 'answer', messages: [t.messages[0]!], text: 'The boards are cut.', at: at(4), ack: { id: 'tm-1', at: at(4) }, more: [{ kind: 'answer', text: 'Take cedar.\n\nThe long rest.', at: at(2) }] } as unknown as CardBox<OrgThread['messages'][number]>
  const none = () => false, words = (x: ReturnType<typeof holdsOf>) => x.left.map((a) => a.words ?? a.id)
  it('every answer he has not read; beside one he has not opened, the others by their own names and never their box\'s mark', () => {
    expect(words(holdsOf(t, box, none))).toEqual(expect.arrayContaining(['Take cedar.\n\nThe long rest.', 'The boards are cut.']))
    expect(words(holdsOf(t, box, none, new Set(['rp-1'])))).toEqual(['The boards are cut.'])
    expect(words(holdsOf(t, box, none, new Set(['rp-1', 'rp-2'])))).toEqual([])
    expect([leftIn(t, box, none), leftIn(t, box, none, new Set(['rp-1']))]).toEqual([2, 1])
  })
})

describe('Enter on a card with one answer left', () => {
  const card = (unopened: boolean) => parseHTML(`<div class="thread-light"><div class="org-request-response" data-needs-him=""><div class="light-opening" ${unopened ? `${UNOPENED}="rp-1"` : ''}></div><button data-testid="org-response-ack">Acknowledge</button></div></div>`).document.querySelector('.thread-light')! as unknown as Element
  it('presses its key where it stands whole or was opened', () => {
    expect(sweepAckOf(card(false))?.keys).toHaveLength(1)
    expect(unopenedLeft(card(false))).toBe(false)
  })
  it('never for a long one he has not opened, which it says', () => {
    const c = card(true)
    expect(isUnopened(c.querySelector('button')!)).toBe(true)
    expect(sweepAckOf(c)).toBeNull()
    expect(unopenedLeft(c)).toBe(true)
  })
})
