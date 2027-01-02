/**
 * A card being read, cut by the list's top edge, holds the part of it in view
 * (web/src/hooks/scroll-anchor-rows.ts lookedPart and partSeen, read by scroll-anchor.ts cutReadTop):
 *  - the part cut by that edge too: the line of it at the edge holds, the words being read there, so what
 *    grows inside the part above the view moves nothing in view (with the part's top held instead, a 120 px
 *    picture opened in the part above the view would drop the text being read by 120 px);
 *  - the pressed field drawn anew, in the same commit that changes the card's height: the box
 *    around it, still drawn, holds (with only the field kept, the card's top would hold instead).
 * A fake layout on linkedom (as tests/web/line-anchor-top-line.test.ts): each element's box is set by the
 * test, each text node's lines run LINE px apart from the top the test gives it.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { OPENS_ABOVE, lookedPart, partSeen, readAnchor } from '../../web/src/hooks/scroll-anchor-rows'
import { caretHold, fieldMoved } from '../../web/src/hooks/scroll-anchor-field'
import { cutReadTop } from '../../web/src/hooks/scroll-anchor'

const LINE = 22
const GLYPH = 18
const LINE_CHARS = 10
const rect = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 400, width: 400, x: 0, y: top, toJSON() {} }) as DOMRect

/** Where each text node's first line starts on screen, for the fake layout below. */
const lineTops = new Map<Node, number>()
const charRect = (node: Node, i: number) => rect(lineTops.get(node)! + Math.floor(i / LINE_CHARS) * LINE, GLYPH)

class FakeRange {
  node: Node | null = null
  start = 0
  end = 0
  selectNodeContents(n: Node) { this.node = n; this.start = 0; this.end = (n as Text).data.length }
  setStart(n: Node, o: number) { this.node = n; this.start = o }
  setEnd(_n: Node, o: number) { this.end = o }
  getClientRects() {
    const lines = new Map<number, DOMRect>()
    for (let i = this.start; i < this.end; i++) lines.set(Math.floor(i / LINE_CHARS), charRect(this.node!, i))
    return [...lines.values()]
  }
  getBoundingClientRect() { const r = this.getClientRects(); return r.length ? rect(r[0]!.top, r[r.length - 1]!.bottom - r[0]!.top) : rect(0, 0) }
}

const NodeFilter = { SHOW_ELEMENT: 0x1, SHOW_TEXT: 0x4, FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3 }
type Filter = { acceptNode(n: Node): number }

/** A TreeWalker that honours its filter as the DOM does (linkedom's ignores it). */
function treeWalker(root: Node, show: number, filter: Filter) {
  const out: Node[] = []
  const visit = (n: Node) => {
    for (const c of Array.from(n.childNodes)) {
      const shown = (c.nodeType === 1 && show & NodeFilter.SHOW_ELEMENT) || (c.nodeType === 3 && show & NodeFilter.SHOW_TEXT)
      const verdict = shown ? filter.acceptNode(c) : NodeFilter.FILTER_SKIP
      if (verdict === NodeFilter.FILTER_ACCEPT) out.push(c)
      if (verdict !== NodeFilter.FILTER_REJECT) visit(c)
    }
  }
  visit(root)
  let i = 0
  return { nextNode: () => out[i++] ?? null }
}

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, {
    window: dom.window, document: dom.document, Element: dom.window.Element, Node: dom.window.Node, NodeFilter, HTMLElement: dom.window.HTMLElement,
    getComputedStyle: (e: Element) => ({ position: e.getAttribute('data-position') ?? 'static', bottom: e.getAttribute('data-bottom') ?? 'auto' }),
  })
  Object.assign(document, { createRange: () => new FakeRange(), createTreeWalker: treeWalker })
})

