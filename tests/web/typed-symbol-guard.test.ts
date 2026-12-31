/**
 * An icon is drawn, never a typed symbol (standard.md: every mark is an icon, as the fold chevron,
 * the menu caret, the create "+" and the emoji already are).
 *
 * A typed symbol is drawn by whatever font holds it on that machine, so the same mark changes size,
 * weight and height from one machine to the next (2026-11-03: the typed kebab sat 2 px high on
 * Linux).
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
 * - about 110 more symbols reached the page another way and were still typed: held in a table of data
 *   or a prop (`icon: '○'`, `icon={'↻'}`), before or after words in one text ("Copied ✓", "❝ a quoted
 *   line", "Latest ↓"), and typed by a stylesheet (`content: ' ↗'`, `content: '\2713'`). Each is drawn
 *   now: the icon in a `wn-text-icon` span beside the words, a direction's chevron in `wn-dir-mark`,
 *   and a stylesheet's mark as the mask of the icon's path (globals.css `--wn-draw-*`).
 *
 * A symbol that says a state or names a thing is an icon. A symbol that is words stays typed: a key's
 * name (the command key, Return, the arrows of a key hint), an arrow between two values ("main → dev"),
 * a number's sign, a text diff's minus, a log line. Those, and the AI sparkle, are listed below with
 * how many each file holds.
 *
 * What this reads: every .ts, .tsx, .js and .css file of web/src, the shipped plugins and the browser
 * extension (comments removed, escapes and entities decoded):
 * - an element whose ONLY words are one or two symbols, in JSX (`>×</button>`, `>{'★'}</span>`), in a
 *   string of markup (`'>×</button>'`), as the one child of an `h('span', {...}, '×')` call, and
 *   `textContent = '×'`; a `<button>` whose only words are a plus or a dash (a typed zoom key);
 * - a string that is only symbols (one to five, a bullet too), with or without a space beside them,
 *   wherever it stands (`glyph: '◐'`, `ok ? '✓' : '✗'`, `icon={'↻'}`, `{'← '}{name}`), unless the code
 *   tests text with it (`=== '✓'`, `.split('→')`);
 * - a symbol at the start of words or at their end, in JSX text or a string (`'✓ Saved'`,
 *   `>View all →<`, `&nbsp;↗`);
 * - every string of a stylesheet's `content` that holds a symbol, literal or as a CSS escape, in a
 *   .css file or in CSS a script holds.
 * Left alone: a symbol inside words ("×4", "fired 7×"); an arrow between two values, by its shape
 * (`{a} → {b}`, `' → '`, `.join(' → ')`, `{from} {'→'} {to}`); a key's name in a `<kbd>`, a modifier
 * key alone or leading a chord (⌘, ⌘↵) anywhere, every key's name in a table of keys
 * (KEY_TABLE_FILES), and in a screen of key hints (KEY_HINT_FILES) a key's name as the first of a
 * hint pair (`['↑↓', 'move']`), as a `<Key k="↵" />` or before a hint's words ("⏎ inserts"); a run of
 * bullets (`'••••'`, hidden characters); punctuation (`·`, `–`, `—`, `…`), which is words, not an icon.
 * One run of punctuation is an icon all the same: three middle dots (typed, escaped or as `&middot;`),
 * three periods or three bullets that are an element's only words, and three middle dots that are a
 * whole string. That is the More key typed (2026-12-09: the session header's,
 * the composer's, the mail head's and the navigation rows' More keys typed three middle dots, each with
 * a letter spacing of its own); it draws `ICON_MORE`.
 * What it cannot see: a symbol in the middle of a sentence, one built from parts at run time, and a
 * string the server's code builds (src/). One of those is known and still typed: the host-ready
 * sentence, "✓ <host> is ready" (src/core/hosts/host-problem.ts), read as text by its own tests.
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
const MARK = `(?<mark>(?:${SYMBOL}[\\ufe0e\\ufe0f]?){1,2})`
const ONLY_WORDS = new RegExp(`>\\s*(?:\\{\\s*['"\`])?\\s*${MARK}\\s*(?:['"\`]\\s*\\})?\\s*</(?<tag>[A-Za-z][\\w.]*)`, 'gd')
const ONLY_CHILD = new RegExp(`\\bh\\(\\s*['"][\\w-]+['"]\\s*,[^()]*,\\s*['"\`]${MARK}['"\`]\\s*\\)`, 'gd')
const SET_AS_TEXT = new RegExp(`\\b(?:textContent|innerText|innerHTML)\\s*=\\s*(?:[^;\\n]*?[?:]\\s*)?['"\`]${MARK}['"\`]`, 'gd')
/** An element whose only child is an expression that picks between values, one of them a symbol typed as a string
 *  (the others may be elements: a spinner, a dot). */
