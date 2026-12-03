/**
 * Twins of two Swift tests whose rules are read from the sources, so a land checks them on a Linux
 * host instead of GitHub's macOS unit job an hour later (tests/web/ios-swift-ratchet-twins.test.ts
 * twins the ones that walk a folder). CI run 47130483839 (2026-12-03): a landed phone change broke
 * both, and the land check ran neither.
 *
 * 1. PrivateTasksTests.testEveryCopyOfARowKeepsEveryField: its fullRow() sets every WalnutTask field,
 *    so a copy that drops one is caught. Here: every JSON key of WalnutTask's CodingKeys is in it.
 * 2. ComposerCameraTests.testTheViewBuildsItsRowsFromTheRulesThisFileTests: ComposerView.swift holds
 *    no SwiftUI `Menu {` (over the keyboard a context menu drops the tapped item's action).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const IOS = path.resolve(import.meta.dirname, '../../ios-native')
const read = (rel: string) => fs.readFileSync(path.join(IOS, rel), 'utf8')

/** The JSON keys of a struct's CodingKeys enum (`case a = "b"` is b, a bare `case a` is a). */
export function codingKeys(swift: string, type: string): string[] {
  const start = swift.indexOf(`struct ${type}:`)
  const enumAt = swift.indexOf('enum CodingKeys', start)
  const body = swift.slice(swift.indexOf('{', enumAt) + 1, swift.indexOf('\n    }', enumAt))
  const keys: string[] = []
  for (const line of body.split('\n')) {
    const m = /^\s*case\s+(.+)$/.exec(line)
    if (!m) continue
    for (const part of m[1]!.split(',')) {
      const p = part.trim()
      const raw = /=\s*"([^"]+)"/.exec(p)
      keys.push(raw ? raw[1]! : p.split(/\s/)[0]!)
    }
  }
  return keys
}

describe('Swift text rules a land runs', () => {
  it('fullRow() in PrivateTasksTests sets every WalnutTask field', () => {
    const keys = codingKeys(read('Walnut/API/Models.swift'), 'WalnutTask')
    expect(keys.length).toBeGreaterThan(20)
    const test = read('WalnutTests/PrivateTasksTests.swift')
    const row = test.slice(test.indexOf('func fullRow'), test.indexOf('"""', test.indexOf('"""', test.indexOf('func fullRow')) + 3))
    expect(keys.filter((k) => !row.includes(`"${k}":`)), 'set these in fullRow() so its copies are checked').toEqual([])
  })

  it('the composer\'s + is a popover with no SwiftUI Menu inside', () => {
    expect(read('Walnut/Views/Chat/ComposerView.swift').includes('Menu {'),
      'the `+` is a popover, not a Menu: a context menu over the keyboard swallows the item\'s action').toBe(false)
  })

  it('reads CodingKeys both ways (self-check)', () => {
    const src = 'struct T: Codable {\n    private enum CodingKeys: String, CodingKey {\n        case id, title\n        case dueDate = "due_date"\n    }\n}'
    expect(codingKeys(src, 'T')).toEqual(['id', 'title', 'due_date'])
  })
})