/** An element laid out at `top`, `height` tall (both changed later through `at`). */
function el(tag: string, testid: string | null, top: number, height: number) {
  const e = document.createElement(tag)
  if (testid) e.setAttribute('data-testid', testid)
  const box = { top, height }
  e.getBoundingClientRect = () => rect(box.top, box.height)
  e.getClientRects = () => (box.height > 0 ? [rect(box.top, box.height)] : []) as unknown as DOMRectList
  return Object.assign(e, { at: box })
}

const ROWS = '[data-testid="org-thread"]'
const PARTS = '[data-testid="org-thread-entry"], [data-testid="reply-composer"]'

/** A list box `view` px tall at the page's top holding one card. */
function list(card: Element, view = 400) {
  const box = el('div', null, 0, view)
  Object.defineProperty(box, 'clientHeight', { get: () => view })
  box.appendChild(card)
  document.body.appendChild(box)
  return box
}

describe('the part he looks at, itself cut by the list\'s top edge, holds by its line at that edge', () => {
  // The review's numbers: the card -900..300 in a 400 px view, the entry at its middle -800..200, a picture
  // in it at -500 (opened to 120 px later), and a paragraph whose lines run from -160 across the top edge.
  function page() {
    const card = el('div', 'org-thread', -900, 1200)
    const entry = el('div', 'org-thread-entry', -800, 1000)
    const img = el('img', null, -500, 0)
    const p = el('p', null, -160, 15 * LINE)
    const text = document.createTextNode('w'.repeat(15 * LINE_CHARS))
    lineTops.set(text, -160)
    p.appendChild(text)
    entry.append(img, p)
    card.appendChild(entry)
    const box = list(card)
    return { box, card, entry, img, p, text }
  }

  it('holds the line at the edge: a picture opened in the part above the view moves nothing in view', () => {
    const { box, card, entry, img, p, text } = page()
    const held = readAnchor(box, ROWS, card, { parts: PARTS, pressed: [] })!
    expect(lookedPart(card, { parts: PARTS, pressed: [] }, 0, 400).part).toBe(entry)
    // The picture opens to 120 px: everything under it in the part goes 120 px down, the card 120 px taller.
    img.at.height = 120
    p.at.top += 120
    lineTops.set(text, -40)
    entry.at.height += 120
    card.at.height += 120
    // The card goes up by the picture: the line he reads at the edge, and all under it, stay (the part's top
    // held kept the card at -900 and dropped them 120 px).
    expect(partSeen(held)).toEqual({ moved: 120, foot: false })
    expect(cutReadTop(-900, 1200, 1320, 400, false, partSeen(held))).toBe(-1020)
  })

  // A short card: the middle of the view is under its last message, and the card's own keys are the lines nearest it. What is said
  // next is drawn over those keys, so one of them held takes the message up by the height of it.
  it.each([['the card\'s own', false], ['its Request\'s own', true]])('the middle is under the last message, %s keys there: the message holds as the next one comes in under it', (_, inRequest) => {
    const parts = `${PARTS}, [data-testid="org-request-response"]`
    const card = el('div', 'org-thread', -60, 330), request = el('div', 'org-thread-entry', -20, inRequest ? 280 : 170), said = el('div', 'org-request-response', 0, 140), words = document.createTextNode('w'.repeat(LINE_CHARS)), keys = document.createTextNode('Task')
    said.append(words); request.append(said); card.append(request); (inRequest ? request : card).append(keys)
    lineTops.set(words, 80); lineTops.set(keys, 210)
    const held = readAnchor(list(card), ROWS, card, { parts, pressed: [said], middle: true })!
    // The next message, 150 px of it, comes in between the last one and the keys.
    ;(card as any).at.height += 150; (request as any).at.height += 150
    lineTops.set(keys, 360)
    expect(cutReadTop(held.top, held.height, 480, 400, false, partSeen(held)), 'nothing he reads moves').toBe(-60)
  })

  // The middle is under the last words of a part, among its time and keys: its own top held, and all between that and what he read moved him.
  it.each([
    ['the next line of the card holds, what comes in over it moves nothing', 230, true],
    ['the last one over the middle holds when it is nearer', 320, false],
    ['with no line under it, the last one over the middle holds', null, false],
  ])('no line of the part at the middle or under it: %s', (_, below, next) => {
    const card = el('div', 'org-thread', -300, 900)
    const entry = el('div', 'org-thread-entry', 20, 190), last = el('p', null, 150, LINE)
    const words = document.createTextNode('w'.repeat(LINE_CHARS)), under = document.createTextNode('v'.repeat(LINE_CHARS))
    lineTops.set(words, 150)
    last.appendChild(words)
    entry.appendChild(last)
    card.appendChild(entry)
    const answer = el('div', 'org-thread-entry', 215, 200), p = el('p', null, below ?? 0, LINE)
    lineTops.set(under, below ?? 0)
    p.appendChild(under)
    answer.appendChild(p)
    if (below) card.appendChild(answer)
    const held = readAnchor(list(card), ROWS, card, { parts: PARTS, pressed: [], middle: true })!
    if (next) { lineTops.set(under, 330); p.at.top += 100; answer.at.top += 100 }
    else { lineTops.set(words, 250); last.at.top += 100; entry.at.height += 100 }
    card.at.height += 100
    expect(partSeen(held)?.moved).toBe(100)
  })

  it('words streamed at the part\'s end move nothing: the line at the edge did not move', () => {
    const { box, card, entry } = page()
    const held = readAnchor(box, ROWS, card, { parts: PARTS, pressed: [] })!
    entry.at.height += 60
    card.at.height += 60
    expect(partSeen(held)?.moved).toBe(0)
    expect(cutReadTop(-900, 1200, 1260, 400, false, partSeen(held))).toBe(-900)
  })

  // With the card's top in view, a newer part can fold the pressed part away. Holding the card's top then would
  // move the words at the middle up by the height that left, so the part at the middle holds instead.
  it('the part he pressed leaves: the words at the middle of the view hold, wherever the card\'s top is', () => {
    const card = el('div', 'org-thread', 48, 340)
    const pressed = el('div', 'org-thread-entry', 60, 117)
    const read = el('div', 'org-thread-entry', 185, 143)
    card.append(pressed, read)
    const box = list(card)
    const held = readAnchor(box, ROWS, card, { parts: PARTS, pressed: [pressed], middle: true })!
    expect(partSeen(held), 'as long as it stands, his press holds').toEqual({ moved: 0, foot: false })
    pressed.remove()
    read.at.top = 60
    card.at.height = 303
    expect(partSeen(held)).toEqual({ moved: -125, foot: false })
    expect(cutReadTop(48, 340, 303, 400, false, partSeen(held)), 'the card comes down by what left').toBe(173)
  })

  // 2026-12-30: a press on a folded Request opened it as another element, and the line he pressed went up 205 px.
  it.each([[205, 0, 'its top holds as it opens'], [-125, -125, 'what he reads under it holds as it folds']])('the Request he pressed is drawn anew, %i px taller, what holds moved %i px in the card: %s', (by, moved) => {
    const card = el('div', 'org-thread', 48, 340)
    const pressed = el('div', 'org-thread-entry', 60, 150)
    const read = el('div', 'org-thread-entry', 215, 143)
    pressed.setAttribute('data-request', 'rq1')
    card.append(pressed, read)
    const box = list(card)
    const held = readAnchor(box, ROWS, card, { parts: PARTS, pressed: [pressed], middle: true })!
    const anew = el('div', 'org-thread-entry', 60, 150 + by)
    anew.setAttribute('data-request', 'rq1')
    pressed.replaceWith(anew)
    read.at.top += by
    card.at.height += by
    expect(partSeen(held)?.moved).toBe(moved)
  })

  // A reply sent from inside a message can add content to it above the line being read. The part's top does not
  // move then, but the line does, so the line is what must hold.
  it.each(['in the part he pressed', 'in a part inside it'])('the middle of the view is %s: the line there holds, not the part\'s top', (where) => {
    const card = el('div', 'org-thread', 40, 340)
    const entry = el('div', 'org-thread-entry', 60, 320)
    const inner = where.startsWith('in a') ? el('div', 'org-thread-entry', 80, 290) : null
    const p = el('p', null, 100, 10 * LINE)
    const text = document.createTextNode('w'.repeat(10 * LINE_CHARS))
    lineTops.set(text, 100)
    p.appendChild(text)
    if (inner) entry.appendChild(inner)
    ;(inner ?? entry).appendChild(p)
    card.appendChild(entry)
    const held = readAnchor(list(card), ROWS, card, { parts: PARTS, pressed: [entry], middle: true })!
    if (inner) inner.at.height += 202
    p.at.top += 202
    lineTops.set(text, 302)
    entry.at.height += 202
    card.at.height += 202
    expect(partSeen(held)?.moved).toBe(202)
  })

  // A sent follow up is filed above the field it was typed in. While that field is pinned at the list's bottom,
  // its place on screen does not tell where the card is, so holding it would scroll the card.
  it('a field pinned at the bottom of the view is no part to hold, the box above it is; at its own place, the card ending in view, it is', () => {
    const card = el('div', 'org-thread', -30, 445)
    const entry = el('div', 'org-thread-entry', 133, 121)
    const field = el('div', 'reply-composer', 262, 68)
    const row = el('div', null, 262, 68)
    row.setAttribute('data-position', 'sticky')
    row.setAttribute('data-bottom', '32px')
    row.appendChild(field)
    card.append(entry, row)
    list(card, 362)
    const look = { parts: PARTS, pressed: [field] }
    expect(lookedPart(card, look, 0, 362).part).toBe(entry)
    expect(lookedPart(card, look, 0, 420).part).toBe(field)
  })

  // A card can land above the card being typed in, which is cut by the top edge with its end in view. Until the
  // scroll is put back, that card ends below the view, where the box pins the pressed field higher up in its card.
  // Read as the field's own move, that shift would hold the card too low by the same amount.
  it('a pinned field he pressed in is not read while its card ends below the view: what landed above moves the card nowhere', () => {
    const card = el('div', 'org-thread', -31, 422)
    const field = el('div', 'reply-composer', 310, 68)
    const row = el('div', null, 310, 68)
    row.setAttribute('data-position', 'sticky')
    row.setAttribute('data-bottom', '0px')
    row.appendChild(field)
    card.appendChild(row)
    const box = list(card, 673)
    const held = readAnchor(box, ROWS, card, { parts: PARTS, pressed: [field] })!
    expect(held.holds?.[0]?.node).toBe(field)
    // 855 px land above: the card stands at 824, below the view, and the box pins its field 157 px up in it.
    card.at.top = 824
    field.at.top = row.at.top = 824 + 341 - 157
    expect(partSeen(held, 0, 673)).toEqual({ moved: undefined, foot: held.foot })
    expect(cutReadTop(-31, 422, 422, 673, false, partSeen(held, 0, 673))).toBe(-31)
    // News inside the card itself, its end still in view: the field stands at its own place, and its move is read.
    card.at.top = -31
    card.at.height = 462
    field.at.top = row.at.top = 350
    expect(partSeen(held, 0, 673)?.moved).toBe(40)
    expect(cutReadTop(-31, 422, 462, 673, false, partSeen(held, 0, 673))).toBe(-71)
  })

  // The stay label (stay-label.tsx, thread-ack-stay.css: position
  // absolute in the box it greys, drawn at his press and gone after) lies over the part's words. Its
  // words are not the ones he reads, and they go with it: the line held is the part's own.
  it('passes over a label laid over the part: the line at the edge is the part\'s own words', () => {
    const { box, card, entry, p, text } = page()
    const label = el('span', null, -10, 28)
    label.setAttribute('data-position', 'absolute')
    const words = document.createTextNode('Acknowledged')
    lineTops.set(words, -5)
    label.appendChild(words)
    entry.insertBefore(label, p)
    const held = readAnchor(box, ROWS, card, { parts: PARTS, pressed: [] })!
    const { holds } = lookedPart(card, { parts: PARTS, pressed: [] }, 0, 400)
    expect(holds[0]?.node).toBe(text)
    // The label goes: the line held is still drawn, and it did not move.
    entry.removeChild(label)
    expect(partSeen(held)?.moved).toBe(0)
  })

  // The mark before the words of a row that opens in place turns as it opens: its box is taller and higher half way, and held, it scrolled the list by that.
  it('passes over the mark that turns as a row opens: the words beside it hold', () => {
    const { box, card, entry, p } = page()
    const row = el('button', null, -5, 20), mark = el('span', null, 0, 12), word = el('span', null, -4, 18)
    // A browser names it in small letters, this DOM does not.
    const icon = Object.defineProperty(el('svg', null, 0, 12), 'tagName', { value: 'svg' })
    mark.className = 'wn-disclosure-chevron'
    const said = document.createTextNode('Acknowledged')
    lineTops.set(said, -4)
    mark.appendChild(icon)
    word.appendChild(said)
    row.append(mark, word)
    entry.insertBefore(row, p)
    const held = readAnchor(box, ROWS, card, { parts: PARTS, pressed: [] })!
    expect(held.holds?.[0]?.node).toBe(said)
    expect(held.holds?.some((h) => h.node === icon)).toBe(false)
  })

  // The word of what he did is on the card's top line too: with his Undo it goes, and that other one is no place to hold.
  it('the word his Undo takes away never holds, though the card says it elsewhere too', () => {
    const { box, card, entry, p } = page()
    const word = el('span', null, -5, 20)
    word.setAttribute(OPENS_ABOVE, '')
    const said = document.createTextNode('Acknowledged')
    lineTops.set(said, -5)
    word.appendChild(said)
    entry.insertBefore(word, p)
    const top = el('div', null, -400, 20), same = document.createTextNode('Acknowledged')
    lineTops.set(same, -400)
    top.appendChild(same)
    card.insertBefore(top, entry)
    const held = readAnchor(box, ROWS, card, { parts: PARTS, pressed: [] })!
    expect(held.holds?.some((h) => h.node === said)).toBe(false)
    entry.removeChild(word)
    expect(partSeen(held)?.moved).toBe(0)
  })

  it('passes over a key whose words open above it: the part holds, and they come where the key was', () => {
    const { card, entry, p } = page()
    p.setAttribute(OPENS_ABOVE, '')
    expect(lookedPart(card, { parts: PARTS, pressed: [entry] }, 0, 400).holds[0]?.node).toBe(entry)
  })

  it('the line drawn anew, the part still there: the part holds, as before', () => {
    const { box, card, entry, p } = page()
    const held = readAnchor(box, ROWS, card, { parts: PARTS, pressed: [] })!
    entry.removeChild(p)
    const above = el('div', null, -900, 26)
    card.insertBefore(above, entry)
    entry.at.top += 26
    card.at.height += 26
    expect(partSeen(held)?.moved).toBe(26)
  })
})

