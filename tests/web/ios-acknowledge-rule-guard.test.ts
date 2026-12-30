/**
 * Every Acknowledge key on the phone asks `OrgThreadTriage.showsAcknowledge` first
 * (ios-native/Walnut/Views/Org/OrgThreadTriage.swift), so a new one cannot draw Acknowledge on a
 * card whose result is not in: Acknowledge records that the result was read, so an in-progress
 * card must not offer it (decided 2026-12-01). Read from the sources here, where a land runs it,
 * rather than in a Swift test only GitHub's macOS job runs (tests/web/ios-swift-ratchet-twins.test.ts).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const VIEWS = path.resolve(import.meta.dirname, '../../ios-native/Walnut/Views')
const swiftUnder = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? swiftUnder(path.join(dir, e.name)) : e.name.endsWith('.swift') ? [path.join(dir, e.name)] : [])

describe('every Acknowledge key on the phone asks the rule first', () => {
  // The card's own key sends what OrgThreadEntries.cardAck says (the close, or "Acknowledge all · N"): `cardAck.edit`,
  // through `onCardAck` where the list tells the card's own key from a box's (a held choice).
  // The card's key and its head ask one value, the card's `cardAck`: what `cardAckDrawn` of its reads says, which is made of the rule.
  it('each card Acknowledge key has OrgThreadTriage.showsAcknowledge in the six lines above it', () => {
    let keys = 0
    const bad: string[] = []
    const reads = fs.readFileSync(path.join(VIEWS, 'Org/OrgThreadReads.swift'), 'utf8')
    const asks = /func cardAckDrawn\([^\n]*\{[^}]*OrgThreadTriage\.showsAcknowledge/.test(reads)
    for (const file of swiftUnder(VIEWS)) {
      const source = fs.readFileSync(file, 'utf8')
      const lines = source.split('\n')
      const named = asks && /var cardAck: OrgThreadEntries\.CardAck\? \{ reads\.cardAckDrawn\(/.test(source)
      lines.forEach((line, i) => {
        if (!/(?:onEdit|\(onCardAck \?\? onEdit\))\((?:\.acknowledge|cardAck\.edit)\)/.test(line)) return
        keys += 1
        const above = lines.slice(Math.max(0, i - 6), i).join('\n')
        if (!above.includes('OrgThreadTriage.showsAcknowledge') && !(named && above.includes('if let cardAck {'))) {
          bad.push(`${path.relative(VIEWS, file)}:${i + 1}`)
        }
      })
    }
    expect(keys, 'the scan found no Acknowledge key: it reads the wrong folder').toBeGreaterThan(0)
    expect(bad, 'these draw Acknowledge without OrgThreadTriage.showsAcknowledge').toEqual([])
  })
})
