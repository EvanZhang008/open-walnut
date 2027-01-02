/**
 * A decision's options above a chat scroll in one block of their own, and nothing around them cuts them
 * (web/src/styles/top-thread.css, web/src/components/actions/top-give-way.ts, SessionActionStrip.tsx
 * useTopRoom). 2026-12-15, a walk on the deployed build in a 1280 x 720 window: a decision with two
 * choices showed the second cut by the fade of the block that held it (a boxed card's stack, the summary
 * block of a card of a task below), with nothing to say so. Drawn whole since then, five options and
 * his own field took more than half of what he sees (2026-12-26), so the options themselves scroll:
 * the blocks around them still take their whole height, and the options' end falls in the middle of one,
 * under the fade every cut block has. The top takes at most half of what he sees at every level that keeps
 * them. The browser case is tests/e2e/browser/top-card-half.spec.ts.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { cutAt, moreBelow, showsMore } from '../../web/src/components/actions/top-give-way'

const ROOT = path.join(__dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const css = read('web/src/styles/top-thread.css')
const strip = read('web/src/components/actions/SessionActionStrip.tsx')

/** Every rule of the file: its selectors (one per line, comments out) and its declarations. */
const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m) => ({
  selectors: m[1]!.replace(/\/\*[\s\S]*?\*\//g, '').split(',\n').map((x) => x.trim()).filter(Boolean),
  body: m[2]!,
}))
/** The declarations of the rule whose selectors are exactly `selectors`. */
function ruleFor(selectors: string[]): string {
  return rules.find((r) => r.selectors.length === selectors.length && selectors.every((x) => r.selectors.includes(x)))?.body ?? ''
}