describe('his field drawn anew where he pressed: the box around it, still drawn, holds', () => {
  it('holds the decision box he pressed in when his field is drawn anew in the commit that grows the card', () => {
    // 1280 px shape, a 1299 px view: the card -884..1285, his decision box -43..1206 (the card's last part)
    // with his field 1081..1197 in it.
    const card = el('div', 'org-thread', -884, 2169)
    const earlier = el('div', 'org-thread-entry', -835, 784)
    const decision = el('div', 'org-thread-entry', -43, 1249)
    const field = el('div', 'reply-composer', 1081, 116)
    decision.appendChild(field)
    card.append(earlier, decision)
    const box = list(card, 1299)
    const look = { parts: PARTS, pressed: [field, decision] }
    const held = readAnchor(box, ROWS, card, look)!
    // One commit: his field turns into his words (a new element) and the 26 px answer is drawn under them.
    decision.removeChild(field)
    decision.append(el('div', null, 1081, 60), el('div', null, 1141, 26))
    decision.at.height += 26
    card.at.height += 26
    // The box did not move in the card: the card keeps its top, the box and his words stay (only the field
    // kept: none drawn, the card's foot, so its bottom held and the box went 26 px up).
    expect(partSeen(held)).toEqual({ moved: 0, foot: true })
    expect(cutReadTop(-884, 2169, 2195, 1299, false, partSeen(held))).toBe(-884)
  })
})

