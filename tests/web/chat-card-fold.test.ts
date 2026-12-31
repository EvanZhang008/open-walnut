/**
 * An older chat card of a thread the user acknowledged folds to one grey row once a newer card of the thread that
 * says the same again is drawn below it with its end line (web/src/components/sessions/chat-card-fold.ts). What
 * is not acknowledged never folds, and a new reply that says something else folds nothing. A guard fails
 * when a card that is not its thread's newest would draw a state head, a Reply or an Acknowledge; the
 * hook is mounted for real (linkedom and the web app's own React), so the order cards register in, a
 * newer card still streaming and one leaving are read as the chat reads them. Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseHTML } from 'linkedom'
import { createElement as h, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.node.js'
import { foldsUnder, cardAsksOf, cardFolds, drawnAtOf, drawnCardsStore, newerCardDrawn, newerSpeaks, useNewerCardDrawn, type DrawnCard, type DrawnCards } from '../../web/src/components/sessions/chat-card-fold'
import { SEEN_UNDO_MS } from '../../src/core/org/card-seen'
import { UPDATED_WORDS, type PartFoot } from '../../web/src/components/sessions/chat-thread-card-model'

const { LightRowTail } = await import('../../web/src/components/sessions/chat-thread-card-light')

const SOURCES = join(__dirname, '../../web/src/components/sessions')
const read = (name: string) => readFileSync(join(SOURCES, name), 'utf8')
const BED = 'th-00000000fd01'
const HEDGE = 'th-00000000fd02'
const T0 = Date.parse('2026-01-05T10:00:00.000Z')
const T1 = Date.parse('2026-01-05T10:02:00.000Z')

describe('a card folds under a newer card of its thread', () => {
  it('folds only with a newer card drawn, no Reply row of his open on it and no press of his holding it', () => {
    expect(cardFolds(false, false), 'nothing newer').toBe(false)
    expect(cardFolds(true, true), 'held whole by something of his, now or before on this page').toBe(false)
    expect(cardFolds(true, false), 'newer below').toBe(true)
  })

  it('the card folds through foldsUnder alone, with the standing it draws (two cards of one decision can both stand at `ack`)', () => {
    const src = read('chat-thread-card.tsx')
    expect(src).toMatch(/const folded = cardFolds\(foldsUnder\(\{ ackedAt: mark\?\.by === HUMAN_BY \? mark\.at : null, words \}, cardsDrawn\.newer\), held \|\| stayedWhole\);/)
    // What asks or is held whole stays whole for as long as the page draws it.
    expect(src).toMatch(/const held = standing\?\.foot === 'ack' \|\| reply\.open \|\| pressHolds\(press, pressUndo\) \|\| replyStays \|\| reply\.waits/)
    expect(src).toMatch(/if \(held && !stayedWhole\) setStayedWhole\(true\);/)
    expect(read('chat-card-fold.ts')).not.toMatch(/FOLDS/)
  })
})

describe('only the user\'s Acknowledge folds a card, and only a duplicate', () => {
  const FIRST = 'The bed was watered twice.'
  const OPENED = T1 + 3_600_000
  const ACKED = new Date(OPENED - SEEN_UNDO_MS - 60_000).toISOString()
  const newer = (words: string): DrawnCard => ({ thread: BED, at: T1, closed: true, words })

  it('what he has not acknowledged never folds, the very same words again too', () => {
    expect(foldsUnder({ ackedAt: null, words: FIRST }, [newer(FIRST)], OPENED)).toBe(false)
    expect(foldsUnder({ ackedAt: null, words: FIRST }, [newer('One timer is off now.')], OPENED)).toBe(false)
  })

  it('acknowledged, it folds under the same words and under nothing else', () => {
    expect(foldsUnder({ ackedAt: ACKED, words: FIRST }, [newer(`${FIRST} `)], OPENED)).toBe(true)
    expect(foldsUnder({ ackedAt: ACKED, words: FIRST }, [newer('One timer is off now.')], OPENED)).toBe(false)
    expect(foldsUnder({ ackedAt: ACKED, words: FIRST }, [], OPENED)).toBe(false)
  })

  it('nothing folds while the page is open: neither a card he pressed there, nor one whose words come again there', () => {
    expect(foldsUnder({ ackedAt: new Date(OPENED + 1_000).toISOString(), words: FIRST }, [newer(FIRST)], OPENED)).toBe(false)
    // Pressed before a reload, its Undo still in reach when the page opened: whole till the next one.
    expect(foldsUnder({ ackedAt: new Date(OPENED - SEEN_UNDO_MS + 1_000).toISOString(), words: FIRST }, [newer(FIRST)], OPENED)).toBe(false)
    expect(foldsUnder({ ackedAt: ACKED, words: FIRST }, [{ ...newer(FIRST), at: OPENED + 1_000 }], OPENED)).toBe(false)
    expect(foldsUnder({ ackedAt: ACKED, words: FIRST }, [{ ...newer(FIRST), at: Number.POSITIVE_INFINITY }], OPENED)).toBe(false)
  })
})

describe('a card that is not its thread\'s newest asks nothing (guard)', () => {
  it('a folded card: no state head, no Reply, no Acknowledge, its words only on open', () => {
    expect(cardAsksOf(cardFolds(true, false))).toEqual({ head: false, reply: false, ack: false, words: 'on-open' })
    // The newest card keeps every part.
    expect(cardAsksOf(false)).toEqual({ head: true, reply: true, ack: true, words: 'shown' })
  })

  // Its thread asks one draw longer than the card says his answer: with no Reply in that draw the focus fell on the page, and what he typed on with was lost.
  it('a decision he just answered has its Reply in the same draw, though its thread asks still', () => {
    expect(cardAsksOf(false, true)).toMatchObject({ reply: false, ack: false })
    expect(cardAsksOf(false, true, true)).toMatchObject({ reply: true, ack: false })
    expect(cardAsksOf(true, true, true)).toMatchObject({ reply: false })
  })

  it('the card draws its state head, its Reply and its box Acknowledge only through what it asks (cardAsksOf)', () => {
    const src = read('chat-thread-card.tsx')
    // The Reply key is read once, through asks; everywhere else the card draws `cardReply`, in its foot or its decision's last row.
    expect(src.match(/reply\.key/g)?.length).toBe(1)
    expect(src).toMatch(/const cardReply = asks\.reply \? reply\.key : null;/)
    // The state head (its word and dot) is drawn only where the card asks.
    for (const line of src.split('\n').filter((l) => l.includes('<ThreadState'))) expect(line, line.trim()).toMatch(/asks\.head &&/)
    // The box's Acknowledge is read once, through asks; the line's Acknowledge (its seen mark) too.
    expect(src).toMatch(/const boxAck = asks\.ack && !bare \? ack : null;/)
    expect(src).toMatch(/const markKey = markAck && asks\.ack \?/)
    expect(src).not.toMatch(/\{\(ack \|\|/)
  })

  it('the folded row draws its title\'s neighbours only: "Updated" as its open key, Latest reply, no Reply, no Acknowledge', () => {
    const html = renderToStaticMarkup(h(LightRowTail, { words: UPDATED_WORDS, latest: { threadId: BED, onOpen: () => {} }, replyKey: null, fold: { open: false, onToggle: () => {} } }))
    expect(html).toContain('data-testid="chat-thread-card-fold-key"')
    expect(html).toContain('aria-expanded="false"')
    // The family's disclosure (controls/Disclosure.tsx), its label the word.
    expect(html).toContain('wn-disclosure')
    expect(html).toContain(`>${UPDATED_WORDS}</span>`)
    expect(html).toContain('data-testid="chat-thread-card-line-link"')
    expect(html).not.toContain('chat-thread-card-reply')
    expect(html).not.toContain('chat-thread-card-ack')
    expect(html).not.toContain('org-thread-state')
    const opened = renderToStaticMarkup(h(LightRowTail, { words: UPDATED_WORDS, latest: null, replyKey: null, fold: { open: true, onToggle: () => {} } }))
    expect(opened).toContain('aria-expanded="true"')
  })
})

describe('whether a newer card of the thread is drawn below', () => {
  const card = (thread: string, at: number, closed = true): DrawnCard => ({ thread, at, closed })

  it('a later card of the same thread with its end line: yes; an earlier one, another thread\'s, or one still without its end line: no', () => {
    expect(newerCardDrawn([card(BED, T0), card(BED, T1)], { thread: BED, at: T0 })).toBe(true)
    expect(newerCardDrawn([card(BED, T0), card(BED, T1)], { thread: BED, at: T1 })).toBe(false)
    expect(newerCardDrawn([card(BED, T0), card(HEDGE, T1)], { thread: BED, at: T0 })).toBe(false)
    expect(newerCardDrawn([card(BED, T0), card(BED, T1, false)], { thread: BED, at: T0 })).toBe(false)
  })

  it('a row still streaming stands below every saved row, its own time read as the client\'s never compared', () => {
    expect(drawnAtOf(new Date(T0).toISOString(), true)).toBe(Number.POSITIVE_INFINITY)
    expect(drawnAtOf(new Date(T1).toISOString(), false)).toBe(T1)
    expect(newerCardDrawn([card(BED, drawnAtOf(new Date(T0 - 60_000).toISOString(), true))], { thread: BED, at: T0 })).toBe(true)
  })
  // A reply that begins with a card of the thread must not take the choices off the card the user is reading before that reply is filed.
  it('one still being written leaves the question on the card that put it to him, unless it asks him itself', () => {
    const written = card(BED, Number.POSITIVE_INFINITY)
    expect(newerSpeaks([written], true)).toBe(false)
    expect(newerSpeaks([written], false), 'a card that asked nothing says what it said then').toBe(true)
    expect(newerSpeaks([{ ...written, ask: 'Which bed next?' }], true), 'it asks him itself').toBe(true)
    expect(newerSpeaks([card(BED, T1)], true), 'its reply is filed').toBe(true)
    // Saved, and the thread, which keeps its replies, does not hold this one yet: his answer is not there either.
    expect(newerSpeaks([card(BED, T1)], true, true)).toBe(false)
    expect(newerSpeaks([{ ...card(BED, T1), says: `${T1}|rp-0b1d00000002` }], true, true)).toBe(true)
  })

  it('a row with no time folds nothing and is never folded', () => {
    expect(newerCardDrawn([card(BED, T1)], { thread: BED, at: Number.NaN })).toBe(false)
    expect(newerCardDrawn([card(BED, Number.NaN)], { thread: BED, at: T0 })).toBe(false)
  })

  it('the store tells its listeners only on a change, and only those of the card\'s own thread', () => {
    const s = drawnCardsStore()
    let heard = 0
    let other = 0
    const off = s.subscribe(BED, () => { heard++ })
    s.subscribe(HEDGE, () => { other++ })
    s.set('a', card(BED, T0))
    s.set('a', card(BED, T0))
    expect(heard).toBe(1)
    s.set('a', card(BED, T0, false))
    expect(heard).toBe(2)
    s.set('b', null)
    expect(heard).toBe(2)
    // A card of another thread, and its words as they stream: no card of this thread hears it.
    s.set('h', { ...card(HEDGE, Number.POSITIVE_INFINITY, false), words: 'Trim the' })
    s.set('h', { ...card(HEDGE, Number.POSITIVE_INFINITY, false), words: 'Trim the hedge' })
    expect(heard).toBe(2)
    expect(other).toBe(2)
    expect(s.cards(BED)).toHaveLength(1)
    // A card that moves to another thread (a merge followed): both threads hear it.
    s.set('a', card(HEDGE, T0))
    expect(heard).toBe(3)
    expect(other).toBe(3)
    expect(s.cards(BED)).toEqual([])
    s.set('a', null)
    expect(other).toBe(4)
    off()
    s.set('a', card(BED, T0))
    expect(heard).toBe(3)
  })
})

describe('useNewerCardDrawn, mounted', () => {
  let root: { render: (n: unknown) => void; unmount: () => void } | null = null
  const seen = new Map<string, boolean[]>()
  const Probe = ({ store, id, c }: { store: DrawnCards; id: string; c: DrawnCard | null }) => {
    const newer = useNewerCardDrawn(store, id, c)
    seen.set(id, [...(seen.get(id) ?? []), newer])
    return null
  }
  const draw = async (store: DrawnCards, cards: Array<[string, DrawnCard | null]>) => {
    await act(async () => { root!.render(h('div', null, ...cards.map(([id, c]) => h(Probe, { key: id, store, id, c })))) })
  }
  const last = (id: string) => seen.get(id)?.at(-1)

  beforeAll(() => {
    const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
    const g = globalThis as unknown as Record<string, unknown>
    g.window = dom.window
    g.document = dom.document
    g.IS_REACT_ACT_ENVIRONMENT = true
  })
  beforeEach(() => {
    seen.clear()
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(async () => {
    if (root) { await act(async () => { root!.unmount() }); root = null }
    document.body.innerHTML = ''
  })

  it('two writes of one decision in two turns: the older card hears the newer one drawn below it in the same commit', async () => {
    const store = drawnCardsStore()
    await draw(store, [['old', { thread: BED, at: T0, closed: true }], ['new', { thread: BED, at: T1, closed: true }]])
    expect(last('old')).toBe(true)
    expect(last('new')).toBe(false)
  })

  it('while the newer card streams with no end line the older keeps its whole card; its end line folds it, once', async () => {
    const store = drawnCardsStore()
    await draw(store, [['old', { thread: BED, at: T0, closed: true }], ['live', { thread: BED, at: Number.POSITIVE_INFINITY, closed: false }]])
    expect(last('old')).toBe(false)
    await draw(store, [['old', { thread: BED, at: T0, closed: true }], ['live', { thread: BED, at: Number.POSITIVE_INFINITY, closed: true }]])
    expect(last('old')).toBe(true)
    // The streamed row hands over to its saved row (another card, the server's time): still folded, never whole again in between.
    const before = seen.get('old')!.length
    await draw(store, [['old', { thread: BED, at: T0, closed: true }], ['saved', { thread: BED, at: T1, closed: true }]])
    expect(seen.get('old')!.slice(before).every((x) => x)).toBe(true)
  })

  it('the newer card leaving the chat (its row windowed out) gives the older one its whole card back; a card of a thread not read here registers nothing', async () => {
    const store = drawnCardsStore()
    await draw(store, [['old', { thread: BED, at: T0, closed: true }], ['new', { thread: BED, at: T1, closed: true }]])
    expect(last('old')).toBe(true)
    await draw(store, [['old', { thread: BED, at: T0, closed: true }]])
    expect(last('old')).toBe(false)
    await draw(store, [['old', { thread: BED, at: T0, closed: true }], ['away', null]])
    expect(last('old')).toBe(false)
    expect(store.cards(BED).length).toBe(1)
  })
})
