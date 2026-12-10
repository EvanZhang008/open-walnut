/**
 * A question mark keeps the Range its passage was found at only while nothing changed in its
 * message (web/src/hooks/useThreadMarks.ts placedRange): a derive runs after every change under a
 * chat, and locating every passage again was about 400 ms of one Home to Org on the user's page
 * weight (2026-12-10). Rows drawn or dropped elsewhere leave it; a change inside its message row,
 * another quote, a node gone or different text locate it again.
 */
import { describe, expect, it } from 'vitest'
// linkedom is in the repo root's node_modules (a transitive dependency), as dom-setup.ts reads it.
import { parseHTML } from '../../node_modules/linkedom/esm/index.js'
import { placeOf, placedRange, touchedAndAbove, type ThreadMarkSpec } from '../../web/src/hooks/useThreadMarks'

const page = () => parseHTML(`<!DOCTYPE html><html><body><div id="chat">
  <div data-message-id="m1"><div class="session-msg-content"><p id="p1">the answer is here</p><p id="p2">more words</p></div></div>
  <div data-message-id="m2"><div class="session-msg-content"><p id="p3">another reply</p></div></div>
</div></body></html>`).document

const spec = (over: Partial<ThreadMarkSpec> = {}): ThreadMarkSpec => ({
  key: 'q1', parentMsgId: 'm1', quote: { exact: 'answer' }, hue: 0, resolved: false, title: 'Q', ...over,
})

/** The parts of a Range the check reads (linkedom has no full Range). */
function rangeOver(node: Node, text: () => string) {
  return {
    get collapsed() { return text() === '' },
    startContainer: node,
    endContainer: node,
    commonAncestorContainer: node,
    toString: text,
  } as unknown as Range
}

function placed(doc: Document) {
  const chat = doc.getElementById('chat')!
  const t = doc.getElementById('p1')!.firstChild!
  const read = () => (t.isConnected ? (t.textContent ?? '').slice(4, 10) : '')
  const p = placeOf(spec(), rangeOver(t, read), null, chat)
  return { p, chat, t }
}

describe('a mark keeps its Range while its message holds', () => {
  it('is held by its message row', () => {
    const doc = page()
    const { p } = placed(doc)
    expect((p.root as Element).getAttribute('data-message-id')).toBe('m1')
    expect(p.text).toBe('answer')
  })

  it('stays when rows change elsewhere (a row drawn above, another message edited)', () => {
    const doc = page()
    const { p, chat } = placed(doc)
    const row = doc.createElement('div')
    chat.insertBefore(row, chat.firstChild)
    doc.getElementById('p3')!.textContent = 'another reply, edited'
    expect(placedRange(p, spec(), touchedAndAbove([chat, doc.getElementById('p3')!.firstChild!]))).toBe(true)
  })

  it('is located again after a change anywhere inside its message', () => {
    const doc = page()
    const { p } = placed(doc)
    const p2 = doc.getElementById('p2')!
    p2.textContent = 'the answer again'
    expect(placedRange(p, spec(), touchedAndAbove([p2]))).toBe(false)
  })

  it('is located again for another quote or another message', () => {
    const doc = page()
    const { p } = placed(doc)
    expect(placedRange(p, spec({ quote: { exact: 'answer', prefix: 'the ' } }), new Set())).toBe(false)
    expect(placedRange(p, spec({ parentMsgId: 'm2' }), new Set())).toBe(false)
  })

  it('is located again when its text node left the page or its text changed', () => {
    const doc = page()
    const { p, t } = placed(doc)
    t.textContent = 'the reply is here'
    expect(placedRange(p, spec(), new Set())).toBe(false)
    const again = placed(page())
    again.t.parentNode!.removeChild(again.t)
    expect(placedRange(again.p, spec(), new Set())).toBe(false)
  })
})
