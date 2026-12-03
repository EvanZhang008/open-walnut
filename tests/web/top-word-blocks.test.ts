/**
 * Parity guard (threads_reply_is_card, review round 2, S2): the top of a chat reads ONE list of the
 * card's word blocks (web/src/components/org/top-word-blocks.ts). The room's fit
 * (SessionActionStrip floorWords) and the fade with "Show all" (TopThread useClippedWords) once kept
 * lists of their own and drifted apart: the entries list and the reply box gave way with no fade, an
 * Acknowledge cut at the bottom edge. Fails when either file names a block class itself, or a block
 * on the list does not scroll inside itself in the top.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { TOP_WORD_BLOCKS } from '../../web/src/components/org/top-word-blocks'

const ROOT = path.resolve(__dirname, '../..')
const code = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
const READERS = ['web/src/components/org/TopThread.tsx', 'web/src/components/actions/SessionActionStrip.tsx']

describe('the top of a chat reads one list of word blocks', () => {
  it('both readers take the shared list and name no block of their own in a selector', () => {
    for (const f of READERS) {
      const src = code(f)
      expect(src, f).toMatch(/\bTOP_WORD_BLOCKS_SELECTOR\b/)
      for (const block of TOP_WORD_BLOCKS) {
        // A block class inside a string literal is a second list beginning.
        const literal = new RegExp(`['\`][^'\`\\n]*\\${block}\\b[^'\`\\n]*['\`]`)
        expect(literal.test(src), `${f} names ${block} itself`).toBe(false)
      }
    }
  })

  it('every block on the list scrolls inside itself in the top, so a cut shows its fade', () => {
    const css = ['web/src/styles/top-thread.css', 'web/src/styles/thread-reply-card.css', 'web/src/styles/thread-reply-entries.css'].map(code).join('\n')
    const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => /overflow-y:\s*auto/.test(m[2]) && /\.top-thread-list/.test(m[1]))
    for (const block of TOP_WORD_BLOCKS) expect(rules.some((m) => m[1].includes(block)), block).toBe(true)
    expect(css).toMatch(/\.top-thread-list \[data-clipped="true"\]/)
  })
})
