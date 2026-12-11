/**
 * Every symbol a long-press menu of the phone app shows is in `MenuSymbols.names`
 * (ios-native/Walnut/Core/MenuSymbols.swift), which the app reads off the main thread at launch.
 *
 * A SwiftUI `.contextMenu` builds its items when the finger lands, on the main thread, and looks
 * each item's symbol up in the system's symbol catalog right then. A first lookup reads the
 * catalog; on a loaded CI simulator that read held the main thread about five seconds, longer than
 * the test's 2.5 s press, so the long press's timer never ran before the finger lifted and the
 * press opened the row's chat instead of its menu (2026-12-11, run 48765042525:
 * DirectorsUITests.testFoldRemoveAndNewDirectorFromTheDrawer, the main thread in
 * `-[CUIStructuredThemeStore lookupAssetForKey:]` from the press on).
 * `DirectorsUITests.testALongPressBringsTheMenuWhenSymbolsAreColdToRead` shows the same press on
 * the simulator with cold symbol reads made slow.
 *
 * The class: a symbol literal (`systemImage: "x"`, `Image(systemName: "x")`) inside a
 * `.contextMenu { ... }` block, or inside a function of the same file or a SwiftUI view the block
 * calls. A menu whose symbol is not a literal cannot be warmed by name and fails here as well.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const APP = path.resolve(__dirname, '../../ios-native/Walnut')
const LIST = path.join(APP, 'Core/MenuSymbols.swift')

function swiftFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return swiftFiles(p)
    return e.name.endsWith('.swift') ? [p] : []
  })
}

/** The text between the brace at `open` and its match (comments and strings are not special). */
function block(src: string, open: number): string {
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}' && --depth === 0) return src.slice(open + 1, i)
  }
  return src.slice(open + 1)
}

