/**
 * A UI test that fails while paired to the runner's fixture server carries the app's own log
 * lines in its failure evidence.
 *
 * Several CI failures were a tap that did not take or a page that came back (CI 2026-12-05: a
 * Back tap that left the VP page up, an Org bar tap that opened nothing), and the screen and the
 * element tree cannot tell a touch the app never got from one it acted on and then undid. The
 * app's lines say which. So a paired launch sends them often and plain (`appLogArguments`, read by
 * `AppLog`), `ChatPlaceFixtureServer` keeps them in `UITestAppLog`, and `FailureEvidence` attaches
 * them as `failure-app-log`, a text file ios-native/tests/ui-failure-evidence.py uploads.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const IOS = join(__dirname, '..', '..', 'ios-native')
const read = (p: string) => readFileSync(join(IOS, p), 'utf8')

describe('a failing paired UI test carries the app\'s own log lines', () => {
  it('the app reads the upload cadence a test sets, and keeps 45 s otherwise', () => {
    const src = read('Walnut/Core/AppLog.swift')
    expect(src).toMatch(/UserDefaults\.standard\.double\(forKey: "walnut\.logUploadInterval"\)/)
    expect(src).toMatch(/seconds > 0 \? max\(1, seconds\) : 45/)
  })

  it('a paired launch asks for its lines often and plain, and the failure attaches them', () => {
    const launch = read('WalnutUITests/UITestLaunch.swift')
    expect(launch).toMatch(/appLogArguments = \["-walnut\.logUploadInterval", "\d+", "-walnut\.logCompressionDisabled", "YES"\]/)
    expect(launch).toMatch(/\(pinsItsOwnServer \? appLog : \[\]\)/)
    expect(launch).toMatch(/log\.name = "failure-app-log"/)
    expect(launch).toMatch(/attachAppLog\(testCase\)/)
  })

  it('the fixture server keeps the lines and takes them, so each comes once', () => {
    const server = read('WalnutUITests/ChatPlaceFixtureServer.swift')
    expect(server).toMatch(/path == "\/api\/v1\/client-logs"/)
    expect(server).toMatch(/UITestAppLog\.shared\.note\(requestBody\)/)
    expect(server).toMatch(/appLog \? \(200, \["ok": true\] as Any\)/)
  })

  it('the evidence upload keeps plain text attachments', () => {
    const py = read('tests/ui-failure-evidence.py')
    expect(py).toMatch(/def is_plain_text\(name, data\):/)
    expect(py).toMatch(/!= "\.txt"/)
  })
})
