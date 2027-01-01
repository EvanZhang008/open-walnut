/**
 * After a send the focus stays where his next words go (web/src/utils/composer-caret-keep.ts sentFrom), on a real DOM
 * whose focus() and blur() tell the page as a browser does: focusout, then the new element, then focusin.
 *
 * The review of 2026-12-26: hidden Home and the keeper gave the focus to and fro for ever, so the tab hung; code that
 * blurs on purpose (complete and next) was undone, and he typed into the completed task; his second sentence on a
 * decision went into the chat box under the list. Each is a test here. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { act, createElement as h, useRef } from '../../web/node_modules/react/index.js'

let active: HTMLElement | null = null
const { document: doc, window: win } = parseHTML('<!doctype html><html><head></head><body></body></html>') as unknown as { document: Document; window: Window & typeof globalThis }
{
  const g = globalThis as unknown as Record<string, unknown>
  for (const k of ['HTMLElement', 'HTMLTextAreaElement', 'HTMLInputElement', 'HTMLIFrameElement', 'Element', 'Node', 'Document', 'MutationObserver', 'Event', 'CustomEvent'] as const) g[k] = (win as unknown as Record<string, unknown>)[k] ?? class {}
  Object.assign(g, { window: win, document: doc, IS_REACT_ACT_ENVIRONMENT: true, KeyboardEvent: win.Event, FocusEvent: win.Event, CSS: { escape: (s: string) => s }, getComputedStyle: () => ({ getPropertyValue: () => '' }) })
  g.requestAnimationFrame = (win as unknown as Record<string, unknown>).requestAnimationFrame = (f: () => void) => setTimeout(f, 0)
  g.cancelAnimationFrame = clearTimeout
  ;(doc as unknown as Record<string, unknown>).oninput = null
  Object.defineProperty(doc, 'activeElement', { configurable: true, get: () => (active?.isConnected ? active : doc.body) })
  const say = (type: string, on: Element, related: Element | null) => { const e = new win.Event(type, { bubbles: true }); Object.defineProperty(e, 'relatedTarget', { value: related }); on.dispatchEvent(e) }
  win.HTMLElement.prototype.focus = function focus(this: HTMLElement) { if (active === this) return; const was = active; active = null; if (was) say('focusout', was, this); active = this; say('focusin', this, was) }
  win.HTMLElement.prototype.blur = function blur(this: HTMLElement) { if (active !== this) return; active = null; say('focusout', this, null) }
  win.Element.prototype.getClientRects = (() => [{}]) as never
  win.Element.prototype.getBoundingClientRect = (() => ({ left: 10, top: 20, width: 300, height: 100 })) as never
  const area = Object.getPrototypeOf(doc.createElement('textarea')) as object
  Object.defineProperty(area, 'value', { configurable: true, get(this: Element) { return this.textContent }, set(this: Element, v: string) { this.textContent = v } })
  Object.defineProperty(area, 'setSelectionRange', { configurable: true, value: () => {} })
}
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { KEEP_MS, dropFocus, initComposerCaretKeep, sentFrom } = await import('../../web/src/utils/composer-caret-keep')
const { registerOverlayLayer } = await import('../../web/src/hooks/useOverlayLayer')
const { useHiddenHome } = await import('../../web/src/hooks/useHiddenHome')
const { carryTypingToNextBox } = await import('../../web/src/pages/useHomeKeyboard')

let stop: () => void
let now = 0
let close = () => {}
/** A menu or floating card is open, in `root`. */
const opens = (root: HTMLElement) => { close = registerOverlayLayer({ current: { open: true, onClose: () => {}, refs: [{ current: root }] } }) }
beforeEach(() => { now = 0; stop = initComposerCaretKeep({ doc, now: () => now }) })
afterEach(() => { stop(); close(); active = null; doc.body.innerHTML = '' })

