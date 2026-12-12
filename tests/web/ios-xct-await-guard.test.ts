/**
 * No phone app test awaits inside an XCTest assertion's arguments.
 *
 * XCTAssert*, XCTUnwrap and the rest take their values as autoclosures that do not support
 * concurrency, so `XCTUnwrap(try await read(), ...)` does not compile ("'async' call in an
 * autoclosure that does not support concurrency"), and one such line stops every test of the
 * target from building: 2026-12-12, SessionLongScrollUITests.swift line 50 broke the UI test
 * target on main. No land check compiles the app, so this reads the sources: the class is any
 * `await` between an XCT call's parentheses, outside a closure passed in (a closure awaits in its
 * own async body) and outside a string literal.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const IOS = path.resolve(__dirname, '../../ios-native')

/** Comments and string literals blanked, line breaks kept. */
function code(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/"""[\s\S]*?"""/g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/"(?:\\.|[^"\\\n])*"/g, (m) => ' '.repeat(m.length))
    .replace(/\/\/.*$/gm, '')
}

/** `args` with every `{ ... }` taken out: a closure passed in awaits in its own async body, which is allowed. */
function outsideClosures(args: string): string {
  let out = ''
  let depth = 0
  for (const ch of args) {
    if (ch === '{') depth++
    else if (ch === '}') depth = Math.max(0, depth - 1)
    else if (depth === 0) out += ch
  }
  return out
}

/** Line numbers of XCT calls whose arguments await (outside a closure passed in). */
export function awaitsInAssertions(raw: string): number[] {
  const src = code(raw)
  const found: number[] = []
  for (const m of src.matchAll(/\bXCT[A-Za-z]+\s*\(/g)) {
    let depth = 1
    let i = m.index! + m[0].length
    const start = i
    for (; i < src.length && depth > 0; i++) {
      if (src[i] === '(') depth++
      else if (src[i] === ')') depth--
    }
    if (/\bawait\b/.test(outsideClosures(src.slice(start, i - 1)))) found.push(src.slice(0, m.index).split('\n').length)
  }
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

describe('XCTest: no await inside an assertion', () => {
  it('finds an await in the arguments, across lines, and leaves strings, comments and reads before it', () => {
    const src = [
      'let probe = try XCTUnwrap(try await state(stub).firstProbe, "none")',
      'XCTAssertEqual(',
      '  await store.count,',
      '  3)',
      'XCTAssertTrue(code.contains("reload: { await load() }"))',
      '// XCTAssertEqual(await x, 1)',
      'let s = try await state(stub)',
      'XCTAssertEqual(s.count, (1 + 2))',
      'let op = try XCTUnwrap(owner.start {',
      '  await gate.wait()',
      '  return false',
      '})',
    ].join('\n')
    expect(awaitsInAssertions(src)).toEqual([1, 2])
  })

  it('no test of the app awaits inside one', () => {
    const hits: string[] = []
    for (const f of swiftFiles(IOS)) {
      for (const line of awaitsInAssertions(fs.readFileSync(f, 'utf8'))) hits.push(`${path.relative(IOS, f)}:${line}`)
    }
    expect(hits).toEqual([])
  })
})
