/**
 * A UI-test server that keeps an answer back until the test lets it go keeps the app's request
 * alive meanwhile, and fails the test when the app gave up first.
 *
 * The app's API session times a request out 30 s after the last byte it read
 * (`ios-native/Walnut/API/WalnutAPI.swift`). A server that holds an answer by sending nothing
 * turns a long hold on a slow runner into the app's timeout: the refused write takes back what
 * it predicted, and the test reads the take-back as the product's fault (CI run 47499510226:
 * ThreadInstantUITests read "14 threads" 31 s after Acknowledge). So a held answer sends its head
 * at once and a space of its body every `heldDrip` seconds, and `releaseHeld` fails when the app
 * closed one before it.
 *
 * Every Swift server in the UI tests that holds answers (it has a `releaseHeld`) must do both.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const DIR = join(__dirname, '..', '..', 'ios-native', 'WalnutUITests')
const API = join(__dirname, '..', '..', 'ios-native', 'Walnut', 'API', 'WalnutAPI.swift')

/** Swift files that serve HTTP (an `NWListener`) and keep answers back (`func releaseHeld`). */
function holdingServers(): string[] {
  return readdirSync(DIR)
    .filter((f) => f.endsWith('.swift'))
    .filter((f) => {
      const src = readFileSync(join(DIR, f), 'utf8')
      return /\bNWListener\b/.test(src) && /func releaseHeld\(/.test(src)
    })
}

/** What a holding server is missing of the keep-alive and the cut check. */
function missing(src: string): string[] {
  const out: string[] = []
  const drip = src.match(/static let heldDrip: TimeInterval = (\d+(?:\.\d+)?)/)
  if (!drip) out.push('no heldDrip keep-alive')
  if (!/Transfer-Encoding: chunked/.test(src)) out.push('held answers are not chunked')
  if (!/heldCut\.append/.test(src)) out.push('no record of a hold the app closed')
  if (!/XCTAssertTrue\(cut\.isEmpty/.test(src)) out.push('releaseHeld does not fail on a cut hold')
  return out
}

describe('a UI-test server holding an answer keeps the app waiting, and says when it did not', () => {
  it('the check finds a server that holds by silence and passes one that drips', () => {
    expect(missing('heldAnswers.append { connection.send(content: head) }')).toHaveLength(4)
    const dripping = [
      'static let heldDrip: TimeInterval = 10',
      '"Transfer-Encoding: chunked\\r\\n"',
      'self.heldCut.append(held.what)',
      'XCTAssertTrue(cut.isEmpty, "the app gave up")',
    ].join('\n')
    expect(missing(dripping)).toEqual([])
  })

  it('every holding server drips under the app timeout and fails on a cut hold', () => {
    const servers = holdingServers()
    expect(servers).toContain('ChatPlaceFixtureServer.swift')
    const timeout = Number(readFileSync(API, 'utf8').match(/timeoutIntervalForRequest = (\d+)/)?.[1])
    expect(timeout).toBeGreaterThan(0)
    for (const f of servers) {
      const src = readFileSync(join(DIR, f), 'utf8')
      expect(missing(src), f).toEqual([])
      const drip = Number(src.match(/static let heldDrip: TimeInterval = (\d+(?:\.\d+)?)/)?.[1])
      expect(drip * 2, `${f}: a drip every ${drip} s leaves too little room under the ${timeout} s timeout`).toBeLessThanOrEqual(timeout)
    }
  })
})
