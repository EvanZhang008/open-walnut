/**
 * The composer's own lines around the landing rules, run in the real ChatInput.
 *
 * web/src/utils/dictation-landing.ts holds the rules as pure functions, and
 * tests/web/dictation-landing.test.ts runs those. Between them and the box are a few lines of
 * the composer (wordsLeaveBox, landHeld, inputSaid, boxLeft, replaceBox, putDictation), and the
 * 2026-12-18 review found its defects there:
 *
 *   - Interrupt & send and Save for later went without the words that waited for an input
 *     method, which then landed in the emptied box; Send wrote them under the composition.
 *   - A compositionend that was never heard left the composer "composing" for good: every later
 *     draft dropped, every final words waiting until a send.
 *   - The Schedule prompt of the + menu had no test that pressed it: the browser scenarios open
 *     a task's session, whose + menu shows that task's "Add a trigger" row in its place.
 *
 * And the review of that fix:
 *
 *   - A second take spoken while one word was typed landed in front of the first take's words.
 *   - The whole window losing the focus landed the words under an input method's open letters,
 *     and so did a landing asked for before a composition the composer had not heard start.
 *   - A leaving that waited for a composition went through its gate though a press already
 *     waited there for the mic (and cancelled it), or at another gate (and took its place).
 *
 * The real ChatInput and its real send gates (useSendAfterDictation), mounted by react-dom on a
 * linkedom document. The mic is a stand-in whose callbacks the test calls as the speech hook
 * does; the box is linkedom's textarea with a caret (helpers/composer-box.ts), and an input
 * event the page sends itself reaches the box's onChange as an engine's would.
 *
 * Non-ASCII test data is written as escapes: \u4f60\u597d is the two Chinese characters a
 * pinyin input method commits for the letters "nihao".
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { giveTextareasASelection } from './helpers/composer-box'

const shim = vi.hoisted(() => {
  class StorageShim {
    #m = new Map<string, string>()
    getItem(k: string) { return this.#m.has(k) ? this.#m.get(k)! : null }
    setItem(k: string, v: string) { this.#m.set(k, String(v)) }
    removeItem(k: string) { this.#m.delete(k) }
    clear() { this.#m.clear() }
    key(i: number) { return [...this.#m.keys()][i] ?? null }
    get length() { return this.#m.size }
  }
  const g = globalThis as unknown as Record<string, unknown>
  Object.defineProperty(g, 'Storage', { value: StorageShim, configurable: true, writable: true })
  const storage = new StorageShim()
  Object.defineProperty(g, 'localStorage', { value: storage, configurable: true, writable: true })
  return { storage: storage as unknown as Storage }
})

vi.mock('@/api/client', () => ({
  apiGet: vi.fn(async (p: string) => (p === '/api/drafts' ? { drafts: {} } : {})),
  apiPut: vi.fn(async () => ({})),
  apiPost: vi.fn(async () => ({})),
}))
vi.mock('@/api/ws', () => ({
  wsClient: new Proxy({}, { get: (_t, prop) => (prop === 'state' ? 'connected' : prop === 'sendRpc' ? async () => ({}) : () => () => {}) }),
}))

const mic = vi.hoisted(() => ({ props: null as null | Record<string, (...a: unknown[]) => unknown> }))
vi.mock('../../web/src/components/common/MicButton', () => ({
  MicButton: (p: Record<string, (...a: unknown[]) => unknown>) => { mic.props = p; return null },
}))
vi.mock('../../web/src/components/chat/MentionPalette', () => ({ MentionPalette: () => null }))
vi.mock('../../web/src/components/chat/FileMentionPopup', () => ({ FileMentionPopup: () => null }))
vi.mock('../../web/src/components/chat/CommandPalette', () => ({ CommandPalette: () => null }))
vi.mock('@/commands/index', () => ({ searchCommands: () => [], getCommand: () => undefined }))
vi.mock('@/hooks/useChat', () => ({ MAX_QUEUE_SIZE: 10 }))

import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot, type Root } from '../../web/node_modules/react-dom/client.js'
import { ChatInput } from '../../web/src/components/chat/ChatInput'
import { initDraftSync } from '../../web/src/utils/drafts'
import { wrapLocalStorageWrites } from '../../web/src/utils/ui-prefs-sync'

const CHARACTERS = '\u4f60\u597d'

type Handlers = Record<string, (...args: unknown[]) => unknown>

function reactProps(node: Element): Handlers {
  const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'))
  if (!key) throw new Error('no React props on the node')
  return (node as unknown as Record<string, Handlers>)[key]!
}

let doc: Document
/** The element that has the focus (linkedom has none). */
let focused: Element | null = null
/** The window is in front (document.hasFocus; linkedom has none). */
let windowInFront = true

