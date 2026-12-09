/**
 * Every Acknowledge key on the phone asks `OrgThreadTriage.showsAcknowledge` first
 * (ios-native/Walnut/Views/Org/OrgThreadTriage.swift), so a new one cannot draw Acknowledge on a
 * card whose result is not in. 2026-12-01, the user: no Acknowledge on in-progress cards
 * ("Acknowledge means I have read the result"). Read from the sources here, where a land runs it,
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
  it('each card Acknowledge key has OrgThreadTriage.showsAcknowledge in the six lines above it', () => {
    let keys = 0
    const bad: string[] = []
    for (const file of swiftUnder(VIEWS)) {
      const lines = fs.readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, i) => {
        if (!/(?:onEdit|\(onCardAck \?\? onEdit\))\((?:\.acknowledge|cardAck\.edit)\)/.test(line)) return
        keys += 1
        if (!lines.slice(Math.max(0, i - 6), i).join('\n').includes('OrgThreadTriage.showsAcknowledge')) {
          bad.push(`${path.relative(VIEWS, file)}:${i + 1}`)
        }
      })
    }
    expect(keys, 'the scan found no Acknowledge key: it reads the wrong folder').toBeGreaterThan(0)
    expect(bad, 'these draw Acknowledge without OrgThreadTriage.showsAcknowledge').toEqual([])
  })
})