const ONLY_CHOICE = new RegExp(`(?<!=)>\\s*\\{(?:[^{}]|\\{[^{}]*\\})*?[?:]\\s*['"\`]${MARK}['"\`](?:[^{}]|\\{[^{}]*\\})*\\}\\s*</(?<tag>[A-Za-z][\\w.]*)`, 'gd')
/** A button whose only words are a typed plus or dash, bare or in one span. */
const KEY_SIGN = new RegExp(/<button\b(?:[^<>{}]|\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\})*>\s*(?:<span\b[^<>]*>\s*)?(?<mark>[+\-\u2013\u2014\u2212])\s*(?:<\/span>\s*)?<\/button>/.source, 'gd')
/** An element whose only words are three dots typed as punctuation (middle dots, periods, bullets): the More key typed. */
const ONLY_DOTS = new RegExp(`(?<!=)>\\s*(?:\\{\\s*['"\`])?\\s*(?<mark>\\u00b7{3}|\\.{3}|\\u2022{3})\\s*(?:['"\`]\\s*\\})?\\s*</(?<tag>[A-Za-z][\\w.]*)`, 'gd')
/** The same dots held as a whole string (`label: '\u00b7\u00b7\u00b7'`); three periods in a string end a cut sentence. */
const HELD_DOTS = new RegExp(`(?<q>['"\`])(?<mark>\\u00b7{3})\\k<q>`, 'gd')
/** A string that is only symbols (one to five, a bullet too), with or without a space beside them, wherever it
 *  stands: a table of data, a prop, a variable, a choice. */
