/**
 * A UI test that waits for an element to exist and then checks its words against what it means
 * reads those words until they say it, never once.
 *
 * An element is often on screen before its words are final: after a relaunch the chat bar shows
 * the agent's name until the store puts the remembered conversation back, a sheet's title reads
 * its row before the task loads. `XCTAssertTrue(x.waitForExistence(...))` and then
 * `XCTAssertEqual(x.label, expected)` reads the words the moment the element appears (CI run
 * 47458113533: ChatPlaceUITests read "Walnut" for "Reading list", and the same process said
 * "Reading list" 3 s later). The same holds for a part of the words: QuickQuestionRenameUITests
 * (CI run 48057499129) waited for the opened chat's title button, then checked once that its label
 * contained "CEO"; it did not yet, and the failure message, read a moment later, showed
 * "CEO, Idle · Mac". The fix reads one snapshot at a time with `pollUntil` and `readOnce` until
 * the words match (ElementWaits.swift `waitForLabelMatching`, `settledLabel`).
 *
 * A comparison that means "the words did not change" (its message says so) is the one read it
 * should be, and is named below with why. A check that the words do NOT hold something stays a
 * read at once too: waiting for it to go away would pass on words that held it.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const DIR = join(__dirname, '..', '..', 'ios-native', 'WalnutUITests')

/** Comparisons that assert the words stayed as they were: reading once is what they mean. */
const UNCHANGED: Record<string, string> = {
  'LetterReplyDeliveryUITests.swift|the failure line changed its words': 'asserts the line kept its words',
  "TasksDrawerUITests.swift|the row's done state changed": 'asserts the ring kept its state',
}

/** Lines of `src` that check an element's label once, right after waiting for it to exist. */
function labelReadOnce(src: string): { line: number; text: string }[] {
  const lines = src.split('\n')
  return lines.flatMap((l, i) => {
    const m =
      l.match(/XCTAssertEqual\((\w+)\.label,\s*[A-Za-z_][\w.]*\s*[,)]/) ??
      l.match(/XCTAssertTrue\(\s*(\w+)\.label\.(?:contains|hasPrefix|hasSuffix)\(/)
    if (!m) return []
    const above = lines.slice(Math.max(0, i - 3), i).join('\n')
    return new RegExp(`\\b${m[1]}\\.waitForExistence\\(`).test(above) ? [{ line: i + 1, text: l }] : []
  })
}

describe('a UI test reads words that settle until they say what it means', () => {
  it('the detector finds a read once after existence and passes a read until it matches', () => {
    const once = ['XCTAssertTrue(now.waitForExistence(timeout: 20))', 'XCTAssertEqual(now.label, expected, "gone")'].join('\n')
    expect(labelReadOnce(once).map((x) => x.line)).toEqual([2])
    const settled = [
      'XCTAssertTrue(now.waitForExistence(timeout: 20))',
      'var said: String?',
      '_ = pollUntil(timeout: 20) { said = readOnce(now)?.label; return said == expected }',
      'XCTAssertEqual(said, expected, "gone")',
    ].join('\n')
    expect(labelReadOnce(settled)).toEqual([])
    // A literal is a fixed string the element is made with, not a value the test kept.
    expect(labelReadOnce(['XCTAssertTrue(b.waitForExistence(timeout: 5))', 'XCTAssertEqual(b.label, "Send")'].join('\n'))).toEqual([])
    // A part of the words read once: the QuickQuestionRename shape, and its prefix and suffix kin.
    const part = ['XCTAssertTrue(title.waitForExistence(timeout: 30), "the CEO chat did not open")', 'XCTAssertTrue(title.label.contains("CEO"), "reads \\(title.label)")'].join('\n')
    expect(labelReadOnce(part).map((x) => x.line)).toEqual([2])
    expect(labelReadOnce(['XCTAssertTrue(ceo.waitForExistence(timeout: 30))', 'XCTAssertTrue(ceo.label.hasPrefix("CEO"))'].join('\n')).map((x) => x.line)).toEqual([2])
    // Through the wait, a negative check, or another element's label: not this mistake.
    expect(labelReadOnce(['XCTAssertTrue(title.waitForExistence(timeout: 30))', 'XCTAssertTrue(waitForLabelMatching(title) { $0.contains("CEO") })'].join('\n'))).toEqual([])
    expect(labelReadOnce(['XCTAssertTrue(row.waitForExistence(timeout: 30))', 'XCTAssertFalse(row.label.contains("Archived"))'].join('\n'))).toEqual([])
    expect(labelReadOnce(['XCTAssertTrue(row.waitForExistence(timeout: 30))', 'XCTAssertTrue(other.label.contains("x"))'].join('\n'))).toEqual([])
  })

  it('no UI test checks words once right after the element appears', () => {
    const found: string[] = []
    const used = new Set<string>()
    for (const name of readdirSync(DIR).filter((f) => f.endsWith('.swift'))) {
      for (const hit of labelReadOnce(readFileSync(join(DIR, name), 'utf8'))) {
        const key = Object.keys(UNCHANGED).find((k) => k.startsWith(`${name}|`) && hit.text.includes(k.split('|')[1]!))
        if (key) used.add(key)
        else found.push(`${name}:${hit.line}: ${hit.text.trim()}`)
      }
    }
    expect(found, 'wait for it: XCTAssertTrue(waitForLabelMatching(el) { $0.contains(...) }) or XCTAssertEqual(settledLabel(el, x), x) (ElementWaits.swift)').toEqual([])
    // Each named exception still exists: a list that names nothing is dropped, never kept.
    expect([...used].sort()).toEqual(Object.keys(UNCHANGED).sort())
  })

  it('the shared waits poll one snapshot at a time (pollUntil, readOnce)', () => {
    const helper = readFileSync(join(DIR, 'ElementWaits.swift'), 'utf8')
    expect(helper).toMatch(/func waitForLabelMatching\(_ element: XCUIElement, timeout: TimeInterval = 15, _ check: \(String\) -> Bool\) -> Bool \{\n\s+pollUntil\(timeout: timeout\) \{ readOnce\(element\)/)
    expect(helper).toMatch(/func settledLabel\(_ element: XCUIElement, _ expected: String, timeout: TimeInterval = 15\) -> String \{[\s\S]{0,120}pollUntil\(timeout: timeout\) \{\s*last = readOnce\(element\)/)
  })
})
