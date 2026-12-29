/**
 * What he opened by hand in a Threads card and is not done with is there again after a reload of the page
 * (web/src/components/org/card-opens.ts), and only then: a card drawn again on the same page starts
 * folded, as it always did. Covered: what is written and when, what the next page's cards take, a
 * list still being read when the page reloads again, storage that refuses, that no part kept this way can
 * draw what he is done with (2026-12-29: grey messages he had opened stood open after every reload), and
 * that both kinds of card keep the parts that are his to go on with.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from '../../web/node_modules/react/index.js'
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.node.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CARD_OPENS_KEY, CARD_OPENS_MAX, cardOpenKey, cardOpens, parseOpens } from '../../web/src/components/org/card-opens'

function fakeStorage(start: Record<string, string> = {}) {
  const held = new Map(Object.entries(start))
  return {
    held,
    getItem: (k: string) => held.get(k) ?? null,
    setItem: (k: string, v: string) => { held.set(k, v) },
    removeItem: (k: string) => { held.delete(k) },
  }
}
const KEY = cardOpenKey('chat-pane/node-a', 'th-1', 'replies')
const NEW = cardOpenKey('chat-pane/node-a', 'th-1', 'unfolded')

describe('what was open is kept over a reload', () => {
  it('written as the page goes, taken by the same card on the next page, once', () => {
    const storage = fakeStorage()
    const page = cardOpens(() => storage)
    page.hold(KEY, () => true)
    page.hold(NEW, () => true)
    page.hold(cardOpenKey('chat-pane/node-a', 'th-2', 'replies'), () => false)
    expect(storage.held.size, 'nothing is written as he opens one').toBe(0)
    page.write()

    const next = cardOpens(() => storage)
    expect(next.left(KEY)).toBe(true)
    expect(next.left(NEW)).toBe(true)
    expect(next.left(cardOpenKey('chat-pane/node-a', 'th-2', 'replies'))).toBe(false)
    expect(next.left(cardOpenKey('org-rail/node-a', 'th-1', 'replies')), 'the same thread in another list is another card').toBe(false)
    // It is on the page now: gone and drawn again, it starts folded.
    const release = next.hold(KEY, () => true)
    release()
    expect(next.left(KEY)).toBe(false)
  })

  it('a card folded again, or gone from the page, is not written', () => {
    const storage = fakeStorage()
    const page = cardOpens(() => storage)
    let open = true
    page.hold(KEY, () => open)
    page.write()
    expect(storage.held.has(CARD_OPENS_KEY)).toBe(true)
    open = false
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
    expect(refusing.left(KEY)).toBe(false)
    // The pairs are what the build before 2026-12-29 wrote, the grey parts among them: none is taken.
    for (const raw of [null, '', 'x', '{}', '[1, null, "", ["a", true], ["b", "tm-7"]]']) expect(parseOpens(raw).size, String(raw)).toBe(0)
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

  it('in its first draw, and only in its own list', async () => {
    vi.stubGlobal('sessionStorage', fakeStorage({ [CARD_OPENS_KEY]: JSON.stringify([KEY]) }))
    vi.resetModules()
    const { CardListName, useKeptOpen } = await import('../../web/src/components/org/card-opens')
    function Card() {
      const [replies] = useKeptOpen('th-1', 'replies')
      const [unfolded] = useKeptOpen('th-1', 'unfolded')
      return createElement('p', null, JSON.stringify([replies, unfolded]))
    }
    const drawIn = (list: string) => renderToStaticMarkup(createElement(CardListName.Provider, { value: list }, createElement(Card)))
    expect(drawIn('chat-pane/node-a')).toBe('<p>[true,false]</p>')
    expect(drawIn('org-rail/node-a')).toBe('<p>[false,false]</p>')
  })
})

/** Every part of a card kept open over a reload, and why it can never draw what he is done with (grey). A part that can is plain useState. */
const NEVER_GREY: Record<string, string> = {
  replies: 'the reply field: it draws what he writes, and no message of the thread',
  unfolded: 'the answers he has not seen: one he is done with leaves that list, and with none left it is not drawn',
}

describe('only what he is not done with is kept', () => {
  const web = join(__dirname, '../../web/src')
  const read = (f: string) => readFileSync(join(web, 'components/org', f), 'utf8')

  it('no part that can draw what he is done with is kept over a reload', () => {
    const calls = (readdirSync(web, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !f.endsWith('card-opens.ts'))
      .flatMap((f) => readFileSync(join(web, f), 'utf8').split('\n').flatMap((line, i) => [...line.matchAll(/\buseKeptOpen\s*[<(](?:[^'\n]*?,\s*'([^']*)')?/g)].map((m) => ({ at: `${f}:${i + 1}`, part: m[1] ?? 'not said in words' }))))
    expect(calls.length, 'the calls are found').toBeGreaterThan(0)
    expect(calls.filter((c) => !(c.part in NEVER_GREY)), 'a part kept over a reload comes back open: name it in NEVER_GREY with why it never draws what he is done with, or make it useOpenTillHeLeaves').toEqual([])
    expect(Object.keys(NEVER_GREY).filter((part) => !calls.some((c) => c.part === part)), 'a reason for a part no card keeps').toEqual([])
  })

  it.each([
    ['OrgThreads.tsx', ['unfolded', 'replies'], ['openAt'], ['open', 'copyOpen', 'earlierOpen']],
    ['PoppedThreadCard.tsx', ['replies'], [], ['earlierOpen']],
  ])('%s: what he goes on with is kept, what he looks back at is not', (file, kept, plain, shuts) => {
    const source = read(file)
    for (const part of kept) expect(new RegExp(`useKeptOpen\\([^,]+, '${part}'\\)`).test(source), part).toBe(true)
    for (const state of plain) expect(new RegExp(`\\[${state}, set\\w+\\] = useState`).test(source), state).toBe(true)
    // Each can hold what he is done with: it shuts as he leaves the page, the window hidden too (open-till-he-leaves.ts).
    for (const state of shuts) expect(new RegExp(`\\[${state}, set\\w+\\] = useOpenTillHeLeaves\\(`).test(source), state).toBe(true)
  })

  it('the list names itself to its cards', () => {
    expect(read('OrgThreads.tsx')).toContain('<CardListName.Provider value={listKeyOf(')
  })
})
