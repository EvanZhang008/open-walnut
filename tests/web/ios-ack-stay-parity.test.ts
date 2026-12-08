/**
 * The phone keeps an acknowledged card greyed in place as long as the web does (2026-12-07, the
 * user: "make the thread timer after ack more, is it 3 min? make it 3 if 3 make it 5"). The rule is
 * ported to Swift (ios-native/Walnut/Views/Org/OrgAckStay.swift `holdSeconds`), so the two times are
 * compared here, read from the sources, where a land runs it. (The UI test's copy of the group word
 * is compared in tests/web/ios-thread-done-group-guard.test.ts.)
 *
 * Fails when web/src/components/org/ack-stay.ts ACK_STAY_MS and the phone's release `holdSeconds`
 * differ.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { ACK_STAY_MS } from '../../web/src/components/org/ack-stay.js'

const root = path.resolve(import.meta.dirname, '../..')
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8')

describe('the phone holds acknowledged cards as the web does', () => {
  it('the same stay after the last Acknowledge', () => {
    const src = read('ios-native/Walnut/Views/Org/OrgAckStay.swift')
    const m = /static let holdSeconds: TimeInterval = \{[\s\S]*?#endif\s*return (\d+)\s*\}\(\)/.exec(src)
    expect(m, 'OrgAckStay.holdSeconds release value').not.toBeNull()
    expect(Number(m![1]) * 1000).toBe(ACK_STAY_MS)
  })
})
