/**
 * An icon is drawn, never a typed symbol (standard.md: every mark is an icon, as the fold chevron,
 * the menu caret, the create "+" and the emoji already are).
 *
 * A typed symbol is drawn by whatever font holds it on that machine, so the same mark changes size,
 * weight and height from one machine to the next (2026-11-03: the typed kebab sat 2 px high on
 * Linux; the user, 2026-11-23: "why they are not even consistent").
 *
 * 2026-12-08, the UI audit, twice:
 * - 56 controls drew their cross as a character, `×` (U+00D7), `✕` (U+2715), `&times;` or
 *   `&#10005;`, from two fonts, so the close key of a panel, a chip's remove and a dialog's × read as
 *   three marks. Each now draws the one cross: `ICON_CROSS` (components/common/Icons.tsx), which
 *   takes the key's own text size and colour so no box changed; a family key draws `ICON_CLOSE`;
 *   the Board frame its `kit.CROSS`.
 * - about 95 more elements typed another symbol as their icon: three dots, a star, a tick, an
 *   arrow, a gear, a stop square, a state dot. Each now draws an icon of Icons.tsx; its host takes
 *   `wn-text-icon` (globals.css), which draws the icon as tall as the host's words, and a family
 *   icon key (`btn btn-icon`) sizes its own.
 *
 * Still typed: the AI sparkle (ALLOWED below, with how many each file holds), a symbol before words
 * in one text ("✓ Saved", "❝ a quoted line"), and a symbol held in data (a status table's
 * `icon: '○'`), which this scan does not read.
 *
 * What this reads: every .ts, .tsx and .js file of web/src, the shipped plugins and the browser
 * extension (comments removed, escapes and entities decoded): an element whose ONLY words are one
 * or two symbols, in JSX (`>×</button>`, `>{'★'}</span>`), in a string of markup
 * (`'>×</button>'`), as the one child of an `h('span', {...}, '×')` call, as a choice of string
 * literals (`{ok ? '✓' : '✗'}`), and `textContent = '×'` (or a choice: `= read ? '✓' : ''`); and a `<button>` whose only words are a
 * plus or a dash (a typed zoom or minimise key).
 * Left alone: a symbol with words ("×4", "fired 7×", "1×", "Next →" in one text); a key's name in a
 * `<kbd>` (⌘, ↵, ⇧, ↑, ↓); punctuation (`·`, `–`, `—`, `…`), which is words, not an icon.
 * What it cannot see: a symbol a stylesheet types (`content: '✓'`), and one that reaches the page
 * through a variable or an attribute.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { walk } from './css-scan'
import { WEB_SRC, PLUGIN_SRCS, EXTENSION_SRC } from './ui-standard-scan'
import { decodeEntities, decodeEscapes, stripComments } from './source-text-scan'

const ROOT = join(__dirname, '..', '..')

/**
 * A character that draws a symbol: the times sign, the arrows, the math operators (the minus, the
 * three dots), the technical signs (the stop square, the command key), the box, block and shape
 * characters (dots, squares, triangles), the dingbats (ticks, stars, crosses), braille dots, the
 * later arrow and math blocks, and the full-width plus.
 */
const SYMBOL = '[\\u00d7\\u2190-\\u2bff\\uff0b]'
/** One or two of them, each with or without a presentation selector. */
const MARK = `((?:${SYMBOL}[\\ufe0e\\ufe0f]?){1,2})`
const ONLY_WORDS = new RegExp(`>\\s*(?:\\{\\s*['"\`])?\\s*${MARK}\\s*(?:['"\`]\\s*\\})?\\s*</([A-Za-z][\\w.]*)`, 'g')
const ONLY_CHILD = new RegExp(`\\bh\\(\\s*['"][\\w-]+['"]\\s*,[^()]*,\\s*['"\`]${MARK}['"\`]\\s*\\)`, 'g')
const SET_AS_TEXT = new RegExp(`\\b(?:textContent|innerText|innerHTML)\\s*=\\s*(?:[^;\\n]*?[?:]\\s*)?['"\`]${MARK}['"\`]`, 'g')
/** An element whose only child is an expression that picks between values, one of them a symbol typed as a string
 *  (the others may be elements: a spinner, a dot). */
