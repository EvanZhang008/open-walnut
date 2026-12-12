/**
 * A phone UI test waits for what the screen shows through the shared polling waits in
 * ios-native/WalnutUITests/ElementWaits.swift (`waitToMatch`, `pollUntil` and the helpers built on
 * them), never through XCTest's own predicate expectation.
 *
 * `XCTNSPredicateExpectation`, which `XCTestCase.expectation(for:evaluatedWith:)` also makes, first
 * reads its object about one second after it starts, and follows each read that finds the old state
 * with a capture of the element's debug description (several accessibility snapshots). On a busy CI
 * runner that capture took 3 to 4 s, so a 5 s wait read the screen ONCE and timed out though the
 * state came a moment later. CI run 47072312819 (2026-12-03) went red twice this way:
 * SessionChangesUITests waited 5 s for the keyboard to go after a pick ("the picker's search stayed
 * active after the pick"), and TasksDrawerUITests' `waitGone` for Recently opened to close ("Back
 * did not leave Recently opened"). The shared waits read at once, then every quarter second, and
 * once more at the deadline, so the reads fill the time they were given.
 *
 * The class: any `XCTNSPredicateExpectation(` or `expectation(for:` in the UI tests. ElementWaits.swift
 * holds none either: its waits are what every other file calls.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const UI_TESTS = path.resolve(__dirname, '../../ios-native/WalnutUITests')

const files = fs.readdirSync(UI_TESTS).filter((f) => f.endsWith('.swift'))
const read = (f: string) => fs.readFileSync(path.join(UI_TESTS, f), 'utf8')

/** Each line (1-based) that makes an XCTest predicate or key-value expectation, comments left out;
 * a call split over lines counts on the line it starts. */
