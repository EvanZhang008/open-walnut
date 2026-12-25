/**
 * His Follow up from a box's own field, sent by a click on its Send (web/src/components/org/ack-stay-focus.ts
 * boxPressOf, focusAfterWords): the focus goes to the new box his words made, as by Enter (main's rule,
 * review C2; the task owner's decision 2026-12-13).
 *
 * Round z, 2026-12-13: on the org rail's Threads list the focus landed on the card's head instead. The
 * place he pressed was read at the send's answer, when both facts it needs were gone: the clicked Send
 * had been disabled as the field emptied (the focus fell to the page and the list's keepFocusHome put
 * it on the card's head), and his words' box was drawn already (no box read as new). Read at his press,
 * before the send, they hold. Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'

const { boxPressOf, focusAfterWords } = await import('../../web/src/components/org/ack-stay-focus')

const ID = 'th-plums000001'
let active: Element | null = null
// The page's frames, run by hand (frames below): no wait on a clock.
let queued = new Map<number, () => void>()
let nextFrame = 0
const saved: Record<string, unknown> = {}

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  for (const k of ['window', 'document', 'Node', 'HTMLElement', 'MutationObserver', 'requestAnimationFrame', 'cancelAnimationFrame']) saved[k] = g[k]
  g.window = dom.window
  g.document = dom.document
  g.Node = dom.window.Node
  g.HTMLElement = dom.window.HTMLElement
  g.MutationObserver = dom.window.MutationObserver
  g.requestAnimationFrame = (f: () => void) => { queued.set(++nextFrame, f); return nextFrame }
  g.cancelAnimationFrame = (n: number) => { queued.delete(n) }
  Object.defineProperty(dom.document, 'activeElement', { configurable: true, get: () => active ?? dom.document.body })
})
afterAll(() => {
  const g = globalThis as unknown as Record<string, unknown>
  for (const [k, v] of Object.entries(saved)) g[k] = v
})

/** A card on a Threads list with one box, its field and its Send; focus() moves `active` as a browser does. */
function card(): { list: HTMLElement; head: HTMLElement; send: HTMLElement; field: HTMLElement; addBox: (key: string) => HTMLElement } {
  const list = document.createElement('ul')
  list.setAttribute('data-testid', 'org-threads')
  list.innerHTML = `<li data-testid="org-thread" data-thread-id="${ID}"><button data-testid="org-thread-head"></button><ol>`
    + '<li data-testid="org-thread-entry" data-entry="tm-plums00001"><textarea data-testid="org-thread-box-follow-input"></textarea><button data-testid="org-thread-box-follow-send"></button></li>'
    + '</ol></li>'
  document.body.appendChild(list)
  const focusable = (el: HTMLElement) => { el.focus = () => { active = el } }
  const head = list.querySelector<HTMLElement>('[data-testid="org-thread-head"]')!
  const send = list.querySelector<HTMLElement>('[data-testid="org-thread-box-follow-send"]')!
  const field = list.querySelector<HTMLElement>('[data-testid="org-thread-box-follow-input"]')!
  for (const el of [head, send, field]) focusable(el)
  const addBox = (key: string) => {
    const li = document.createElement('li')
    li.setAttribute('data-testid', 'org-thread-entry')
    li.setAttribute('data-entry', key)
    li.innerHTML = '<textarea data-testid="org-thread-box-follow-input"></textarea>'
    list.querySelector('ol')!.appendChild(li)
    const f = li.querySelector<HTMLElement>('textarea')!
    focusable(f)
    return f
  }
  return { list, head, send, field, addBox }
}
/** Run the page's frames and the observer's records (microtasks in linkedom) till none is left. */
async function frames(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve()
    const now = queued
    queued = new Map()
    for (const f of now.values()) f()
  }
}

describe('a card under a cover is never the one he pressed in', () => {
  // The list while its search's found cards stand over it is inert, and the same thread's card is
  // drawn in both: the first in the document is the list's, the one he pressed in is the layer's.
  it('his clicked Send on a found card: the press is read in that card, not the list\'s copy before it', () => {
    const under = card()
    const cover = document.createElement('div')
    cover.setAttribute('inert', '')
    document.body.insertBefore(cover, under.list)
    cover.appendChild(under.list)
    const over = card()
    // WebKit: a clicked Send focuses nothing, so the box is found by its key alone.
    active = null
    const press = boxPressOf(ID, 'tm-plums00001')
    expect(press?.card, 'the card in the layer').toBe(over.list.querySelector('[data-testid="org-thread"]'))
    expect(press?.typed).toBe(over.field)
    // Only the covered copy drawn: no press is read in it.
    over.list.remove()
    expect(boxPressOf(ID, 'tm-plums00001')).toBeNull()
    // The cover gone, the list's own card is his again.
    cover.removeAttribute('inert')
    expect(boxPressOf(ID, 'tm-plums00001')?.typed).toBe(under.field)
    cover.remove()
  })
})

