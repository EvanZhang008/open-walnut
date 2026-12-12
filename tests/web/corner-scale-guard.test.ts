/**
 * A corner comes from the scale: `--radius-xs` 4 px (a key cap, inline code, a long label), `--radius-sm`
 * 8 px (a row of a list, a small box), `--radius-md` 12 px, `--radius-lg` 16 px, `--radius-full` (every
 * key, chip, count and thin bar). No stylesheet writes a 6 px corner, the step between two of them
 * (standard.md, "Only tokens" and "One shape family": "a row of a list (8 px)", "Never a corner between
 * the two (6 px, 10 px, 4 px) on a key").
 *
 * 2026-12-11 UI audit: 153 rules drew a 6 px corner: the rows of Home's lists, a tool step in a chat, the
 * notes tree, command and mention lists, notes and error boxes, code blocks, beside the same kinds of
 * rows at 8 px. Each is the token now (rows and boxes 8 px; three thin bars, a count and five keys
 * round; inline code and a key cap 4 px).
 *
 * The class, in web/src and the shipped plugins: a `border-radius` whose value holds a raw `6px`. One
 * corner written alone (`border-top-left-radius`, a bubble's tail) is not read. The other raw corners
 * are counted by ui-standard-ratchet.test.ts (radiusNotToken).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { walk, scanCss } from './css-scan'
import { WEB_SRC, pluginStyles } from './ui-standard-scan'

/** `file:line selector` of every rule whose corner is a raw 6 px. */
export function sixPxCorners(sheets: [string, string][]): string[] {
  const out: string[] = []
  for (const [rel, text] of sheets) {
    for (const d of scanCss(rel, text)) {
      if (d.prop === 'border-radius' && /(?<![\w.-])6px\b/.test(d.value)) out.push(`${rel}:${d.line} ${d.selectors.join(', ')}`)
    }
  }
  return out
}

describe('a corner comes from the scale', () => {
  it('finds a 6 px corner, alone or among others, and passes the tokens', () => {
    expect(sixPxCorners([['a.css', '.row { border-radius: 6px; }']])).toEqual(['a.css:1 .row'])
    expect(sixPxCorners([['a.css', '.tab { border-radius: 0 6px 6px 0; }']])).toEqual(['a.css:1 .tab'])
    expect(sixPxCorners([['a.css', '.row { border-radius: var(--radius-sm); }\n.tab { border-radius: 0 var(--radius-sm) var(--radius-sm) 0; }']])).toEqual([])
    // Another length that only ends in 6, a token's fallback step and one corner alone are not it.
    expect(sixPxCorners([['a.css', '.card { border-radius: 16px; }\n.bubble { border-top-left-radius: 6px; }\n.pad { padding: 6px; }']])).toEqual([])
  })

  it('no stylesheet writes a 6 px corner', () => {
    const sheets: [string, string][] = [
      ...walk(WEB_SRC, ['.css']).sort().map((f) => [path.relative(WEB_SRC, f), fs.readFileSync(f, 'utf8')] as [string, string]),
      ...pluginStyles().map(([f, text]) => [path.relative(WEB_SRC, f), text] as [string, string]),
    ]
    expect(sheets.length).toBeGreaterThan(100)
    expect(sixPxCorners(sheets), 'write `border-radius: var(--radius-sm)` for a row or a small box (`--radius-full` for a key or a thin bar, `--radius-xs` for inline code)').toEqual([])
  })
})
