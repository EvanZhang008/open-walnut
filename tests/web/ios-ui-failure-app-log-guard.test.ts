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

  it('a value named like a credential is hidden, so the upload\'s secret screen keeps the log', () => {
    // The upload drops a whole text file that holds one credential-shaped assignment, and the
    // push line `authorization=notDetermined` took the log of every paired failure with it
    // (lane B, 2026-12-05). The names hidden are the screen's own, read from it.
    const py = read('tests/ui-failure-evidence.py')
    const rule = py.match(/\("credential-assignment", re\.compile\(\s*r"((?:[^"\\]|\\.)*)"\)\)/)
    expect(rule, 'credential-assignment rule in ui-failure-evidence.py').toBeTruthy()
    const names = rule![1]!.match(/^\(\?i:(.+?)\)\(\?=\(\?P<name>/)
    expect(names, 'the rule starts with its credential names').toBeTruthy()
    const swift = read('WalnutUITests/UITestLaunch.swift')
    const pattern = swift.match(/static let credentialPattern = #"(.+)"#/)
    expect(pattern, 'UITestAppLog.credentialPattern').toBeTruthy()
    expect(pattern![1]!.startsWith(`((?:${names![1]})`), 'hides the screen\'s names').toBe(true)
    expect(swift).toMatch(/batch\.append\(\(at, Self\.hidingCredentials\(row\)\)\)/)

    // The screen as JavaScript: Python's atomic name group gives back nothing a separator needs.
    const screenSrc = rule![1]!.replace(/^\(\?i:/, '(?:').replace('(?=(?P<name>[\\w.-]{0,64}))(?P=name)', '[\\w.-]{0,64}').replace(/\\"/g, '"')
    expect(screenSrc).not.toMatch(/\(\?P/)
    const screen = new RegExp(screenSrc, 'i')
    const hide = (row: string) => row.replace(new RegExp(pattern![1]!, 'gi'), '$1<hidden>')
    const rows = [
      'info push: registration refresh authorization=notDetermined branch=not-granted memoTokenTag=tagOfTheLastUpload',
      'info push: token already uploaded to this server (no POST) tokenTag=tagOfThisDevice server=http://127.0.0.1:57443',
      'warn net: retry "apiKey": "abcdefghijklmnop" X-Auth-Token: ABCDEFGHIJKLMNOP password=hunter2hunter2',
    ]
    for (const row of rows) {
      expect(screen.test(row), `the screen drops ${row}`).toBe(true)
      expect(screen.test(hide(row)), `hidden: ${hide(row)}`).toBe(false)
    }
    const plain = 'info org: thread push routed opens=true source=tap taskId=task-fixture-vp threadId=th-7e0000a0'
    expect(hide(plain)).toBe(plain)
  })

  it('the app\'s log says what each finger landed on, and how each edge drag was judged', () => {
    // CI 2026-12-13 (run 49134958724 and RoutinesUITests): a Settings tab tap that the app's log
    // never followed, and a swipe from the left edge that left the Org page up; neither log told
    // whether the touch came, or which of the edge swipe, the claim and the lift decided it.
    const hitch = read('Walnut/Core/UITestTouchHitch.swift')
    expect(hitch).toMatch(/AppLog\.debug\("touch", "landed"/)
    expect(hitch).toMatch(/static func holdIfAsked\(_ touch: UITouch, in view: UIView\) \{\s*logLanding\(touch, in: view\)/)
    expect(read('Walnut/Views/Shared/ReadingPageSwipe.swift')).toMatch(/UITestTouchHitch\.holdIfAsked\(touch, in: view\)/)
    // CI 2026-12-25 (run 51780873098): the all-day switch got the tap and stayed off, and the log did not
    // say how the finger lifted or which gesture had taken it.
    expect(hitch).toMatch(/AppLog\.debug\("touch", "lifted"/)
    expect(read('Walnut/Views/Shared/ReadingPageSwipe.swift')).toMatch(/UITestTouchHitch\.followTouches\(on: window\)/)
    const edge = read('Walnut/Views/Shared/EdgeSwipeBack.swift')
    for (const line of ['edge drag landed', 'edge drag not judged: a finger is down', 'edge drag claim', 'edge swipe', 'edge drag lifted']) {
      expect(edge, line).toContain(`AppLog.info("nav", "${line}"`)
    }
  })

  it('the camera\'s UI test runs paired, so a video that is slow to go in names the step that held it', () => {
    // CI 2026-12-13 (run 49134958724): a video took over 30 s to go in where it takes a quarter
    // of a second, and the harness, paired to nothing, carried no line of the app's own.
    const test = read('WalnutUITests/CameraCaptureUITests.swift')
    expect(test).toMatch(/try ChatPlaceFixtureServer\(\)/)
    expect(test).toMatch(/UITestLaunch\.launch\(\["-camera-harness", "-walnut\.serverUrl", try XCTUnwrap\(logs\)\.url,/)
    const model = read('Walnut/Views/Chat/Camera/CameraCaptureModel.swift')
    expect(model).toMatch(/AppLog\.info\("camera", "video finished", \["writeMs":/)
    expect(model).toMatch(/AppLog\.info\("camera", "video words in"/)
  })

  it('the evidence upload keeps plain text attachments', () => {
    const py = read('tests/ui-failure-evidence.py')
    expect(py).toMatch(/def is_plain_text\(name, data\):/)
    expect(py).toMatch(/!= "\.txt"/)
  })
})