beforeAll(async () => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  giveTextareasASelection(dom.document)
  // An input event the page sends itself (the + menu's shortcuts and its Schedule prompt do,
  // after setRangeText) reaches the box's onChange, as it does in an engine.
  const box = Object.getPrototypeOf(dom.document.createElement('textarea')) as { dispatchEvent: (event: Event) => boolean; focus: () => void }
  const dispatch = box.dispatchEvent
  box.dispatchEvent = function (this: Element, event: Event) {
    if (event.type !== 'input') return dispatch.call(this, event)
    reactProps(this).onChange!({ target: this, nativeEvent: event })
    return true
  }
  box.focus = function (this: Element) { focused = this }
  Object.defineProperty(dom.document, 'activeElement', { configurable: true, get: () => focused })
  ;(dom.document as unknown as { hasFocus: () => boolean }).hasFocus = () => windowInFront
  g.IS_REACT_ACT_ENVIRONMENT = true
  doc = dom.document as unknown as Document
  ;(dom.window as unknown as Record<string, unknown>).localStorage = shim.storage
  const home = { pathname: '/', search: '', href: 'http://localhost/' }
  try { Object.defineProperty(dom.window, 'location', { configurable: true, value: home }) } catch { (dom.window as unknown as Record<string, unknown>).location = home }
  wrapLocalStorageWrites()
  await initDraftSync()
})
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  vi.stubGlobal('getComputedStyle', () => ({ maxHeight: 'none' }))
  focused = null
  windowInFront = true
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

type Props = Parameters<typeof ChatInput>[0]
type Way = 'send' | 'interrupt' | 'save'