const ONLY_CHOICE = new RegExp(`(?<!=)>\\s*\\{(?:[^{}]|\\{[^{}]*\\})*?[?:]\\s*['"\`]${MARK}['"\`](?:[^{}]|\\{[^{}]*\\})*\\}\\s*</[A-Za-z]`, 'g')
/** A button whose only words are a typed plus or dash, bare or in one span. */
const KEY_SIGN = /<button\b(?:[^<>{}]|\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\})*>\s*(?:<span\b[^<>]*>\s*)?([+\-\u2013\u2014\u2212])\s*(?:<\/span>\s*)?<\/button>/g

/** The named entities that type a symbol. */
const NAMED = { times: '\u00d7', larr: '\u2190', rarr: '\u2192', uarr: '\u2191', darr: '\u2193', check: '\u2713', starf: '\u2605', star: '\u2606', minus: '\u2212' }

/** Why the AI sparkle stays typed in this pass: one mark, one look, in every place below. */
const SPARKLE = "the AI sparkle: about 60 assertions of the draft specs read it as text (`Project: X\u2726`), so drawing it is a change of its own; until then every place types the same one"

/** `<file>: <mark>` of a typed symbol that stays: how many the file holds, and why. One more in it fails. */
const ALLOWED: Record<string, [number, string]> = {
  'plugin-store/notes-import/src/web/import-panel.tsx: \u2212': [1, "the minus and plus of a text diff's lines, in a <pre>: the diff's own characters, read as text"],
  'web/src/components/sessions/DraftDecisionRow.tsx: \u2726': [1, SPARKLE],
  'web/src/components/sessions/DraftLaunchBar.tsx: \u2726': [1, SPARKLE],
  'web/src/components/sessions/DraftLaunchPills.tsx: \u2726': [1, SPARKLE],
  'web/src/components/sessions/SearchAnswerCard.tsx: \u2726': [1, SPARKLE],
  'web/src/components/sessions/SessionDiffView.tsx: \u2726': [2, SPARKLE],
  'web/src/components/tasks/AgentSearchPanel.tsx: \u2726': [2, SPARKLE],
  'web/src/components/tasks/QuickTaskConfirm.tsx: \u2726': [1, SPARKLE],
}

/** `{ line, mark }` of every element whose only words are a typed symbol. */
export function findTypedSymbols(src: string): { line: number; mark: string }[] {
  const text = decodeEntities(decodeEscapes(stripComments(src))).replace(/&(times|larr|rarr|uarr|darr|check|starf|star|minus);/g, (_, n: keyof typeof NAMED) => NAMED[n])
  const out = new Map<number, { line: number; mark: string }>()
  for (const re of [ONLY_WORDS, ONLY_CHILD, SET_AS_TEXT, ONLY_CHOICE, KEY_SIGN]) {
    for (const m of text.matchAll(re)) {
      if (re === ONLY_WORDS && m[2] === 'kbd') continue
      const at = m.index! + m[0].indexOf(m[1]!)
      if (!out.has(at)) out.set(at, { line: text.slice(0, at).split('\n').length, mark: m[1]! })
    }
  }
  return [...out.values()].sort((a, b) => a.line - b.line)
}

