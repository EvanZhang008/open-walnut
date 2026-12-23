/**
 * The scan behind tests/web/keyboard-only-touch.test.ts: every .tsx of web/src by its syntax tree,
 * for a `<kbd>` and for words inside JSX that name a key, with where each ends up, and for the
 * words of every hint handed to KeyHints as `'typed'`.
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

export const WEB = path.resolve(__dirname, '../../web/src')
const walk = (dir: string, ext: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name)
  return e.isDirectory() ? walk(p, ext) : e.name.endsWith(ext) ? [p] : []
})
const rel = (file: string) => path.relative(WEB, file).split(path.sep).join('/')

/** The two names the family rule hides on a touch screen. */
export const MARK = /\bwn-(?:keyboard-only|key-hint)\b/
/** A key's sign (command, shift, the three returns, option, control, tab, backspace), a chord written out, or Esc. */
export const KEY_WORDS = /[\u2318\u21e7\u21b5\u21a9\u23ce\u2325\u2303\u21e5\u232b]|\b(?:Shift|Ctrl|Cmd|Alt|Option)\+|\b[Ee]sc\b/
/** Attributes no screen draws: a name is read, not seen (`clearLabel` names a search field's clear key). */
const NOT_DRAWN = /^(?:aria-[a-z]+|data-[\w-]+|className|key|id|clearLabel)$/
/** `title` is a tooltip (never shown on a touch screen) on an element, and on these components that hand it to one. */
const TITLE_IS_TOOLTIP = new Set<string>([
  'MicInput', // hands it to its input (BoxMic.tsx)
  'PermissionModeMenu', // the mode pill's tooltip
  'SearchField', // the field's tooltip, where the standard puts a field's shortcut
  'ToolbarButton', // a format key's tooltip (NotesFormatToolbar)
])

type Opening = ts.JsxOpeningElement | ts.JsxSelfClosingElement
const openingOf = (n: ts.Node): Opening | undefined =>
  ts.isJsxElement(n) ? n.openingElement : ts.isJsxSelfClosingElement(n) ? n : undefined
/** The class names an element always carries: its className's own words, without what a condition adds. */
const classText = (o: Opening): string => {
  const a = o.attributes.properties.find((x) => ts.isJsxAttribute(x) && x.name.getText() === 'className')
  const init = a && ts.isJsxAttribute(a) ? a.initializer : undefined
  if (!init) return ''
  if (ts.isStringLiteral(init)) return init.text
  const e = ts.isJsxExpression(init) ? init.expression : undefined
  if (!e) return ''
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text
  if (ts.isTemplateExpression(e)) return [e.head.text, ...e.templateSpans.map((s) => s.literal.text)].join(' ')
  return ''
}

/** Where the words of `n` end up: under the mark, in a cap, in a hint pair, in an attribute no screen draws, drawn, or outside the JSX. */
export function placeOf(n: ts.Node): 'mark' | 'cap' | 'pair' | 'not-drawn' | 'drawn' | 'outside' {
  let inJsx = false
  for (let p: ts.Node | undefined = n; p && !ts.isSourceFile(p); p = p.parent) {
    const o = openingOf(p)
    if (o) {
      inJsx = true
      if (MARK.test(classText(o))) return 'mark'
      if (p !== n && o.tagName.getText() === 'kbd') return 'cap'
    } else if (ts.isJsxFragment(p)) inJsx = true
    else if (ts.isJsxAttribute(p)) {
      const name = p.name.getText()
      const tag = p.parent.parent.tagName.getText()
      if (name === 'title' ? /^[a-z]/.test(tag) || TITLE_IS_TOOLTIP.has(tag) : NOT_DRAWN.test(name)) return 'not-drawn'
      // A handler's words are said to code, not drawn.
      if (/^on[A-Z]/.test(name)) return 'outside'
      // KeyHints' pairs, and the one key of the quick bar's own cap: each is drawn as a cap.
      if (name === 'hints' || name === 'k') return 'pair'
      inJsx = true
    } else if (ts.isPropertyAssignment(p) && NOT_DRAWN.test(p.name.getText().replace(/['"]/g, ''))) {
      // An attribute handed on as an object (`{...{ 'aria-keyshortcuts': 'Shift+F10' }}`).
      return 'not-drawn'
    }
  }
  return inJsx ? 'drawn' : 'outside'
}

export interface Found { caps: Record<string, number>; words: Record<string, string[]>; typed: Record<string, string[]> }
export function scan(): Found {
  const caps: Record<string, number> = {}
  const words: Record<string, string[]> = {}
  const typed: Record<string, string[]> = {}
  for (const file of walk(WEB, '.tsx')) {
    const src = fs.readFileSync(file, 'utf-8')
    if (!src.includes('<kbd') && !KEY_WORDS.test(src) && !src.includes('typed')) continue
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const name = rel(file)
    const visit = (n: ts.Node) => {
      const o = openingOf(n)
      if (o && o.tagName.getText() === 'kbd' && placeOf(n) !== 'mark') caps[name] = (caps[name] ?? 0) + 1
      const text = ts.isJsxText(n) || ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n) ? n.text : undefined
      if (text !== undefined && KEY_WORDS.test(text) && placeOf(n) === 'drawn') (words[name] ??= []).push(text.trim().slice(0, 40))
      // A hint triple whose third word is 'typed': KeyHints keeps it on a touch screen.
      if (ts.isArrayLiteralExpression(n) && n.elements.length === 3) {
        const [first, , kind] = n.elements
        if (ts.isStringLiteral(kind) && kind.text === 'typed') (typed[name] ??= []).push(ts.isStringLiteral(first) ? first.text : first.getText())
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  return { caps, words, typed }
}
