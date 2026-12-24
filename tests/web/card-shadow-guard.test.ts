/**
 * A card that rests on the page casts `--card-shadow`, and `--card-shadow-hover` when it is lifted
 * (under the pointer, or the current one of its list): globals.css `:root`; standard.md, "Depth".
 * Both are stronger in the dark theme by themselves.
 *
 * 2026-12-24, the UI audit, measured in the page: beside the cards that read the tokens (a page
 * card, a mail, the Cron, Dock, command and repository cards) seven rules wrote a card's shadow by
 * hand. At rest a Kanban card 0 1px 1px at 0.04 and a document comment 0 1px 3px at 0.08; lifted a
 * Kanban card 0 3px 10px at 0.12, the current comment 0 4px 16px at 0.14 and an Apps card
 * 0 6px 18px at 0.08; all the same black in the dark theme. The approval card wrote a lift that the
 * notice card's own shadow covers in the corner, and that showed only around the bare words of the
 * "stopped asking" note inside the approval dialog.
 *
 * The class, by its shape: a rule whose subject (the last part of a selector) names a card (a
 * class with the word `card`) and whose `box-shadow` holds a blurred layer written by hand. There
 * is none, but the rules in OWN with why.
 *
 * What it cannot see: a card whose class does not say so, a shadow drawn with
 * `filter: drop-shadow()`, and one set from script.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { scanCss, walk } from './css-scan'
import { WEB_SRC } from './ui-standard-scan'

const THREADS = "a card of the Threads sheets: its owner's to move"

/** `file: selectors` of a card rule that keeps a blurred shadow of its own, and why. */
const OWN: Record<string, string> = {
  'styles/globals.css: .session-plan-card': 'the plan card in a chat has no border: a 0.5 px ring and a lift drawn as one edge',
  'styles/globals.css: :root:not([data-theme]) .session-plan-card': 'the same edge over a dark page the system picked',
  'styles/globals.css: [data-theme="dark"] .session-plan-card': 'the same edge in the dark theme',
  'styles/quick-sort.css: .quick-sort-card.is-current': 'the card being sorted: an accent ring with a glow of the accent, not a lift',
  'styles/thread-card.css: .thread-card': THREADS,
  'styles/thread-card.css: [data-theme="dark"] .thread-card': THREADS,
  'styles/thread-card.css: :root:not([data-theme]) .thread-card': THREADS,
  'styles/thread-review.css: .thread-review-card': THREADS,
  'styles/thread-review.css: .thread-review-card:hover': THREADS,
  'styles/thread-review.css: [data-theme="dark"] .thread-review-card': THREADS,
  'styles/thread-review.css: :root:not([data-theme]) .thread-review-card': THREADS,
}

const clean = (v: string) => v.replace(/\s*!important$/, '').replace(/\s+/g, ' ').trim()

/** The selector's subject (its last part) holds a class with the word `card`. */
export function namesCard(selector: string): boolean {
  const subject = selector.trim().split(/[\s>+~]+/).pop() ?? ''
  return [...subject.matchAll(/\.([\w-]+)/g)].some((m) => /(^|[-_])card([-_]|$)/.test(m[1]!))
}

/** A layer `x y blur ...` written by hand (outside `var()`), no inset, with a blur. */
export function blurredByHand(value: string): boolean {
  const literal = clean(value).replace(/var\((?:[^()]|\([^()]*\))*\)/g, '')
  return literal.split(/,(?![^(]*\))/).some((layer) => {
    const l = layer.trim()
    if (!l || /^inset\b/.test(l) || /\binset$/.test(l)) return false
    const m = /(?:^|\s)-?[\d.]+(?:px)? -?[\d.]+(?:px)? ([\d.]+)(?:px)?(?=\s|$)/.exec(l.replace(/\([^)]*\)/g, ''))
    return !!m && parseFloat(m[1]!) > 0
  })
}