describe('his clicked Send on a box: the focus goes to his new box', () => {
  it('read at his press: the Send disabled, the list\'s head took the focus, his box drawn before the answer', async () => {
    const c = card()
    active = c.send
    const press = boxPressOf(ID)
    expect(press?.before).toEqual(new Set(['tm-plums00001']))
    // The send: the Send disabled as the field empties (the focus falls), the list puts it on the card's head,
    // and his words' box is drawn, all before the send's answer (heard).
    active = c.head
    const mine = c.addBox('local-1796600000000')
    focusAfterWords(ID, press)
    await frames()
    expect(active, 'the focus in his new box\'s field').toBe(mine)
    c.list.remove()
  })
  // 2026-12-24: the card's own field is always drawn, and took the words he typed on after a Reply.
  it('from a message\'s own Reply the focus is the Reply\'s to place: the card\'s own field never takes it', async () => {
    const c = card()
    const place = document.createElement('div')
    place.setAttribute('data-testid', 'org-thread-box-reply-field')
    c.field.replaceWith(place)
    place.appendChild(c.field)
    const own = document.createElement('div')
    own.innerHTML = '<textarea data-testid="org-thread-follow-input"></textarea>'
    c.list.querySelector('[data-testid="org-thread"]')!.appendChild(own)
    const cards = own.querySelector<HTMLElement>('textarea')!
    cards.focus = () => { active = cards }
    // As his Send goes the focus is on a key of that message, never in the field any more.
    active = c.send
    const press = boxPressOf(ID, 'tm-plums00001')
    active = c.field
    focusAfterWords(ID, press)
    await frames()
    expect(active, 'his Reply, opened again as he types on').toBe(c.field)
    // Sent from the card's own field by a clicked Send, that Reply left open and empty: the field takes the focus back.
    active = cards
    const fromCard = boxPressOf(ID, 'tm-plums00001')
    active = c.head
    focusAfterWords(ID, fromCard)
    await frames()
    expect(active, 'the field he sent from').toBe(cards)
    c.list.remove()
  })
  it('the server\'s record taking the place of the drawn box: the focus follows into it', async () => {
    const c = card()
    active = c.field
    const press = boxPressOf(ID)
    const drawn = c.addBox('local-1796600000001')
    focusAfterWords(ID, press)
    await frames()
    expect(active).toBe(drawn)
    drawn.closest('li')!.remove()
    active = null
    const record = c.addBox('tm-plums00002')
    await frames()
    expect(active).toBe(record)
    c.list.remove()
  })
  it('the record coming later than the field\'s 3 s on a busy page: the focus still follows into it (round z, 1440 to 390 px, long words)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const c = card()
      active = c.send
      const press = boxPressOf(ID)
      active = c.head
      const drawn = c.addBox('local-1796600000003')
      focusAfterWords(ID, press)
      await frames()
      expect(active).toBe(drawn)
      vi.advanceTimersByTime(8_000)
      drawn.closest('li')!.remove()
      active = c.head
      const record = c.addBox('tm-plums00003')
      await frames()
      expect(active, 'the record\'s field, 8 s on').toBe(record)
      c.list.remove()
    } finally { vi.useRealTimers() }
  })
  it('read only at the answer, as before round z, the same page leaves the focus on the head (the cause)', async () => {
    const c = card()
    active = c.head
    c.addBox('local-1796600000002')
    focusAfterWords(ID)
    await frames()
    expect(active).toBe(c.head)
    c.list.remove()
  })
  // The task owner's decision 2026-12-13 (round zz): his words from box A that join a question of his still
  // waiting in box B (main's rule merges them there, no new box) take the focus into B, the box they went into.
  it('his words joining a question still waiting in another box: the focus goes into that box, by a click and by Enter', async () => {
    for (const by of ['click', 'enter'] as const) {
      const c = card()
      // Box B: a question of his still waiting for an answer, its own field.
      const waiting = c.addBox('tm-plums00009')
      const asked = document.createElement('div')
      asked.setAttribute('data-testid', 'org-thread-bubble')
      asked.setAttribute('data-message-id', 'tm-plums00009')
      waiting.closest('li')!.prepend(asked)
      // Box C, after B: live, its own field, his words never reach it (a rule that takes any live box would put the focus here).
      const other = c.addBox('tm-plums00010')
      active = by === 'click' ? c.send : c.field
      const press = boxPressOf(ID)
      expect(press?.said).toEqual(new Set(['tm-plums00009']))
      // The send: box A greyed ("Replied"), the list put the focus on the card's head, his words drawn in B.
      c.field.closest('li')!.setAttribute('data-ack-stay-box', '')
      active = c.head
      const words = document.createElement('div')
      words.setAttribute('data-testid', 'org-thread-bubble')
      words.setAttribute('data-message-id', 'local-1796600000009')
      waiting.closest('li')!.appendChild(words)
      focusAfterWords(ID, press)
      await frames()
      expect(active, `by ${by}: the focus in the field of the box his words joined`).toBe(waiting)
      expect(active, `by ${by}: never the box his words did not reach`).not.toBe(other)
      c.list.remove()
    }
  })
  it('the focus elsewhere at his press (another card, the page): no press is read', () => {
    active = null
    expect(boxPressOf(ID)).toBeNull()
  })
  // Review rz M2: a clicked Send in WebKit (the Mac app, iOS) focuses nothing and blurs his field, so the
  // focus is on the page at his press. The press is found by his box's own key.
  it('a clicked Send that left the focus on the page (WebKit): read by his box\'s key, the focus goes to his new box', async () => {
    const c = card()
    active = null
    const press = boxPressOf(ID, 'tm-plums00001')
    expect(press?.typed, 'his box\'s own field').toBe(c.field)
    expect(press?.before).toEqual(new Set(['tm-plums00001']))
    const mine = c.addBox('local-1796600000011')
    focusAfterWords(ID, press)
    await frames()
    expect(active).toBe(mine)
    expect(boxPressOf(ID, 'tm-plums00099'), 'a box not drawn: no press').toBeNull()
    c.list.remove()
  })
  // Review rz m5: stop() before the first frame runs cancels it; nothing places after it.
  it('stopped before its first frame (its time up): nothing is placed after', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const c = card()
      active = c.field
      const press = boxPressOf(ID)
      c.addBox('tm-plums00007')
      focusAfterWords(ID, press)
      vi.advanceTimersByTime(3_001)
      await frames()
      expect(active, 'the focus where he left it').toBe(c.field)
      c.list.remove()
    } finally { vi.useRealTimers() }
  })
})