/** One composer of a session whose turn is running, so all three ways out are there. */
function composer(props: Partial<Props> = {}) {
  const el = doc.createElement('div')
  doc.body.appendChild(el)
  let root: Root | null = null
  /** What left the box, in order. */
  const went: Array<{ how: Way; text: string }> = []
  /** The mic as the composer sees it: busy while a take records or its words are on their way. */
  const take = { busy: false, finished: [] as Array<() => void> }
  const ta = () => el.querySelector('textarea') as unknown as HTMLTextAreaElement & Element
  const run = (what: () => void) => act(async () => { what() })
  /** The timers that are due run: a task later. */
  const later = () => act(async () => { await vi.advanceTimersByTimeAsync(1) })
  const press = (node: Element | null | undefined, what: string) => {
    if (!node) throw new Error(`the composer shows no ${what}`)
    return run(() => { reactProps(node).onClick!() })
  }
  const all = {
    onSend: (text: string) => { went.push({ how: 'send', text }) },
    onInterruptSend: (text: string) => { went.push({ how: 'interrupt', text }) },
    onSaveForLater: async (text: string) => { went.push({ how: 'save', text }); return true },
    isStreaming: true,
    ...props,
  }
  const draw = (more: Partial<Props> = {}) => root!.render(createElement(ChatInput, { ...all, ...more } as Props))
  const menuItem = (label: string) => [...el.querySelectorAll('.chat-send-menu-item')].find((item) => item.textContent?.includes(label))
  return {
    went,
    text: () => ta().value,
    caret: () => ta().selectionStart,
    async mount() {
      root = createRoot(el as unknown as Element)
      await run(() => draw())
      ;(mic.props!.controlRef as unknown as { current: unknown }).current = {
        busy: () => take.busy,
        finish: () => new Promise<{ error: null }>((done) => { take.finished.push(() => done({ error: null })) }),
        discard: () => {},
      }
      focused = ta()
    },
    render: (more: Partial<Props>) => run(() => draw(more)),
    async unmount() { await run(() => root!.unmount()); el.remove() },
    /** A key: its letters go in at the caret, and its input event says whether an input method composes. */
    type: (letters: string, composing = false) => run(() => {
      const box = ta()
      const at = box.selectionStart
      box.value = box.value.slice(0, at) + letters + box.value.slice(box.selectionEnd)
      box.setSelectionRange(at + letters.length, at + letters.length)
      reactProps(box).onChange!({ target: box, nativeEvent: { isComposing: composing } })
    }),
    /** An input method starts, and its letters go in a key at a time. */
    async compose(letters: string) {
      await run(() => { reactProps(ta()).onCompositionStart!() })
      for (const letter of letters) await this.type(letter, true)
    },
    /** It commits `characters` over its `letters` (Chromium's order: the last input event still says "composing"). `heard`: the compositionend reaches the composer. */
    async commit(letters: string, characters: string, heard = true) {
      await run(() => {
        const box = ta()
        const end = box.selectionStart
        if (characters !== letters) {
          box.value = box.value.slice(0, end - letters.length) + characters + box.value.slice(end)
          box.setSelectionRange(end - letters.length + characters.length, end - letters.length + characters.length)
          reactProps(box).onChange!({ target: box, nativeEvent: { isComposing: true } })
        }
        if (heard) reactProps(box).onCompositionEnd!()
      })
      await later()
    },
    /** One composition ends and the next begins in the same task (an input method that commits a syllable as the next one starts). */
    endThenStart: () => run(() => { reactProps(ta()).onCompositionEnd!(); reactProps(ta()).onCompositionStart!() }),
    /** The engine replaces the box's text (an input method's commit that comes with an input event of its own). */
    input: (text: string, composing: boolean) => run(() => {
      const box = ta()
      box.value = text
      reactProps(box).onChange!({ target: box, nativeEvent: { isComposing: composing } })
    }),
    blur: () => run(() => { const box = ta(); focused = null; reactProps(box).onBlur!({ currentTarget: box }) }),
    /** Another app comes in front: the box gets a blur and stays the document's active element, and the document has no focus. */
    windowLeft: () => run(() => { const box = ta(); windowInFront = false; reactProps(box).onBlur!({ currentTarget: box }) }),
    windowBack() { windowInFront = true },
    /**
     * In one task: the composition commits `characters` over its `letters` and its end is heard,
     * the person presses Send, and the task that lands what waited runs before the composer has
     * drawn the press (React draws when the act is over).
     */
    endPressLand: (letters: string, characters: string) => act(async () => {
      const box = ta()
      const end = box.selectionStart
      box.value = box.value.slice(0, end - letters.length) + characters + box.value.slice(end)
      box.setSelectionRange(end - letters.length + characters.length, end - letters.length + characters.length)
      reactProps(box).onChange!({ target: box, nativeEvent: { isComposing: true } })
      reactProps(box).onCompositionEnd!()
      reactProps(el.querySelector('.chat-send-btn-icon')!).onClick!()
      await vi.advanceTimersByTimeAsync(1)
    }),
    /** A key no input method handles. */
    key: (key: string, keyCode: number) => run(() => {
      reactProps(ta()).onKeyDown!({ key, keyCode, nativeEvent: { isComposing: false }, preventDefault() {}, stopPropagation() {}, currentTarget: ta(), target: ta() })
    }),
    later,
    /** A take: recording, then its words handed over as the speech hook hands them. */
    record() { take.busy = true },
    draft: (words: string) => run(() => { mic.props!.onDraft!(words) }),
    final: (words: string) => run(() => { mic.props!.onTranscribe!(words) }),
    /** Whether the composer took the refined words (what the speech hook is answered). */
    async refine(words: string, provisional: string): Promise<boolean> {
      let taken = false
      await run(() => { taken = mic.props!.onRefine!(words, provisional) as boolean })
      return taken
    },
    /** The mic is idle again; a send that waited for it goes. */
    async settle() {
      take.busy = false
      await run(() => { mic.props!.onSettled!(); for (const done of take.finished.splice(0)) done() })
      await later()
    },
    /** The person presses a way out. */
    async press(how: Way) {
      if (how === 'send') return press(el.querySelector('.chat-send-btn-icon'), 'Send button')
      await press(el.querySelector('.chat-send-caret'), 'send menu')
      await press(how === 'save' ? el.querySelector('[data-testid="save-for-later"]') : menuItem('Interrupt'), `${how} row`)
    },
    plus: () => press(el.querySelector('.chat-plus-btn'), '+ button'),
    plusRow: (title: string) => press([...el.querySelectorAll('.chat-plus-menu-item')].find((row) => row.getAttribute('title')?.startsWith(title)), `"${title}" row`),
  }
}