// What is being read must not move when a message is added. Until 2026-12-23 a question and then its answer, drawn above
// the field the question was sent from, pushed the words just read up 118 and 168 px, as the field was what held.
describe('the field at a card\'s end, the card ending in view', () => {
  const sent = (words: string, entryEnds = 240) => {
    const card = el('div', 'org-thread', -300, 640)
    const entry = el('div', 'org-thread-entry', -260, entryEnds + 260)
    const field = el('div', 'reply-composer', entryEnds + 22, 68)
    const area = document.createElement('textarea') as unknown as HTMLTextAreaElement
    area.value = words
    field.appendChild(area)
    card.append(entry, field)
    const box = list(card, 400), look = { parts: PARTS, pressed: [field] }
    const grow = (px: number) => {
      const more = el('div', 'org-thread-entry', field.at.top, px)
      card.insertBefore(more, field)
      field.at.top += px
      card.at.height += px
      return more
    }
    return { area, card, grow, read: () => readAnchor(box, ROWS, card, look)! }
  }
  it('holds the field while his words are in it', () => {
    const { grow, read } = sent('And the pump?')
    const held = read()
    grow(118)
    expect(partSeen(held)?.moved).toBe(118)
  })
  it('as he sends them, and as the answer comes, what he reads holds and both grow below it', () => {
    const { area, grow, read } = sent('And the pump?')
    const typed = read()
    area.value = ''
    grow(118)
    expect(partSeen(typed)?.moved).toBe(0)
    const read2 = read()
    grow(168)
    expect(partSeen(read2)?.moved).toBe(0)
  })
  it('the answer he watched being written, drawn anew once it is stored, leaves the message over it to hold, not his empty field', () => {
    const { area, card, grow, read } = sent('And the pump?', 40)
    area.value = ''
    const writing = grow(240), held = read()
    expect(held.holds?.[0]?.node, 'the message at the middle of what is in view').toBe(writing)
    card.removeChild(writing)
    grow(300)
    expect(partSeen(held)?.moved).toBe(0)
  })
  it('its messages folded: the card\'s own words over the field hold, the nearest first, as its summary above the view grows', () => {
    const card = el('div', 'org-thread', -71, 380)
    const summary = el('div', null, -17, 20), id = el('div', null, 20, 20), earlier = el('div', null, 98, 20)
    const pinned = el('div', null, 0, 20), field = el('div', 'reply-composer', 144, 58)
    pinned.setAttribute('data-position', 'sticky')
    for (const [e, text, top] of [[summary, 'The pears', -17], [pinned, 'Pears', 2], [id, 'th-1', 20], [earlier, 'Earlier 1', 98]] as const) {
      const t = document.createTextNode(text)
      lineTops.set(t, top)
      e.appendChild(t)
    }
    field.appendChild(Object.assign(el('textarea', null, 150, 24) as unknown as HTMLTextAreaElement, { value: '' }))
    card.append(summary, pinned, id, earlier, field)
    const held = readAnchor(list(card, 339), ROWS, card, { parts: PARTS, pressed: [field] })!
    expect(held.holds!.slice(0, 2).map((h) => h.node.textContent)).toEqual(['Earlier 1', 'th-1'])
    expect(held.holds!.some((h) => ['Pears', 'The pears'].includes(h.node.textContent!)), 'never what is pinned, nor what is over the edge').toBe(false)
    // The summary gets one line more: all under it goes down in the card by it, and the card goes up by as much.
    for (const t of [id.firstChild!, earlier.firstChild!]) lineTops.set(t, lineTops.get(t)! + 20)
    expect(partSeen(held)?.moved).toBe(20)
    earlier.remove()
    expect(partSeen(held)?.moved, 'the nearest one gone, the next holds').toBe(20)
  })
  it.each([['over the middle', 400], ['across it', 340]])('a decision with his nine lines %s of the view: as he sends them the question over them holds, never what stood under them', (_, view) => {
    const card = el('div', 'org-thread', -40, 735), decision = el('div', 'org-thread-entry', 60, 500)
    const asked = el('p', null, 90, 20), field = el('div', 'reply-composer', 150, 114), key = el('svg', null, 240, 16), option = el('p', null, 280, 20)
    for (const [e, text, top] of [[asked, 'Which day', 90], [option, 'On Monday', 280]] as const) {
      const t = document.createTextNode(text)
      lineTops.set(t, top)
      e.appendChild(t)
    }
    const area = Object.assign(el('textarea', null, 150, 90) as unknown as HTMLTextAreaElement, { value: 'one of nine lines' })
    field.append(area, key)
    decision.append(asked, field, option)
    card.appendChild(decision)
    const held = readAnchor(list(card, view), ROWS, card, { parts: PARTS, pressed: [field], middle: true })!
    // Sent: the field gives up its lines, the options under it go up by them, and his answer stands under those.
    area.value = ''
    field.at.height -= 81
    for (const e of [key, option]) e.at.top -= 81
    lineTops.set(option.firstChild!, 280 - 81)
    expect(partSeen(held)?.moved).toBe(0)
  })
})