// Review rz M1 (the task owner's decision 2026-12-13): once his box's field holds the focus and is still
// on the page, his focus anywhere else ends the follow; nothing is pulled back.
describe('his send from the card\'s one field (thread-card-field.tsx): the focus stays in it', () => {
  // The one field is the card's, at its end, filing under the newest box (2026-12-20): no box has a field, so
  // his words' new box is no field to go to; the field he typed in is the one that takes the focus, never blurred.
  // A card of a task below draws its one field in its answer row (PoppedThreadCard.tsx): with no name for it here, that field was blurred at his send.
  for (const [whose, id, open, close] of [
    ['its own', 'org-thread-follow', '<div data-testid="org-thread-follow" class="org-thread-follow is-card-field" data-files-under="tm-plums00001">', '</div>'],
    ['a task below\'s', 'org-thread-popped', '<div class="ask-card"><div class="ask-card-answer"><div data-testid="reply-composer">', '</div></div></div>'],
  ] as const) it(`${whose} card, by Enter and by a clicked Send the head took: the card\'s field keeps or gets the focus`, async () => {
    const list = document.createElement('ul')
    list.setAttribute('data-testid', 'org-threads')
    list.innerHTML = `<li class="${id === 'org-thread-popped' ? 'is-popped' : ''}" data-testid="org-thread" data-thread-id="${ID}"><button data-testid="org-thread-head"></button><ol>`
      + '<li data-testid="org-thread-entry" data-entry="tm-plums00001"></li></ol>'
      + `${open}<textarea data-testid="${id}-input"></textarea><button data-testid="${id}-send"></button>${close}</li>`
    document.body.appendChild(list)
    const [head, field, send] = ['org-thread-head', `${id}-input`, `${id}-send`].map((id) => list.querySelector<HTMLElement>(`[data-testid="${id}"]`)!)
    for (const el of [head!, field!, send!]) el.focus = () => { active = el }
    const newBox = (key: string) => list.querySelector('ol')!.insertAdjacentHTML('beforeend', `<li data-testid="org-thread-entry" data-entry="${key}"></li>`)
    // Enter in the field: read at his press by the box it files under, the field is what he typed in.
    active = field!
    const press = boxPressOf(ID, 'tm-plums00001')
    expect(press?.typed).toBe(field)
    newBox('tm-plums00002')
    focusAfterWords(ID, press)
    await frames()
    expect(document.activeElement, 'Enter: still in his field').toBe(field)
    // A clicked Send: disabled as the field empties, the list put the focus on the card's head.
    active = send!
    const clicked = boxPressOf(ID, 'tm-plums00002')
    expect(clicked?.card.dataset.threadId).toBe(ID)
    active = head!
    newBox('tm-plums00003')
    focusAfterWords(ID, clicked)
    await frames()
    expect(document.activeElement, 'a clicked Send: back in his field').toBe(field)
    list.remove()
    active = null
  })
})