describe('the box\'s words leave it: the words that wait for an input method go with them', () => {
  for (const how of ['send', 'interrupt', 'save'] as const) {
    it(`"${how}" waited for the mic and goes while pinyin is being composed: nothing goes and nothing is written until the composition ends, then the message carries the characters and the words`, async () => {
      const c = composer()
      await c.mount()
      await c.type('before ')
      c.record()
      // Pressed during the take: it waits for the mic.
      await c.press(how)
      expect(c.went).toEqual([])
      await c.compose('ni')
      await c.final('why so')
      // The mic is idle, so the way out goes by itself, in the middle of the composition.
      await c.settle()
      expect([c.went, c.text()], 'nothing went, and nothing was written under the composition').toEqual([[], 'before ni'])
      await c.commit('ni', CHARACTERS)
      expect(c.went, 'the message, once, with the words that waited').toEqual([{ how, text: `before ${CHARACTERS} why so` }])
      expect(c.text(), 'and the emptied box stays empty').toBe('')
      await c.later()
      expect([c.went.length, c.text()]).toEqual([1, ''])
      await c.unmount()
    })
  }

  it('Send pressed again while it waits for a composition that does not end: the message goes at once with the words, and nothing goes twice', async () => {
    const c = composer()
    await c.mount()
    await c.type('before ')
    c.record()
    await c.press('send')
    await c.compose('ni')
    await c.final('why so')
    await c.settle()
    expect([c.went, c.text()], 'it waits for the composition').toEqual([[], 'before ni'])
    // No end, no key, no blur (a press that leaves the focus in the box): the person presses again.
    await c.press('send')
    expect(c.went).toEqual([{ how: 'send', text: 'before ni why so' }])
    expect(c.text()).toBe('')
    // The end comes after all: nothing is left to land or to send.
    await c.commit('', '', true)
    await c.later()
    expect([c.went.length, c.text()]).toEqual([1, ''])
    await c.unmount()
  })

  it('Send during a composition with no words waiting goes at once, as it always did', async () => {
    const c = composer()
    await c.mount()
    await c.type('before ')
    await c.compose('ni')
    await c.press('send')
    expect(c.went).toEqual([{ how: 'send', text: 'before ni' }])
    expect(c.text()).toBe('')
    await c.unmount()
  })

  it('Interrupt & send pressed while words still wait (the end of the composition was never heard): they go with the message, and none lands in the emptied box', async () => {
    const c = composer()
    await c.mount()
    await c.type('before ')
    c.record()
    await c.compose('ni')
    await c.final('why so')
    await c.settle()
    await c.commit('ni', CHARACTERS, false)
    expect(c.text(), 'the composer still waits for the end').toBe(`before ${CHARACTERS}`)
    // The click on the menu takes the focus from the box, then presses.
    await c.blur()
    await c.press('interrupt')
    await c.later()
    expect(c.went).toEqual([{ how: 'interrupt', text: `before ${CHARACTERS} why so` }])
    expect(c.text()).toBe('')
    await c.unmount()
  })

  it('Enter after an end that was never heard: the key says no input method composes, and the message goes with the words', async () => {
    const c = composer()
    await c.mount()
    await c.type('before ')
    c.record()
    await c.compose('ni')
    await c.final('why so')
    await c.settle()
    await c.commit('ni', CHARACTERS, false)
    await c.key('Enter', 13)
    await c.later()
    expect(c.went).toEqual([{ how: 'send', text: `before ${CHARACTERS} why so` }])
    expect(c.text()).toBe('')
    await c.unmount()
  })
})

