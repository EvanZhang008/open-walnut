/**
 * The cross of a close or remove key is drawn, never typed (standard.md: every mark is an icon, as the
 * fold chevron, the menu caret, the create "+" and the emoji already are).
 *
 * 2026-12-08, the UI audit: 56 controls drew their cross as a character, `×` (U+00D7), `✕` (U+2715),
 * `&times;` or `&#10005;`, in about 40 classes of their own. A typed cross is drawn by whatever font
 * holds it (the heavy ✕ comes from a symbol font that differs by machine), so the close key of a
 * panel, a chip's remove and a dialog's × read as three marks (the user, 2026-11-23: "why they are
 * not even consistent"). Each now draws the one cross: `ICON_CROSS` (components/common/Icons.tsx),
 * which takes the key's own text size and colour so no box changed; a family key draws `ICON_CLOSE`;
 * the Board frame its `kit.CROSS`.
 *
 * What this reads: every .ts, .tsx and .js file of web/src, the shipped plugins and the browser
 * extension (comments removed, escapes and entities decoded): an element whose ONLY words are a
 * cross, in JSX (`>×</button>`, `>{'×'}</span>`), in a string of markup (`'>×</button>'`) or as the
 * one child of an `h('span', {...}, '×')` call, and `textContent = '×'`. A times sign with words ("×4", "fired 7×", "1×") is a number's, never read.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { walk } from './css-scan'
import { WEB_SRC, PLUGIN_SRCS, EXTENSION_SRC } from './ui-standard-scan'
import { decodeEntities, decodeEscapes, stripComments } from './source-text-scan'

const ROOT = join(__dirname, '..', '..')

/** A character that draws a cross: the times sign, the dingbat crosses, the box-drawing and math ones. */
const CROSS = '[\\u00d7\\u2715\\u2716\\u2717\\u2718\\u2a2f\\u2573\\u2a09]'
const ONLY_WORDS = new RegExp(`>\\s*(?:\\{\\s*['"\`])?\\s*(${CROSS})\\s*(?:['"\`]\\s*\\})?\\s*</[A-Za-z]`, 'g')
const ONLY_CHILD = new RegExp(`\\bh\\(\\s*['"][\\w-]+['"]\\s*,[^()]*,\\s*['"\`](${CROSS})['"\`]\\s*\\)`, 'g')
const SET_AS_TEXT = new RegExp(`\\b(?:textContent|innerText|innerHTML)\\s*=\\s*['"\`](${CROSS})['"\`]`, 'g')

/** `<file>` of a typed cross that stays, and why. */
const ALLOWED: Record<string, string> = {
  'web/src/components/sessions/WorkflowGraph.tsx': "a failed step's status dot (a mark of a state beside the tick of a done one, not a key)",
  'web/src/components/sessions/TeamCard.tsx': "a failed agent's status dot on its tab (a mark of a state, not a key)",
}

/** `{ line, mark }` of every element whose only words are a typed cross. */
export function findTypedCrosses(src: string): { line: number; mark: string }[] {
  const text = decodeEntities(decodeEscapes(stripComments(src))).replace(/&times;/g, '\u00d7')
  const out: { line: number; mark: string }[] = []
  for (const re of [ONLY_WORDS, ONLY_CHILD, SET_AS_TEXT]) {
    for (const m of text.matchAll(re)) out.push({ line: text.slice(0, m.index! + m[0].indexOf(m[1]!)).split('\n').length, mark: m[1]! })
  }
  return out.sort((a, b) => a.line - b.line)
}

describe('the cross of a close or remove key is drawn, never typed', () => {
  it('the scan catches a typed cross and passes a drawn one and a times sign', () => {
    expect(findTypedCrosses('<button className="x-close" onClick={close}>×</button>')).toEqual([{ line: 1, mark: '×' }])
    expect(findTypedCrosses('<button\n  aria-label="Close"\n>\n  ✕\n</button>')).toEqual([{ line: 4, mark: '✕' }])
    expect(findTypedCrosses('<button>&times;</button><span>&#10005;</span><b>&#xd7;</b>').length).toBe(3)
    expect(findTypedCrosses("<span className=\"chip-x\">{'×'}</span><button>{'\\u00d7'}</button>").length).toBe(2)
    expect(findTypedCrosses("html = '<button type=\"button\" class=\"wn-del\">×</button>';").length).toBe(1)
    expect(findTypedCrosses("el.textContent = '✕'").length).toBe(1)
    expect(findTypedCrosses('<b>{"×"}</b><i>{`×`}</i>').length).toBe(2)
    expect(findTypedCrosses("el.innerHTML = '✖'; other.innerText = \"⨯\"").length).toBe(2)
    expect(findTypedCrosses("on ? h('span', { class: 'chip-x' }, '×') : null").length).toBe(1)
    expect(findTypedCrosses('<i>✗</i><i>✘</i><i>╳</i><i>⨉</i>').length).toBe(4)
    // The drawn cross, a times sign with words, a cross in a comment.
    expect(findTypedCrosses('<button className="x-close">{ICON_CROSS}</button>')).toEqual([])
    expect(findTypedCrosses("<span className=\"count\">×{n}</span><span>fired 7×</span><b>{speed}×</b><i>{'×4'}</i>")).toEqual([])
    expect(findTypedCrosses("label.replace(/x/g, '×'); h('span', {}, 'fired 7×')")).toEqual([])
    expect(findTypedCrosses('{/* <button>×</button> */}\n// el.textContent = "×"\n<button>{ICON_CLOSE}</button>')).toEqual([])
  })

  it('no control types its cross', () => {
    const files = [WEB_SRC, ...PLUGIN_SRCS, EXTENSION_SRC]
      .flatMap((dir) => walk(dir, ['.ts', '.tsx', '.js']))
      .filter((f) => !/\.test\.|\.spec\.|\.d\.ts$|\/node_modules\/|\/dist\//.test(f))
    expect(files.length, 'the scan sees the screens it guards').toBeGreaterThan(1500)
    const rel = (f: string) => relative(ROOT, f)
    const hits: string[] = []
    const used = new Set<string>()
    let drawn = 0
    for (const f of files) {
      const src = readFileSync(f, 'utf8')
      drawn += (src.match(/\{ICON_CROSS\}|kit\.CROSS\b/g) ?? []).length
      for (const h of findTypedCrosses(src)) {
        if (rel(f) in ALLOWED) used.add(rel(f))
        else hits.push(`${rel(f)}:${h.line}: ${h.mark}`)
      }
    }
    expect(drawn, 'the scan sees the drawn crosses it guards').toBeGreaterThan(40)
    expect(hits, 'a close or remove key draws the one cross: ICON_CROSS (components/common/Icons.tsx), ICON_CLOSE in a family key, kit.CROSS in the Board frame').toEqual([])
    expect(Object.keys(ALLOWED).filter((k) => !used.has(k)), 'an ALLOWED entry that no longer matches goes').toEqual([])
  })

  it('the cross is one drawing: the app, the Board frame and the extension preview draw the same path', () => {
    const path = /M2\.25 2\.25l7\.5 7\.5M9\.75 2\.25l-7\.5 7\.5/
    for (const f of ['web/src/components/common/Icons.tsx', 'web/src/components/board/board-runtime.frame.js', 'packages/browser-extension/src/panel-look.ts']) {
      expect(path.test(readFileSync(join(ROOT, f), 'utf8')), `${f} draws the cross of ICON_CROSS`).toBe(true)
    }
  })
})
