/**
 * An anchor drawn as a family key keeps the key's words (standard.md, the button family: a link that
 * is an action is `<a className="btn ...">`, the same key as a `<button>`). A link rule whose
 * subject is a bare `a` with a pseudo-class or an ancestor (`a:hover`, `.card a`) outranks `.btn`
 * (0,1,0), so it recolours or underlines the key's words; the family's own hover only changes the
 * fill.
 *
 * 2026-12-17 UI audit: `a:hover { color: var(--accent-hover) }` in globals.css turned the words of
 * every anchor key blue under the pointer (Open in tab, Open review, the store's main key: blue on
 * blue). The page's link rule leaves a family key alone now: `a:where(:not(.btn)):hover`.
 *
 * The class, read from the CSS and the TSX: a rule that sets `color` or `text-decoration` on a bare
 * `a` (no class of its own, `.btn` not excluded) with a pseudo-class or an ancestor, when it is
 * global, or when a file that writes an `<a className="btn ...">` also writes its scope's class (the
 * class itself, or a part of its block: `card-foot` for `.card a`).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { walk, scanCss } from './css-scan'
import { WEB_SRC, pluginStyles, keyFiles, openingTags } from './ui-standard-scan'

/** The words a link rule can take from a key. */
const WORDS = /^(color|text-decoration|text-decoration-line)$/
/** A bare `a`: the type alone, with any pseudo-classes. */
const BARE_A = /^a(?::{1,2}[a-z-]+(?:\((?:[^()]|\([^()]*\))*\))?)*$/

/** The compounds of a selector, split at its top-level combinators. */
function compounds(selector: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of selector) {
    if (ch === '(') depth++
    else if (ch === ')') depth--
    if (depth === 0 && /[\s>+~]/.test(ch)) { if (cur) out.push(cur); cur = '' } else cur += ch
  }
  if (cur) out.push(cur)
  return out
}

/** Every class token a TSX source writes, for files that draw an anchor as a family key. */
export function anchorKeyFiles(sources: [string, string][]): [string, Set<string>][] {
  return sources
    .filter(([, src]) => openingTags(src, 'a').some((tag) => /\bclassName=[^>]*?(^|[\s"'`{])btn(?![\w-])/.test(tag)))
    .map(([rel, src]): [string, Set<string>] => [rel, new Set(src.match(/[a-z][a-z0-9]*(?:-[a-z0-9]+)*/g) ?? [])])
}

/** The link rules that take the words of an anchor key: `file:line selector`. */
export function linkRulesOverKeys(sheets: [string, string][], anchors: [string, Set<string>][]): string[] {
  const out = new Set<string>()
  for (const [rel, text] of sheets) {
    for (const d of scanCss(rel, text)) {
      if (!WORDS.test(d.prop)) continue
      for (const selector of d.selectors) {
        const parts = compounds(selector)
        const subject = parts[parts.length - 1] ?? ''
        if (!BARE_A.test(subject) || subject.includes(':not(.btn')) continue
        // A bare `a` alone loses to `.btn`.
        if (parts.length === 1 && subject === 'a') continue
        const scope = [...parts.slice(0, -1).join(' ').matchAll(/\.([A-Za-z][\w-]*)/g)].map((m) => m[1])
        const reached = scope.length === 0
          ? anchors.length > 0
          : anchors.some(([, tokens]) => scope.some((c) => tokens.has(c) || [...tokens].some((t) => t.startsWith(`${c}-`))))
        if (reached) out.add(`${rel.split(path.sep).join('/')}:${d.line} ${selector}`)
      }
    }
  }
  return [...out].sort()
}

describe("an anchor drawn as a family key keeps the key's words", () => {
  it('finds a link rule over an anchor key, global or in its scope, and passes the ones that cannot reach it', () => {
    const anchors = anchorKeyFiles([
      ['Card.tsx', '<div className="x-card-foot"><a className="btn btn-sm" href={url}>Open</a></div>'],
      ['Plain.tsx', '<div className="x-note"><a className="x-link" href={url}>Open</a><a className="btn-like" href={url}>x</a></div>'],
    ])
    expect(anchors.map(([rel]) => rel)).toEqual(['Card.tsx'])
    const found = (css: string) => linkRulesOverKeys([['a.css', css]], anchors).map((line) => line.replace(/^a\.css:\d+ /, ''))
    expect(found('a:hover { color: var(--accent-hover); }')).toEqual(['a:hover'])
    expect(found('a:focus-visible { text-decoration: underline; }')).toEqual(['a:focus-visible'])
    expect(found('.x-card a { color: var(--fg-secondary); }')).toEqual(['.x-card a'])
    expect(found('.x-card > a:hover { text-decoration: underline; }')).toEqual(['.x-card > a:hover'])
    // Loses to the key, leaves it out, is not about its words, has a class of its own, or is out of reach.
    expect(found('a { color: var(--accent); }')).toEqual([])
    expect(found('a:where(:not(.btn)):hover { color: var(--accent-hover); }')).toEqual([])
    expect(found('.x-card a:not(.btn) { color: var(--fg-secondary); }')).toEqual([])
    expect(found('a:hover { background: var(--bg-hover); }')).toEqual([])
    expect(found('.x-card a.x-link { color: var(--fg-secondary); }')).toEqual([])
    expect(found('.x-note a { color: var(--fg-secondary); }')).toEqual([])
    // No anchor key anywhere: a global rule reaches nothing.
    expect(linkRulesOverKeys([['a.css', 'a:hover { color: red; }']], [])).toEqual([])
  })

  it('no link rule takes the words of an anchor key', () => {
    const sheets: [string, string][] = [
      ...walk(WEB_SRC, ['.css']).sort().map((f): [string, string] => [path.relative(WEB_SRC, f), fs.readFileSync(f, 'utf8')]),
      ...pluginStyles(),
    ]
    const anchors = anchorKeyFiles(keyFiles().map((f): [string, string] => [path.relative(WEB_SRC, f), fs.readFileSync(f, 'utf8')]))
    expect(anchors.length, 'the scan finds the anchors drawn as family keys').toBeGreaterThan(5)
    expect(linkRulesOverKeys(sheets, anchors), 'leave the family key out of the link rule: `a:not(.btn)` (global: `a:where(:not(.btn))`)').toEqual([])
  })
})
