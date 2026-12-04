/**
 * A phone UI test brings a control into sight above the chat box with a full touch target to spare.
 *
 * On a page whose list sits over the chat box (the Threads page), the box's panel starts above its
 * text field (`chat.composer`), and the list's visible area ends at the panel. A band that ended
 * 12 pt above the field let a control reach past the list's visible bottom: CI run 47307534860
 * (2026-12-04) judged the Kitchen tiles "Conversation" key (648 to 692, the field at 706, the list's
 * visible bottom at 684) in sight, tapped it, and the conversation never opened.
 *
 * Members of the class: every `bringIntoSight` helper in ios-native/WalnutUITests that bounds its
 * band by the box. Each ends its band at `boxClearance` (ListScroll.swift) above the field, never a
 * smaller number of its own.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const UI = path.resolve(import.meta.dirname, '../../ios-native/WalnutUITests')

/** The into-sight helpers of one source that bound their band by the box with their own number. */
export function shortClearances(src: string): string[] {
  const out: string[] = []
  for (const m of src.matchAll(/func bringIntoSight\b[\s\S]*?\n {4}\}/g)) {
    const body = m[0]
    if (!body.includes('"chat.composer"')) continue
    const own = /\.frame\.minY\s*-\s*(\d+(?:\.\d+)?)/.exec(body)
    if (own || !body.includes('boxClearance')) out.push(own ? own[0] : 'no boxClearance')
  }
  return out
}

describe('a phone UI test keeps a control a full touch target above the chat box', () => {
  it('the clearance is a full touch target', () => {
    const src = fs.readFileSync(path.join(UI, 'ListScroll.swift'), 'utf8')
    const m = /let boxClearance: CGFloat = (\d+)/.exec(src)
    expect(m, 'ListScroll.swift defines boxClearance').not.toBeNull()
    expect(Number(m![1])).toBeGreaterThanOrEqual(44)
  })

  it('every into-sight band ends at it', () => {
    const files = fs.readdirSync(UI).filter((f) => f.endsWith('.swift'))
    const bad = files.flatMap((f) => shortClearances(fs.readFileSync(path.join(UI, f), 'utf8')).map((x) => `${f}: ${x}`))
    expect(bad, 'end the band at box.frame.minY - boxClearance').toEqual([])
    // The Threads page helpers are found (the scan reads them).
    const found = files.filter((f) => /func bringIntoSight[\s\S]*?"chat\.composer"/.test(fs.readFileSync(path.join(UI, f), 'utf8')))
    expect(found).toEqual(expect.arrayContaining(['ThreadsModesUITests.swift', 'ThreadsDoneGroupUITests.swift']))
  })

  it('the scan catches the old form (self-check)', () => {
    const old = [
      '    private func bringIntoSight(_ app: XCUIApplication, _ el: XCUIElement) -> Bool {',
      '        let box = element(app, "chat.composer")',
      '        return list.lowerBound...min(list.upperBound, box.frame.minY - 12)',
      '    }',
    ].join('\n')
    expect(shortClearances(old)).toEqual(['.frame.minY - 12'])
    expect(shortClearances(old.replace('box.frame.minY - 12', 'box.frame.minY - boxClearance'))).toEqual([])
  })
})