/** All the page and the keeper have to say to each other is said in microtasks: they are run out, with no clock. */
const settled = async () => { for (let i = 0; i < 50; i++) await Promise.resolve() }
const fire = (type: string, on: EventTarget, more: object = {}) => { const e = new win.Event(type, { bubbles: true, cancelable: true }); Object.assign(e, more); on.dispatchEvent(e); return e }
const $ = <T extends Element = HTMLElement>(q: string) => doc.querySelector<T>(q)!
const field = (key: string, more = '') => `<div ${more}><textarea data-draft-key="${key}"></textarea></div>`
/** A chat panel: a thread's card with a Reply and its own field, another thread's card, and the chat's own box. */
function page({ card = '', reply = '', own = '' } = {}) {
  doc.body.innerHTML = `<main data-session-id="s-1"><ul class="org-threads">
    <li id="card" data-thread-id="th-a" ${card}><span id="label" tabindex="-1">Mulch</span><button id="key">Acknowledge</button>${field('reply:a', `id="reply" ${reply}`)}${field('card:a', `id="own" ${own}`)}</li>
    <li id="other" data-thread-id="th-b">${field('card:b')}</li></ul>${field('chat:s')}</main>`
  const box = $<HTMLTextAreaElement>('#reply textarea')
  box.focus()
  sentFrom(box)
  return box
}
const where = () => (active?.isConnected ? (active as HTMLTextAreaElement).dataset.draftKey ?? active.id : 'nowhere')
/** The page let the focus fall as it drew the box away: no event, as WebKit does it. */
const gone = (q: string) => $(q).remove()

describe('the focus after a send, before any key', () => {
  it.each([
    ['the page let it fall', (b: HTMLElement) => b.blur(), 'reply:a'],
    ['put on the label of its card', () => $('#label').focus(), 'reply:a'],
    ['put on a key as the send is handled', () => $('#key').focus(), 'reply:a'],
    ['drawn anew', () => { $('#reply').outerHTML = field('reply:a') }, 'reply:a'],
    ['gone with its message', () => gone('#reply'), 'card:a'],
    ['greyed where it stands (inert)', (b) => { $('#reply').setAttribute('inert', ''); b.blur() }, 'card:a'],
    ['greyed, before the page lets the focus go', () => { $('#reply').setAttribute('inert', ''); $('#card').append(doc.createElement('i')) }, 'card:a'],
    ['another part of the page took it', () => $('#other textarea').focus(), 'card:b'],
  ] as Array<[string, (b: HTMLElement) => void, string]>)('%s: %s', async (_what, then, at) => {
    then(page())
    await settled()
    expect(where()).toBe(at)
  })

  // 2026-12-26, the Board: its page is a frame, and a press in one is told to no listener of this page.
  it('his press in a frame of the page: the frame keeps the keys, and the page drawn anew takes nothing back', async () => {
    const box = page(), frame = doc.createElement('iframe')
    doc.body.append(frame)
    // As a browser does it: the box is told first, what is queued on that runs, and only then has the frame the focus.
    box.blur()
    doc.body.append(doc.createElement('i'))
    await settled()
    expect(where()).toBe('nowhere')
    active = frame
    await new Promise((r) => { setTimeout(r, 0) })
    active = null
    doc.body.append(doc.createElement('i'))
    await settled()
    expect(where()).toBe('nowhere')
  })

  it('the page let it fall, on a page with a frame: his box all the same', async () => {
    const box = page()
    doc.body.append(doc.createElement('iframe'))
    box.blur()
    await new Promise((r) => { setTimeout(r, 0) })
    await settled()
    expect(where()).toBe('reply:a')
  })

  it('gone, then drawn in another place: the box itself; words written in the stand-in stay there', async () => {
    page()
    gone('#reply')
    await settled()
    expect(where()).toBe('card:a')
    $('#card').insertAdjacentHTML('beforeend', field('reply:a'))
    await settled()
    expect(where()).toBe('reply:a')
    page()
    gone('#reply')
    await settled()
    ;(active as HTMLTextAreaElement).value = 'Or'
    fire('input', active!)
    $('#card').insertAdjacentHTML('beforeend', field('reply:a'))
    await settled()
    expect(where()).toBe('card:a')
  })

  it.each([
    ['a press', () => fire('pointerdown', doc.body, { pointerType: 'mouse' })],
    ['Tab', () => fire('keydown', active!, { key: 'Tab' })],
    ['Escape', () => fire('keydown', active!, { key: 'Escape' })],
  ] as Array<[string, () => void]>)('%s is him going elsewhere', async (_what, his) => {
    const box = page()
    his()
    box.blur()
    await settled()
    expect(where()).toBe('nowhere')
  })

  it('his reader, on a key of the card later on, is not pulled back', async () => {
    page()
    now = KEEP_MS + 1
    $('#key').focus()
    await settled()
    expect(where()).toBe('key')
    active!.blur()
    await settled()
    expect(where(), 'and the send is over').toBe('nowhere')
  })
})