describe('a composition is over in more ways than its end', () => {
  /** The take's words wait, and the composition's end never reaches the composer. */
  async function lostEnd() {
    const c = composer()
    await c.mount()
    await c.type('before ')
    c.record()
    await c.compose('ni')
    await c.final('why so')
    await c.settle()
    await c.commit('ni', CHARACTERS, false)
    expect(c.text()).toBe(`before ${CHARACTERS}`)
    return c
  }

  it('the next ordinary key lands the words that waited, and the take after it has its live drafts', async () => {
    const c = await lostEnd()
    await c.type('x')
    expect(c.text(), 'in the task of the key nothing lands').toBe(`before ${CHARACTERS}x`)
    await c.later()
    expect([c.text(), c.caret()], 'the words are behind the word being typed, the caret in it').toEqual([`before ${CHARACTERS}x why so`, 10])
    c.record()
    await c.type(' ')
    await c.draft('next')
    expect(c.text(), 'a live draft is written again, behind the words of the take before it').toBe(`before ${CHARACTERS}x  why so next`)
    await c.unmount()
  })

  it('the box losing the focus lands them', async () => {
    const c = await lostEnd()
    await c.blur()
    await c.later()
    expect(c.text()).toBe(`before ${CHARACTERS} why so`)
    await c.unmount()
  })

  it('an input event that says "not composing" lands them (the engines that send the end first)', async () => {
    const c = composer()
    await c.mount()
    await c.type('before ')
    c.record()
    await c.compose('ni')
    await c.final('why so')
    await c.settle()
    // The characters go in with an input event that is not composing; no end is heard.
    await c.input(`before ${CHARACTERS}`, false)
    expect(c.text(), 'in the task of that event nothing lands').toBe(`before ${CHARACTERS}`)
    await c.later()
    expect(c.text()).toBe(`before ${CHARACTERS} why so`)
    await c.unmount()
  })

  it('a composition that begins in the task the last one ended in: nothing lands between the two', async () => {
    const c = composer()
    await c.mount()
    await c.type('before ')
    c.record()
    await c.compose('ni')
    await c.final('why so')
    await c.settle()
    await c.endThenStart()
    await c.later()
    expect(c.text(), 'an input method is composing again: nothing is written').toBe('before ni')
    await c.commit('ni', CHARACTERS)
    expect(c.text()).toBe(`before ${CHARACTERS} why so`)
    await c.unmount()
  })

  it('the whole window losing the focus lands nothing: an input method may keep its letters open, and its end lands the words', async () => {
    // 2026-12-18 review: the blur of a window switch landed the words under the open letters.
    const c = composer()
    await c.mount()
    await c.type('before ')
    c.record()
    await c.compose('ni')
    await c.final('why so')
    await c.settle()
    await c.windowLeft()
    await c.later()
    expect(c.text(), 'nothing is written under the letters').toBe('before ni')
    c.windowBack()
    await c.commit('ni', CHARACTERS)
    expect(c.text()).toBe(`before ${CHARACTERS} why so`)
    await c.unmount()
  })

  it('an input method that goes on in the box that replaced the old one: the landing asked for before its letter does not write under it', async () => {
    // 2026-12-18 review: the composer took the letter as a composition, and the landing the
    // replaced box had asked for still ran, because that composition had no number of its own.
    const c = composer({ draftKey: 'draft:session:glue-c' })
    await c.mount()
    await c.type('before ')
    c.record()
    await c.compose('ni')
    await c.final('why so')
    await c.settle()
    await c.render({ draftKey: 'draft:session:glue-d' })
    // Before the task of that landing: the input method's next letter, in the new box.
    await c.type('n', true)
    await c.later()
    expect(c.text(), 'nothing is written under the letter').toBe('n')
    await c.commit('n', CHARACTERS)
    expect(c.text()).toBe(`${CHARACTERS} why so`)
    await c.unmount()
  })

  it('the box replaced by another draft while words wait: they are kept and land in the text it shows then', async () => {
    const c = composer({ draftKey: 'draft:session:glue-a' })
    await c.mount()
    await c.type('before ')
    c.record()
    await c.compose('ni')
    await c.final('why so')
    await c.settle()
    await c.render({ draftKey: 'draft:session:glue-b' })
    expect(c.text(), 'the other draft, empty').toBe('')
    await c.later()
    expect(c.text(), 'the take\'s words are not lost').toBe('why so')
    await c.unmount()
  })

  it('the mic settles while the words wait for a composition that commits its own letters: the person is still in their word', async () => {
    const c = composer()
    await c.mount()
    c.record()
    await c.type('ab')
    await c.compose('ni')
    await c.final('why so')
    await c.settle()
    // The letters themselves are committed: the text does not change, and no input event comes.
    await c.commit('ni', 'ni')
    expect([c.text(), c.caret()], 'the words are behind the word, the caret still in it').toEqual(['abni why so', 4])
    await c.unmount()
  })
})

