/**
 * What he opened by hand in a Threads card is there again after a reload of the page
 * (web/src/components/org/card-opens.ts), and only then: a card drawn again on the same page starts
 * folded, as it always did. Covered: what is written and when, what the next page's cards take, a
 * list still being read when the page reloads again, storage that refuses, and that both kinds of
 * card keep every one of their opens this way.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from '../../web/node_modules/react/index.js'
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.node.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CARD_OPENS_KEY, CARD_OPENS_MAX, cardOpenKey, cardOpens, parseOpens, type Opened } from '../../web/src/components/org/card-opens'

function fakeStorage(start: Record<string, string> = {}) {
  const held = new Map(Object.entries(start))
  return {
    held,
    getItem: (k: string) => held.get(k) ?? null,
    setItem: (k: string, v: string) => { held.set(k, v) },
    removeItem: (k: string) => { held.delete(k) },
  }
}
const KEY = cardOpenKey('chat-pane/node-a', 'th-1', 'open')
const AT = cardOpenKey('chat-pane/node-a', 'th-1', 'at')

describe('what was open is kept over a reload', () => {
  it('written as the page goes, taken by the same card on the next page, once', () => {
    const storage = fakeStorage()
    const page = cardOpens(() => storage)
    page.hold(KEY, () => true)
    page.hold(AT, () => 'tm-7')
    page.hold(cardOpenKey('chat-pane/node-a', 'th-2', 'open'), () => null)
    expect(storage.held.size, 'nothing is written as he opens one').toBe(0)
    page.write()

    const next = cardOpens(() => storage)
    expect(next.left(KEY)).toBe(true)
    expect(next.left(AT)).toBe('tm-7')
    expect(next.left(cardOpenKey('chat-pane/node-a', 'th-2', 'open'))).toBeUndefined()
    expect(next.left(cardOpenKey('org-rail/node-a', 'th-1', 'open')), 'the same thread in another list is another card').toBeUndefined()
    // It is on the page now: gone and drawn again, it starts folded.
    const release = next.hold(KEY, () => true)
    release()
    expect(next.left(KEY)).toBeUndefined()
  })

  it('a card folded again, or gone from the page, is not written', () => {
    const storage = fakeStorage()
    const page = cardOpens(() => storage)
    let open: Opened | null = true
    page.hold(KEY, () => open)
    page.write()
    expect(storage.held.has(CARD_OPENS_KEY)).toBe(true)
    open = null
    page.write()
    expect(storage.held.has(CARD_OPENS_KEY)).toBe(false)
  })

  it('a reload before the list is read keeps what no card has taken yet', () => {
    const storage = fakeStorage()
    const first = cardOpens(() => storage)
    first.hold(KEY, () => true)
    first.write()
    const second = cardOpens(() => storage)
    second.write()
    expect(cardOpens(() => storage).left(KEY)).toBe(true)
  })

  it('storage that throws or holds something else opens nothing and breaks nothing', () => {
    const refusing = cardOpens(() => { throw new Error('storage is off') })
    refusing.hold(KEY, () => true)
    expect(() => refusing.write()).not.toThrow()
    expect(refusing.left(KEY)).toBeUndefined()
    for (const raw of [null, '', 'x', '{}', '[1, null, ["a"], [2, true], ["b", false], ["c", ""]]']) expect(parseOpens(raw).size, String(raw)).toBe(0)
  })

  it('keeps the last ones only', () => {
    const storage = fakeStorage()
    const page = cardOpens(() => storage)
    for (let i = 0; i < CARD_OPENS_MAX + 5; i++) page.hold(`k${i}`, () => true)
    page.write()
    const kept = parseOpens(storage.held.get(CARD_OPENS_KEY)!)
    expect(kept.size).toBe(CARD_OPENS_MAX)
    expect(kept.has('k0')).toBe(false)
    expect(kept.has(`k${CARD_OPENS_MAX + 4}`)).toBe(true)
  })
})

describe('a card draws what the page before had open', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

  it('in its first draw, marked as come back, and only in its own list', async () => {
    vi.stubGlobal('sessionStorage', fakeStorage({ [CARD_OPENS_KEY]: JSON.stringify([[KEY, true], [AT, 'tm-7']]) }))
    vi.resetModules()
    const { CardListName, useKeptOpen } = await import('../../web/src/components/org/card-opens')
    function Card() {
      const [open, , back] = useKeptOpen('th-1', 'open', false)
      const [at] = useKeptOpen<string | null>('th-1', 'at', null)
      return createElement('p', null, JSON.stringify([open, back, at]))
    }
    const drawIn = (list: string) => renderToStaticMarkup(createElement(CardListName.Provider, { value: list }, createElement(Card))).replace(/&quot;/g, '"')
    expect(drawIn('chat-pane/node-a')).toBe('<p>[true,true,"tm-7"]</p>')
    expect(drawIn('org-rail/node-a')).toBe('<p>[false,false,null]</p>')
  })
})

describe('every open of a card is kept this way', () => {
  const read = (f: string) => readFileSync(join(__dirname, '../../web/src/components/org', f), 'utf8')
  // The class: a card's own "opened by hand" state in useState is lost by a reload.
  it.each([
    ['OrgThreads.tsx', ['open', 'at', 'unfolded', 'copy', 'replies', 'earlier']],
    ['PoppedThreadCard.tsx', ['replies', 'earlier']],
  ])('%s', (file, parts) => {
    const source = read(file)
    for (const part of parts) expect(source, part).toMatch(new RegExp(`useKeptOpen(<[^>]*>)?\\([^,]+, '${part}'`))
    expect(source.match(/\[(open|openAt|unfolded|copyOpen|replies|earlierOpen), set\w+\] = useState/g)).toBeNull()
  })

  it('the list names itself to its cards, and a card come back open does not scroll the list', () => {
    const source = read('OrgThreads.tsx')
    expect(source).toContain('<CardListName.Provider value={listKeyOf(')
    expect(source).toContain('useOpenAtNewest(conversationRef, open && !(openBack && inList), openAt)')
  })
})
