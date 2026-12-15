/**
 * An older chat card of a thread whose words a newer write replaced folds to one grey row once the newer
 * card is drawn below it with its end line (web/src/components/sessions/chat-card-fold.ts; 2026-12-15, the
 * user, paraphrased: why is the same card there twice; he answered on the older of two whole cards of one
 * decision). Only the newest card of a thread asks him anything. Each standing is placed; a guard fails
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
import { FOLDS, cardAsksOf, cardFolds, drawnAtOf, drawnCardsStore, newerCardDrawn, useNewerCardDrawn, type DrawnCard, type DrawnCards } from '../../web/src/components/sessions/chat-card-fold'
import { PART_FOOTS, UPDATED_WORDS, type PartFoot } from '../../web/src/components/sessions/chat-thread-card-model'

const { LightRowTail } = await import('../../web/src/components/sessions/chat-thread-card-light')

const SOURCES = join(__dirname, '../../web/src/components/sessions')
const read = (name: string) => readFileSync(join(SOURCES, name), 'utf8')
/** Every PartFoot, read from its source union, so a new standing is checked here the day it is added. */
function partFoots(): PartFoot[] {
  const union = /export type PartFoot = ([^;]+);/.exec(read('chat-thread-card-model.ts'))?.[1] ?? ''
  return [...union.matchAll(/'([a-z]+)'/g)].map((m) => m[1]! as PartFoot)
}

const BED = 'th-00000000fd01'
const HEDGE = 'th-00000000fd02'
const T0 = Date.parse('2026-12-15T19:10:36.000Z')
const T1 = Date.parse('2026-12-15T19:12:24.000Z')

describe('which standings fold under a newer card of their thread', () => {
  it('each PartFoot is placed, and none that is not one', () => {
    const values = partFoots()
    expect(values.length).toBeGreaterThan(0)
    expect(Object.keys(FOLDS).sort()).toEqual([...values].sort())
  })

  it('every standing whose foot points to newer words (Latest reply) folds; the others keep their card (class guard)', () => {
    for (const foot of partFoots()) {
      const look = PART_FOOTS[foot]
      const pointsNewer = look.kind === 'line' && look.link === 'latest'
      expect(FOLDS[foot], foot).toBe(pointsNewer)
    }
    expect(FOLDS.replaced && FOLDS.updated).toBe(true)
  })

  it('folds only with a newer card drawn and no Reply row of his open on it', () => {
    for (const foot of partFoots()) {
      expect(cardFolds(foot, false, false), `${foot}, nothing newer`).toBe(false)
      expect(cardFolds(foot, true, true), `${foot}, his Reply row open`).toBe(false)
      expect(cardFolds(foot, true, false), `${foot}, newer below`).toBe(FOLDS[foot])
    }
    // No standing yet (the row streams, its end line not come): never folded.
    expect(cardFolds(null, true, false)).toBe(false)
    expect(cardFolds(undefined, true, false)).toBe(false)
  })
})

describe('a card that is not its thread\'s newest asks nothing (guard)', () => {
  it('for every standing a newer card replaced: no state head, no Reply, no Acknowledge, its words only on open', () => {
    for (const foot of partFoots().filter((f) => FOLDS[f])) {
      expect(cardAsksOf(cardFolds(foot, true, false)), foot).toEqual({ head: false, reply: false, ack: false, words: 'on-open' })
    }
    // The newest card keeps every part.
    expect(cardAsksOf(false)).toEqual({ head: true, reply: true, ack: true, words: 'shown' })
  })

  it('the card draws its state head, its Reply and its box Acknowledge only through what it asks (cardAsksOf)', () => {
    const src = read('chat-thread-card.tsx')
    // The Reply key is read once, through asks; everywhere else the card draws `replyKey`.
    expect(src.match(/reply\.key/g)?.length).toBe(1)
    expect(src).toMatch(/const replyKey = asks\.reply \? reply\.key : null;/)
    // The state head (its word and dot) is drawn only where the card asks.
    for (const line of src.split('\n').filter((l) => l.includes('<ThreadState'))) expect(line, line.trim()).toMatch(/asks\.head &&/)
    // The box's Acknowledge is read once, through asks; the line's Acknowledge (its seen mark) too.
    expect(src).toMatch(/const boxAck = asks\.ack \? ack : null;/)
    expect(src).toMatch(/ack=\{markAck && asks\.ack \?/)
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

  it('a row with no time folds nothing and is never folded', () => {
    expect(newerCardDrawn([card(BED, T1)], { thread: BED, at: Number.NaN })).toBe(false)
    expect(newerCardDrawn([card(BED, Number.NaN)], { thread: BED, at: T0 })).toBe(false)
  })

  it('the store tells its listeners only on a change', () => {
    const s = drawnCardsStore()
    let heard = 0
    const off = s.subscribe(() => { heard++ })
    s.set('a', card(BED, T0))
    s.set('a', card(BED, T0))
    expect(heard).toBe(1)
    s.set('a', card(BED, T0, false))
    expect(heard).toBe(2)
    s.set('b', null)
    expect(heard).toBe(2)
    s.set('a', null)
    expect(heard).toBe(3)
    expect([...s.cards()]).toEqual([])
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
    expect([...store.cards()].length).toBe(1)
  })
})
