/**
 * A placeholder names no key (standard.md, Fields: "A shortcut goes in the field's tooltip, not its
 * placeholder").
 *
 * 2026-12-23, the UI audit: six fields said their keys in the placeholder ("Task title, Enter to
 * add, Esc to close", "Project name (Enter to create)", "Note for the leader (Enter saves)", the
 * diff comment box's two chords, the deny note's "Enter denies with it"), while the same fields
 * elsewhere said only what to type ("Task title", "Note for the leader"). The words take the
 * field's room, and a touch screen has no Esc and no command key. The keys now stand in the
 * field's tooltip, or in the tooltip of the key that does the same.
 *
 * This reads every .ts and .tsx of web/src by its syntax tree and collects the words of each
 * placeholder: a JSX attribute, an object's property, a variable or a parameter whose name holds
 * "placeholder", with the string constants of the same file it names. It fails when one names a
 * key. It also reads `placeholder="..."` written inside a string of markup (.js frames too).
 *
 * What it cannot see: a placeholder built in another file than the one that hands it on.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const WEB = path.resolve(__dirname, '../../web/src')
const walk = (dir: string, exts: string[]): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name)
  return e.isDirectory() ? walk(p, exts) : exts.some((x) => e.name.endsWith(x)) && !/\.test\.tsx?$/.test(e.name) ? [p] : []
})
const rel = (file: string) => path.relative(WEB, file).split(path.sep).join('/')

/**
 * A key by its sign, a chord written out, or its name. "Enter" counts as the key wherever it
 * stands: a placeholder that asks for words says "Type a name", as the folder picker does.
 */
const KEY = /[\u2318\u21e7\u21b5\u21a9\u23ce\u2325\u2303\u21e5\u232b\u238b]|\b(?:Shift|Alt|Option)\s*\+|\b(?:Enter|Esc|Escape|Ctrl|Cmd)\b|\b(?:Return|Tab) (?:to|key)\b/

const NAMED = /placeholder/i
const isText = (n: ts.Node): n is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | ts.TemplateHead | ts.TemplateMiddle | ts.TemplateTail | ts.JsxText =>
  ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n) || ts.isJsxText(n)

/** The words of every placeholder in one source text. */
export function placeholderWords(src: string, fileName = 'a.tsx'): string[] {
  const sf = ts.createSourceFile(fileName, src, ts.ScriptTarget.Latest, true, fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  // String constants of the file by name, so `placeholder={HINT}` reads HINT's words.
  const constants = new Map<string, ts.Expression>()
  const collect = (n: ts.Node) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) constants.set(n.name.text, n.initializer)
    ts.forEachChild(n, collect)
  }
  collect(sf)
  const out: string[] = []
  const wordsOf = (n: ts.Node, seen: Set<string>) => {
    const visit = (x: ts.Node) => {
      if (isText(x)) out.push(x.text)
      else if (ts.isIdentifier(x) && constants.has(x.text) && !seen.has(x.text)) {
        seen.add(x.text)
        wordsOf(constants.get(x.text)!, seen)
      }
      // A handler inside the expression says nothing in the field.
      if (ts.isArrowFunction(x) || ts.isFunctionExpression(x)) return
      ts.forEachChild(x, visit)
    }
    visit(n)
  }
  const visit = (n: ts.Node) => {
    if (ts.isJsxAttribute(n) && NAMED.test(n.name.getText()) && n.initializer) wordsOf(n.initializer, new Set())
    else if (ts.isPropertyAssignment(n) && NAMED.test(n.name.getText())) wordsOf(n.initializer, new Set())
    else if (ts.isVariableDeclaration(n) && NAMED.test(n.name.getText()) && n.initializer) wordsOf(n.initializer, new Set())
    else if ((ts.isBindingElement(n) || ts.isParameter(n)) && NAMED.test(n.name.getText()) && n.initializer) wordsOf(n.initializer, new Set())
    ts.forEachChild(n, visit)
  }
  visit(sf)
  // Markup written as a string: placeholder="..." inside it.
  for (const m of src.matchAll(/placeholder=\\?"([^"\\\n{]*)\\?"/g)) out.push(m[1])
  return out
}

const naming = (words: string[]) => [...new Set(words.filter((w) => KEY.test(w)).map((w) => w.trim().slice(0, 70)))]

describe('a placeholder names no key', () => {
  it('the scan reads an attribute, a choice, a constant, a property, a default and markup in a string', () => {
    const found = (src: string, file?: string) => naming(placeholderWords(src, file))
    expect(found('const a = <input placeholder="Task title, Enter to add" />')).toEqual(['Task title, Enter to add'])
    expect(found('const a = <Box placeholder={noting ? \'Note (Enter saves)\' : `Reply in ${name}`} />')).toEqual(['Note (Enter saves)'])
    expect(found('const HINT = \'Say why \\u00b7 Esc closes\'; const a = <Box placeholder={placeholder ?? HINT} />')).toEqual(['Say why \u00b7 Esc closes'])
    expect(found('const NOTE_PLACEHOLDER = "Leave a comment (Ctrl+Enter to add)"', 'a.ts')).toEqual(['Leave a comment (Ctrl+Enter to add)'])
    expect(found('const props = { placeholder: "Search\u2026 \u2318K" }', 'a.ts')).toEqual(['Search\u2026 \u2318K'])
    expect(found('function F({ placeholder = "Name (Tab to skip)" }: P) { return null }')).toEqual(['Name (Tab to skip)'])
    expect(found('const html = \'<textarea placeholder="Note, Shift+Enter breaks the line"></textarea>\'', 'frame.js')).toEqual(['Note, Shift+Enter breaks the line'])
    // What to type is no key, and a handler beside the words is not read.
    expect(found('const a = <input placeholder="Task title" title="Enter creates the task" onKeyDown={(e) => e.key === \'Enter\'} />')).toEqual([])
    expect(found('const a = <Box placeholder={open ? "Setup key or link" : "Tab name"} onEnter={() => go(\'Enter\')} />')).toEqual([])
  })

  it('no placeholder of the app names a key', () => {
    const found: string[] = []
    for (const file of walk(WEB, ['.tsx', '.ts', '.js'])) {
      const src = fs.readFileSync(file, 'utf-8')
      if (!NAMED.test(src)) continue
      const words = file.endsWith('.js')
        ? [...src.matchAll(/placeholder=\\?"([^"\\\n{]*)\\?"/g)].map((m) => m[1])
        : placeholderWords(src, file)
      for (const w of naming(words)) found.push(`${rel(file)}: ${w}`)
    }
    expect(found, 'a placeholder says what to type; its key goes in the field\'s tooltip (title), or in the tooltip of the key that does the same').toEqual([])
  })
})
