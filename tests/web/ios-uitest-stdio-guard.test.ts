/**
 * A UI-test launch of the iOS app writes its stdout and stderr to a file, first thing.
 *
 * Under XCUITest the app's stdout and stderr are a pipe the test runner drains, and every system log
 * line is mirrored onto stderr. On a busy CI runner the pipe filled and the app's main thread waited
 * in `writev` (`_os_log_impl_mirror_to_stderr`) for 2 s at a time, and a tap was never answered
 * (2026-12-06, CI run 47651989103, SegmentedSwitchBandUITests). `UITestStdio`
 * (ios-native/Walnut/Core/UITestStdio.swift) points both at a file before anything logs, and
 * UITestLaunch turns the mirror off (`OS_ACTIVITY_DT_MODE=NO`).
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const IOS = join(__dirname, '..', '..', 'ios-native')
const read = (p: string) => readFileSync(join(IOS, p), 'utf8')

/** The statements of `init() { ... }` in WalnutApp, comments dropped. */
function initStatements(src: string): string[] {
  const open = src.indexOf('init() {')
  expect(open, 'WalnutApp has an init()').toBeGreaterThan(-1)
  let depth = 0
  let end = open
  for (let i = src.indexOf('{', open); i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}' && --depth === 0) { end = i; break }
  }
  return src.slice(src.indexOf('{', open) + 1, end).split('\n')
    .map(l => l.replace(/\/\/.*$/, '').trim()).filter(Boolean)
}

describe("a UI-test launch's stdout and stderr go to a file", () => {
  it('the app points them at the file before anything else in its init', () => {
    const lines = initStatements(read('Walnut/App/WalnutApp.swift'))
    expect(lines.slice(0, 3), 'the first statement of WalnutApp.init').toEqual([
      '#if DEBUG', 'UITestStdio.redirectWhenUITest()', '#endif',
    ])
  })

  it('both descriptors go to a file, and only in a UI-test launch', () => {
    const src = read('Walnut/Core/UITestStdio.swift')
    expect(src).toMatch(/fds: \[STDOUT_FILENO, STDERR_FILENO\]/)
    expect(src).toMatch(/dup2\(file, fd\)/)
    expect(src).toMatch(/guard defaults\.bool\(forKey: KeychainHelper\.Namespace\.uiTestArgument\) else \{ return false \}/)
  })

  it('every UI-test launch passes the argument that turns it on', () => {
    expect(read('Walnut/Core/KeychainHelper.swift')).toMatch(/static let uiTestArgument = "walnut\.uiTestKeychain"/)
    expect(read('WalnutUITests/UITestLaunch.swift')).toMatch(/keychainArguments = \["-walnut\.uiTestKeychain", "YES"\]/)
  })

  it('a UI-test launch mirrors no log line onto stderr', () => {
    // XCTest logs each query a test makes inside the app; mirrored, that was 22 MB in one 36 s
    // test on lane B (2026-12-06), and 7 KB with the mirror off.
    expect(read('WalnutUITests/UITestLaunch.swift')).toMatch(/app\.launchEnvironment\["OS_ACTIVITY_DT_MODE"\] = "NO"/)
  })
})
