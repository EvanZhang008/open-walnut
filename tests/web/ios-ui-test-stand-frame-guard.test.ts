/**
 * What a phone UI test says holds "while" something stands that leaves on its own clock (a grey
 * box, a ghost) is read from ONE snapshot that still holds it, never from an element's live
 * `.frame`. Each live read is a query of its own (about half a second on a slow runner), so an
 * `exists` check and a frame read after it are two moments, and the frame can come after the thing
 * left: CI run 47677519449 (2026-12-06) read the card below a grey box 96 pt higher, the height of
 * the box that had just gone, though nothing moved while it stood (ThreadCardBoxesUITests).
 *
 * Members of the class, read from ios-native/WalnutUITests: an XCTAssert statement whose message
 * says "while ... stood" (or "stands") and that reads `<element>.frame` live. A frame read from a
 * snapshot (`snap.first(id: ...)?.frame`, `card?.frame`) is not one.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const UI = path.resolve(import.meta.dirname, '../../ios-native/WalnutUITests')

const swiftUnder = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? swiftUnder(path.join(dir, e.name)) : e.name.endsWith('.swift') ? [path.join(dir, e.name)] : [])

/** The XCTAssert statements of one source, each joined onto one line, with its first line number. */
function assertions(src: string): { line: number; text: string }[] {
  const lines = src.split('\n')
  const out: { line: number; text: string }[] = []
  for (let i = 0; i < lines.length; i++) {
    if (!/\bXCTAssert\w*\(/.test(lines[i]!)) continue
    let text = lines[i]!.trim()
    let depth = 0
    const count = (s: string) => { for (const c of s) depth += c === '(' ? 1 : c === ')' ? -1 : 0 }
    count(lines[i]!)
    let j = i
    while (depth > 0 && j + 1 < lines.length && j - i < 6) { j++; text += ' ' + lines[j]!.trim(); count(lines[j]!) }
    out.push({ line: i + 1, text })
  }
  return out
}

/** The live frame reads under a "while it stood" message in one source, as `line: text`. */
export function liveStandFrames(src: string): string[] {
  return assertions(src)
    .filter(({ text }) => /"[^"]*\bwhile\b[^"]*\b(stood|stands)\b[^"]*"/.test(text))
    // A live read: `.frame` straight after a name, a call (`element(app, id).frame`) or a subscript
    // (`app.buttons["x"].frame`). A snapshot's `first(id:)` is optional, so its frame reads `?.frame`.
    .filter(({ text }) => /[A-Za-z0-9_)\]]\.frame\b/.test(text))
    .map(({ line, text }) => `${line}: ${text}`)
}

describe('phone UI tests read what holds while a grey box stands from one snapshot', () => {
  it('no "while it stood" assertion reads a live element frame', () => {
    const bad: string[] = []
    for (const f of swiftUnder(UI)) for (const b of liveStandFrames(fs.readFileSync(f, 'utf8'))) bad.push(`${path.basename(f)}:${b}`)
    expect(bad, 'read the frame from the snapshot that holds the grey box (ThreadCardBoxesUITests `standing`)').toEqual([])
  })

  it('the scan catches the old form and passes the snapshot form (self-check)', () => {
    expect(liveStandFrames('XCTAssertEqual(upd.frame.minY, below.minY, accuracy: 1, "a card below moved while the grey box stood")')).toHaveLength(1)
    expect(liveStandFrames('XCTAssertEqual(pair.frame.height, h, accuracy: 1,\n    "the card changed its height while the grey box stood")')).toHaveLength(1)
    expect(liveStandFrames('XCTAssertEqual(now.root.first(id: "x")?.frame.minY ?? -1, below.minY, accuracy: 1,\n    "a card below moved while the grey box stood")')).toEqual([])
    expect(liveStandFrames('XCTAssertEqual(element(app, "org.thread.x").frame.minY, y, accuracy: 1, "a card below moved while the grey box stood")')).toHaveLength(1)
    expect(liveStandFrames('XCTAssertEqual(app.buttons["x"].frame.minY, y, accuracy: 1, "a card below moved while the grey box stood")')).toHaveLength(1)
    expect(liveStandFrames('XCTAssertEqual(now.card?.frame.height ?? -1, h, accuracy: 1, "the card changed its height while the grey box stood")')).toEqual([])
    expect(liveStandFrames('XCTAssertEqual(row.frame.minY, y, accuracy: 1, "the row moved while the sheet was open")')).toEqual([])
  })
})