describe('his focus moved after the field was placed: never taken back', () => {
  it('a click on a group head: the focus stays on that head', async () => {
    const c = card()
    const gh = document.createElement('button'); gh.setAttribute('data-testid', 'org-thread-group-head'); gh.focus = () => { active = gh }
    c.list.prepend(gh)
    active = c.field
    const press = boxPressOf(ID)
    const mine = c.addBox('local-1796600000005')
    focusAfterWords(ID, press)
    await frames()
    expect(active).toBe(mine)
    gh.focus()
    c.list.appendChild(document.createElement('div'))
    await frames()
    expect(active, 'his group head keeps the focus').toBe(gh)
    c.list.remove()
  })
  it('a click on plain words elsewhere (the focus to the page): the page keeps it', async () => {
    const c = card()
    active = c.field
    const press = boxPressOf(ID)
    const mine = c.addBox('local-1796600000006')
    focusAfterWords(ID, press)
    await frames()
    expect(active).toBe(mine)
    active = null
    c.list.appendChild(document.createElement('div'))
    await frames()
    expect(document.activeElement, 'the page keeps it').toBe(document.body)
    c.list.remove()
  })
})

// 2026-12-17, thread-decision-card.spec.ts Y on a busy host: after his Follow up the focus went into his
// new box's field, and a few seconds later the task's status changed: the card drew its boxes under
// another parent (thread-card-decision.tsx, kind "held" to "behind"), every box field was mounted anew,
// and the follow had ended at 3 s. The re-mount itself is gone (every kind draws its boxes in one tree:
// tests/web/decision-kind-keeps-boxes.test.ts), so the field keeps its focus with no follow. These are
// the cases the follow must still leave alone past its 3 s: a card gone to another group, his own
// Escape or click, a copy card's field.
describe('past the field\'s 3 s, or after his own move: nothing takes the focus back', () => {
  const NEW = 'tm-beans00002'
  /** A list by state: its groups, each with its head; cards drawn into a group, re-drawn in place. */
  function grouped() {
    const list = document.createElement('div')
    list.setAttribute('data-testid', 'org-threads')
    list.innerHTML = ['watching', 'needs', 'done'].map((g) => `<section data-testid="org-thread-group" data-group="${g}"><h3 data-testid="org-thread-group-head" tabindex="-1"></h3><ul></ul></section>`).join('')
    document.body.appendChild(list)
    const focusable = (el: HTMLElement) => { el.focus = () => { active = el } }
    const group = (g: string) => list.querySelector<HTMLElement>(`[data-group="${g}"]`)!
    const head = (g: string) => { const h = group(g).querySelector<HTMLElement>('h3')!; focusable(h); return h }
    const boxes = (keys: string[]) => {
      const ol = document.createElement('ol')
      ol.innerHTML = keys.map((k) => `<li data-testid="org-thread-entry" data-entry="${k}"><textarea data-testid="org-thread-box-follow-input"></textarea></li>`).join('')
      ol.querySelectorAll<HTMLElement>('textarea').forEach(focusable)
      return ol
    }
    const draw = (g: string, keys: string[], copy = false) => {
      const li = document.createElement('li')
      li.setAttribute('data-testid', 'org-thread')
      li.setAttribute('data-thread-id', ID)
      if (copy) li.setAttribute('data-copy', '')
      li.innerHTML = '<button data-testid="org-thread-head"></button>'
      li.appendChild(boxes(keys))
      group(g).querySelector('ul')!.appendChild(li)
      return li
    }
    const field = (card: Element, key: string) => card.querySelector<HTMLElement>(`[data-entry="${key}"] textarea`)!
    /** The card's boxes drawn anew under it, as React does: the focused field goes (its focusout), then its new self. */
    const redraw = (card: Element, keys: string[]) => {
      const was = active
      card.querySelector('ol')!.remove()
      was?.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('focusout', { bubbles: true }))
      card.appendChild(boxes(keys))
    }
    return { list, head, draw, field, redraw }
  }
  /** His own move of the focus off the field (Tab, Escape, a click): the browser's focusout on the field it left. */
  const moveFocus = (to: HTMLElement | null) => {
    const was = active
    active = to
    was?.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('focusout', { bubbles: true }))
  }
  /** His Follow up from the card's first box, the server's record of his new box in, the focus placed in its field. */
  async function followedUp(c: ReturnType<typeof grouped>, card: HTMLElement) {
    active = c.field(card, 'tm-beans00001')
    const press = boxPressOf(ID)
    card.querySelector('ol')!.insertAdjacentHTML('beforeend', `<li data-testid="org-thread-entry" data-entry="${NEW}"><textarea data-testid="org-thread-box-follow-input"></textarea></li>`)
    const mine = c.field(card, NEW)
    mine.focus = () => { active = mine }
    focusAfterWords(ID, press)
    await frames()
    expect(active, 'the focus in his new box\'s field').toBe(mine)
    return mine
  }

  it('the card moving to another group: the focus stays on the head of the group it left (2026-11-25 rule)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const c = grouped()
      const needsHead = c.head('needs')
      const card = c.draw('needs', ['tm-beans00001'])
      const mine = await followedUp(c, card)
      vi.advanceTimersByTime(4_000)
      card.remove()
      mine.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('focusout', { bubbles: true }))
      const moved = c.draw('done', ['tm-beans00001', NEW])
      active = needsHead
      await frames()
      expect(active, 'the head of the group the card left').toBe(needsHead)
      expect(active).not.toBe(c.field(moved, NEW))
      c.list.remove()
    } finally { vi.useRealTimers() }
  })
  it('his Escape or a click elsewhere before the re-draw: the focus is not pulled back, in the 3 s and past them', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      for (const [by, wait] of [['escape', 4_000], ['click', 4_000], ['escape', 1_000]] as const) {
        const c = grouped()
        const card = c.draw('needs', ['tm-beans00001'])
        await followedUp(c, card)
        vi.advanceTimersByTime(wait)
        const elsewhere = document.createElement('button')
        elsewhere.focus = () => { active = elsewhere }
        document.body.appendChild(elsewhere)
        // Escape lets the field go to the page; a click puts the focus on what he clicked.
        moveFocus(by === 'escape' ? null : elsewhere)
        await frames()
        c.redraw(card, ['tm-beans00001', NEW])
        await frames()
        expect(document.activeElement, `${by} at ${wait} ms: where he put it`).toBe(by === 'escape' ? document.body : elsewhere)
        elsewhere.remove()
        c.list.remove()
      }
    } finally { vi.useRealTimers() }
  })
  it('his card gone from the list, a copy with the same boxes in Watching: the copy\'s field never takes the focus', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const c = grouped()
      const needsHead = c.head('needs')
      const copy = c.draw('watching', ['tm-beans00001', NEW], true)
      const card = c.draw('needs', ['tm-beans00001'])
      const mine = await followedUp(c, card)
      vi.advanceTimersByTime(4_000)
      // Moved to a group folded shut: drawn nowhere on the list.
      card.remove()
      mine.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('focusout', { bubbles: true }))
      c.redraw(copy, ['tm-beans00001', NEW])
      active = needsHead
      await frames()
      expect(active, 'the group head keeps it').toBe(needsHead)
      expect(active).not.toBe(c.field(copy, NEW))
      c.list.remove()
    } finally { vi.useRealTimers() }
  })
})