export function predicateExpectations(src: string): number[] {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).replace(/(^|[^:"])\/\/[^\n]*/g, '$1')
  const found = new Set<number>()
  for (const m of code.matchAll(/\bXCTNSPredicateExpectation\s*\(|\bXCTKVOExpectation\s*\(|\bexpectation\(\s*for\s*:/g)) {
    found.add(code.slice(0, m.index).split('\n').length)
  }
  return [...found]
}

/** An element's `exists`, then another of its properties, on one line: two queries. */
const TWICE = /\b(\w+)\.exists\s*(?:&&|\?|\|\|)[^\n]*\b\1\.(?:frame|value|label|isEnabled|isHittable|isSelected)\b/

/** In a poll: an element's `exists`, then its frame, value or label, which fail the test when the
 * element went in between (`isHittable` reads false for a gone element instead). */
const TWICE_IN_POLL = /\b(\w+)\.exists\s*(?:&&|\?|\|\|)[^\n]*\b\1\.(?:frame|value|label)\b/

/** Each line (1-based) inside a poll's closure (`pollUntil(...) {`, `waitToMatch(x, NSPredicate {`)
 * that reads an element's `exists` and then its frame, value or label, comments left out. */
export function twiceInPolls(src: string): number[] {
  const lines = src.split('\n').map((l) => l.replace(/(^|[^:"])\/\/.*$/, '$1'))
  const found: number[] = []
  lines.forEach((line, i) => {
    const open = /\bpollUntil\s*\([^)]*\)\s*\{|\bwaitToMatch\s*\([^,]+,\s*NSPredicate\s*\{/.exec(line)
    if (!open) return
    let depth = 0
    for (let j = i; j < lines.length; j++) {
      const text = j === i ? lines[j]!.slice(open.index) : lines[j]!
      if (TWICE_IN_POLL.test(text)) found.push(j + 1)
      depth += (text.match(/\{/g) ?? []).length - (text.match(/\}/g) ?? []).length
      if (depth <= 0) break
    }
  })
  return [...new Set(found)]
}

describe('a phone UI test waits on the screen through the shared polling waits', () => {
  it('the detector finds both spellings and skips comments and other expectations', () => {
    expect(predicateExpectations('let gone = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: row)')).toEqual([1])
    expect(predicateExpectations('x\nlet r = XCTNSPredicateExpectation(predicate: p, object: e)')).toEqual([2])
    expect(predicateExpectations('// `XCTNSPredicateExpectation(` reads once; expectation(for: is the same')).toEqual([])
    expect(predicateExpectations('let done = expectation(description: "fixture answered")')).toEqual([])
    expect(predicateExpectations('XCTAssertTrue(waitToMatch(row, "exists == false", timeout: 5))')).toEqual([])
    expect(predicateExpectations('a\nlet x = expectation(\n    for: p, evaluatedWith: e)')).toEqual([2])
    expect(predicateExpectations('let k = XCTKVOExpectation(keyPath: "value", object: e)')).toEqual([1])
    expect(predicateExpectations('/* XCTNSPredicateExpectation( in a block comment */')).toEqual([])
  })

  it('the UI tests are there to read', () => {
    expect(files).toContain('ElementWaits.swift')
    expect(files.length).toBeGreaterThan(20)
  })

  it('no UI test file makes an XCTest predicate expectation', () => {
    const offenders = files.flatMap((f) => predicateExpectations(read(f)).map((line) => `${f}:${line}`))
    expect(offenders).toEqual([])
  })

  it('the shared waits read an element once a look: exists, then a property, is two queries', () => {
    // CI run 47119279787: `waitOffScreen` read `exists` true, then the frame of a sheet that had just
    // closed, and XCTest failed the test ("Failed to get matching snapshot"). A helper reads through
    // `readOnce` (one snapshot) instead.
    const twice = TWICE
    expect(twice.test('pollUntil(timeout: t) { element.exists && (element.value as? String) == v }')).toBe(true)
    expect(twice.test('let now: CGRect? = element.exists ? element.frame : nil')).toBe(true)
    expect(twice.test('return !e.exists || e.frame.isEmpty')).toBe(true)
    expect(twice.test('pollUntil(timeout: t) { (readOnce(element)?.value as? String) == v }')).toBe(false)
    const lines = read('ElementWaits.swift').split('\n').map((l, i) => [i + 1, l.replace(/\/\/.*$/, '')] as const)
    expect(lines.filter(([, l]) => twice.test(l)).map(([n]) => `ElementWaits.swift:${n}`)).toEqual([])
    expect(read('ElementWaits.swift')).toMatch(/func readOnce\(_ element: XCUIElement\) -> XCUIElementSnapshot\? \{ try\? element\.snapshot\(\) \}/)
  })

  it('a poll in any UI test reads an element once a look too', () => {
    // CI-like load on a simulator (2026-12-12): TasksDrawerUITests' edge swipe went back, and its
    // poll read the page's `exists` true, then its frame just after the page left ("Failed to get
    // matching snapshot"). An element a poll watches is one that is changing, so a poll reads it
    // through `readOnce`.
    expect(twiceInPolls('let ok = waitToMatch(page, NSPredicate { _, _ in\n    looks.note(page.exists ? page.frame.minX : nil)\n    return !page.exists\n}, timeout: 5)')).toEqual([2])
    expect(twiceInPolls('_ = pollUntil(timeout: 5) {\n    seen = seat.exists ? "seat \\(seat.frame)" : "no seat"\n    return false\n}')).toEqual([2])
    expect(twiceInPolls('_ = pollUntil(timeout: 5) {\n    let shown = readOnce(page)\n    return shown == nil\n}\nlet x = bar.exists ? bar.frame : .null')).toEqual([])
    expect(twiceInPolls('let x = bar.exists ? bar.frame : .null')).toEqual([])
    expect(twiceInPolls('_ = pollUntil(timeout: 5) { box.exists && (box.value as? String) == typed }')).toEqual([1])
    expect(twiceInPolls('_ = pollUntil(timeout: 5) { row.exists && row.isHittable }')).toEqual([])
    const offenders = files.flatMap((f) => twiceInPolls(read(f)).map((line) => `${f}:${line}`))
    expect(offenders).toEqual([])
  })

  it('waitToMatch polls: it is built on pollUntil', () => {
    const helper = read('ElementWaits.swift')
    const body = /func waitToMatch\(_ element: XCUIElement, _ predicate: NSPredicate[^{]*\{([\s\S]*?)\n\}/.exec(helper)
    expect(body, 'waitToMatch(_:_: NSPredicate, timeout:) is gone from ElementWaits.swift').not.toBeNull()
    expect(body![1]).toMatch(/\bpollUntil\(/)
  })
})
