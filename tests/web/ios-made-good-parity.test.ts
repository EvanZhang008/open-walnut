/**
 * The phone makes a refusal good by the web's rule (src/lib/turn-end-marker.ts madeGood, TARGET_KEYS;
 * ios-native/Walnut/Timeline/TimelineMadeGood.swift): the same target keys in the same order, the same
 * op prefix and the same switch. Fails when one side's list changes alone (a new target key named on
 * the web and not on the phone would fold a turn on one and not the other).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(import.meta.dirname, '../..')
const TS = fs.readFileSync(path.join(root, 'src/lib/turn-end-marker.ts'), 'utf8')
const SWIFT = fs.readFileSync(path.join(root, 'ios-native/Walnut/Timeline/TimelineMadeGood.swift'), 'utf8')
const quoted = (s: string) => [...s.matchAll(/['"]([a-z_]+)['"]/g)].map((m) => m[1])

describe('the phone makes a refusal good as the web does', () => {
  it('the same target keys, in the same order', () => {
    const ts = quoted(/const TARGET_KEYS = \[([^\]]*)\]/.exec(TS)![1]!)
    const swift = quoted(/static let targetKeys = \[([^\]]*)\]/.exec(SWIFT)![1]!)
    expect(ts.length).toBeGreaterThan(0)
    expect(swift).toEqual(ts)
  })

  it('the same op prefix and the same switch', () => {
    expect(/const WALNUT_OP_PREFIX = '([^']+)'/.exec(TS)![1]).toBe(/static let walnutOpPrefix = "([^"]+)"/.exec(SWIFT)![1])
    expect(SWIFT).toContain('static let experimentID = "threads_reminder_quiet"')
  })
})