// While the user types in the field at a card's foot, an answer the agent writes to that card must not move the field.
// Holding the card's top when it is in view would push the field down by the answer's height, so the field itself holds.
describe('the field his caret is in holds by its own place on the screen', () => {
  const VIEW = 600
  /** A card at `top`, `height` tall, its field (68 px) in a row pinned at the list's bottom (`sticky`) and ending at the card's end. */
  const typing = (top: number, height: number, sticky = true, words = 'Net the east row') => {
    const card = el('div', 'org-thread', top, height)
    const row = el('div', null, 0, 80), field = el('div', 'reply-composer', 0, 68)
    if (sticky) { row.setAttribute('data-position', 'sticky'); row.setAttribute('data-bottom', '0px') }
    const area = Object.assign(el('textarea', null, 0, 24) as unknown as HTMLTextAreaElement & { at: { top: number; height: number } }, { value: words })
    field.appendChild(area)
    row.appendChild(field)
    card.append(el('div', 'org-thread-entry', top + 40, 100), row)
    const box = list(card, VIEW)
    /** The list's own layout: the row at the card's end, or pinned at the view's while the card ends below it. */
    const lay = () => { row.at.top = Math.min(card.at.top + card.at.height, sticky ? VIEW : Infinity) - row.at.height; field.at.top = row.at.top + 4; area.at.top = field.at.top + 10 }
    lay()
    const read = () => readAnchor(box, ROWS, card, { parts: PARTS, pressed: [field], field: area })!
    /** `px` of an answer drawn above the field, then the scroll the keeper asks for: how far the field moved. */
    const grow = (px: number, held = read()) => {
      const was = area.at.top
      card.at.height += px
      lay()
      const moved = fieldMoved(held, box, false)
      if (moved !== undefined) card.at.top -= moved
      lay()
      return { moved, shift: area.at.top - was }
    }
    return { card, row, area, box, read, grow, lay }
  }

  it('the card\'s top in view: what comes in above the field goes upward', () => {
    expect(typing(100, 300).grow(73)).toEqual({ moved: 73, shift: 0 })
    expect(typing(100, 300, false).grow(52), 'a row no list pins, as at 390').toEqual({ moved: 52, shift: 0 })
  })

  it('an answer taller than the room under it: read while the list pins it above its own place, it still stays', () => {
    expect(typing(100, 300).grow(500)).toEqual({ moved: 500, shift: 0 })
  })

  it('pinned at the list\'s bottom it stands still by itself, and the card is held by what he reads', () => {
    expect(typing(100, 700).grow(73)).toEqual({ moved: undefined, shift: 0 })
  })

  it('pinned, and at its own place once the card got shorter: it comes back to where it was pinned, unless he scrolled', () => {
    const t = typing(100, 520)
    expect(t.grow(-60)).toEqual({ moved: -40, shift: 0 })
    const u = typing(100, 520), held = u.read()
    u.card.at.top -= 60
    u.lay()
    expect(fieldMoved(held, u.box, true), 'his own scroll took it up').toBeUndefined()
  })

  it('grown by his own words it keeps its top line', () => {
    const t = typing(100, 300), held = t.read(), was = t.area.at.top
    t.area.at.height += 40
    t.row.at.height += 40
    t.card.at.height += 40
    t.lay()
    expect(fieldMoved(held, t.box, false)).toBe(0)
    expect(t.area.at.top).toBe(was)
  })

  it('an empty field he is about to write in holds too; one he sent from does not, and what he reads holds', () => {
    expect(typing(100, 300, true, '').grow(73)).toEqual({ moved: 73, shift: 0 })
    const t = typing(100, 300), held = t.read()
    t.area.value = ''
    expect(t.grow(73, held).moved).toBeUndefined()
    // Out of sight with his focus still in it after a send: nothing holds by it, before or after he sent.
    const u = typing(100, 300, true, ''), was = u.read()
    u.row.setAttribute('data-stays', '')
    expect(fieldMoved(was, u.box, false)).toBeUndefined()
    expect(u.read().field ?? null).toBeNull()
  })
})

