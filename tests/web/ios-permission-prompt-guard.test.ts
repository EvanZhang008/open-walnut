/**
 * Every place the phone app asks iOS for a permission (a SpringBoard alert) is known here, with
 * when it asks. An ask a view makes by itself as it appears is never met by a UI-test launch.
 *
 * Why: iOS shows its alert a moment after the ask, at no point a UI test can wait for, and XCTest's
 * default handler answers it (Don't Allow) in the middle of whatever the test does next. 2026-12-04,
 * CI run 47223383274: the calendar asked for full access as it first opened; the alert came during
 * the test's tap on the calendar's +, XCTest dismissed it and then sent the tap where + had been,
 * which the denied hint that followed the answer had made Open Settings, and the test went on in
 * iOS Settings (SegmentedSwitchLargeTypeUITests "the create sheet did not open"). The calendar now
 * reads as denied without asking in a UI-test launch (`DeviceCalendarStore.uiTestLaunchDeclines`).
 *
 * The class: an ask of iOS with nothing tapped. Each ask below says when it is made; a new one fails
 * here until it says the same, and an ask on appearance is declined in a UI-test launch first.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { code, swiftFiles } from './ios-timed-hide-scan'

const APP = path.resolve(__dirname, '../../ios-native/Walnut')

/** The iOS calls that put up a permission alert. A declaration (`func ...`) is not an ask. */
const ASK =
  /(?<!func\s)\b(requestFullAccessToEvents|requestWriteOnlyAccessToEvents|requestAccess\(\s*to:|requestRecordPermission|AVCaptureDevice\.requestAccess|requestWhenInUseAuthorization|requestAlwaysAuthorization|requestAuthorization\(\s*(?:options|toShare)\s*:|PHPhotoLibrary\.requestAuthorization|SFSpeechRecognizer\.requestAuthorization|requestTemporaryFullAccuracyAuthorization)/g

export function asks(src: string): { line: number; call: string }[] {
  const text = code(src)
  return [...text.matchAll(ASK)].map((m) => ({ line: text.slice(0, m.index).split('\n').length, call: m[1].replace(/\(\s*/, '(').replace(/\s+/g, '') }))
}

/** Each ask, by file and call, and when it is made. */
const KNOWN: Record<string, string> = {
  'Views/Calendar/DeviceCalendarStore.swift requestFullAccessToEvents':
    'as the calendar first opens, with nothing tapped: declined in a UI-test launch (uiTestLaunchDeclines)',
  'Core/PushRegistration.swift requestAuthorization(options:':
    'from Settings\' Turn On Notifications or the inbox, and only once the paired server says it can send (serverCanSend)',
  'Core/VoiceRecorder.swift requestRecordPermission': 'when a take starts (start()), which a tap on the mic starts',
  'Talk/TalkSetupView.swift requestRecordPermission': 'the Talk setup page\'s microphone button',
  'Health/HealthDataSource.swift requestAuthorization(toShare:':
    'when Health sync is turned on, or its permissions are opened again (HealthSyncStore), never in the demo',
  'Health/HealthDebugSeed.swift requestAuthorization(toShare:': 'the DEBUG Health seeding tool, run by hand',
  'Places/PlacesRecorder.swift requestWhenInUseAuthorization': 'when Places is turned on (turnOn), never in the demo',
  'Places/PlacesRecorder.swift requestAlwaysAuthorization': 'after While Using was given to a Places that was turned on, never in the demo',
  'Views/Chat/Camera/CameraCaptureModel.swift AVCaptureDevice.requestAccess':
    'as the camera appears, but only off the simulator (CameraSources.needsPermission is false on one)',
  'Views/Chat/Camera/LiveCameraSource.swift AVCaptureDevice.requestAccess':
    'when a video starts recording with sound, never in a silent run (AudioSilence, every UI-test launch)',
}

describe('iOS: every permission ask is known, and none meets a UI test by itself', () => {
  const found = swiftFiles(APP).flatMap((f) => {
    const rel = path.relative(APP, f)
    return asks(fs.readFileSync(f, 'utf8')).map((a) => ({ key: `${rel} ${a.call}`, where: `${rel}:${a.line}` }))
  })

  it('the detector finds the asks and skips declarations and comments', () => {
    expect(asks('let ok = try await store.requestFullAccessToEvents()')).toEqual([{ line: 1, call: 'requestFullAccessToEvents' }])
    expect(asks('x\nmanager.requestWhenInUseAuthorization()')).toEqual([{ line: 2, call: 'requestWhenInUseAuthorization' }])
    expect(asks('protocol P { func requestWhenInUseAuthorization() }')).toEqual([])
    expect(asks('// iOS asks once: requestFullAccessToEvents')).toEqual([])
    expect(asks('try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert])')).toEqual([
      { line: 1, call: 'requestAuthorization(options:' },
    ])
    expect(asks('try await store.requestAuthorization(\n  toShare: [], read: read)')).toEqual([{ line: 1, call: 'requestAuthorization(toShare:' }])
    expect(asks('func requestAuthorization() async throws -> Bool')).toEqual([])
  })

  it('finds the asks it guards', () => {
    expect(found.map((f) => f.key)).toContain('Views/Calendar/DeviceCalendarStore.swift requestFullAccessToEvents')
    expect(found.length).toBeGreaterThanOrEqual(8)
  })

  it('every ask says when it is made', () => {
    const unknown = found.filter((f) => !(f.key in KNOWN)).map((f) => `${f.where} ${f.key}`)
    expect(unknown, 'an ask of iOS: add it to KNOWN with when it is made; an ask on appearance is declined in a UI-test launch first').toEqual([])
  })

  it('no KNOWN entry is stale', () => {
    const keys = new Set(found.map((f) => f.key))
    expect(Object.keys(KNOWN).filter((k) => !keys.has(k))).toEqual([])
  })

  it('the calendar reads as denied in a UI-test launch, without asking', () => {
    const store = code(fs.readFileSync(path.join(APP, 'Views/Calendar/DeviceCalendarStore.swift'), 'utf8'))
    expect(store).toMatch(/case \.notDetermined:\s*access = DeviceCalendarStore\.uiTestLaunchDeclines\(defaults\) \? \.denied : \.undetermined/)
    expect(store).toMatch(/static func uiTestLaunchDeclines\(_ defaults: UserDefaults\) -> Bool \{\s*#if DEBUG\s*return defaults\.bool\(forKey: KeychainHelper\.Namespace\.uiTestArgument\)\s*#else\s*return false\s*#endif/)
  })
})