describe('a refined final that waited for a composition', () => {
  it('once it has landed the take is over: the next take\'s words take the caret with them', async () => {
    // The mic settled while the refined words waited, so the take's typed record was kept for
    // their landing. Kept longer, the next take would find a person "typing" who is not.
    const c = composer()
    await c.mount()
    c.record()
    await c.final('take a')
    await c.type(' ')
    await c.compose('ni')
    expect(await c.refine('all of take a', 'take a')).toBe(true)
    await c.settle()
    await c.commit('ni', CHARACTERS)
    expect([c.text(), c.caret()], 'the refined words landed, the caret stayed with the person').toEqual([`all of take a ${CHARACTERS}`, 16])
    // The next take, with nobody typing: its words go in at the caret and take it along.
    c.record()
    await c.final('take b')
    await c.settle()
    expect([c.text(), c.caret()]).toEqual([`all of take a ${CHARACTERS} take b`, 23])
    await c.unmount()
  })
})

describe('a refined final while another take\'s words wait', () => {
  it('is answered as not taken, so a Retry puts its complete words in', async () => {
    const c = composer()
    await c.mount()
    c.record()
    await c.final('take a')
    await c.type(' ')
    await c.compose('ni')
    await c.final('take b')
    expect(await c.refine('all of take a', 'take a')).toBe(false)
    // With nothing else waiting it is taken and lands when the composition ends.
    const d = composer()
    await d.mount()
    d.record()
    await d.final('take a')
    await d.type(' ')
    await d.compose('ni')
    expect(await d.refine('all of take a', 'take a')).toBe(true)
    await d.commit('ni', CHARACTERS)
    expect(d.text()).toBe(`all of take a ${CHARACTERS}`)
    await c.unmount()
    await d.unmount()
  })
})

describe('a leaving that waited for a composition, when a press waits for the mic by then', () => {
  /** Send waited for the mic and then for the composition; a new take is recording. */
  async function leavingWaits() {
    const c = composer()
    await c.mount()
    await c.type('before ')
    c.record()
    await c.press('send')
    await c.compose('ni')
    await c.final('why so')
    await c.settle()
    expect([c.went, c.text()], 'Send waits for the composition').toEqual([[], 'before ni'])
    c.record()
    return c
  }

  it('Interrupt & send pressed during the new take is the one that goes, once the mic is done: the Send that waited does not take its place', async () => {
    // 2026-12-18 review: at the end of the composition the Send went through its gate, which
    // cancelled the Interrupt & send waiting on the same mic and waited in its place.
    const c = await leavingWaits()
    await c.press('interrupt')
    await c.commit('ni', CHARACTERS)
    expect([c.went, c.text()], 'the words landed, nothing went').toEqual([[], `before ${CHARACTERS} why so`])
    await c.final('and more')
    await c.settle()
    expect(c.went).toEqual([{ how: 'interrupt', text: `before ${CHARACTERS} why so and more` }])
    expect(c.text()).toBe('')
    await c.unmount()
  })

  it('Send pressed again during the new take: the press is not cancelled, and the message goes once when the mic is done', async () => {
    const c = await leavingWaits()
    await c.press('send')
    await c.commit('ni', CHARACTERS)
    expect([c.went, c.text()]).toEqual([[], `before ${CHARACTERS} why so`])
    await c.final('and more')
    await c.settle()
    expect(c.went).toEqual([{ how: 'send', text: `before ${CHARACTERS} why so and more` }])
    await c.unmount()
  })

  it('the same press in the task the composition ends in, before the composer has drawn it: still not cancelled', async () => {
    // 2026-12-18 review: whether a press waits was read from what the composer last drew. A
    // press it had not drawn yet was cancelled by the Send that waited, and nothing went.
    const c = await leavingWaits()
    await c.endPressLand('ni', CHARACTERS)
    expect([c.went, c.text()]).toEqual([[], `before ${CHARACTERS} why so`])
    await c.final('and more')
    await c.settle()
    expect(c.went).toEqual([{ how: 'send', text: `before ${CHARACTERS} why so and more` }])
    await c.unmount()
  })
})