describe('a phone', () => {
  it.each([['touch', 'nowhere'], ['mouse', 'reply:a']] as const)('Done puts the keyboard away: last press by %s, the focus is %s', async (pointerType, at) => {
    page()
    fire('pointerdown', $('#reply textarea'), { pointerType })
    $('#reply textarea').focus()
    sentFrom($<HTMLTextAreaElement>('#reply textarea'))
    active!.blur()
    await settled()
    expect(where()).toBe(at)
  })
  it('but a box drawn away under him still hands the focus on', async () => {
    page()
    fire('pointerdown', $('#reply textarea'), { pointerType: 'touch' })
    sentFrom($<HTMLTextAreaElement>('#reply textarea'))
    gone('#reply')
    await settled()
    expect(where()).toBe('card:a')
  })
})

describe('never into the wrong box', () => {
  it.each([
    ['a field that answers the question', { own: 'data-answers-ask=""' }],
    ['a field of a card that asks', { card: 'data-asks=""' }],
    ['a field in another item of the thread that asks', { own: 'data-thread-id="th-a" data-asks=""' }],
  ])('%s takes no words that went on from elsewhere, and neither does the chat box', async (_what, marks) => {
    page(marks)
    gone('#reply')
    await settled()
    expect(where()).toBe('nowhere')
  })

  it('a chat\'s own box on no thread: its panel\'s', async () => {
    page()
    const box = $<HTMLTextAreaElement>('[data-draft-key="chat:s"]')
    box.focus()
    sentFrom(box)
    $('main').innerHTML = field('chat:s2')
    await settled()
    expect(where()).toBe('chat:s2')
  })

  it('the list itself gone (he is on another page), no box holds his keys', async () => {
    page()
    doc.body.innerHTML = '<main id="calendar"></main>'
    await settled()
    expect(where()).toBe('nowhere')
    expect(doc.querySelector('textarea')).toBeNull()
  })

  it.each([['an open menu', () => opens(doc.body.appendChild(doc.createElement('div')))], ['an open dialog', () => doc.body.insertAdjacentHTML('beforeend', '<div aria-modal="true"><button>Close</button></div>')]] as Array<[string, () => void]>)('%s keeps its keys', async (_what, open) => {
    const box = page()
    open()
    box.blur()
    await settled()
    expect(where()).toBe('nowhere')
  })
  it.each(['a dialog', 'a floating card'])('%s he wrote in is no such dialog', async (what) => {
    page()
    doc.body.innerHTML = `<div id="over" ${what === 'a dialog' ? 'aria-modal="true"' : ''}>${doc.body.innerHTML}</div>`
    if (what === 'a floating card') opens($('#over'))
    const box = $<HTMLTextAreaElement>('#reply textarea')
    box.focus()
    sentFrom(box)
    box.blur()
    await settled()
    expect(where()).toBe('reply:a')
  })
})

describe('no loop, and no deliberate blur undone', () => {
  it('Home hidden after a send lets the focus go, once', async () => {
    let calls = 0
    const Home = ({ hidden }: { hidden: boolean }) => { const ref = useRef(null); useHiddenHome(ref, hidden); return h('div', { ref, className: hidden ? 'main-page-wrapper main-page-wrapper-hidden' : 'main-page-wrapper' }, h('textarea', { 'data-draft-key': 'chat:a' })) }
    const host = doc.body.appendChild(doc.createElement('div'))
    const root = createRoot(host as never)
    await act(async () => { root.render(h(Home, { hidden: false })) })
    const box = $<HTMLTextAreaElement>('textarea'), real = box.focus.bind(box)
    box.focus()
    sentFrom(box)
    box.focus = () => { if (++calls > 100) throw new Error('loop'); real() }
    await act(async () => { root.render(h(Home, { hidden: true })) })
    await settled()
    expect([calls, where()]).toEqual([0, 'nowhere'])
    await act(async () => { root.unmount() })
  })

  it.each([['as it is focused', (f: () => void) => f()], ['a moment after', (f: () => void) => queueMicrotask(f)]] as Array<[string, (f: () => void) => void]>)('a guard that throws the focus out %s ends it', async (_when, by) => {
    const box = page()
    let calls = 0
    box.addEventListener('focusin', () => { if (++calls > 100) throw new Error('loop'); by(() => box.blur()) })
    box.blur()
    await settled()
    expect(calls).toBeLessThan(20)
    expect(where()).toBe('nowhere')
  })

  it('complete and next right after a send: his keys go to the next task', async () => {
    const column = (id: string) => { doc.body.insertAdjacentHTML('beforeend', `<div class="main-page-session-column" data-column-id="${id}"><textarea class="chat-input-textarea" data-draft-key="chat:${id}"></textarea></div>`); const b = $<HTMLTextAreaElement>(`[data-column-id="${id}"] textarea`); Object.assign(b, { setRangeText(t: string) { b.value += t }, selectionStart: 0, selectionEnd: 0 }); return b }
    const closing = column('a')
    closing.focus()
    sentFrom(closing)
    carryTypingToNextBox('a')
    await settled()
    const held = [...'next'].map((key) => { const e = new win.Event('keydown', { bubbles: true, cancelable: true }); Object.assign(e, { key }); win.dispatchEvent(e); return e.defaultPrevented })
    expect(held).toEqual([true, true, true, true])
    column('b').focus()
    expect([closing.value, $<HTMLTextAreaElement>('[data-column-id="b"] textarea').value]).toEqual(['', 'next'])
  })

  it('dropFocus is for good', async () => {
    dropFocus(page())
    await settled()
    expect(where()).toBe('nowhere')
  })
})

