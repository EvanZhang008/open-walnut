/**
 * The rule of the very top on his real inputs (web/src/components/org/shows-new-at-top.ts
 * useShowsNewAtTop, on let-go-input.ts). The rule is OFF since 2026-12-23 (a thread already on
 * the page keeps its place; a dot marks what is new, and the user clicks it to see it): `free()`
 * answers no at every moment of every input below, at the very top too, so no view draws a new
 * card in his view or places a drawn card again, before, while and after he writes. What the hook
 * still keeps is when his writing is over (`turn`): "he was typing" is carried across the ONE input
 * that left the field and no further. Real React on a DOM; the focus and the dictation are set by hand, no sound
 * and no microphone. Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement as h, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const { useShowsNewAtTop } = await import('../../web/src/components/org/shows-new-at-top')
const { useLetGoOnInput, pressPending } = await import('../../web/src/components/org/let-go-input')
const { holdDictationAt } = await import('../../web/src/utils/dictation-live')

let rule: { free: () => boolean; turn: number } = { free: () => false, turn: 0 }
const listRef: { current: HTMLElement | null } = { current: null }
const letGo: string[][] = []
function Rule({ on }: { on: boolean }) {
  rule = useShowsNewAtTop(on, listRef)
  // What the other holds of the list hear (the Acknowledge stay, a card's group, the head's room): inputs in a list only.
  useLetGoOnInput(on, (inside) => { letGo.push([...inside].sort()) })
  return null
}

let focused: Element | null = null
let frames = new Map<number, () => void>()
let asked = 0
const W = () => document.defaultView as unknown as { Event: typeof Event }
/** An input of his at `target`, told the way the engine tells it. */
function input(type: string, target: Element | Document, more: Record<string, unknown> = {}) {
  const e = new (W().Event)(type, { bubbles: true })
  Object.assign(e, { pointerId: 1, pointerType: 'mouse', buttons: type === 'pointerdown' ? 1 : 0, ...more })
  act(() => { target.dispatchEvent(e) })
}
/** The next frame: what a press's end asked for runs. */
function frame() { const run = [...frames.values()]; frames = new Map(); act(() => { for (const f of run) f() }) }
/** The focus goes to `el` (null: to nothing), told to the list as the engine tells it. */
function focus(el: Element | null) {
  focused = el
  if (el) act(() => { el.dispatchEvent(new (W().Event)('focusin', { bubbles: true })) })
}
/** A whole press at `target`: down (the focus leaves a field then), up, its click, the frame after. */
function press(target: Element) {
  input('pointerdown', target)
  focus(null)
  input('pointerup', target)
  input('click', target)
  frame()
}

/** A Threads list of two cards (a field and a Send key in each), and a chat column beside it. */
function page() {
  const list = document.createElement('ul'); list.setAttribute('data-testid', 'org-threads')
  const card = (id: string) => {
    const li = document.createElement('li'); li.setAttribute('data-testid', 'org-thread'); li.setAttribute('data-thread-id', id)
    const field = document.createElement('textarea'); const send = document.createElement('button'); const mic = document.createElement('span')
    li.append(field, send, mic); list.appendChild(li)
    return { field, send, mic }
  }
  const pears = card('th-pears')
  const plums = card('th-plums')
  const chat = document.createElement('div')
  document.body.append(list, chat)
  listRef.current = list as unknown as HTMLElement
  return { list, pears, plums, chat }
}

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Node = dom.window.Node
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.getComputedStyle = () => ({ overflowY: 'visible' })
  g.requestAnimationFrame = (f: () => void) => { frames.set(++asked, f); return asked }
  g.cancelAnimationFrame = (n: number) => { frames.delete(n) }
  Object.defineProperty(dom.document, 'activeElement', { configurable: true, get: () => focused })
})
beforeEach(() => { letGo.length = 0; frames = new Map(); focused = null })
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
  listRef.current = null
})
async function arm() {
  const host = document.createElement('div'); document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root!.render(h(Rule, { on: true })) })
}
/** He types in `field`: the focus in it, a key down and up. */
function typeIn(field: Element) { focus(field); input('keyup', field) }