describe('a decision\'s options scroll in their own block, and only there', () => {
  it('the blocks that hold them neither shrink, scroll nor fade, at any level', () => {
    // At every level: at full the boxed card's stack scrolled its choices under its fade.
    const rule = ruleFor([
      '.session-top .top-thread-list .org-thread > .org-thread-boxes-ground.has-decision',
      '.session-top .top-thread-list .ask-card > .ask-card-detail:has(> .org-thread-boxes-ground.has-decision)',
    ])
    expect(rule, 'a rule for both blocks').not.toBe('')
    for (const decl of ['flex: none', 'max-height: none', 'overflow: visible', 'mask-image: none', '-webkit-mask-image: none']) expect(rule).toContain(decl)
  })

  it('the options are one block that scrolls, as rows of a column', () => {
    expect(ruleFor(['.session-top .top-thread-list .org-answer-options'])).toContain('overflow-y: auto')
    expect(ruleFor(['.session-top .ask-card-answer .org-answer-options'])).toContain('flex-direction: column')
  })

  it('a tick list\'s options scroll apart from their Send', () => {
    const answer = read('web/src/components/org/OrgInlineAnswer.tsx')
    expect(answer).toMatch(/className="org-answer-multi"[\s\S]*?<div className=\{`org-answer-options\$\{light \? ' light-options' : ''\}`\}>\{options\.map[\s\S]*?<\/label>\s*\)\)\}<\/div>\s*<button/)
  })

  it('the top takes at most half of what he sees, at every level but the last two', () => {
    // One number, for the card that stands there and the one that floats from its one row.
    expect(read('web/src/components/actions/top-half.ts')).toMatch(/export const HALF = 0\.5;/)
    for (const file of [strip, read('web/src/components/org/TopThreadRow.tsx')]) { expect(file).toMatch(/topRooms\(/); expect(file).not.toMatch(/innerHeight \*/) }
    expect(strip).toMatch(/const most = level\.last \? Math\.floor\(h \* LAST_SHARE\) : half;/)
    const levels = [...strip.matchAll(/\{ room: '(\w+)'[^}]*\}/g)].map((m) => m[0]).filter((l) => /share: \d/.test(l))
    expect(levels.filter((l) => l.includes('last: true')).map((l) => /room: '(\w+)'/.exec(l)![1])).toEqual(['min', 'box'])
    // The levels that draw every option come first; the decision's words go only where the options scroll already.
    expect(levels.findIndex((l) => l.includes('options:'))).toBeGreaterThan(levels.findLastIndex((l) => !l.includes('options:') && !/'(min|box)'/.test(l)))
    for (const l of levels.filter((x) => x.includes("'lean'"))) expect(l).toMatch(/words: true|options: [01]/)
  })

  it('the options end in the middle of one, never between two', () => {
    // Five rows of 34 px, 8 px apart, 4 px above the first and under the last.
    const rows = Array.from({ length: 5 }, (_v, i) => ({ top: 4 + i * 42, height: 34 }))
    const whole = 210
    expect(cutAt(rows, whole, 210)).toBe(whole)
    expect(cutAt(rows, whole, 400)).toBe(whole)
    for (let most = 70; most < whole; most++) {
      const end = cutAt(rows, whole, most)
      expect(end).toBeLessThanOrEqual(most)
      const row = rows.find((r) => end > r.top && end < r.top + r.height)
      expect(row, `an end at ${end} for ${most}`).toBeDefined()
      const part = (end - row!.top) / row!.height
      expect(part).toBeGreaterThanOrEqual(0.6 - 1e-9)
      expect(part).toBeLessThanOrEqual(0.8 + 1e-9)
    }
    // Too little room: the first one whole and the start of the next, or the first `n`.
    expect(cutAt(rows, whole, 0)).toBeCloseTo(4 + 42 + 34 * 0.6)
    expect(cutAt(rows, whole, 0, 2)).toBeCloseTo(4 + 84 + 34 * 0.6)
    // One taller than what is left: part of it, and it scrolls.
    expect(cutAt([{ top: 4, height: 110 }, { top: 122, height: 110 }], 236, 80, 0)).toBe(80)
    // None must stand whole: the first one still does where it fits, else as much as there is, a line at least.
    expect(cutAt(rows, whole, 50, 0)).toBe(50)
    expect(cutAt([{ top: 0, height: 70 }, { top: 78, height: 70 }], 148, 37, 0)).toBe(37)
    expect(cutAt([{ top: 0, height: 70 }, { top: 78, height: 70 }], 148, 10, 0)).toBe(28)
    // Fewer options than that: they stand whole.
    expect(cutAt(rows.slice(0, 2), 84, 0, 2)).toBe(84)
  })

  it('an end that shows less than half of the next option is told, and the options under it are counted', () => {
    const rows = Array.from({ length: 5 }, (_v, i) => ({ top: 4 + i * 42, height: 34 }))
    // 2026-12-28, 1280 x 700 at 125%: 47 px of room, the second option 1 px of it in sight.
    expect(cutAt(rows, 210, 47, 0)).toBe(47)
    expect(showsMore(rows, 47)).toBe(false)
    expect(moreBelow(rows, 47)).toBe(4)
    // Half of it, and every end in the middle of one, says so by itself.
    expect(showsMore(rows, 62)).toBe(false)
    expect(showsMore(rows, 63)).toBe(true)
    for (let most = 72; most < 210; most++) expect(showsMore(rows, cutAt(rows, 210, most))).toBe(true)
    // The first one cut too: the others are still counted, down to none at the last one.
    expect(showsMore(rows, 28)).toBe(false)
    expect([28, 100, 142, 185, 210].map((end) => moreBelow(rows, end))).toEqual([4, 3, 2, 1, 0])
    // A tall one shows by its first lines.
    expect(moreBelow([{ top: 0, height: 110 }, { top: 118, height: 110 }], 47)).toBe(1)
    expect(showsMore([{ top: 4, height: 34 }], 20)).toBe(true)
  })

  it('the levels that keep the choices are the ones that do not hide them', () => {
    // min and box hide the options (the box he types in stays), lean keeps them.
    expect(css).toMatch(/\.session-top:is\(\[data-room="min"\], \[data-room="box"\]\) \.top-thread-list \.org-answer-options/)
    // No room takes the bar's arrows: he pages on however little there is.
    for (const r of rules.filter((x) => /display: none/.test(x.body))) for (const sel of r.selectors) expect(sel).not.toMatch(/\.top-thread-bar > :not/)
    for (const r of rules.filter((x) => /display: none/.test(x.body))) {
      for (const sel of r.selectors) if (sel.includes('.org-answer-options')) expect(sel).not.toContain('data-room="lean"')
    }
  })

  it('where the choices are hidden (min, box), the bar\'s key stays and reaches them', () => {
    // A thread waiting on him offers Show all there even with its words whole, and only there.
    const top = read('web/src/components/org/TopThread.tsx')
    expect(top).toMatch(/const whole = cut \? readWhole : decidesHere\(t\) \? showAll : undefined;/)
    expect(top).toMatch(/'data-folded-only': 'true'/)
    expect(css).toMatch(/\.session-top:not\(\[data-room="min"\], \[data-room="box"\]\) \.top-thread-whole\[data-folded-only\]/)
    // The key is in the bar, over the card: no room of the card's row is kept for it.
    expect(css).not.toMatch(/\.top-thread-list > \.org-thread \{ padding-right/)
  })
})
