/**
 * The stay's reveal (web/src/components/org/stay-label.tsx) brings its Undo, or its "Can't be undone",
 * into his view once with scrollIntoView. A box between that key and the list's scroller that cuts with
 * `overflow: hidden` (or auto, scroll) is a scroll container of its own: the engine cuts the key's
 * scroll-margin to that box before it asks the list, so a key cut a few px by the list's top edge reads
 * as in view and nothing scrolls (2026-12-12, 390 px Snooze on an old card: the Undo stayed 2.5 px under
 * the Threads tab bar). The stay's own boxes cut with `overflow: clip`, which is no scroll container.
 *
 * Every rule of the stay's own style files that makes a scroll container names one of the parts below,
 * none of which holds a key; a new one fails here until it either cuts with `clip` or is shown to hold
 * no key and joins the list with its reason.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'

const FILES = ['web/src/styles/thread-stay-field.css', 'web/src/styles/thread-ack-stay.css']
/** Parts that may scroll or cut as a scroll container: no stay key is ever drawn inside them. */
const KEYLESS: Record<string, string> = {
  '.thread-stay-said': 'his words as the field showed them; the foot with the keys is its sibling',
  '.thread-ack-stay-word': 'the label word itself, clamped to three lines',
  '.thread-stay-undone': 'the visually hidden "Undone" status',
}
const SCROLLER = /(?:^|;|\{|\s)overflow(?:-x|-y)?\s*:\s*[^;]*\b(hidden|auto|scroll)\b/

function scrollerRules(file: string): Array<{ selector: string; body: string }> {
  const css = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const out: Array<{ selector: string; body: string }> = []
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (SCROLLER.test(m[2]!)) out.push({ selector: m[1]!.trim(), body: m[2]!.trim() })
  }
  return out
}

describe('stay reveal: no box around a stay key is a scroll container', () => {
  it('the field box the held label lies in cuts with clip', () => {
    const css = fs.readFileSync(FILES[0]!, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const over = [...css.matchAll(/(?:^|\})\s*\.thread-stay-over\s*\{([^{}]*)\}/g)].map((m) => m[1]!)
    expect(over.length, '.thread-stay-over has its own rule').toBeGreaterThan(0)
    expect(over.join(';')).toMatch(/overflow\s*:\s*clip/)
    expect(over.join(';')).not.toMatch(SCROLLER)
  })

  for (const file of FILES) {
    it(`${file}: every scroll container it makes is a part with no key`, () => {
      const bad = scrollerRules(file).filter((r) => {
        // The rule's subject: the last compound of each selector in its list.
        const subjects = r.selector.split(',').map((s) => s.trim().split(/\s+|>/).filter(Boolean).pop() ?? '')
        return !subjects.every((s) => Object.keys(KEYLESS).some((k) => s.includes(k)))
      })
      expect(bad.map((r) => r.selector)).toEqual([])
    })
  }
})