describe('an icon is drawn, never a typed symbol', () => {
  it('the scan catches a typed cross and passes a drawn one and a times sign', () => {
    expect(findTypedSymbols('<button className="x-close" onClick={close}>×</button>')).toEqual([{ line: 1, mark: '×' }])
    expect(findTypedSymbols('<button\n  aria-label="Close"\n>\n  ✕\n</button>')).toEqual([{ line: 4, mark: '✕' }])
    expect(findTypedSymbols('<button>&times;</button><span>&#10005;</span><b>&#xd7;</b>').length).toBe(3)
    expect(findTypedSymbols("<span className=\"chip-x\">{'×'}</span><button>{'\\u00d7'}</button>").length).toBe(2)
    expect(findTypedSymbols("html = '<button type=\"button\" class=\"wn-del\">×</button>';").length).toBe(1)
    expect(findTypedSymbols("el.textContent = '✕'").length).toBe(1)
    expect(findTypedSymbols('<b>{"×"}</b><i>{`×`}</i>').length).toBe(2)
    expect(findTypedSymbols("el.innerHTML = '✖'; other.innerText = \"⨯\"").length).toBe(2)
    expect(findTypedSymbols("this.box.textContent = read ? '✓' : '';\nbox.textContent = on ? '' : '✕';").length).toBe(2)
    expect(findTypedSymbols("box.innerHTML = read ? kit.CHECK : '';\nbox.textContent = ok ? 'Saved ✓' : '';")).toEqual([])
    expect(findTypedSymbols("on ? h('span', { class: 'chip-x' }, '×') : null").length).toBe(1)
    expect(findTypedSymbols('<i>✗</i><i>✘</i><i>╳</i><i>⨉</i>').length).toBe(4)
    // The drawn cross, a times sign with words, a cross in a comment.
    expect(findTypedSymbols('<button className="x-close">{ICON_CROSS}</button>')).toEqual([])
    expect(findTypedSymbols("<span className=\"count\">×{n}</span><span>fired 7×</span><b>{speed}×</b><i>{'×4'}</i>")).toEqual([])
    expect(findTypedSymbols("label.replace(/x/g, '×'); h('span', {}, 'fired 7×')")).toEqual([])
    expect(findTypedSymbols('{/* <button>×</button> */}\n// el.textContent = "×"\n<button>{ICON_CLOSE}</button>')).toEqual([])
  })

  it('the scan catches every other typed symbol and passes words, key names and punctuation', () => {
    // Three dots, a star, a tick, a sparkle, arrows, a gear, state dots, a drag handle.
    expect(findTypedSymbols('<button className="btn btn-icon">&#8942;</button>')).toEqual([{ line: 1, mark: '⋮' }])
    expect(findTypedSymbols('<button className="oc-more">⋯</button><span className="fav">★</span><span>✓</span><b>✦</b>').length).toBe(4)
    expect(findTypedSymbols("<span>{'↻'}</span><span>&larr;</span><span>→</span><button>↑</button><i>↓</i>").length).toBe(5)
    expect(findTypedSymbols("<span className=\"tool\">{'\\u2699'}</span><span>{'●'}</span><span>○</span><span>■</span>").length).toBe(4)
    expect(findTypedSymbols('<button className="drag">⠿</button><span>⑂</span><span>⎇</span><span>☾</span><span>☰</span><span>＋</span>').length).toBe(6)
    // With a presentation selector, and two together.
    expect(findTypedSymbols("<span>{'\\u23F3\\uFE0E'}</span><span>{'⏸\\uFE0E'}</span>").length).toBe(2)
    expect(findTypedSymbols('<span>▲▼</span>').length).toBe(1)
    // A choice of typed marks.
    expect(findTypedSymbols("<span className={`icon ${tone}`}>\n  {ok ? '✓' : '✗'}\n</span>")).toEqual([{ line: 2, mark: '✓' }])
    expect(findTypedSymbols("<span>{s === 'failed' ? '✕' : s === 'pending' ? '◌' : '✓'}</span>").length).toBe(1)
    expect(findTypedSymbols("<span>{ok ? ICON_CHECK : ICON_CROSS}</span><span>{ok ? 'Yes' : 'No'}</span>")).toEqual([])
    // An arrow function's body is not an element's child.
    expect(findTypedSymbols("const mark = (ok) => { return ok ? '→' : '' }</script>")).toEqual([])
    expect(findTypedSymbols("<span className=\"chip-icon\">\n  {s === 'running' ? <span className=\"dot\" /> : s === 'failed' ? '\u2717' : '\u2713'}\n</span>").length).toBe(1)
    expect(findTypedSymbols("<span className={`state state--${s}`}>{s === 'running' ? <span className=\"dot\" /> : s === 'done' ? ICON_CHECK : '!'}</span>")).toEqual([])
    // A typed zoom or minimise key; a dash that is words stays.
    expect(findTypedSymbols('<button type="button" onClick={() => zoom(index - 1)}>−</button><button>+</button>').length).toBe(2)
    expect(findTypedSymbols('<button className="min"><span aria-hidden="true">–</span></button>').length).toBe(1)
    expect(findTypedSymbols('<span className="cell-empty">–</span><span>—</span><span>…</span><span>·</span><button>+ Add</button>')).toEqual([])
    // A key's name, a symbol with words, a drawn icon.
    expect(findTypedSymbols("<kbd>⌘</kbd><kbd>{'\\u2191'}</kbd><kbd>⌘↵</kbd>")).toEqual([])
    expect(findTypedSymbols('<span>Next →</span><button>↻ Refresh</button><span>{count} ★</span>')).toEqual([])
    expect(findTypedSymbols('<span className="fav wn-text-icon">{ICON_STAR_FILLED}</span><button className="btn btn-icon"><KebabIcon /></button>')).toEqual([])
  })

  it('no element types its icon', () => {
    const files = [WEB_SRC, ...PLUGIN_SRCS, EXTENSION_SRC]
      .flatMap((dir) => walk(dir, ['.ts', '.tsx', '.js']))
      .filter((f) => !/\.test\.|\.spec\.|\.d\.ts$|\/node_modules\/|\/dist\//.test(f))
    expect(files.length, 'the scan sees the screens it guards').toBeGreaterThan(1500)
    const rel = (f: string) => relative(ROOT, f)
    const hits: string[] = []
    const seen = new Map<string, number>()
    let crosses = 0
    let hosts = 0
    for (const f of files) {
      const src = readFileSync(f, 'utf8')
      crosses += (src.match(/\{ICON_CROSS\}|kit\.CROSS\b/g) ?? []).length
      hosts += (src.match(/\bwn-text-icon\b/g) ?? []).length
      for (const h of findTypedSymbols(src)) {
        const key = `${rel(f)}: ${h.mark}`
        if (key in ALLOWED) seen.set(key, (seen.get(key) ?? 0) + 1)
        else hits.push(`${rel(f)}:${h.line}: ${h.mark}`)
      }
    }
    expect(crosses, 'the scan sees the drawn crosses it guards').toBeGreaterThan(40)
    expect(hosts, 'the scan sees the hosts whose typed symbol became an icon').toBeGreaterThan(50)
    expect(hits, 'draw the icon: one of components/common/Icons.tsx (ICON_CROSS for a close or remove key, ICON_CLOSE in a family key), its host with `wn-text-icon`; kit.CROSS, kit.CHEVRON or kit.CHECK in the Board frame').toEqual([])
    const off = Object.entries(ALLOWED).filter(([k, [n]]) => (seen.get(k) ?? 0) !== n).map(([k, [n]]) => `${k}: allowed ${n}, found ${seen.get(k) ?? 0}`)
    expect(off, 'an ALLOWED entry covers the count it names: one more is drawn, and an entry that no longer matches goes').toEqual([])
  })

  it('the cross is one drawing: the app, the Board frame and the extension preview draw the same path', () => {
    const path = /M2\.25 2\.25l7\.5 7\.5M9\.75 2\.25l-7\.5 7\.5/
    for (const f of ['web/src/components/common/Icons.tsx', 'web/src/components/board/board-runtime.frame.js', 'packages/browser-extension/src/panel-look.ts']) {
      expect(path.test(readFileSync(join(ROOT, f), 'utf8')), `${f} draws the cross of ICON_CROSS`).toBe(true)
    }
  })

  it("the notes editor's missing-image card draws the app's download icon", () => {
    const path = /M8 2v8\.5M4\.5 7L8 10\.5 11\.5 7/
    for (const f of ['web/src/components/common/Icons.tsx', 'web/src/components/notes/extensions/resolved-image.ts']) {
      expect(path.test(readFileSync(join(ROOT, f), 'utf8')), `${f} draws the arrow of ICON_DOWNLOAD`).toBe(true)
    }
  })

  it("the Board frame's fold mark and read tick are the app's chevron and tick", () => {
    const points = /points="6 3 10\.5 8 6 13"/
    const tick = /points="3 8\.5 6\.5 12 13 4\.5"/
    for (const f of ['web/src/components/common/Icons.tsx', 'web/src/components/board/board-runtime.frame.js']) {
      expect(points.test(readFileSync(join(ROOT, f), 'utf8')), `${f} draws the chevron of ICON_CHEVRON_RIGHT`).toBe(true)
      expect(tick.test(readFileSync(join(ROOT, f), 'utf8')), `${f} draws the tick of ICON_CHECK`).toBe(true)
    }
  })
})
