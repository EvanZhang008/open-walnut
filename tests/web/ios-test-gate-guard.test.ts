/**
 * An iOS test fake that holds its caller until the test lets it go uses `TestGate`, never a
 * bare stored continuation.
 *
 * `await withCheckedContinuation { gate = $0 }` in a fake and `gate?.resume()` in the test lose
 * the test's open when the fake runs off the test's actor and has not stored its continuation
 * yet: the resume finds nil, and the fake waits for good. CI 2026-12-05: the iOS unit job hung
 * 28 minutes in `TalkSessionTests.testAPressWhileSendingDoesNotSendTwice` and hit its time limit.
 * `TestGate` (ios-native/WalnutTests/TestGate.swift) takes an open that comes first.
 *
 * KNOWN counts the one-line stores each file held when this guard came. It only shrinks: a file
 * that moves a gate to `TestGate` lowers its count here.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const IOS = join(__dirname, '..', '..', 'ios-native')
const DIRS = ['WalnutTests', 'WalnutUITests']

/** A one-line continuation store: `{ x = $0 }`, `{ xs.append($0) }`, `{ x = (n, $0) }`. */
const STORE = /withChecked(?:Throwing)?Continuation\s*\{[^{}\n]*\$0[^{}\n]*\}/g

/** One-line stores per file on 2026-12-05 (shrink only). */
const KNOWN: Record<string, number> = {
  'WalnutTests/CameraCaptureTests.swift': 1,
  'WalnutTests/ComposerModeModelTests.swift': 2,
  'WalnutTests/ComposerModelRefreshTests.swift': 2,
  'WalnutTests/DictationSendGateTests.swift': 2,
  'WalnutTests/GlobalSearchModelTests.swift': 1,
  'WalnutTests/HiddenLinesFoldTests.swift': 1,
  'WalnutTests/InboxItemStoreTests.swift': 3,
  'WalnutTests/PlacesTests.swift': 2,
  'WalnutTests/SessionMediaLoaderTests.swift': 2,
  'WalnutTests/TalkToWalnutTests.swift': 2,
  'WalnutTests/VoiceFieldRecoveryTests.swift': 1,
}

function swiftFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) swiftFiles(path, out)
    else if (name.endsWith('.swift')) out.push(path)
  }
  return out
}

describe('an iOS test fake holds its caller with TestGate', () => {
  it('the pattern finds each store shape and leaves a gate built on a closure alone', () => {
    const count = (s: string) => (s.match(STORE) ?? []).length
    expect(count('await withCheckedContinuation { release = $0 }')).toBe(1)
    expect(count('try await withCheckedThrowingContinuation { waiting = $0 }')).toBe(1)
    expect(count('await withCheckedContinuation { reachedWaiters.append($0) }')).toBe(1)
    expect(count('await withCheckedContinuation { waiter = (count, $0) }')).toBe(1)
    expect(count('await withCheckedContinuation { (waiter: CheckedContinuation<Void, Never>) in')).toBe(0)
  })

  it('TestGate takes an open that comes before the wait', () => {
    const gate = readFileSync(join(IOS, 'WalnutTests/TestGate.swift'), 'utf8')
    expect(gate).toMatch(/if isOpen \{\s*lock\.unlock\(\)\s*waiter\.resume\(\)/)
    expect(gate).toMatch(/func open\(\) \{\s*lock\.lock\(\)\s*isOpen = true/)
  })

  it('no test file stores a continuation for a test to resume, past the known ones', () => {
    const found: Record<string, number> = {}
    for (const dir of DIRS) {
      for (const file of swiftFiles(join(IOS, dir))) {
        const n = (readFileSync(file, 'utf8').match(STORE) ?? []).length
        if (n) found[relative(IOS, file)] = n
      }
    }
    const grown = Object.entries(found).filter(([f, n]) => n > (KNOWN[f] ?? 0)).map(([f, n]) => `${f}: ${n} (known ${KNOWN[f] ?? 0})`)
    expect(grown, 'a gate stored as a bare continuation: hold the caller with TestGate').toEqual([])
    const shrunk = Object.entries(KNOWN).filter(([f, n]) => (found[f] ?? 0) < n).map(([f, n]) => `${f}: ${found[f] ?? 0} (known ${n})`)
    expect(shrunk, 'fewer stores than KNOWN: lower its count').toEqual([])
  })
})