const HELD = new RegExp(`(?<q>['"\`])(?<pad>[ \\u00a0]*)(?<mark>(?:(?:${SYMBOL}|\\u2022)[\\ufe0e\\ufe0f]?){1,5})(?<pad2>[ \\u00a0]*)\\k<q>`, 'gd')
/** A symbol at the start of words (`'✓ Saved'`, `>↻ Refresh<`) and at their end (`'Copied ✓'`, `>Next →<`). */
const LEADS = new RegExp(`(?<open>['"\`>])(?<pad>\\s*)${MARK}[ \\u00a0]+[A-Za-z0-9{$]`, 'gd')
const TRAILS = new RegExp(`[A-Za-z0-9})][ \\u00a0]+${MARK}(?<pad>\\s*)(?<close>['"\`<])`, 'gd')
/** A stylesheet's generated text: the declaration, then each string in it. */
const CSS_DECL = new RegExp('\\bcontent:\\s*(?<decl>[^;{}\\n]*)', 'gd')
const CSS_STRING = /(?<q>['"])(?<value>(?:\\.|(?!\k<q>)[^\\\n])*)\k<q>/g
const SYMBOLS = new RegExp(`(?:${SYMBOL}[\\ufe0e\\ufe0f]?)+`)
/** The characters a CSS string draws: `\2713` (in a script's string, `\\2713`) is the tick. */
const cssChars = (v: string) => v.replace(/\\{1,2}([0-9a-fA-F]{2,6})\s?/g, (_, hex: string) => {
  const code = parseInt(hex, 16)
  return code > 0x10ffff ? '\ufffd' : String.fromCodePoint(code)
})

/** The code tests text with this string (`=== '✓'`, `.split('→')`, `'✓' === x`): it draws nothing. */
const TESTS_TEXT = /(?:[=!]==?|\bcase|\.(?:includes|startsWith|endsWith|split|indexOf|lastIndexOf|has|get)\()\s*$/
const TESTED_AFTER = /^\s*[=!]==?/
/** An arrow: between two values it is a word of the sentence. */
const ARROW = /^[\u2190-\u21ff]+$/
/** A modifier key's name, alone or leading a chord (\u2318, \u2318\u21b5): words wherever it stands, never an icon. */
const MODIFIER = /^[\u2318\u21e7\u2325\u2303][\u2318\u21e7\u2325\u2303\u23ce\u21b5\u21a9\u21e5\u232b\u2326\u238b\ufe0e\ufe0f]*$/
/** A key's name or an arrow key. */
const KEY_NAME = /^[\u2318\u21e7\u2325\u2303\u23ce\u21b5\u21a9\u21e5\u232b\u2326\u238b\u2190-\u2193\ufe0e\ufe0f]+$/
/** A key's name that is no arrow (Return, Tab, Backspace, Escape). */
const KEY_NOT_ARROW = /^[\u2318\u21e7\u2325\u2303\u23ce\u21b5\u21a9\u21e5\u232b\u2326\u238b\ufe0e\ufe0f]+$/

/** The named entities that type a symbol. */
const NAMED = { nbsp: '\u00a0', times: '\u00d7', larr: '\u2190', rarr: '\u2192', uarr: '\u2191', darr: '\u2193', check: '\u2713', starf: '\u2605', star: '\u2606', minus: '\u2212', middot: '\u00b7' }

/** Tables of key names (no screen of their own): every key's name and arrow is words there. */
const KEY_TABLE_FILES = new Set([
  'web/src/keyboard/chords.ts',
  'web/src/keyboard/shortcuts.ts',
])
/** Screens that show key hints: a key's name is words there as the first of a hint pair (`['↑↓', 'move']`), as
 *  the `k` of a `Key`, and before a hint's words ("⏎ inserts a reference"). An arrow anywhere else in them is read as an icon. */
const KEY_HINT_FILES = new Set([
  'web/src/components/chat/FileMentionPopup.tsx',
  'web/src/components/chat/MentionPalette.tsx',
  'web/src/components/notes/CommandPalette.tsx',
  'web/src/components/quickbar/QuickBarFoot.tsx',
  'web/src/components/sessions/DraftWhereMenu.tsx',
  'web/src/components/sessions/SessionPathSelector.tsx',
])
type KeyWords = 'none' | 'hints' | 'table'

/** Why the AI sparkle stays typed in this pass: one mark, one look, in every place below. */
const SPARKLE = "the AI sparkle: about 60 assertions of the draft specs read it as text (`Project: X\u2726`), so drawing it is a change of its own; until then every place types the same one"
const BETWEEN = 'an arrow between two values (from, then to) that the scan cannot tell by shape: words of a sentence, read as text'
const SIGN = "the minus of a count of removed lines (\u22123), the diff's own sign, read with its number"
const AHEAD = "git's ahead and behind counts (\u21911, \u21932), one text with its number: the same string is the strip's title (utils/git-glance-text.ts) and its spec reads it"
const LOG = 'a line written to the log, never to the page'
const NOTE = 'a checkbox value written into the text of an imported note: the note holds text, not an icon'
const TWIN = "the text twin of a card's step icon: the card draws the icon (CardWho), the twin is never on screen"
const OTHER_APP = "the name of another app's More key inside a sentence of help (where to click in that app): words, read as text"

/** `<file>: <mark>` of a typed symbol that stays: how many the file holds, and why. One more in it fails. */
const ALLOWED: Record<string, [number, string]> = {
  'plugin-store/notes-import/src/web/connect.tsx: \u2022\u2022\u2022': [2, OTHER_APP],
  'plugin-store/notes-import/src/server/notion/properties.ts: \u2610': [2, NOTE],
  'plugin-store/notes-import/src/server/notion/properties.ts: \u2713': [2, NOTE],
  'plugin-store/notes-import/src/web/import-panel.tsx: \u2212': [2, "the minus of a text diff's lines and of its count of lines: the diff's own characters, read as text"],
  'web/src/api/ws.ts: \u2192': [2, LOG],
  'web/src/utils/perf-logger.ts: \u2588': [1, LOG],
  'web/src/components/sessions/session-server-label.ts: \u23ce': [1, "a line break inside a command's text, shown as a return mark: part of the quoted command"],
  'web/src/components/settings/sections/HealthMonitorSection.tsx: \u2192': [1, BETWEEN],
  'web/src/components/settings/sections/MailRulesList.tsx: \u2192': [1, BETWEEN],
  'web/src/components/sessions/GitGlance.tsx: \u2212': [1, SIGN],
  'web/src/components/sessions/GitGlance.tsx: \u2191': [1, AHEAD],
  'web/src/components/sessions/GitGlance.tsx: \u2193': [1, AHEAD],
  'web/src/components/sessions/SessionDiffView.tsx: \u2212': [1, SIGN],
  'web/src/components/sessions/session-outbound.ts: \u2197': [1, TWIN],
  'web/src/components/sessions/session-outbound.ts: \u21aa': [1, TWIN],
  'web/src/components/sessions/DraftDecisionRow.tsx: \u2726': [1, SPARKLE],
  'web/src/components/sessions/DraftLaunchBar.tsx: \u2726': [1, SPARKLE],
  'web/src/components/sessions/DraftLaunchPills.tsx: \u2726': [1, SPARKLE],
  'web/src/components/sessions/SearchAnswerCard.tsx: \u2726': [1, SPARKLE],
  'web/src/components/sessions/SessionCommitRepo.tsx: \u2726': [1, SPARKLE],
  'web/src/components/sessions/SessionDiffView.tsx: \u2726': [3, SPARKLE],
  'web/src/components/sessions/SideQuestionDrawer.tsx: \u2726': [2, SPARKLE],
  'web/src/components/sessions/search-ask.ts: \u2726': [2, SPARKLE],
  'web/src/components/tasks/AgentSearchPanel.tsx: \u2726': [3, SPARKLE],
  'web/src/components/tasks/QuickTaskComposer.tsx: \u2726': [3, SPARKLE],
  'web/src/components/tasks/QuickTaskConfirm.tsx: \u2726': [1, SPARKLE],
  'web/src/styles/one-card-view.css: \u21b5': [2, "the name of the Enter key on its cap, once with the words a reader without the picture gets: a key's name is words"],
}

/** Where the mark itself starts in the text (the match says so: no search for its first look-alike). */
const markAt = (m: RegExpMatchArray): number => (m as unknown as { indices: { groups: Record<string, [number, number]> } }).indices.groups.mark![0]

/**
 * `{ line, mark }` of every typed symbol in a source file: `kind` 'css' reads a stylesheet (its `content`
 * only), 'code' everything else; `keys` says how the file holds key names (a table of them, or a screen of
 * key hints).
 */
export function findTypedSymbols(src: string, kind: 'code' | 'css' = 'code', keys: KeyWords = 'none'): { line: number; mark: string }[] {
  const text = kind === 'css'
    ? src.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    : decodeEntities(decodeEscapes(stripComments(src)))
      .replace(/\\x([0-9a-fA-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/&(nbsp|times|larr|rarr|uarr|darr|check|starf|star|minus|middot);/g, (_, n: keyof typeof NAMED) => NAMED[n])
  const out = new Map<number, { line: number; mark: string }>()
  const add = (at: number, mark: string) => { if (!out.has(at)) out.set(at, { line: text.slice(0, at).split('\n').length, mark }) }
  const before = (at: number, n: number) => text.slice(Math.max(0, at - n), at)
  /** The mark is words here: a key's name, or an arrow between two values. */
  const isWords = (re: RegExp, m: RegExpMatchArray, mark: string): boolean => {
    const g = m.groups!
    const end = m.index! + m[0].length
    if (MODIFIER.test(mark) || (keys === 'table' && KEY_NAME.test(mark))) return true
    if (keys === 'hints') {
      const pair = /\[\s*$/.test(before(m.index!, 20)) && /^\s*,/.test(text.slice(end, end + 20))
      const keyProp = /<Key\b[^<>]*\bk=\{?\s*$/.test(before(m.index!, 60))
      if (re === HELD ? KEY_NAME.test(mark) && (pair || keyProp) : KEY_NOT_ARROW.test(mark)) return true
    }
    if (!ARROW.test(mark)) return false
    const spaced = (pad: string | undefined) => /^[ \u00a0]+$/.test(pad ?? '')
    if (re === HELD) return (spaced(g.pad) && spaced(g.pad2)) || /\.join\(\s*$/.test(before(m.index!, 12)) || (/[}\w]\s+\{\s*$/.test(before(m.index!, 12)) && /^\s*\}\s+[{\w]/.test(text.slice(end, end + 12)))
    if (re === LEADS) return g.open !== '>' && spaced(g.pad)
    return g.close !== '<' && spaced(g.pad)
  }
  for (const re of kind === 'css' ? [] : [ONLY_WORDS, ONLY_CHILD, SET_AS_TEXT, ONLY_CHOICE, KEY_SIGN, ONLY_DOTS, HELD_DOTS, HELD, LEADS, TRAILS]) {
    for (const m of text.matchAll(re)) {
      const mark = m.groups!.mark!
      const at = markAt(m)
      if ((re === ONLY_WORDS || re === ONLY_CHOICE) && m.groups!.tag === 'kbd') continue
      if (re === HELD && /^\u2022{2,}$/.test(mark)) continue // a mask of hidden characters
      if (re === HELD || re === LEADS || re === TRAILS) {
        if (isWords(re, m, mark) || /<kbd\b[^>]*>[^<]*$/.test(before(at, 200))) continue
        if (re === HELD && (TESTS_TEXT.test(before(m.index!, 40)) || TESTED_AFTER.test(text.slice(m.index! + m[0].length, m.index! + m[0].length + 8)))) continue
      }
      add(at, mark)
    }
  }
  for (const d of text.matchAll(CSS_DECL)) {
    const from = (d as unknown as { indices: { groups: Record<string, [number, number]> } }).indices.groups.decl![0]
    for (const m of d.groups!.decl!.matchAll(CSS_STRING)) {
      const mark = SYMBOLS.exec(cssChars(m.groups!.value!))?.[0]
      if (!mark || MODIFIER.test(mark) || (keys === 'table' && KEY_NAME.test(mark))) continue
      const typed = m[0].indexOf(mark)
      add(from + m.index! + (typed >= 0 ? typed : 1), mark)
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
    expect(findTypedSymbols("box.innerHTML = read ? kit.CHECK : '';\nbox.textContent = ok ? 'Saved' : '';")).toEqual([])
    expect(findTypedSymbols("on ? h('span', { class: 'chip-x' }, '×') : null").length).toBe(1)
    expect(findTypedSymbols('<i>✗</i><i>✘</i><i>╳</i><i>⨉</i>').length).toBe(4)
    // The drawn cross, a times sign with words, a cross in a comment.
    expect(findTypedSymbols('<button className="x-close">{ICON_CROSS}</button>')).toEqual([])
    expect(findTypedSymbols("<span className=\"count\">×{n}</span><span>fired 7×</span><b>{speed}×</b><i>{'×4'}</i>")).toEqual([])
    expect(findTypedSymbols("label.replace(/x/g, '×4'); h('span', {}, 'fired 7×')")).toEqual([])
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
    expect(findTypedSymbols("<span className={`icon ${tone}`}>\n  {ok ? '✓' : '✗'}\n</span>")).toEqual([{ line: 2, mark: '✓' }, { line: 2, mark: '✗' }])
    expect(findTypedSymbols("<span>{s === 'failed' ? '✕' : s === 'pending' ? '◌' : '✓'}</span>").length).toBe(3)
    expect(findTypedSymbols("<span>{ok ? ICON_CHECK : ICON_CROSS}</span><span>{ok ? 'Yes' : 'No'}</span>")).toEqual([])
    // An arrow function's body is not an element's child: the string it holds is read once, as a held symbol.
    expect(findTypedSymbols("const mark = (ok) => { return ok ? '→' : '' }</script>")).toEqual([{ line: 1, mark: '→' }])
    expect(findTypedSymbols("<span className=\"chip-icon\">\n  {s === 'running' ? <span className=\"dot\" /> : s === 'failed' ? '\u2717' : '\u2713'}\n</span>").length).toBe(2)
    expect(findTypedSymbols("<span className={`state state--${s}`}>{s === 'running' ? <span className=\"dot\" /> : s === 'done' ? ICON_CHECK : '!'}</span>")).toEqual([])
    // A typed zoom or minimise key; a dash that is words stays.
    expect(findTypedSymbols('<button type="button" onClick={() => zoom(index - 1)}>−</button><button>+</button>').length).toBe(2)
    expect(findTypedSymbols('<button className="min"><span aria-hidden="true">–</span></button>').length).toBe(1)
    expect(findTypedSymbols('<span className="cell-empty">–</span><span>—</span><span>…</span><span>·</span><button>+ Add</button>')).toEqual([])
    // Three dots typed as punctuation are the More key typed; one dot, an ellipsis and dots that end words are words.
    expect(findTypedSymbols('<button className="navigation-more">\u00b7\u00b7\u00b7</button><button><span aria-hidden="true">\u00b7\u00b7\u00b7</span></button>').map((h) => h.mark)).toEqual(['\u00b7\u00b7\u00b7', '\u00b7\u00b7\u00b7'])
    expect(findTypedSymbols("<button>{'\u00b7\u00b7\u00b7'}</button><button>...</button>").length).toBe(2)
    expect(findTypedSymbols("const more = { label: '\u00b7\u00b7\u00b7' }")).toEqual([{ line: 1, mark: '\u00b7\u00b7\u00b7' }])
    expect(findTypedSymbols('<button>&middot;&middot;&middot;</button><button>\u2022\u2022\u2022</button>').length).toBe(2)
    // Two dots, a dot between two values and a callback's arrow are not the More key.
    expect(findTypedSymbols("<span>\u00b7\u00b7</span><i>{'\u00b7\u00b7'}</i><span>{a} &middot; {b}</span>")).toEqual([])
    expect(findTypedSymbols("<span>a \u00b7 b</span><span>Loading...</span><span>\u2026</span><span>{name + '...'}</span><button>{ICON_MORE}</button>")).toEqual([])
    // A key's name, a drawn icon.
    expect(findTypedSymbols("<kbd>⌘</kbd><kbd>{'\\u2191'}</kbd><kbd>⌘↵</kbd>")).toEqual([])
    expect(findTypedSymbols('<span className="fav wn-text-icon">{ICON_STAR_FILLED}</span><button className="btn btn-icon">{ICON_MORE}</button>')).toEqual([])
  })

  it('the scan catches a symbol held in data, beside words and typed by a stylesheet', () => {
    // Held in a table, a prop, a variable.
    expect(findTypedSymbols("const GLYPH = { todo: '○', done: '✓✓' }").map((h) => h.mark)).toEqual(['○', '✓✓'])
    expect(findTypedSymbols('<PanelNotice icon={busy ? "\\u21BB" : <Warn size={14} />} />').length).toBe(1)
    expect(findTypedSymbols("const arrow = sent ? '↑' : '↓'\nconst label = `${arrow} Routed`").length).toBe(2)
    expect(findTypedSymbols('<span className="mark" data-t="✓" />').length).toBe(1)
    expect(findTypedSymbols("<span>{'← '}{from}</span><span>{name}{' ✓'}</span>").length).toBe(2)
    // Before words, after words.
    expect(findTypedSymbols('<span>Next →</span><button>↻ Refresh</button><span>{count} ★</span>').length).toBe(3)
    expect(findTypedSymbols("label = ok ? 'Saved ✓' : `❝ ${quote}`").length).toBe(2)
    expect(findTypedSymbols("<span>\n  ☾ Quiet\n</span>")).toEqual([{ line: 2, mark: '☾' }])
    // The code tests text with it; an arrow between two values; a drawn icon beside words.
    expect(findTypedSymbols("if (mark === '✓' || text.startsWith('→')) parts = text.split('→')\nswitch (c) { case '✗': return 1 }")).toEqual([])
    expect(findTypedSymbols('<span>{from} → {to}</span>\nconst s = `${a} → ${b}`')).toEqual([])
    expect(findTypedSymbols("<div>{q} {'→'} {a}</div>\nconst label = names.join(' → ')\nconst s = from + ' → ' + to\nconst t = `${repo}${branch ? ` → ${branch}` : ''}`")).toEqual([])
    expect(findTypedSymbols("<span>{'→'} {next} next call</span>\nconst s = ' ✓ '").length).toBe(2)
    expect(findTypedSymbols("if (mark !== '✓' && '✗' === other && text.indexOf('→') < 0 && name.endsWith('↗') && seen.has('★')) return")).toEqual([])
    // The mark itself is the hit, not its look-alike in the test before it.
    expect(findTypedSymbols("<span>{x === '✓' ? '✓' : ''}</span>").length).toBe(1)
    // A no-break space, a digit, an escape, a bullet, a run of symbols.
    expect(findTypedSymbols('<span className="go" aria-hidden="true">&nbsp;↗</span><span>Open\u00a0↗</span>').length).toBe(2)
    expect(findTypedSymbols("<span>↑ 3</span><span>3 ✓</span>\nconst s = '\\xd7'").length).toBe(3)
    expect(findTypedSymbols("const ICON = { bullet: '•', stars: '★★★★★' }").map((h) => h.mark)).toEqual(['•', '★★★★★'])
    expect(findTypedSymbols("const masked = secret ? '••••' : ''")).toEqual([])
    expect(findTypedSymbols('keys = <><Key k="↑↓" />choose <Key k="↵" />open</>', 'code', 'hints')).toEqual([])
    expect(findTypedSymbols('keys = <><Key k="↑↓" />choose <Mark k="↑" /></>', 'code', 'hints').length).toBe(1)
    expect(findTypedSymbols('<span><span className="wn-text-icon" aria-hidden="true">{ICON_CHECK}</span> Saved</span>')).toEqual([])
    // A key's name: a modifier anywhere, the rest in a file of key hints.
    expect(findTypedSymbols("const mod = mac ? '⌘' : 'Ctrl'\nconst hint = `add ${mac ? '⌘, ⌃ or ⌥' : 'Ctrl or Alt'}`\n<span>⌘↵ to send</span>")).toEqual([])
    expect(findTypedSymbols("[['↑↓', 'move'], ['⏎', 'open'], ['⌫', 'back']]").length).toBe(3)
    expect(findTypedSymbols("[['↑↓', 'move'], ['⏎', 'open'], ['⌫', 'back'], ['⏎ inserts', '']]", 'code', 'hints')).toEqual([])
    expect(findTypedSymbols("[['★', 'star']]", 'code', 'hints').length).toBe(1)
    // In a screen of key hints an arrow outside a hint pair is an icon; in a table of keys every key name is words.
    expect(findTypedSymbols("<button>{'←'}</button>\nconst back = '← Back'\nconst icon = ok ? '↑' : '↓'", 'code', 'hints').length).toBe(4)
    expect(findTypedSymbols("const LABEL = { ArrowLeft: '←', Enter: '↩', Tab: '⇥' }", 'code', 'table')).toEqual([])
    expect(findTypedSymbols("const LABEL = { star: '★' }", 'code', 'table').length).toBe(1)
    // A key's name in a <kbd>, reached from the string inside it.
    expect(findTypedSymbols("<kbd className=\"hint-key\">{'↵'}</kbd><kbd>{mac ? '⌫' : 'Del'}</kbd>")).toEqual([])
    // A stylesheet's generated text: literal, as an escape, in a script's string.
    expect(findTypedSymbols(".a::after { content: ' ↗'; }\n.b::before { content: \"\\2713\\00a0\"; }\n.c::before { content: '\\00b7'; }\n.d::after { content: attr(data-t); }", 'css'))
      .toEqual([{ line: 1, mark: '↗' }, { line: 2, mark: '✓' }])
    expect(findTypedSymbols("/* .a::after { content: '✓'; } */\n.a::after { content: ''; mask: var(--wn-draw-check); }", 'css')).toEqual([])
    expect(findTypedSymbols("const css = `.x::after { content: '\\\\2197'; }\n.y::before { content: '☐  '; }`").length).toBe(2)
    expect(findTypedSymbols("const css = `.x::after { content: '✓'; }`").length).toBe(1)
    // Every string of the declaration; a stylesheet is read for its content only; a hex run past the last code point.
    expect(findTypedSymbols(".a::after { content: attr(data-n) ' ✓'; }\n.b::after { content: '' ' ↗'; }", 'css').map((h) => h.mark)).toEqual(['✓', '↗'])
    expect(findTypedSymbols(".a { --note: '✓ Saved'; }\n.b::before { content: '·'; }", 'css')).toEqual([])
    expect(findTypedSymbols(".a::after { content: '\\2713abc'; }", 'css')).toEqual([])
  })

  it('no screen types its icon', () => {
    const files = [WEB_SRC, ...PLUGIN_SRCS, EXTENSION_SRC]
      .flatMap((dir) => walk(dir, ['.ts', '.tsx', '.js', '.css']))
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
      for (const h of findTypedSymbols(src, f.endsWith('.css') ? 'css' : 'code', KEY_TABLE_FILES.has(rel(f)) ? 'table' : KEY_HINT_FILES.has(rel(f)) ? 'hints' : 'none')) {
        const key = `${rel(f)}: ${h.mark}`
        if (key in ALLOWED) seen.set(key, (seen.get(key) ?? 0) + 1)
        else hits.push(`${rel(f)}:${h.line}: ${h.mark}`)
      }
    }
    expect(crosses, 'the scan sees the drawn crosses it guards').toBeGreaterThan(25)
    expect(hosts, 'the scan sees the hosts whose typed symbol became an icon').toBeGreaterThan(50)
    expect(hits, 'draw the icon: one of components/common/Icons.tsx (ICON_CROSS for a close or remove key, ICON_CLOSE in a family key), its host with `wn-text-icon`, beside words in a `wn-text-icon` span of its own; a direction beside words is the chevron in `wn-dir-mark`; a stylesheet mark is a mask (globals.css --wn-draw-*); kit.CROSS, kit.CHEVRON, kit.CHECK or kit.ARROW_DOWN in the Board frame. A symbol that is words joins ALLOWED with its reason (a key hint is a pair, a key then its words, in a KEY_HINT_FILES screen)').toEqual([])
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

  it("the Board frame's fold mark, read tick and down arrow are the app's chevron, tick and arrow", () => {
    const points = /points="6 3 10\.5 8 6 13"/
    const tick = /points="3 8\.5 6\.5 12 13 4\.5"/
    const arrow = /M8 3v9\.5M4 8\.5l4 4 4-4/
    for (const f of ['web/src/components/common/Icons.tsx', 'web/src/components/board/board-runtime.frame.js']) {
      expect(points.test(readFileSync(join(ROOT, f), 'utf8')), `${f} draws the chevron of ICON_CHEVRON_RIGHT`).toBe(true)
      expect(tick.test(readFileSync(join(ROOT, f), 'utf8')), `${f} draws the tick of ICON_CHECK`).toBe(true)
      expect(arrow.test(readFileSync(join(ROOT, f), 'utf8')), `${f} draws the arrow of ICON_ARROW_DOWN`).toBe(true)
    }
  })

  it("a stylesheet's tick, cross and out arrow are the app's: one drawing each, in globals.css", () => {
    const css = readFileSync(join(ROOT, 'web/src/styles/globals.css'), 'utf8')
    const icons = readFileSync(join(ROOT, 'web/src/components/common/Icons.tsx'), 'utf8')
    const token = (name: string, shape: string) => new RegExp(`--wn-draw-${name}: url\\("data:image/svg\\+xml,%3Csvg [^%]*%3E%3C${shape}/%3E%3C/svg%3E"\\);`)
    expect(css).toMatch(token('check', "polyline points='3 8\\.5 6\\.5 12 13 4\\.5'"))
    expect(css).toMatch(token('cross', "path d='M2\\.25 2\\.25l7\\.5 7\\.5M9\\.75 2\\.25l-7\\.5 7\\.5'"))
    expect(css).toMatch(token('out', "path d='M4 12L12 4M5 4h7v7'"))
    expect(icons, 'ICON_ARROW_OUT draws the path of --wn-draw-out').toMatch(/ICON_ARROW_OUT = rowIcon\(<path d="M4 12L12 4M5 4h7v7" \/>\)/)
    // Every stylesheet that draws one takes it from there, never a copy of the path.
    const copies = [WEB_SRC, ...PLUGIN_SRCS, EXTENSION_SRC].flatMap((dir) => walk(dir, ['.css']))
      .filter((f) => !f.endsWith('/styles/globals.css') && /points='3 8\.5 6\.5 12 13 4\.5'|M4 12L12 4M5 4h7v7|M2\.25 2\.25l7\.5 7\.5/.test(readFileSync(f, 'utf8')))
      .map((f) => relative(ROOT, f))
    expect(copies, 'use var(--wn-draw-check), var(--wn-draw-cross) or var(--wn-draw-out)').toEqual([])
  })
})
