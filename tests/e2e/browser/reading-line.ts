/**
 * The line a reader reads, for the reading place specs (fullscreen-reading-place.ts, its walk): the
 * character that starts the top line of a chat's box, noted before a click and measured again after.
 *
 * The top line is the first line more than half below the box's visible top (the panel header's
 * bottom where the header floats over the box), found by a hit test down from that top, across the
 * box. A character inside a sticky or fixed box is not one: such a box does not scroll with the text
 * (web/src/components/sessions/line-anchor.ts skips them the same way). The code block's header is
 * sticky (web/src/styles/code-block.css `.md-code-head`) and stands where the history's padding puts
 * it: noted on its "Wrap" label, the walk measured that padding catching up after full screen's enter
 * (43 px, 2026-12-20, WebKit), not the reader's line, which had not moved.
 *
 * `readingLine` runs in the page (`history.evaluate(readingLine, [noting, atEnd])`), so it is whole in
 * itself: no import, no helper from outside its body. tests/web/reading-line-pick.test.ts runs it on
 * a box laid out by hand.
 */

/** A box this close to its end is at it (useLineAnchor's offEnd). */
export const AT_END = 2

/** Where the reader is: at the end, or a character and its line's distance from the box's visible top. */
export type Place = { end: true } | { end: false; dy: number; text: string }
/** The noted character measured again: its line's distance from the visible top, and the box's scroll then. */
export type Again = { dy: number; text: string; scrollTop: number; scrollHeight: number; clientHeight: number }

/**
 * In the page: note the reader's place in `h` (kept on the window, by its node and by its row and
 * offset in the row's text, for a row drawn again) when `noting`, or measure the noted one again.
 * A box within `atEnd` px of its end is noted as at the end.
 */
export function readingLine(h: Element, [noting, atEnd]: readonly [boolean, number]): Place | Again | null {
  type Kept = { node: Text; offset: number; row: string | null; rowOffset: number }
  const w = window as unknown as { __readingLineKept?: Kept | null }
  const visibleTop = () => {
    const box = h.getBoundingClientRect()
    const header = h.closest('.session-panel')?.querySelector<HTMLElement>(':scope > .session-panel-header')
    if (!header) return box.top
    const r = header.getBoundingClientRect()
    return r.bottom > box.top && r.top < box.bottom && r.right > box.left && r.left < box.right ? Math.min(r.bottom, box.bottom) : box.top
  }
  const lineTop = (node: Text, offset: number) => {
    const range = document.createRange()
    range.setStart(node, offset)
    range.setEnd(node, Math.min(node.data.length, offset + 1))
    const r = Array.from(range.getClientRects()).find((x) => x.height > 0)
    return r ? r.top : null
  }
  /** Inside a box that does not scroll with the text: a sticky or fixed one between the node and `h`. */
  const pinned = (node: Node) => {
    for (let e = node.parentElement; e && e !== h; e = e.parentElement) {
      const pos = getComputedStyle(e).position
      if (pos === 'sticky' || pos === '-webkit-sticky' || pos === 'fixed') return true
    }
    return false
  }
  const textOf = (node: Text, offset: number) => node.data.slice(offset, offset + 24)
  const rowOf = (n: Node) => (n.parentElement?.closest<HTMLElement>('[data-message-id]') ?? null)
  const rowText = (row: HTMLElement) => {
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
    const out: Text[] = []
    for (let n = walker.nextNode(); n; n = walker.nextNode()) out.push(n as Text)
    return out
  }
  const el = h as HTMLElement
  const atEndNow = el.scrollHeight - el.clientHeight - el.scrollTop <= atEnd
  if (noting && atEndNow) {
    w.__readingLineKept = null
    return { end: true as const }
  }
  const edge = visibleTop()
  if (noting) {
    const box = h.getBoundingClientRect()
    let kept: Kept | null = null
    // The first line more than half below the edge: hit test down from it, across the box.
    for (let y = edge + 2; y < edge + 120 && !kept; y += 4) {
      for (const f of [0.15, 0.3, 0.5, 0.7]) {
        const hit = (document as unknown as { caretRangeFromPoint?: (x: number, y: number) => Range | null }).caretRangeFromPoint?.(box.left + box.width * f, y)
        const node = hit?.startContainer
        if (!node || node.nodeType !== Node.TEXT_NODE || !h.contains(node) || !(node as Text).data.trim() || pinned(node)) continue
        const r = document.createRange()
        r.setStart(node, hit!.startOffset)
        r.setEnd(node, Math.min((node as Text).data.length, hit!.startOffset + 1))
        const rect = Array.from(r.getClientRects()).find((x) => x.height > 0)
        if (!rect || (rect.top + rect.bottom) / 2 <= edge) continue
        const row = rowOf(node)
        let rowOffset = 0
        if (row) for (const t of rowText(row)) { if (t === node) break; rowOffset += t.data.length }
        kept = { node: node as Text, offset: hit!.startOffset, row: row?.getAttribute('data-message-id') ?? null, rowOffset: rowOffset + hit!.startOffset }
        break
      }
    }
    w.__readingLineKept = kept
    if (!kept) return null
    return { end: false as const, dy: Math.round(lineTop(kept.node, kept.offset)! - edge), text: textOf(kept.node, kept.offset) }
  }
  const kept = w.__readingLineKept
  if (!kept) return null
  let node = kept.node
  let offset = kept.offset
  if (!node.isConnected || !h.contains(node)) {
    const row = kept.row ? h.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(kept.row)}"]`) : null
    if (!row) return null
    let at = 0
    let found = false
    for (const t of rowText(row)) {
      if (kept.rowOffset < at + t.data.length) { node = t; offset = kept.rowOffset - at; found = true; break }
      at += t.data.length
    }
    if (!found) return null
  }
  const top = lineTop(node, offset)
  return top === null ? null : { dy: Math.round(top - edge), text: textOf(node, offset), scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }
}
