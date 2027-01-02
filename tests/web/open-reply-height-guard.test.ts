/**
 * The row of a reply field that stands open (web/src/styles/open-reply.css) has the height of one line by itself, in `--reply-line`, and
 * the field in it reads that height: never a number of its own. Left empty, the field gives way to the plain box as his next press goes
 * down, and WebKit lays the page out once with neither in the row. A row only as tall as what stands in it was gone for that moment: at the
 * end of a list the list went up by it and stayed there, the key under his pointer went down, and his press on it did nothing (2027-01-01).
 * A look that wants another height sets `--reply-line` on the row. Pure CSS reading; the walk of it, for WebKit too:
 * tests/e2e/browser/reply-box-stands-open.spec.ts.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const STYLES = path.resolve(__dirname, '../../web/src/styles')
/** The plain box, or the composer's box, of an open field's row. */
const FIELD = /\.reply-open(?![\w-])[^,{]*(?:\.wn-input(?![\w-])|\.reply-open-plain)[^,\s{]*$|\.reply-open-plain[^,\s{]*$/
const HEIGHT = /(?:^|[;\s{])(--input-line|min-height|height)\s*:\s*([^;}]+)/g

/** The selectors of a list; a comma inside `:is()` parts none. */
function selectors(list: string): string[] {
  let inner = list, was = ''
  while (inner !== was) { was = inner; inner = inner.replace(/(\([^()]*),/g, '$1 ') }
  return inner.split(',').map((x) => x.trim())
}

/** The heights a sheet gives an open field other than its row's. */
export function ownHeights(css: string): string[] {
  const out: string[] = []
  for (const [, sel, body] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    // A pseudo-element draws on the field; it is not the field.
    if (!selectors(sel!).some((one) => !/::/.test(one) && FIELD.test(one))) continue
    for (const [, name, value] of body!.matchAll(HEIGHT)) {
      if (!/var\(--(?:reply-line|input-line)\b/.test(value!)) out.push(`${sel!.trim().replace(/\s+/g, ' ')}: ${name}: ${value!.trim()}`)
    }
  }
  return out
}

describe('the row of an open reply field keeps its height', () => {
  const sheets = fs.readdirSync(STYLES).filter((f) => f.endsWith('.css')).map((f) => [f, fs.readFileSync(path.join(STYLES, f), 'utf8')] as const)

  it('the row is one line tall by itself', () => {
    const rule = /\.reply-open\s*\{[^}]*--reply-line:\s*\d+px;[^}]*min-height:\s*var\(--reply-line\)/
    expect(sheets.filter(([, css]) => rule.test(css)).map(([f]) => f)).toEqual(['open-reply.css'])
  })

  it('no sheet gives the field in it a height of its own', () => {
    expect(sheets.flatMap(([f, css]) => ownHeights(css).map((x) => `${f}: ${x}`))).toEqual([])
  })

  it('sees one that does', () => {
    expect(ownHeights('.x .reply-open > .reply-open-plain.wn-input.is-line { color: red; min-height: 42px; }')).toHaveLength(1)
    expect(ownHeights('.x .reply-open .wn-input.is-line { --input-line: 30px; }')).toHaveLength(1)
    expect(ownHeights('.x :is(.reply-open, .foot) .wn-input.is-line { --input-line: var(--light-line); }')).toHaveLength(1)
    expect(ownHeights('.x .reply-open > .reply-open-plain.wn-input { min-height: var(--reply-line); }')).toEqual([])
    expect(ownHeights('.x .reply-open-keys { height: 20px; }')).toEqual([])
  })
})
