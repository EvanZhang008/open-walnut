/**
 * The accent tint is a token: `--accent-subtle` under what is selected, current, on or dropped on, and
 * `--accent-subtle-hover` for its stronger step (standard.md, "Tokens": Accent). No stylesheet mixes a
 * tint of its own.
 *
 * 2026-12-11 UI audit: 48 fills mixed the accent with transparent by hand at nine strengths (6, 7, 8,
 * 9, 10, 11, 12, 14 and 16 %): the open conversation of the Org list at 12 %, a turn's selected file at
 * 10 % and its selected turn at 14 %, the notes tree's selected note at 12 %, six drop targets from 7 to
 * 12 %, a link's hover at 8 % here and 12 % there. The token is 8 % in the light theme and 12 % in the
 * dark one, so a hand-mixed 8 % was also the wrong strength in the dark theme.
 *
 * The class, in web/src and the shipped plugins: a `background` (or `background-color`) that mixes
 * `var(--accent)` with `transparent` at 6 % to 16 %, or that writes the token with a fallback mix.
 * The steps of a flash animation are not a resting fill and are left out. A stronger highlight (20 %
 * and more) and a tint mixed into a surface colour (an opaque fill, `var(--bg)`) are other things.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { walk, scanCss, type Decl } from './css-scan'
import { WEB_SRC, pluginStyles } from './ui-standard-scan'

const MIX = /color-mix\(in srgb, var\(--accent\) (\d+(?:\.\d+)?)%, transparent\)/g
const FALLBACK = /var\(--accent-subtle(?:-hover)?\s*,/
const isFill = (d: Decl) => d.prop === 'background' || d.prop === 'background-color'
const isKeyframeStep = (d: Decl) => d.selectors.every((s) => /^(?:\d+(?:\.\d+)?%|from|to)$/.test(s.trim()))

/** `file:line selector` of every fill that mixes its own accent tint. */
export function ownAccentTints(sheets: [string, string][]): string[] {
  const out: string[] = []
  for (const [rel, text] of sheets) {
    for (const d of scanCss(rel, text)) {
      if (!isFill(d) || isKeyframeStep(d)) continue
      const own = [...d.value.matchAll(MIX)].some((m) => Number(m[1]) >= 6 && Number(m[1]) <= 16)
      if (own || FALLBACK.test(d.value)) out.push(`${rel}:${d.line} ${d.selectors.join(', ')}`)
    }
  }
  return out
}

describe('the accent tint is the token', () => {
  it('finds a hand-mixed tint and passes the token, a flash step and a stronger highlight', () => {
    const mix = (n: number) => `color-mix(in srgb, var(--accent) ${n}%, transparent)`
    expect(ownAccentTints([['a.css', `.row.is-selected { background: ${mix(12)}; }`]])).toEqual(['a.css:1 .row.is-selected'])
    expect(ownAccentTints([['a.css', `.drop-over { background-color: ${mix(7)}; }`]])).toEqual(['a.css:1 .drop-over'])
    expect(ownAccentTints([['a.css', `.head.drop { background: linear-gradient(${mix(12)}, ${mix(12)}), var(--bg); }`]])).toEqual(['a.css:1 .head.drop'])
    expect(ownAccentTints([['a.css', `.chip:hover { background: var(--accent-subtle, ${mix(12)}); }`]])).toEqual(['a.css:1 .chip:hover'])
    expect(ownAccentTints([['a.css', '.row.is-selected { background: var(--accent-subtle); }\n.row.is-selected:hover { background: var(--accent-subtle-hover); }']])).toEqual([])
    expect(ownAccentTints([['a.css', `@keyframes flash { 0%, 20% { background-color: ${mix(12)}; } 100% { background-color: transparent; } }`]])).toEqual([])
    expect(ownAccentTints([['a.css', `.find-hit { background: ${mix(28)}; }\n.panel { background: ${mix(5)}; }\n.line { border-color: ${mix(12)}; }`]])).toEqual([])
    expect(ownAccentTints([['a.css', '.card.is-over { background: color-mix(in srgb, var(--accent) 8%, var(--bg)); }']])).toEqual([])
  })

  it('no stylesheet mixes an accent tint of its own', () => {
    const sheets: [string, string][] = [
      ...walk(WEB_SRC, ['.css']).sort().map((f) => [path.relative(WEB_SRC, f), fs.readFileSync(f, 'utf8')] as [string, string]),
      ...pluginStyles().map(([f, text]) => [path.relative(WEB_SRC, f), text] as [string, string]),
    ]
    expect(sheets.length).toBeGreaterThan(100)
    expect(ownAccentTints(sheets), 'write `background: var(--accent-subtle)` (or `--accent-subtle-hover` for the stronger step)').toEqual([])
  })
})
