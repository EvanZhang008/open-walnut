/**
 * The line under a tab is straight (standard.md, "Tabs": "a 1 px `--border` line under the strip").
 *
 * 2026-12-10, the UI audit: the wrapping tab strip (the Phones & Cloud ways) gave each tab its own
 * base line as the tab's inset shadow. A tab has round corners (a capsule, or 8 px for a two-line
 * tab), an inset shadow follows them, and so every tab's line bent up at both ends.
 *
 * What this reads: every rule of web/src/styles whose subject (the last compound of a selector) is
 * the tab itself (`.wn-tab`, not the strip `.wn-tabs`), with no pseudo-element: it draws no
 * one-sided line (an inset shadow of one edge, a bottom or top border). The strip draws its line
 * (its box has no round corner), or the tab draws it with a pseudo-element, a straight box.
 *
 * What it cannot see: a line a script draws, or one on an element inside the tab.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const STYLES = join(__dirname, '..', '..', 'web', 'src', 'styles')
const ONE_SIDED = /box-shadow\s*:[^;]*inset\s+0\s+-?1px\s+0(?:\s+0)?\s+(?!0)[^;]*|border-(?:bottom|top)\s*:\s*(?=\S)(?!0\b|none\b)[^;]+/

/** `{ selector, line }` of every rule that draws a one-sided line on a tab's own box. */
export function findBentTabLines(css: string): { selector: string; line: string }[] {
  const out: { selector: string; line: string }[] = []
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  for (const m of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const line = ONE_SIDED.exec(m[2])
    if (!line) continue
    for (const sel of m[1].split(',').map((s) => s.trim()).filter(Boolean)) {
      const subject = sel.split(/[\s>+~]+/).pop() ?? ''
      if (/\.wn-tab(?![\w-])/.test(subject) && !/::/.test(subject)) out.push({ selector: sel.replace(/\s+/g, ' '), line: line[0].replace(/\s+/g, ' ').trim() })
    }
  }
  return out
}

describe("a tab's base line is straight", () => {
  it('the scan catches what it guards and passes what it does not', () => {
    expect(findBentTabLines('.wn-tabs.wn-tabs-wrap > .wn-tab { width: 100%; box-shadow: inset 0 -1px 0 var(--border); }')).toEqual([{ selector: '.wn-tabs.wn-tabs-wrap > .wn-tab', line: 'box-shadow: inset 0 -1px 0 var(--border)' }])
    expect(findBentTabLines('.x .wn-tab.wn-tab-tall { border-bottom: 1px solid var(--border); }').length).toBe(1)
    // The strip's own line, a pseudo-element's line, a focus ring, no line.
    expect(findBentTabLines('.wn-tabs { box-shadow: inset 0 -1px 0 var(--border); }')).toEqual([])
    expect(findBentTabLines('.wn-tabs-wrap > .wn-tab::after { border-bottom: 1px solid var(--border); }')).toEqual([])
    expect(findBentTabLines('.wn-tab:focus-visible { box-shadow: inset 0 0 0 2px var(--accent); }')).toEqual([])
    expect(findBentTabLines('.wn-tab { border: 0; box-shadow: none; border-bottom: 0; }')).toEqual([])
    expect(findBentTabLines('/* .wn-tab { border-bottom: 1px solid red; } */ .wn-tab-detail { border-bottom: 1px solid red; }')).toEqual([])
  })

  it('no stylesheet draws a one-sided line on a tab itself', () => {
    const files = readdirSync(STYLES).filter((f) => f.endsWith('.css'))
    expect(files.length, 'the scan sees the stylesheets').toBeGreaterThan(40)
    const tabs = files.filter((f) => /\.wn-tab(?![\w-])/.test(readFileSync(join(STYLES, f), 'utf8')))
    expect(tabs.length, 'the scan sees the rules of the tab').toBeGreaterThan(0)
    const hits = files.flatMap((f) => findBentTabLines(readFileSync(join(STYLES, f), 'utf8')).map((h) => `web/src/styles/${f}: ${h.selector} { ${h.line} }`))
    expect(hits, "a tab's base line is drawn by the strip or by the tab's pseudo-element: an inset shadow or border on the tab follows its round corners and bends").toEqual([])
  })
})