describe('his writing is over when ANY input of his ends and he writes in no field', () => {
  it('at the very top with no field focused the list is not free (a new card waits behind its dot); while he types it is not either', async () => {
    const { pears } = page()
    await arm()
    expect(rule.free(), 'at the very top, typing in no field: nothing is drawn in view by itself').toBe(false)
    typeIn(pears.field)
    expect(rule.free()).toBe(false)
  })

  it('his Send in the card he wrote in: nothing moves while the press is down, nor after its click (the list is not free then either)', async () => {
    const { pears } = page()
    await arm()
    typeIn(pears.field)
    const turn = rule.turn
    input('pointerdown', pears.send)
    focus(null)
    expect(rule.free(), 'the focus left the field at the press\'s start: not free yet').toBe(false)
    input('pointerup', pears.send)
    expect(rule.free(), 'the press is up, its click not delivered yet').toBe(false)
    expect(rule.turn).toBe(turn)
    // The click's target is set: his writing is over (the turn), and the list is still not free.
    input('click', pears.send)
    expect(rule.free(), 'the next new card waits behind its dot: the end of his typing draws nothing').toBe(false)
    expect(rule.turn, 'his writing ended once').toBe(turn + 1)
    frame()
    expect(rule.turn, 'the frame after the press finds nothing left to end').toBe(turn + 1)
  })

  it('a press that makes no click (he drags off and lets go): his writing is over the frame after it ends, and the list is not free then', async () => {
    const { pears, chat } = page()
    await arm()
    typeIn(pears.field)
    const turn = rule.turn
    input('pointerdown', pears.send)
    focus(null)
    input('pointerup', chat)
    expect(rule.free()).toBe(false)
    expect(rule.turn).toBe(turn)
    frame()
    expect(rule.turn, 'his writing ended').toBe(turn + 1)
    expect(rule.free(), 'nothing is drawn in view at the end of his writing').toBe(false)
  })

  it('a press in another card, in the chat beside the list, and a key let up outside the list end it alike, and none of them frees the list', async () => {
    const { pears, plums, chat } = page()
    await arm()
    for (const leave of [() => press(plums.send), () => press(chat), () => { focus(null); input('keyup', chat) }]) {
      typeIn(pears.field)
      expect(rule.free()).toBe(false)
      const turn = rule.turn
      leave()
      expect(rule.turn, 'his writing ended').toBe(turn + 1)
      expect(rule.free(), 'the list he left typing in keeps what he sees').toBe(false)
    }
  })

  it('a press that puts the caret in another field of the list does not end it: he still writes', async () => {
    const { pears, plums } = page()
    await arm()
    typeIn(pears.field)
    input('pointerdown', plums.field)
    focus(plums.field)
    input('pointerup', plums.field)
    input('click', plums.field)
    frame()
    expect(rule.free()).toBe(false)
  })

  it('a finger\'s tap: the field loses the focus only after the pointerup; the click\'s own end reads it', async () => {
    const { pears, plums } = page()
    await arm()
    typeIn(pears.field)
    expect(rule.free()).toBe(false)
    const turn = rule.turn
    input('pointerdown', plums.send, { pointerType: 'touch' })
    input('pointerup', plums.send, { pointerType: 'touch' })
    frame()
    expect(rule.free(), 'the frame after the pointerup: the caret is still in his field').toBe(false)
    expect(rule.turn, 'he still writes').toBe(turn)
    // The mouse press the engine makes of the tap takes the focus, then the click comes.
    focus(null)
    input('click', plums.send)
    frame()
    expect(rule.turn, 'the first tap ended his writing').toBe(turn + 1)
    expect(rule.free(), 'and the list is not free after it: the next tap finds every card where it was').toBe(false)
  })

  it('a field the page itself takes the focus from (his Send puts the caret back, then the field goes): nothing is left to end', async () => {
    const { pears } = page()
    await arm()
    typeIn(pears.field)
    press(pears.send)
    // The composer takes the caret back after the send, then leaves the page with its card: no input of his.
    focus(pears.field)
    expect(rule.free()).toBe(false)
    focus(null)
    expect(rule.free(), 'the field is gone and the list is still not free: nothing is drawn in view by itself').toBe(false)
  })

  it('a dictation that ends with no field focused ends it at once; one that ends during a press waits for the press', async () => {
    const { pears, chat } = page()
    await arm()
    // He speaks into the pear card's field; the focus is on nothing.
    let end = (): void => {}
    act(() => { end = holdDictationAt(() => pears.mic) })
    expect(rule.free(), 'dictating is typing').toBe(false)
    const turn = rule.turn
    act(() => { end() })
    expect(rule.free(), 'dictation stopped, no field focused: every card keeps its place, a new one waits behind its dot').toBe(false)
    expect(rule.turn, 'his writing ended').toBe(turn + 1)
    // Again, ended while a press is down (the mic key under his pointer): only the press's end frees the list.
    act(() => { end = holdDictationAt(() => pears.mic) })
    input('pointerdown', chat)
    act(() => { end() })
    expect(rule.free()).toBe(false)
    expect(rule.turn, 'the press is still down').toBe(turn + 1)
    input('pointerup', chat)
    frame()
    expect(rule.turn, 'the press ended: his writing is over').toBe(turn + 2)
    expect(rule.free()).toBe(false)
  })
})

