/**
 * A phone UI test chooses a row of the Changed page's menus (`DiffMenu`, a popover) through its
 * test's `chooseMenuRow`, which taps the row once it is reachable and holds still and waits for the
 * menu to close on it; never with a bare `.tap()`.
 *
 * CI run 47307534860 (2026-12-04): SessionChangesUITests tapped the Compare menu's Uncommitted row
 * half a second after the menu's picture. The tap was dropped, the menu stayed open with This
 * session still checked, the check after it found "Uncommitted changes" in the menu's own row and
 * passed, and the next tap on Compare, under the open menu, could not reach it ("Failed to not
 * hittable ... changes.compare").
 *
 * The class: a `.tap()` on an element whose identifier is a `DiffMenuItem` id of the app (read from
 * ios-native/Walnut, an interpolated id by its literal head), tapped at once
 * (`element(app, "<id>").tap()`, `app.buttons["<id>"].tap()`) or through a variable bound to it.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
const APP = path.join(ROOT, 'ios-native/Walnut')
const UI_TESTS = path.join(ROOT, 'ios-native/WalnutUITests')

function swiftFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? swiftFiles(p) : e.name.endsWith('.swift') ? [p] : []
  })
}

/** Every `DiffMenuItem` id in the app: whole ids, and the literal head of an interpolated one. */
export function menuRowIds(src: string): { ids: Set<string>; heads: Set<string> } {
  const ids = new Set<string>()
  const heads = new Set<string>()
  for (const m of src.matchAll(/DiffMenuItem\(\s*id:([^\n]*)/g)) {
    for (const lit of m[1]!.matchAll(/"((?:[^"\\]|\\.)*)"/g)) {
      const v = lit[1]!
      const at = v.indexOf('\\(')
      if (at >= 0) heads.add(v.slice(0, at))
      else ids.add(v)
    }
  }
  return { ids, heads }
}

const LOOKUP = String.raw`(?:element\(\s*app\s*,\s*"([^"]+)"\s*\)|\[\s*"([^"]+)"\s*\])`

/** Each line (1-based) of a UI test that taps a menu row with a bare `.tap()`. */
export function bareRowTaps(src: string, isRow: (id: string) => boolean): number[] {
  const lines = src.split('\n').map((l) => l.replace(/\/\/.*$/, ''))
  const bound = new Map<string, string>()
  const found: number[] = []
  lines.forEach((line, i) => {
    const bind = new RegExp(String.raw`\blet\s+(\w+)\s*=\s*[\w.]*?` + LOOKUP).exec(line)
    if (bind) bound.set(bind[1]!, bind[2] ?? bind[3]!)
    for (const m of line.matchAll(new RegExp(LOOKUP + String.raw`\.tap\(\)`, 'g'))) {
      if (isRow(m[1] ?? m[2]!)) found.push(i + 1)
    }
    for (const m of line.matchAll(/\b(\w+)\.tap\(\)/g)) {
      const id = bound.get(m[1]!)
      if (id && isRow(id)) found.push(i + 1)
    }
  })
  return [...new Set(found)]
}

describe('a menu row of the Changed page is chosen once its menu holds still', () => {
  const app = swiftFiles(APP).map((f) => fs.readFileSync(f, 'utf8')).join('\n')
  const { ids, heads } = menuRowIds(app)
  const isRow = (id: string) => ids.has(id) || [...heads].some((h) => id.startsWith(h))

  it('reads the menu rows of the app', () => {
    for (const id of ['diff.wrap', 'diff.copyPath', 'review.copy', 'changes.compare.other']) expect(ids).toContain(id)
    expect(heads).toContain('changes.compare.')
  })

  it('finds a bare tap on a row, at once or through a variable, and leaves other taps', () => {
    const src = [
      'let wrap = element(app, "diff.wrap")',
      'wrap.tap()',
      'element(app, "changes.compare.uncommitted").tap()',
      'app.buttons["review.copy"].tap()',
      'element(app, "changes.compare").tap()',
      'chooseMenuRow(app, "diff.wrap")',
      '// element(app, "diff.wrap").tap()',
    ].join('\n')
    expect(bareRowTaps(src, isRow)).toEqual([2, 3, 4])
  })

  it('no UI test taps a menu row with a bare tap', () => {
    const bad: string[] = []
    for (const f of swiftFiles(UI_TESTS)) {
      for (const n of bareRowTaps(fs.readFileSync(f, 'utf8'), isRow)) bad.push(`${path.relative(ROOT, f)}:${n}`)
    }
    expect(bad, 'choose the row with chooseMenuRow: it waits for the menu to hold still and to close on the row').toEqual([])
  })
})
