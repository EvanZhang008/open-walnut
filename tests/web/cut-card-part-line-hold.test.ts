/**
 * A card he reads, cut by the list's top edge, holds the part of it he looks at
 * (web/src/hooks/scroll-anchor-rows.ts lookedPart and partSeen, read by scroll-anchor.ts cutReadTop):
 *  - the part cut by that edge too: the line of it at the edge holds, the words he reads there, so what
 *    grows inside the part above the view moves nothing in view (review of rsfix2, medium 1: a 120 px
 *    picture opened in the part above the view dropped the text he read 120 px, the part's top held);
 *  - his field drawn anew where he pressed, in the same commit that changes the card's height: the box
 *    around it, still drawn, holds (minor 1: only the field was kept, and the card's top held).
 * A fake layout on linkedom (as tests/web/line-anchor-top-line.test.ts): each element's box is set by the
 * test, each text node's lines run LINE px apart from the top the test gives it.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { lookedPart, partSeen, readAnchor } from '../../web/src/hooks/scroll-anchor-rows'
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
    window: dom.window, document: dom.document, Node: dom.window.Node, NodeFilter, HTMLElement: dom.window.HTMLElement,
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

  it('words streamed at the part\'s end move nothing: the line at the edge did not move', () => {
    const { box, card, entry } = page()
    const held = readAnchor(box, ROWS, card, { parts: PARTS, pressed: [] })!
    entry.at.height += 60
    card.at.height += 60
    expect(partSeen(held)?.moved).toBe(0)
    expect(cutReadTop(-900, 1200, 1260, 400, false, partSeen(held))).toBe(-900)
  })

  // 2026-12-23, 800 px: his Follow up filed his words above the field he typed them in, pinned at the list's
  // bottom, and holding that field scrolled his card 54 px up.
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

  // 2026-12-23, typing mid list: a card 855 px tall landed above the card he typed in, which was cut by the top
  // edge with its end in view. Before the scroll was put back the card ended below the view, where the box pins
  // the field he pressed in 157 px up in its card; read as the field's own move, the card was held 157 px lower.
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

  // Review of 9bceb9f2 round 2 (F3): the stay label (stay-label.tsx, thread-ack-stay.css: position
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

// 2026-12-23, "this page must be static": his question and then its answer, drawn above the field he sent it
// from, pushed the words he had just read up 118 and 168 px, as the field was what held.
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
})