/** `file: selectors { box-shadow }` of every card rule that writes a blurred shadow by hand. */
export function ownCardShadows(sheets: [string, string][]): { key: string; value: string }[] {
  const out: { key: string; value: string }[] = []
  for (const [rel, text] of sheets) {
    for (const d of scanCss(rel, text)) {
      if (d.prop !== 'box-shadow' || !blurredByHand(d.value)) continue
      const selectors = d.selectors.map((s) => s.replace(/\s+/g, ' ').trim())
      if (!selectors.some(namesCard)) continue
      out.push({ key: `${rel}: ${selectors.join(', ')}`, value: clean(d.value) })
    }
  }
  return out
}

describe('a card that rests on the page casts the card shadow', () => {
  const sheets = walk(WEB_SRC, ['.css']).sort().map((f) => [path.relative(WEB_SRC, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')] as [string, string])
  const found = ownCardShadows(sheets)

  it('reads a card by its subject and a blurred layer written by hand, and leaves a token, a ring and an ancestor out', () => {
    expect(namesCard('.board-kanban .kanban-card:not(.is-placeholder):hover')).toBe(true)
    expect(namesCard('.doc-comment-card.is-current')).toBe(true)
    expect(namesCard('.card')).toBe(true)
    expect(namesCard('.card-list .row')).toBe(false)
    expect(namesCard('.discard-key')).toBe(false)
    expect(blurredByHand('0 3px 10px rgba(0, 0, 0, 0.12)')).toBe(true)
    expect(blurredByHand('0 0 0 1px var(--accent), 0 6px 18px rgba(0, 122, 255, .14)')).toBe(true)
    expect(blurredByHand('var(--card-shadow)')).toBe(false)
    expect(blurredByHand('inset 0 1px 0 var(--glass-frost-highlight, transparent), var(--card-shadow)')).toBe(false)
    expect(blurredByHand('0 0 0 2px var(--accent)')).toBe(false)
    expect(blurredByHand('none')).toBe(false)
    const css = '.a-card { box-shadow: 0 1px 3px rgb(0 0 0 / 0.08); }\n.a-card:hover { box-shadow: var(--card-shadow-hover); }\n.menu { box-shadow: 0 6px 20px red; }'
    expect(ownCardShadows([['a.css', css]])).toEqual([{ key: 'a.css: .a-card', value: '0 1px 3px rgb(0 0 0 / 0.08)' }])
  })

  it('no card writes a blurred shadow by hand, but the listed ones', () => {
    expect(found.filter((f) => !OWN[f.key]).map((f) => `${f.key} { box-shadow: ${f.value} }`), 'a card at rest casts var(--card-shadow); lifted, var(--card-shadow-hover)').toEqual([])
    expect(Object.keys(OWN).filter((key) => !found.some((f) => f.key === key)), 'listed, and gone from the sheets or on a token now: take it off the list').toEqual([])
  })

  it('both tokens are defined for the light and the dark theme, and the cards named here cast them', () => {
    const globals = fs.readFileSync(path.join(WEB_SRC, 'styles/globals.css'), 'utf8')
    for (const name of ['--card-shadow', '--card-shadow-hover']) expect([...globals.matchAll(new RegExp(`${name}:`, 'g'))].length, `${name}: the light value and the two dark ones`).toBe(3)
    const casts = (token: string) => sheets.flatMap(([rel, text]) => scanCss(rel, text).filter((d) => d.prop === 'box-shadow' && clean(d.value) === token).flatMap((d) => d.selectors.map((s) => s.replace(/\s+/g, ' ').trim())))
    const rest = casts('var(--card-shadow)')
    const lifted = casts('var(--card-shadow-hover)')
    for (const s of ['.card', '.page-card', '.board-kanban .kanban-card', '.doc-comment-card']) expect(rest, s).toContain(s)
    for (const s of ['.board-kanban .kanban-card:not(.is-placeholder):not(.kanban-card-pending):hover', '.doc-comment-card.is-current', '.apps-card:hover', '.cron-job-card:hover']) expect(lifted, s).toContain(s)
  })
})
