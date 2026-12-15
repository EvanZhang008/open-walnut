/**
 * A decision's choices above a chat are never cut (web/src/styles/top-thread.css,
 * web/src/components/actions/SessionActionStrip.tsx useTopRoom). 2026-12-15, a walk on the deployed
 * build in a 1280 x 720 window, cards mode off: the top at lean, a decision with two choices showed
 * the first whole and the second cut by the fade at the end of the block that held it. A boxed card
 * keeps its decision box's choices inside the stack of boxes (thread-card-boxes.css), and a card of
 * a task below inside its summary block; at lean each of those blocks gave way like words (it shrank,
 * scrolled and faded), so the room's fit read the top as fitting while a choice lay half under the fade.
 *
 * The first browser run showed it at full too: the stack of boxes scrolled the choices under its fade.
 * The rule: at every level, a block that holds the decision's choices takes its whole height, with no
 * scroll and no fade; from lean the top takes what its rows need up to the most a level may take
 * (MIN_SHARE), and folds to the next level only when they do not fit there. The browser case is
 * tests/e2e/browser/top-thread-fit.spec.ts.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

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

describe('a decision\'s choices are whole wherever the top keeps them', () => {
  it('the blocks that hold them neither shrink, scroll nor fade, at any level', () => {
    // At every level: at full the boxed card's stack scrolled its choices under its fade.
    const rule = ruleFor([
      '.session-top .top-thread-list .org-thread > .org-thread-boxes-ground.has-decision',
      '.session-top .top-thread-list .ask-card > .ask-card-detail:has(> .org-thread-boxes-ground.has-decision)',
    ])
    expect(rule, 'a rule for both blocks').not.toBe('')
    for (const decl of ['flex: none', 'max-height: none', 'overflow: visible', 'mask-image: none', '-webkit-mask-image: none']) expect(rule).toContain(decl)
  })

  it('lean takes what its rows need, as min does: no share smaller than them', () => {
    expect(ruleFor(['.session-top:is([data-room="lean"], [data-room="min"], [data-room="box"])']).trim()).toBe('max-height: none;')
    expect(strip).toMatch(/const UNCAPPED: ReadonlySet<string> = new Set\(\['lean', 'min'\]\)/)
    expect(strip).toMatch(/UNCAPPED\.has\(level\.room\) \? el\.offsetHeight <= Math\.min\(most, h \* MIN_SHARE\)/)
  })

  it('the levels that keep the choices are the ones that do not hide them', () => {
    // min and box hide the options (the box he types in stays), lean keeps them.
    expect(css).toMatch(/\.session-top:is\(\[data-room="min"\], \[data-room="box"\]\) :is\(\.top-thread-bar > :not\(\.top-thread-close, \.top-thread-whole\), \.top-thread-list \.org-answer-options\)/)
    for (const r of rules.filter((x) => /display: none/.test(x.body))) {
      for (const sel of r.selectors) if (sel.includes('.org-answer-options')) expect(sel).not.toContain('data-room="lean"')
    }
  })

  it('where the choices are hidden (min, box), Show all stays in the corner and reaches them', () => {
    // A thread waiting on him offers Show all there even with its words whole, and only there.
    const top = read('web/src/components/org/TopThread.tsx')
    expect(top).toMatch(/const whole = cut \? readWhole : decidesHere\(t\) \? showAll : undefined;/)
    expect(top).toMatch(/'data-folded-only': 'true'/)
    expect(css).toMatch(/\.session-top:not\(\[data-room="min"\], \[data-room="box"\]\) \.top-thread-whole\[data-folded-only\]/)
    // The card's row keeps clear of the corner's keys: its padding shorthand first, the room after it.
    const pad = css.indexOf('.top-thread-list > .org-thread { padding: 6px 8px; gap: 4px; }')
    expect(pad).toBeGreaterThan(-1)
    expect(css.indexOf('.top-thread-list > .org-thread { padding-right: 52px; }')).toBeGreaterThan(pad)
    expect(css).toMatch(/\.top-thread\[data-whole\] \.top-thread-list > \.org-thread \{ padding-right: 124px; \}/)
  })
})
