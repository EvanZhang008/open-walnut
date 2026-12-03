/**
 * Ratchet (2026-12-03, review of threads_reply_is_card: the compact card above a chat drew the
 * newest answer faded almost to white): no word block of the top of a chat is ever faded over the
 * first line of its words. Every block on the one list (web/src/components/org/top-word-blocks.ts,
 * TOP_WORD_BLOCKS_SELECTOR) that the top marks cut (data-clipped, TopThread useClippedWords) is
 * read where it stands: where its fade starts (the opaque end of its mask, resolved against the
 * block's own height, whatever the stylesheet writes) and where its words' first line ends (a block
 * holding a block of its own below something else, the entries list's question above the answer's
 * box, counts from that inner block). A new block on the list is measured the same way, with no
 * change here.
 */
import type { Locator } from '@playwright/test'
import { TOP_WORD_BLOCKS_SELECTOR } from '../../../web/src/components/org/top-word-blocks'

export interface FadeRead {
  /** The block's first class. */
  block: string
  height: number
  /** Where the fade starts, from the block's top (px). */
  fadeStart: number
  /** Where the first line of its words ends, from the block's top (px). */
  firstLineEnd: number
  /** Whole lines of its words above the fade. */
  clearLines: number
}

/** Every cut word block of the top, read as above. */
export function topFades(top: Locator): Promise<FadeRead[]> {
  return top.evaluate((root, sel) => {
    const out: FadeRead[] = []
    for (const b of root.querySelectorAll<HTMLElement>(`.top-thread-list :is(${sel})`)) {
      if (b.dataset.clipped !== 'true' || !b.getClientRects().length) continue
      const cs = getComputedStyle(b)
      const mask = cs.maskImage && cs.maskImage !== 'none' ? cs.maskImage : cs.webkitMaskImage
      const box = b.getBoundingClientRect()
      // The first stop's position: "linear-gradient(<its colour> <position>, <the other colour>)",
      // read past the colour's parentheses up to the next comma outside any.
      const body = (mask ?? '').replace(/^[\w-]+\(\s*/, '').replace(/^to bottom,\s*/, '')
      let i = 0
      for (let depth = 0; i < body.length; i++) {
        if (body[i] === '(') depth++
        else if (body[i] === ')' && --depth === 0) { i++; break }
      }
      let j = i
      for (let depth = 0; j < body.length; j++) {
        if (body[j] === '(') depth++
        else if (body[j] === ')') depth--
        else if (body[j] === ',' && depth === 0) break
      }
      const stop = mask && mask !== 'none' ? body.slice(i, j).trim() : ''
      let fadeStart = box.height
      if (stop) {
        // Resolved by the engine: a box as tall as the block, and a child that tall as the stop.
        const probe = document.createElement('div')
        probe.style.cssText = `position:absolute;visibility:hidden;left:0;top:0;width:1px;height:${box.height}px`
        const at = document.createElement('div')
        at.style.height = stop
        probe.appendChild(at)
        document.body.appendChild(probe)
        fadeStart = at.getBoundingClientRect().height
        probe.remove()
      }
      const inner = b.querySelector<HTMLElement>(sel)
      const innerTop = inner ? inner.getBoundingClientRect().top - box.top : 0
      const words = inner && innerTop > 1 ? inner : b
      const ws = getComputedStyle(words)
      const line = parseFloat(ws.lineHeight) || parseFloat(ws.fontSize) * 1.45
      const start = (words === b ? 0 : innerTop) + (parseFloat(ws.paddingTop) || 0)
      out.push({ block: b.className.split(' ')[0] ?? '', height: Math.round(box.height), fadeStart: Math.round(fadeStart * 10) / 10, firstLineEnd: Math.round((start + line) * 10) / 10, clearLines: Math.floor((fadeStart - start + 0.5) / line) })
    }
    return out
  }, TOP_WORD_BLOCKS_SELECTOR)
}

/** The cut blocks whose fade lies over the first line of their words: none, or the ratchet fails. */
export async function fadedOverFirstLine(top: Locator): Promise<FadeRead[]> {
  return (await topFades(top)).filter((r) => r.firstLineEnd > r.fadeStart + 0.5)
}
