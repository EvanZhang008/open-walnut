/**
 * A UI test that waits for the first element of a screen or sheet that just opened, then checks
 * another element of that same screen, waits for the second one too, never reads it once.
 *
 * SwiftUI puts a view's parts into the accessibility tree over a few passes, not all at the moment
 * the first one shows. CI run 47479103309 (shard 6): DirectorsUITests waited for the New Director
 * sheet's name field, then read its project picker once three seconds later and found nothing,
 * though the failure hierarchy taken five seconds after that, in the same process, held
 * `Button 'chat.newDirector.project'`. The picker is in the same view as the field. The fix waits
 * for the second element with the same timeout as the first: a wait for the same thing, not a
 * looser check.
 *
 * The class: `XCTAssertTrue(<expr>.exists` (positive, not negated, not compared) on the line right
 * after `XCTAssertTrue(<ident>.waitForExistence(` for another element. A check that means "the
 * second one is there at the same moment" or "it is still there" (its message says so) is the one
 * read it should be, and is named below with why.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const DIR = join(__dirname, '..', '..', 'ios-native', 'WalnutUITests')

/** Checks that assert two things at one moment, or that something stayed: one read is what they mean. */
const SAME_MOMENT: Record<string, string> = {
  'ApprovalSheetUITests.swift|Deny showed without Approve': 'asserts Approve is on screen the moment Deny is',
  'ProvenanceAndInboxUITests.swift|the row left Unread although its read failed': 'asserts the row stayed under Unread after the refused read',
  'AgentTextLinksUITests.swift|the session is gone after Done': 'asserts closing the viewer left the session open',
  'RoutinesUITests.swift|the editor closed while it asked': 'asserts the editor is still there under the Discard Changes question',
  'DirectorsUITests.swift|the row left the drawer under its menu': 'asserts the pressed row is still there the moment its menu shows',
  'VoiceDictationUITests.swift|Stop stays beside Send': 'asserts Stop is still there when Send comes beside it',
  'VoiceDictationUITests.swift|the mic seat shows the transcription':
    'reads the seat while the words are on their way; the mic is back once they land, so a wait would pass after that moment',
}

/** Lines of `src` that read another element's existence once, right after waiting for the first. */
function siblingReadOnce(src: string): { line: number; text: string }[] {
  const lines = src.split('\n')
  return lines.flatMap((l, i) => {
    if (i === 0 || /^\s*\/\//.test(l)) return []
    const read = l.match(/XCTAssertTrue\(\s*([^!\n]*?)\.exists\s*[,)]/)
    if (!read || /\|\||&&|==/.test(read[1]!)) return []
    const wait = lines[i - 1]!.match(/XCTAssertTrue\(\s*(\w+)\.waitForExistence\(/)
    // The element just waited for, read again, is not another element.
    if (!wait || read[1]!.trim() === wait[1]) return []
    return [{ line: i + 1, text: l }]
  })
}

describe('a UI test waits for every part of a screen that just opened', () => {
  it('the detector finds a sibling read once and passes a wait, a negation and a far line', () => {
    const once = [
      'XCTAssertTrue(field.waitForExistence(timeout: 5), "the sheet did not open")',
      'XCTAssertTrue(element(app, "sheet.picker").exists, "no picker")',
    ].join('\n')
    expect(siblingReadOnce(once).map((x) => x.line)).toEqual([2])
    expect(siblingReadOnce(['XCTAssertTrue(deny.waitForExistence(timeout: 10))', 'XCTAssertTrue(approve.exists)'].join('\n')).map((x) => x.line)).toEqual([2])
    const waited = [
      'XCTAssertTrue(field.waitForExistence(timeout: 5), "the sheet did not open")',
      'XCTAssertTrue(element(app, "sheet.picker").waitForExistence(timeout: 5), "no picker")',
    ].join('\n')
    expect(siblingReadOnce(waited)).toEqual([])
    const wait = 'XCTAssertTrue(field.waitForExistence(timeout: 5))'
    expect(siblingReadOnce([wait, 'XCTAssertTrue(!other.exists, "still there")'].join('\n'))).toEqual([])
    expect(siblingReadOnce([wait, 'XCTAssertTrue(other.exists == false)'].join('\n'))).toEqual([])
    expect(siblingReadOnce([wait, 'XCTAssertTrue(a.isHittable || other.exists)'].join('\n'))).toEqual([])
    expect(siblingReadOnce([wait, 'XCTAssertFalse(other.exists, "showed too early")'].join('\n'))).toEqual([])
    expect(siblingReadOnce([wait, 'XCTAssertTrue(field.exists)'].join('\n'))).toEqual([])
    expect(siblingReadOnce([wait, 'field.tap()', 'XCTAssertTrue(other.exists)'].join('\n'))).toEqual([])
    expect(siblingReadOnce([wait, '// XCTAssertTrue(other.exists)'].join('\n'))).toEqual([])
  })

  it('no UI test reads a sibling once right after the screen it is on appears', () => {
    const files = readdirSync(DIR).filter((f) => f.endsWith('.swift'))
    expect(files.length).toBeGreaterThan(20)
    const found: string[] = []
    const used = new Set<string>()
    for (const name of files) {
      for (const hit of siblingReadOnce(readFileSync(join(DIR, name), 'utf8'))) {
        const key = Object.keys(SAME_MOMENT).find((k) => k.startsWith(`${name}|`) && hit.text.includes(k.split('|')[1]!))
        if (key) used.add(key)
        else found.push(`${name}:${hit.line}: ${hit.text.trim()}`)
      }
    }
    expect(found, 'wait for it with the timeout of the wait above, or name it here if it means the same moment').toEqual([])
    // Each named exception still exists: a list that names nothing is dropped, never kept.
    expect([...used].sort()).toEqual(Object.keys(SAME_MOMENT).sort())
  })
})