// What he reads holds once he sent (2026-12-23), also when the page draws a new field and gives it the caret back
// (2026-12-25, a typed reply on a decision: its answer moved the card 27 px).
describe('which field is his: the one he writes in or went into himself, never one the page gave the caret after he sent', () => {
  const area = (value = '') => Object.assign(document.createElement('textarea'), { value }) as unknown as HTMLTextAreaElement
  let at: Element | null = null
  let act = false
  const hold = () => { Object.defineProperty(document, 'activeElement', { configurable: true, get: () => at }); at = null; act = false; return caretHold(() => act) }

  it('his words in it: it holds; sent, it does not; written in again, it does', () => {
    const c = hold(), a = area('Net it')
    at = a
    expect(c.field()).toBe(a)
    a.value = ''
    expect(c.field(), 'the words went with no key of his').toBeNull()
    a.value = 'And'
    c.wrote(a)
    expect(c.field()).toBe(a)
    a.value = ''
    c.wrote(a)
    expect(c.field(), 'he took the last word out himself').toBe(a)
  })

  it('empty: his press in it or a key of his that opened it holds it; the caret given back by the page does not', () => {
    const c = hold(), sent = area('Net it'), anew = area()
    at = sent
    c.field()
    at = anew
    c.focused(anew)
    expect(c.field(), 'the page drew it after he sent').toBeNull()
    c.pressed(anew)
    expect(c.field()).toBe(anew)
    const reply = area()
    act = true
    c.focused(reply)
    at = reply
    act = false
    expect(c.field(), 'his Reply opened it').toBe(reply)
  })
})