describe('while a press of his is down the list is not free (nor after it), and nothing lets go', () => {
  it('a press with no writing at all: not free while down, nor once it ended', async () => {
    const { plums } = page()
    await arm()
    const turn = rule.turn
    input('pointerdown', plums.send)
    expect(pressPending()).toBe(true)
    expect(rule.free(), 'a card drawn at the top now would move the key under his pointer').toBe(false)
    input('pointerup', plums.send)
    expect(pressPending(), 'up, its click still to come').toBe(true)
    input('click', plums.send)
    expect(pressPending()).toBe(false)
    expect(rule.free(), 'the press ended at the very top, typing in no field: still nothing is drawn in view').toBe(false)
    expect(rule.turn, 'the press that refused a view has ended').toBe(turn + 1)
    frame()
    // A press during which no view asked owes nothing: no draw.
    press(plums.send)
    expect(rule.turn).toBe(turn + 1)
  })

  it('a key let up or a wheel turned while a press is down goes with that press, the frame after it ends', async () => {
    const { pears, plums } = page()
    await arm()
    // He pressed a key of the plum card while the last key he typed in the pear card was still down.
    input('pointerdown', plums.send)
    input('keyup', pears.field)
    expect(letGo, 'nothing lets go while the press is down').toEqual([])
    input('pointerup', plums.send)
    expect(letGo).toEqual([])
    frame()
    expect(letGo).toEqual([['th-pears'], ['th-plums']])
    // With no press down a key's end lets go at once, as ever.
    input('keyup', pears.field)
    expect(letGo).toEqual([['th-pears'], ['th-plums'], ['th-pears']])
  })

  it('a press that can no longer end here is dropped: the window lost the focus, a menu took it, the mouse moves with no button', async () => {
    const { plums } = page()
    await arm()
    input('pointerdown', plums.send)
    act(() => { (window as unknown as EventTarget).dispatchEvent(new (W().Event)('blur')) })
    expect(pressPending()).toBe(false)
    input('pointerdown', plums.send)
    input('pointerup', plums.send)
    expect(pressPending(), 'up with no click: until the next frame').toBe(true)
    frame()
    expect(pressPending()).toBe(false)
    input('pointerdown', plums.send)
    input('contextmenu', plums.send)
    expect(pressPending()).toBe(false)
    input('pointerdown', plums.send)
    input('pointermove', plums.send, { buttons: 1 })
    expect(pressPending()).toBe(true)
    input('pointermove', plums.send, { buttons: 0 })
    expect(pressPending()).toBe(false)
  })

  it('the other holds of the list hear only inputs in a Threads list, with the cards they were in (the Acknowledge stay\'s let-go is as it was)', async () => {
    const { plums, chat } = page()
    await arm()
    press(chat)
    input('keyup', chat)
    input('wheel', chat)
    expect(letGo, 'an input outside every list lets nothing of theirs go').toEqual([])
    press(plums.send)
    expect(letGo).toEqual([['th-plums']])
  })
})
