/**
 * The phone's group head says greyed cards with the web's words (web/src/components/org/ThreadGroupHead.tsx
 * stayedWords and groupStayed; ios-native/Walnut/Views/Org/OrgAckStay.swift stayedWords and
 * handledIDs). 2026-12-13: the web split "acknowledged" from "handled" (a reply, a choice) and the
 * phone kept saying every greyed card "acknowledged". Fails when one side's words change alone.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { stayedWords } from '../../web/src/components/org/ThreadGroupHead.js'

const SWIFT = fs.readFileSync(path.resolve(import.meta.dirname, '../../ios-native/Walnut/Views/Org/OrgAckStay.swift'), 'utf8')

describe('the phone says greyed cards as the web does', () => {
  it('the same words, in the same order, joined the same way', () => {
    expect(stayedWords(2, 0, 1)).toBe('· 2 acknowledged, 1 handled')
    expect(SWIFT).toContain('"\\(g.acked) acknowledged"')
    expect(SWIFT).toContain('"\\(g.handled) handled"')
    expect(SWIFT.indexOf('acknowledged" : ""')).toBeLessThan(SWIFT.indexOf('handled" : ""'))
    expect(SWIFT).toMatch(/joined\(separator: ", "\)/)
  })

  // The phone keeps a Snooze's words apart from the stay's own word (its Undo puts back what stood before).
  it('handled is a card greyed whole by a press with a word, as the web counts it', () => {
    const web = fs.readFileSync(path.resolve(import.meta.dirname, '../../web/src/components/org/ThreadGroupHead.tsx'), 'utf8')
    expect(web).toMatch(/!!s\?\.whole && !s\.gone && !!s\.word/)
    expect(SWIFT).toMatch(/handledIDs: Set<String> \{ Set\(stays\.filter \{ \$0\.value\.whole && \(\$0\.value\.word != nil \|\| \$0\.value\.snoozed != nil\) \}\.keys\) \}/)
  })
})
