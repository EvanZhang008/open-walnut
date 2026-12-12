/**
 * No Swift file of the phone app declares a stored property inside an `extension`.
 *
 * Swift refuses it ("extensions must not contain stored properties"), so one such line stops every
 * build of the app: 2026-12-12, TestFlight 282 failed at its archive on main because the long
 * session fix put `private var loadEarlierAskedAtCount: Int?` and `private var lastScrollY` in the
 * timeline controller's UICollectionViewDelegate extension. No land check compiles the app, so this
 * reads the sources instead. The class: an instance `var` or `let` with no accessor block, declared
 * directly in an extension's body (a `static` one is allowed there, as is a computed one and one
 * SwiftUI's `@Entry` macro gives its accessors).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const IOS = path.resolve(__dirname, '../../ios-native')

/** Comments and string literals blanked, line breaks kept, so braces and keywords in them do not count. */
function code(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/"""[\s\S]*?"""/g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/"(?:\\.|[^"\\\n])*"/g, (m) => ' '.repeat(m.length))
    .replace(/\/\/.*$/gm, '')
}

const EXTENSION = /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:public|private|fileprivate|internal|open)\s+)?extension\b/
const DECL = /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:public|private|fileprivate|internal|open|nonisolated)(?:\(set\))?\s+)*(?:(?:lazy|weak|unowned|final)\s+)*(static\s+|class\s+)?(var|let)\s+\w+/

/** Line numbers of stored instance properties declared directly in an extension's body. */
export function extensionStoredProperties(raw: string): number[] {
  const lines = code(raw).split('\n')
  const stack: Array<'extension' | 'other'> = []
  let pendingExtension = false
  const found: number[] = []
  lines.forEach((line, i) => {
    if (stack.at(-1) === 'extension') {
      const m = DECL.exec(line)
      // SwiftUI's `@Entry` macro writes the accessors itself: what it marks is computed.
      if (m && !m[1] && !/@Entry\b/.test(line)) {
        const brace = line.indexOf('{')
        const eq = line.indexOf('=')
        const next = lines.slice(i + 1).find((l) => l.trim() !== '') ?? ''
        const computed = m[2] === 'var' && ((brace >= 0 && (eq < 0 || brace < eq)) || (brace < 0 && eq < 0 && next.trim().startsWith('{')))
        if (!computed) found.push(i + 1)
      }
    }
    if (EXTENSION.test(line)) pendingExtension = true
    for (const ch of line) {
      if (ch === '{') {
        stack.push(pendingExtension ? 'extension' : 'other')
        pendingExtension = false
      } else if (ch === '}') {
        stack.pop()
      }
    }
  })
  return found
}

function swiftFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name === 'build' || e.name === 'DerivedData') continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...swiftFiles(p))
    else if (e.name.endsWith('.swift')) out.push(p)
  }
  return out
}

describe('Swift: no stored property in an extension', () => {
  it('finds stored ones and leaves computed, static, nested-type and commented ones', () => {
    const src = [
      'final class A {',
      '  private var kept: Int = 0',
      '}',
      'extension A: UIScrollViewDelegate {',
      '  private var asked: Int?',
      '  private var lastY: CGFloat = 0',
      '  let name = "x"',
      '  private lazy var cache = [Int]()',
      '  var height: CGFloat { 3 }',
      '  var width: CGFloat {',
      '    get { 1 }',
      '  }',
      '  var tall: Bool',
      '  {',
      '    true',
      '  }',
      '  static var shared = A()',
      '  private static let key = "k"',
      '  @Entry var palette: Palette = .app',
      '  // private var commented = 1',
      '  func f() {',
      '    var local = 1',
      '    let other = 2',
      '  }',
      '  struct Inner {',
      '    var field = 0',
      '  }',
      '}',
      'extension A',
      '  : Equatable {',
      '  var late: Int?',
      '}',
    ].join('\n')
    expect(extensionStoredProperties(src)).toEqual([5, 6, 7, 8, 31])
  })

  it('no Swift file of the app declares one', () => {
    const hits: string[] = []
    for (const f of swiftFiles(IOS)) {
      for (const line of extensionStoredProperties(fs.readFileSync(f, 'utf8'))) hits.push(`${path.relative(IOS, f)}:${line}`)
    }
    expect(hits).toEqual([])
  })
})