/** He dictated and the words are sent while the focus is on a key. */
it.each([['#mic', 'mouse', 'chat:s'], ['#far', 'mouse', 'far'], ['#mic', 'touch', 'mic']] as const)('sent with the focus on %s, pressed by %s: the focus is in %s', (at, pointerType, to) => {
  doc.body.innerHTML = `<div class="wn-input"><textarea data-draft-key="chat:s"></textarea><button id="mic">Mic</button></div><button id="far">Far</button>`
  fire('pointerdown', $(at), { pointerType })
  $(at).focus()
  sentFrom($<HTMLTextAreaElement>('textarea'))
  expect(where()).toBe(to)
})

describe('another view of the threads', () => {
  it.each([['data-keeps-writing=""', 'card:a'], ['', 'nowhere']])('a press on a key %s: the box drawn there has the focus: %s', async (mark, at) => {
    const { caretBackOnMount } = await import('../../web/src/utils/composer-caret-keep')
    page()
    const box = $<HTMLTextAreaElement>('#own textarea')
    box.focus()
    fire('input', box)
    now = 60_000
    const seg = doc.createElement('div')
    seg.innerHTML = `<button id="view" ${mark}>Time</button>`
    doc.body.append(seg)
    fire('pointerdown', $('#view'), { pointerType: 'mouse' })
    active = null
    $('#card').outerHTML = `<li data-thread-id="th-a">${field('card:a')}</li>`
    caretBackOnMount($<HTMLTextAreaElement>('[data-draft-key="card:a"]'), now + 100)
    expect(where()).toBe(at)
  })

  it('a second view after a glance at one that draws no box, and one pressed with nothing typed since: the box still gets the focus', async () => {
    const { caretBackOnMount } = await import('../../web/src/utils/composer-caret-keep')
    page()
    const seg = doc.createElement('div')
    seg.innerHTML = '<button id="view" data-keeps-writing="">List</button>'
    doc.body.append(seg)
    const press = () => fire('pointerdown', $('#view'), { pointerType: 'mouse' })
    const draws = (html: string) => { active = null; $('#card').innerHTML = html }
    const box = $<HTMLTextAreaElement>('#own textarea')
    box.focus()
    fire('input', box)
    $('#own').remove()
    $('#card').innerHTML = field('card:a')
    $<HTMLTextAreaElement>('[data-draft-key="card:a"]').focus()
    // The view he is in, pressed again: the caret goes to its key, the next letter to the box.
    press()
    $('#view').focus()
    fire('keydown', $('#view'), { key: 'a' })
    expect(where()).toBe('card:a')
    for (const views of [['Time'], ['Tree', 'List']]) {
      for (const view of views) {
        now += 60_000
        press()
        draws(view === 'Tree' ? '' : field('card:a'))
        if (view !== 'Tree') caretBackOnMount($<HTMLTextAreaElement>('[data-draft-key="card:a"]'), now + 100)
      }
      expect(where(), views.join(' and ')).toBe('card:a')
    }
  })
})