describe('two takes spoken while one word is typed', () => {
  /** "w12" typed during the first take: its words are behind the word, the caret in it. */
  async function firstTake() {
    const c = composer()
    await c.mount()
    await c.type('hello ')
    c.record()
    await c.type('w12')
    await c.final('take one')
    await c.settle()
    expect([c.text(), c.caret()]).toEqual(['hello w12 take one', 9])
    return c
  }

  it('the second take\'s words stand behind the first\'s, and a third behind those', async () => {
    // 2026-12-18 review: the second take landed at the caret the first had left in the word,
    // in front of the first take's words.
    const c = await firstTake()
    c.record()
    await c.final('take two')
    await c.settle()
    expect(c.text()).toBe('hello w12 take one take two')
    c.record()
    await c.final('take three')
    await c.settle()
    expect(c.text()).toBe('hello w12 take one take two take three')
    await c.unmount()
  })

  it('more typed at the caret between the two takes: the second take still goes behind the first', async () => {
    const c = await firstTake()
    await c.type('34 next')
    expect([c.text(), c.caret()]).toEqual(['hello w1234 next take one', 16])
    c.record()
    await c.final('take two')
    await c.settle()
    expect(c.text()).toBe('hello w1234 next take one take two')
    await c.unmount()
  })

  it('the first take\'s words are refined, longer or shorter, before the second take: it goes behind the refined words', async () => {
    for (const words of ['take one, refined', 'one']) {
      const c = await firstTake()
      expect(await c.refine(words, 'take one'), words).toBe(true)
      expect([c.text(), c.caret()], words).toEqual([`hello w12 ${words}`, 9])
      c.record()
      await c.final('take two')
      await c.settle()
      expect(c.text(), words).toBe(`hello w12 ${words} take two`)
      await c.unmount()
    }
  })

  it('with a live draft, and a letter typed in the word during the second take: the same, and the caret stays in the word', async () => {
    const c = await firstTake()
    c.record()
    await c.draft('take')
    expect([c.text(), c.caret()]).toEqual(['hello w12 take one take', 9])
    await c.type('3')
    await c.final('take two')
    await c.settle()
    expect([c.text(), c.caret()]).toEqual(['hello w123 take one take two', 10])
    await c.unmount()
  })
})

describe('the Schedule prompt of the + menu during a live draft', () => {
  it('moves the draft\'s place once: the next draft, the final words and their refined words replace only the draft', async () => {
    // 2026-12-18: the prompt moved the place by hand and its input event moved it again, so the
    // next draft landed past the end of the box ("...fix bug hellohello world").
    // A session with no task behind it: its + menu has the Schedule row.
    const c = composer({ sessionCommands: [], searchSessionCommands: () => [] })
    await c.mount()
    await c.type('fix bug')
    c.record()
    await c.draft('hello')
    expect(c.text()).toBe('fix bug hello')
    await c.plus()
    await c.plusRow('Describe what to watch or run and when')
    const prompt = 'Set up a trigger or cron job: '
    expect(c.text()).toBe(`${prompt}fix bug hello`)
    await c.draft('hello world')
    expect(c.text()).toBe(`${prompt}fix bug hello world`)
    await c.final('hello world now')
    expect(c.text()).toBe(`${prompt}fix bug hello world now`)
    expect(await c.refine('hello, world, now', 'hello world now')).toBe(true)
    expect(c.text()).toBe(`${prompt}fix bug hello, world, now`)
    await c.unmount()
  })
})