/** The menu blocks of one file: the body of each `.contextMenu {` or `.contextMenu(menuItems: {`. */
export function menuBlocks(src: string): string[] {
  const found: string[] = []
  for (const m of src.matchAll(/\.contextMenu\s*(?:\(\s*menuItems:\s*)?\{/g)) {
    found.push(block(src, m.index! + m[0].length - 1))
  }
  return found
}

/** A SwiftUI view's `body`, or a function's body, by name, in `src` (null when it is not there). */
function definition(src: string, name: string): string | null {
  const view = new RegExp(`\\bstruct\\s+${name}\\b[^{]*\\{`).exec(src)
  if (view) {
    const type = block(src, view.index + view[0].length - 1)
    const body = /\bvar\s+body\s*:\s*some\s+View\s*\{/.exec(type)
    return body ? block(type, body.index + body[0].length - 1) : type
  }
  const fn = new RegExp(`\\bfunc\\s+${name}\\s*\\(`).exec(src)
  if (!fn) return null
  return block(src, src.indexOf('{', fn.index))
}

/** One argument from `at` on: up to the comma or closing parenthesis at its own depth. */
function argument(src: string, at: number): string {
  let depth = 0
  for (let i = at; i < src.length; i++) {
    const c = src[i]
    if (c === '(' || c === '[') depth++
    else if ((c === ')' || c === ']') && depth-- === 0) return src.slice(at, i).trim()
    else if (c === ',' && depth === 0) return src.slice(at, i).trim()
  }
  return src.slice(at).trim()
}

/**
 * One symbol a menu shows: `names` are the literals its expression can give (a ternary gives two);
 * `provider` is the member that picks it at run time when there is no literal (`menuIcon` in
 * `affordance.menuIcon`, `BoardWatchItem.systemImage` in `BoardWatchItem.systemImage(watched: w)`).
 */
export type MenuSymbol = { names: string[]; provider: string | null; file: string; text: string }

/**
 * The member that picks a symbol at run time: `Type.member` for a type's own (`BoardWatchItem.systemImage`
 * of `BoardWatchItem.systemImage(watched: w)`), `.member` for a value's (`.menuIcon` of
 * `affordance.menuIcon`).
 */
function provider(text: string): string {
  const head = text.replace(/\([\s\S]*$/, '').trim()
  return /^[A-Z]/.test(head) ? head : head.replace(/^.*(?=\.\w+$)/, '')
}

/**
 * The symbols one menu block shows, following the functions of its own file and the views of the
 * app it calls (two levels deep).
 */
export function menuSymbols(menu: string, ownFile: string, app: Map<string, string>, depth = 2): MenuSymbol[] {
  const out: MenuSymbol[] = []
  for (const m of menu.matchAll(/\b(?:systemImage|systemName)\s*:\s*/g)) {
    const text = argument(menu, m.index! + m[0].length)
    const names = [...text.matchAll(/"([^"\\]+)"/g)].map((x) => x[1])
    out.push({ names, provider: names.length ? null : provider(text), file: ownFile, text })
  }
  if (depth === 0) return out
  const own = app.get(ownFile) ?? ''
  for (const call of new Set([...menu.matchAll(/\b([A-Za-z_]\w*)\s*\(/g)].map((m) => m[1]))) {
    if (['Button', 'Label', 'Image', 'Text', 'Section', 'Divider', 'Menu', 'ForEach'].includes(call)) continue
    const local = definition(own, call)
    if (local) {
      out.push(...menuSymbols(local, ownFile, app, depth - 1))
      continue
    }
    if (!/^[A-Z]/.test(call)) continue
    for (const [file, src] of app) {
      const view = new RegExp(`\\bstruct\\s+${call}\\s*:\\s*View\\b`).test(src) ? definition(src, call) : null
      if (view) out.push(...menuSymbols(view, file, app, depth - 1))
    }
  }
  return out
}

/** What a menu symbol misses in MenuSymbols.swift: a literal not in `names`, or a provider never named. */
export function missing(symbol: MenuSymbol, warm: Set<string>, listSrc: string): boolean {
  if (symbol.names.length) return symbol.names.some((n) => !warm.has(n))
  if (!symbol.provider) return true
  // A value's member (`.menuIcon`) is named as a key path (`\.menuIcon`), a type's member whole.
  const code = listCode(listSrc)
  if (symbol.provider.startsWith('.')) return !new RegExp(`\\\\[\\w.]*\\${symbol.provider}\\b`).test(code)
  return !new RegExp(`\\b${symbol.provider.replace(/\./g, '\\.')}\\b`).test(code)
}

/** MenuSymbols.swift without its comments: what a provider must be named in. */
export function listCode(listSrc: string): string {
  return listSrc.replace(/\/\/[^\n]*/g, '')
}

/** The literal names in `MenuSymbols.names`. */
export function warmedNames(listSrc: string): string[] {
  const m = /static let names:\s*\[String\]\s*=\s*\[([\s\S]*?)\]/.exec(listCode(listSrc))
  return m ? [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]) : []
}

describe('iOS app: a long-press menu finds its symbols warm', () => {
  const app = new Map(swiftFiles(APP).map((f) => [f, fs.readFileSync(f, 'utf8')]))
  const all = [...app].flatMap(([file, src]) => menuBlocks(src).flatMap((menu) => menuSymbols(menu, file, app)))

  it('reads a menu block, its local function and a view it calls', () => {
    const src = [
      'row.contextMenu { menu(row); Button { } label: { Label("Pin", systemImage: "pin") } }',
      'func menu(_ r: Row) -> some View { Button { } label: { Label("Copy", systemImage: "doc.on.doc") } }',
      'other.contextMenu { RowMenu(r: r) }',
      'struct RowMenu: View { let r: Row; var body: some View { Image(systemName: "trash") } }',
      'struct Elsewhere: View { var body: some View { Label("No", systemImage: "xmark") } }',
    ].join('\n')
    const files = new Map([['x.swift', src]])
    const names = menuBlocks(src).flatMap((m) => menuSymbols(m, 'x.swift', files).flatMap((s) => s.names))
    expect(names.sort()).toEqual(['doc.on.doc', 'pin', 'trash'])
  })

  it('reads a symbol picked at run time: both sides of a choice, or the member that picks it', () => {
    const one = (text: string) => menuSymbols(text, 'x.swift', new Map())[0]
    expect(one('Label(done ? "Reopen" : "Done", systemImage: done ? "circle" : "checkmark.circle.fill")').names).toEqual(['circle', 'checkmark.circle.fill'])
    expect(one('Label(a.menuLabel, systemImage: affordance.menuIcon)').provider).toBe('.menuIcon')
    expect(one('Label("W", systemImage: BoardWatchItem.systemImage(watched: w))').provider).toBe('BoardWatchItem.systemImage')
    expect(one('Label("B", systemImage: BoardBackgroundItem.systemImage)').provider).toBe('BoardBackgroundItem.systemImage')
    const list = 'static let names: [String] = ["circle"] + [true].map(BoardWatchItem.systemImage(watched:)) + X.allCases.map(\\.menuIcon)'
    const warm = new Set(warmedNames(list))
    expect(missing(one('Label("", systemImage: on ? "circle" : "pin")'), warm, list)).toBe(true)
    expect(missing(one('Label("", systemImage: "circle")'), warm, list)).toBe(false)
    expect(missing(one('Label("", systemImage: BoardWatchItem.systemImage(watched: w))'), warm, list)).toBe(false)
    expect(missing(one('Label("", systemImage: affordance.menuIcon)'), warm, list)).toBe(false)
    expect(missing(one('Label("", systemImage: PinTierPolicy.menuIcon(pinned: p))'), warm, list)).toBe(true)
    // A word in a comment, or another type's member of the same name, names nothing.
    expect(missing(one('Label("", systemImage: item.symbol)'), warm, list + '\n/// the symbols a menu shows')).toBe(true)
    expect(missing(one('Label("", systemImage: affordance.menuIcon)'), warm, 'static let names: [String] = [] + [PinTierPolicy.menuIcon(pinned: true)]')).toBe(true)
  })

  it('finds the Director menu, the case CI showed', () => {
    expect(all.flatMap((s) => s.names)).toEqual(expect.arrayContaining(['person.badge.minus', 'bubble.left', 'person.badge.plus']))
  })

  it('every menu symbol is in MenuSymbols.names', () => {
    const listSrc = fs.readFileSync(LIST, 'utf8')
    const warm = new Set(warmedNames(listSrc))
    const gaps = [...new Set(all.filter((s) => missing(s, warm, listSrc)).map((s) => `${path.relative(APP, s.file)}: ${s.text}`))]
    expect(gaps, 'add these to MenuSymbols.names (one picked at run time: map its provider over every value)').toEqual([])
  })
})
