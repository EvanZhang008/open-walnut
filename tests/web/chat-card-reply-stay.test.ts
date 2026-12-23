/**
 * A chat card he replied on keeps its place and its whole greyed look while his Reply's stay runs, even
 * once the answer's card of its thread is drawn below; his next press or key outside the card ends the
 * stay, and then it folds as an older card folds (web/src/components/sessions/chat-card-fold.ts
 * useReplyStay; the owner's rule 2026-12-18: one live card per thread, and a press never moves anything).
 * The hook is mounted for real (linkedom and the web app's own React). Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseHTML } from 'linkedom'
import { createElement as h, act, useRef } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { NO_REPLY_STAY, cardFolds, drawnCardsStore, endsStay, foldsUnder, replyHolds, replyStayOf, useReplyStay, useThreadCardsDrawn, type DrawnCard, type DrawnCards } from '../../web/src/components/sessions/chat-card-fold'

const BED = 'th-00000000fe01'
const T0 = Date.parse('2026-12-18T07:10:00.000Z')
const T1 = Date.parse('2026-12-18T07:14:00.000Z')
const ENTER_AT = '2026-12-18T07:12:00.000Z'
const WORDS = 'The bean row is staked; the canes lean a little to the east.'
// His Reply read the card's box: it holds nothing open for him, so by the fold rule alone it folds under a newer card.
const REPLIED: DrawnCard = { thread: BED, at: T0, closed: true, words: WORDS, standing: { answer: null, foot: 'missing' } }
const ANSWER: DrawnCard = { thread: BED, at: T1, closed: true, words: 'The canes were straightened on Saturday.', standing: { answer: null, foot: 'missing' } }

describe('his Reply\'s stay (pure)', () => {
  it('begins at his Enter, holds until ended, and a new Enter begins a new one', () => {
    expect(replyHolds(NO_REPLY_STAY), 'no Reply from the card on this page').toBe(false)
    const s = replyStayOf(NO_REPLY_STAY, ENTER_AT)
    expect(replyHolds(s)).toBe(true)
    // His words reach the stored thread: nothing is on its way any more, the stay holds all the same.
    expect(replyStayOf(s, null)).toBe(s)
    expect(replyHolds({ ...s, over: true })).toBe(false)
    expect(replyHolds(replyStayOf({ ...s, over: true }, '2026-12-18T07:20:00.000Z')), 'a second Reply from the card').toBe(true)
  })

  it('only an input outside the card ends it', () => {
    const dom = parseHTML('<!DOCTYPE html><html><body><section id="c"><button id="k"></button></section><p id="o"></p></body></html>')
    const card = dom.document.getElementById('c')
    expect(endsStay(card, dom.document.getElementById('k'))).toBe(false)
    expect(endsStay(card, dom.document.getElementById('o'))).toBe(true)
    expect(endsStay(null, dom.document.getElementById('o')), 'no card drawn').toBe(false)
  })

  it('the chat card holds its fold on the stay beside the press (wiring)', () => {
    const src = readFileSync(join(__dirname, '../../web/src/components/sessions/chat-thread-card.tsx'), 'utf8')
    expect(src).toMatch(/const replyStays = useReplyStay\(reply\.goingAt, cardRef\);/)
    expect(src).toMatch(/pressHolds\(press, pressUndo\) \|\| replyStays \|\| writing \|\| \(asksIt && \(decides \|\| decided\)\)\);/)
    expect(src).toMatch(/<section ref=\{cardRef\} className="chat-thread-card"/)
    expect(readFileSync(join(__dirname, '../../web/src/components/sessions/chat-card-reply.tsx'), 'utf8')).toMatch(/goingAt: going\?\.at \?\? null/)
  })
})

describe('useReplyStay, mounted', () => {
  let root: { render: (n: unknown) => void; unmount: () => void } | null = null
  let win: { Event: typeof Event } | null = null
  const folds = new Map<string, boolean>()
  const Card = ({ store, id, c, goingAt }: { store: DrawnCards; id: string; c: DrawnCard; goingAt: string | null }) => {
    const ref = useRef<HTMLElement>(null)
    const drawn = useThreadCardsDrawn(store, id, c)
    const stays = useReplyStay(goingAt, ref)
    const folded = cardFolds(foldsUnder({ standing: c.standing, light: false, words: c.words ?? '' }, drawn.newer), false, stays)
    folds.set(id, folded)
    return h('section', { ref, id }, h('button', { id: `${id}-key` }))
  }
  const draw = async (store: DrawnCards, cards: Array<[string, DrawnCard, string | null]>) => {
    await act(async () => { root!.render(h('div', null, ...cards.map(([id, c, goingAt]) => h(Card, { key: id, store, id, c, goingAt })), h('p', { id: 'elsewhere' }))) })
  }
  const press = async (id: string, type = 'pointerdown') => {
    await act(async () => { document.getElementById(id)!.dispatchEvent(new win!.Event(type, { bubbles: true })) })
  }

  beforeAll(() => {
    const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
    const g = globalThis as unknown as Record<string, unknown>
    g.window = dom.window
    g.document = dom.document
    g.IS_REACT_ACT_ENVIRONMENT = true
    win = dom.window as unknown as { Event: typeof Event }
  })
  beforeEach(() => {
    folds.clear()
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(async () => {
    if (root) { await act(async () => { root!.unmount() }); root = null }
    document.body.innerHTML = ''
  })

  it('the card he replied on is not folded while its stay runs, with the answer\'s card drawn below; his press outside it folds it', async () => {
    const store = drawnCardsStore()
    // His Enter on the card: his words on their way.
    await draw(store, [['replied', REPLIED, ENTER_AT]])
    // Taken and filed; the answer's card of the thread lands below.
    await draw(store, [['replied', REPLIED, null], ['answer', ANSWER, null]])
    expect(folds.get('replied'), 'held whole for the stay').toBe(false)
    expect(folds.get('answer')).toBe(false)
    // A press inside the card (its own key) is no input elsewhere: still held.
    await press('replied-key')
    expect(folds.get('replied')).toBe(false)
    // His next press outside the card ends the stay: it folds as an older card folds.
    await press('elsewhere')
    expect(folds.get('replied'), 'folded after the stay').toBe(true)
    // And stays folded.
    await press('elsewhere', 'keydown')
    expect(folds.get('replied')).toBe(true)
  })

  it('a key outside the card ends the stay too; a card drawn with no Reply from it on this page (a reload) folds at once', async () => {
    const store = drawnCardsStore()
    await draw(store, [['replied', REPLIED, ENTER_AT], ['answer', ANSWER, null]])
    expect(folds.get('replied')).toBe(false)
    await press('elsewhere', 'keydown')
    expect(folds.get('replied')).toBe(true)
    await act(async () => { root!.unmount() })
    folds.clear()
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await draw(drawnCardsStore(), [['replied', REPLIED, null], ['answer', ANSWER, null]])
    expect(folds.get('replied')).toBe(true)
  })
})
