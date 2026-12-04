/**
 * A phone UI test taps an Undo that passes on its own as the very next thing after it shows.
 *
 * Such an Undo sits in a notice the app takes away after `NoticeTiming` (8 s at least in a UI-test
 * launch). Every check a test makes between the notice showing and the tap spends those seconds,
 * and XCUITest's snapshots are slow on a loaded runner: CI run 47272060824 (2026-12-04) found the
 * move notice of ThreadsModesUITests, then checked the write, the moved card's line and took a
 * screenshot, and the Undo was gone 9 s after the move. Check what the move did after the Undo,
 * or with a second move (ThreadsModesUITests.testABranchNamesItsParentInOneTappableLineAndAThreadMovesUnderItWithUndo).
 *
 * Members of the class: every control whose accessibility id contains "undo" in an app source that
 * times a notice with `NoticeTiming` (read from ios-native/Walnut, so a new one joins by itself),
 * and every `.tap()` of one in ios-native/WalnutUITests. Between the wait for it (or for its
 * notice, the id with `.undo` read as `.notice`) and the tap, no slow step: a screenshot, a sleep,
 * a loop, or another wait.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../../ios-native')
const APP = path.join(ROOT, 'Walnut')
const UI = path.join(ROOT, 'WalnutUITests')

const swiftUnder = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? swiftUnder(path.join(dir, e.name)) : e.name.endsWith('.swift') ? [path.join(dir, e.name)] : [])

/** The Undo controls of one app source that passes its notices on a timer. */
export function passingUndoIds(src: string): string[] {
  if (!/NoticeTiming\.(seconds|after)\(/.test(src)) return []
  return [...src.matchAll(/accessibilityIdentifier\("([^"\\]*undo[^"\\]*)"\)/gi)].map((m) => m[1]!)
}

const SLOW = /\bshot\(|\battach\(|screenshot\(|Thread\.sleep|\bwhile\b|\bwaitFor|\bbeat\(|expectStub\(|sleep\(/

/** The taps of a passing Undo in one UI test source that come after a slow step, or with no wait for it. */
export function lateUndoTaps(src: string, ids: readonly string[]): string[] {
  const lines = src.split('\n')
  const named = new Map<string, string>()
  const out: string[] = []
  lines.forEach((line, i) => {
    for (const id of ids) {
      const v = new RegExp(`\\b(?:let|var)\\s+(\\w+)\\s*=.*"${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`).exec(line)
      if (v) named.set(v[1]!, id)
    }
    const inline = ids.find((id) => line.includes(`"${id}"`) && /\.tap\(\)/.test(line))
    const byName = /\b(\w+)\.tap\(\)/.exec(line)
    const id = inline ?? (byName && named.get(byName[1]!))
    if (!id) return
    const names = [`"${id}"`, `"${id.replace(/undo/i, 'notice')}"`, ...[...named].filter(([, x]) => x === id).map(([n]) => n)]
    let w = -1
    for (let j = i - 1; j >= Math.max(0, i - 40); j--) {
      if (/waitForExistence|waitToMatch|waitStill/.test(lines[j]!) && names.some((n) => new RegExp(n.startsWith('"') ? n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : `\\b${n}\\b`).test(lines[j]!))) { w = j; break }
    }
    if (w < 0) { out.push(`${i + 1}: taps ${id} with no wait for it`); return }
    const slow = lines.slice(w + 1, i).find((l) => SLOW.test(l) && !l.trim().startsWith('//'))
    if (slow) out.push(`${i + 1}: taps ${id} after a slow step: ${slow.trim()}`)
  })
  return out
}

describe('a phone UI test taps a passing Undo before it passes', () => {
  const ids = [...new Set(swiftUnder(APP).flatMap((f) => passingUndoIds(fs.readFileSync(f, 'utf8'))))].sort()

  it('finds the passing Undo controls (the thread move, the diff comments)', () => {
    expect(ids).toEqual(expect.arrayContaining(['org.threads.move.undo', 'diff.undoRemove', 'review.undoRemove']))
    // An Undo with its own close key stays until he closes it: not of the class.
    expect(ids).not.toContain('saved-undo')
  })

  it('every tap of one comes right after the wait for it', () => {
    const bad = swiftUnder(UI).flatMap((f) => lateUndoTaps(fs.readFileSync(f, 'utf8'), ids).map((x) => `${path.basename(f)}:${x}`))
    expect(bad, 'tap the Undo first, then check what the action did (or repeat the action)').toEqual([])
  })

  it('the scan catches the old form (self-check)', () => {
    const old = [
      'target.tap()',
      'XCTAssertTrue(element(app, "org.threads.move.notice").waitForExistence(timeout: 5), "no Undo")',
      'while Date() < deadline, !done { Thread.sleep(forTimeInterval: 0.2) }',
      'shot(app, "15-moved-under")',
      'element(app, "org.threads.move.undo").tap()',
    ].join('\n')
    expect(lateUndoTaps(old, ['org.threads.move.undo'])).toHaveLength(1)
    const none = 'target.tap()\nelement(app, "org.threads.move.undo").tap()'
    expect(lateUndoTaps(none, ['org.threads.move.undo'])[0]).toMatch(/no wait/)
    const good = [
      'let undo = element(app, "diff.undoRemove")',
      'XCTAssertTrue(undo.waitForExistence(timeout: 4), "no Undo")',
      'XCTAssertFalse(text(app, containing: "x").exists)',
      'undo.tap()',
    ].join('\n')
    expect(lateUndoTaps(good, ['diff.undoRemove'])).toEqual([])
    expect(passingUndoIds('Button("Undo") {}.accessibilityIdentifier("a.undo")\nNoticeTiming.after(5) {}')).toEqual(['a.undo'])
    expect(passingUndoIds('Button("Undo") {}.accessibilityIdentifier("a.undo")')).toEqual([])
  })
})
