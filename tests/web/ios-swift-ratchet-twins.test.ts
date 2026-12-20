/**
 * Twins of the Swift ratchets that read the app's sources as text, so a land fails on them where
 * it is checked (a Linux host) instead of on main an hour later, in GitHub's macOS unit job.
 *
 * 2026-12-02, CI run 46885800347: two lands each broke one such ratchet, and neither ran it before
 * landing, because the land check runs no Swift. UITestLaunchRatchetTests fails on any
 * `launchArguments` in a UI test source but the launch helper's, and a hold helper named a property
 * that way; LeaderUnreachableTests fails on a refusal path that matches a "Mac is away" code by
 * hand, and a release error matched "not_supported_cloud" so.
 *
 * Each twin reads its rule's data (the helper's name, the codes, the allowed counts) from the Swift
 * test itself, so the two never disagree. The guard: every WalnutTests file that walks a source
 * folder has a twin here or is on WITHOUT_TWIN, a list that only shrinks, and in a twinned file every
 * test that reads sources has its twin (COVERED).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const IOS = path.resolve(import.meta.dirname, '../../ios-native')
const read = (rel: string) => fs.readFileSync(path.join(IOS, rel), 'utf8')
const swiftUnder = (dir: string): string[] =>
  fs.readdirSync(path.join(IOS, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? swiftUnder(path.join(dir, e.name)) : e.name.endsWith('.swift') ? [path.join(dir, e.name)] : [])

/** Each line cut at its first `//`, as UITestLaunchRatchetTests' `code(_:)` does. */
const cutComments = (text: string) => text.split('\n').map((l) => (l.includes('//') ? l.slice(0, l.indexOf('//')) : l)).join('\n')

/** The Swift tests that read sources as text, by how they find them. */
const walksSources = (src: string) => /enumerator\(at|contentsOfDirectory\(at/.test(src)

const TWINS = ['UITestLaunchRatchetTests.swift', 'LeaderUnreachableTests.swift', 'PreviewDockFloorGuardTests.swift', 'ChatSendOnceTests.swift',
  'RowWatchesTests.swift']

/** Swift source ratchets with no twin yet (2026-12-02). Only shrinks: a new one comes with its twin. */
const WITHOUT_TWIN = [
  'BoardViewBarTests.swift', 'ChatPlaceGuardTests.swift', 'CliErrorRowTests.swift', 'ComposerCoveredGuardTests.swift',
  'DebugThreadPushHookGuardTests.swift', 'DemoModeTests.swift', 'DictationSendGuardTests.swift',
  'ForegroundRecordingGuardTests.swift', 'HTMLPreviewSignInTests.swift', 'LetterAgentTextTests.swift',
  'LinkSheetStyleTests.swift', 'LocalDataResetTests.swift', 'MessageAboutTagTests.swift', 'NoticeCenterTests.swift',
  'NotificationRoutingGuardTests.swift', 'PinTierPolicyGuardTests.swift', 'PresentationLoweringGuardTests.swift',
  'QueuedBadgeGuardTests.swift', 'ReviewSurfaceTests.swift', 'SavedLoginsTests.swift', 'SessionMediaLoaderTests.swift',
  'TalkToWalnutTests.swift', 'TaskAnchorHTMLTests.swift', 'TaskTextSourceTests.swift', 'UITestCacheGenerationTests.swift',
  'VaultTextColorGuardTests.swift', 'ViewMemoryGuardTests.swift',
]

describe('the Swift ratchets that read sources as text have twins a land runs', () => {
  it('every one is twinned here or listed as not yet, and the list names only ones that exist', () => {
    const scans = fs.readdirSync(path.join(IOS, 'WalnutTests')).filter((f) => f.endsWith('.swift') && walksSources(read(`WalnutTests/${f}`)))
    for (const f of TWINS) expect(scans, `${f} no longer reads sources: drop its twin`).toContain(f)
    const untwinned = scans.filter((f) => !TWINS.includes(f) && !WITHOUT_TWIN.includes(f))
    expect(untwinned, 'a new Swift ratchet reads the sources as text: add its twin to this file, so a land runs it').toEqual([])
    expect(WITHOUT_TWIN.filter((f) => !scans.includes(f)), 'gone or twinned: take it off WITHOUT_TWIN').toEqual([])
  })
})

/** The tests of a twinned file that read sources, each with its twin above. A new one there needs its twin too. */
const COVERED: Record<string, string[]> = {
  'UITestLaunchRatchetTests.swift': ['testNoUITestConstructsItsOwnApp', 'testNoUITestSetsLaunchArgumentsByHand',
    'testEveryAttachToTheAppUnderTestIsGatedOnTheSpringBoardOptIn', 'testTheOneSafariAttachOnlyWatchesSafari', 'testTheHelperStillPinsTheBlackhole'],
  'LeaderUnreachableTests.swift': ['testNoRefusalPathNamesALeaderCodeByHand'],
  'PreviewDockFloorGuardTests.swift': ['testOnlyAFloorWithAProbeReportsAHeightToTheDock', 'testEveryBarAtTheBottomOfAPageIsAFloorOrNeverUnderTheSeat'],
  'ChatSendOnceTests.swift': ['testNoTestEndsATurnBeforeTheRecordedPOSTIsAnswered'],
  'RowWatchesTests.swift': ['testThreadViewsNeverSearchTheWholeTaskList'],
}

describe('a twinned file has a twin for each of its tests that reads sources', () => {
  it('every such test is covered here', () => {
    // 2026-12-03, CI run 47011114591: UITestLaunchRatchetTests was twinned for two of its rules,
    // and a third (an attach to the Shortcuts app) went red on main a run later.
    expect(Object.keys(COVERED).sort()).toEqual([...TWINS].sort())
    const missing: string[] = []
    for (const f of TWINS) {
      const text = cutComments(read(`WalnutTests/${f}`))
      const funcs = [...text.matchAll(/func (test\w+)/g)]
      funcs.forEach((m, i) => {
        const body = text.slice(m.index!, funcs[i + 1]?.index ?? text.length)
        if (/uiTestSources\(\)|contentsOf|enumerator\(at/.test(body) && !COVERED[f]!.includes(m[1]!)) missing.push(`${f} ${m[1]}`)
      })
      for (const name of COVERED[f]!) expect(text, `${f} has no ${name} any more`).toContain(`func ${name}(`)
    }
    expect(missing, 'a Swift test reads the sources and has no twin here: add one').toEqual([])
  })
})

describe('UITestLaunchRatchetTests: no UI test launches the app by hand', () => {
  const swift = read('WalnutTests/UITestLaunchRatchetTests.swift')
  const str = (name: string) => new RegExp(`static let ${name}(?:: [\\w<>]+)? = "([^"]+)"`).exec(swift)?.[1]
  const helper = /private static let helper = "([\w.]+)"/.exec(swift)?.[1]
  const optIn = str('optInVariable')
  const springBoard = str('springBoardID')
  const safari = str('safariID')
  const safariFile = str('safariWatchFile')
  const safariFunction = str('safariWatchFunction')
  const shortcuts = str('shortcutsID')
  const shortcutsFiles = [...(/static let shortcutsRunFiles: Set<String> = \[([^\]]+)\]/.exec(swift)?.[1] ?? '').matchAll(/"([^"]+)"/g)].map((m) => m[1]!)
  const sources = fs.readdirSync(path.join(IOS, 'WalnutUITests')).filter((f) => f.endsWith('.swift') && f !== helper)
    .map((f) => ({ f, text: cutComments(read(`WalnutUITests/${f}`)) }))

  /** `attachSites(in:)`: each attach to an app other than SpringBoard, with the last `func` before it, running to the next one. */
  const attachSites = (text: string) => {
    const funcs = [...text.matchAll(/func /g)].map((m) => m.index!)
    return [...text.matchAll(/XCUIApplication\(bundleIdentifier:[^"]*"([^"]+)"/g)].filter((m) => m[1] !== springBoard).map((m) => {
      const start = funcs.filter((i) => i < m.index!).pop()
      if (start === undefined) return { bundleID: m[1]!, enclosing: '<file scope>', body: text }
      const end = funcs.find((i) => i > m.index!) ?? text.length
      return { bundleID: m[1]!, enclosing: /^func (\w*)/.exec(text.slice(start))![1]!, body: text.slice(start, end) }
    })
  }
  /** `shortcutsRunProblems(in:)`: Walnut launched through the helper before the Shortcuts attach, and checked running after it. */
  const shortcutsRunProblems = (body: string) => {
    const site = body.indexOf(`XCUIApplication(bundleIdentifier: "${shortcuts}")`)
    if (site < 0) return ['no Shortcuts attach']
    const launch = body.indexOf('UITestLaunch.launch(')
    if (launch < 0 || launch > site) return ['Walnut is not launched through UITestLaunch.launch before the Shortcuts attach']
    return body.slice(site).includes('XCTAssertNotEqual(app.state, .notRunning') ? [] : ['no check that Walnut still runs before the Shortcuts tile is tapped']
  }

  it('reads the same rules as the Swift test', () => {
    expect(helper).toBe('UITestLaunch.swift')
    expect(swift).toContain('source.text.contains("XCUIApplication()")')
    expect(swift).toContain('source.text.contains("launchArguments")')
    expect([optIn, springBoard, safari, safariFile, safariFunction, shortcuts]).not.toContain(undefined)
    expect(shortcutsFiles.length).toBeGreaterThan(0)
    expect(sources.length).toBeGreaterThan(10)
  })

  it('no UI test source constructs its own app or names launchArguments', () => {
    expect(sources.filter((s) => s.text.includes('XCUIApplication()')).map((s) => s.f)).toEqual([])
    expect(sources.filter((s) => s.text.includes('launchArguments')).map((s) => `${s.f}: pass them to UITestLaunch.launch([...])`)).toEqual([])
  })

  it('every attach to an app the OS launched sits in a test gated on the SpringBoard opt-in', () => {
    const bad: string[] = []
    for (const { f, text } of sources) {
      for (const use of attachSites(text)) {
        if (use.bundleID === safari && f === safariFile && use.enclosing === safariFunction) continue
        if (use.bundleID === shortcuts && shortcutsFiles.includes(f) && use.enclosing.startsWith('test') && shortcutsRunProblems(use.body).length === 0) continue
        if (!use.enclosing.startsWith('test')) bad.push(`${f} attaches to ${use.bundleID} from ${use.enclosing}, not a test case: move the attach into the test that needs it`)
        else if (!(use.body.includes(optIn!) && use.body.includes('XCTSkipUnless'))) {
          bad.push(`${f}/${use.enclosing} attaches to ${use.bundleID}, which cannot be pointed at the discard port: gate it on XCTSkipUnless(...["${optIn}"] == "1", ...) or launch through UITestLaunch.launch`)
        }
      }
    }
    expect(bad).toEqual([])
  })

  it('the one Safari attach is the privacy policy watch, and it only waits for Safari and ends it', () => {
    const uses = sources.flatMap(({ f, text }) => attachSites(text).filter((u) => u.bundleID === safari).map((u) => ({ f, ...u })))
    expect(uses.map((u) => `${u.f}/${u.enclosing}`)).toEqual([`${safariFile}/${safariFunction}`])
    const body = uses[0]!.body
    const name = new RegExp(`let (\\w+) = XCUIApplication\\(bundleIdentifier: "${safari!.replace(/\./g, '\\.')}"\\)`).exec(body)?.[1]
    expect(name, 'the Safari attach is bound with let <name> = ...').toBeTruthy()
    const misuse = [...body.matchAll(new RegExp(`(?<![\\w.])${name}(?!\\w)(.*)`, 'g'))]
      .filter((m) => !m[1]!.startsWith(' = XCUIApplication') && !m[1]!.startsWith('.wait(for:') && !m[1]!.startsWith('.terminate()'))
      .map((m) => `${name}${m[1]}`)
    expect(misuse, 'only .wait(for:) and .terminate() are allowed on Safari').toEqual([])
  })

  it('the helper still points an unpinned launch at the discard port', () => {
    const text = read(`WalnutUITests/${helper}`)
    expect(text).toContain('http://127.0.0.1:9')
    expect(text).toContain('-walnut.serverUrl')
  })
})

describe('LeaderUnreachableTests: no refusal path names a "Mac is away" code by hand', () => {
  const swift = read('WalnutTests/LeaderUnreachableTests.swift')
  const at = swift.indexOf('func testNoRefusalPathNamesALeaderCodeByHand')
  const test = swift.slice(at)
  const codes = [...(/let codes = \[([^\]]+)\]/.exec(test)?.[1] ?? '').matchAll(/"(\w+)"/g)].map((m) => m[1]!)
  const allowed = Object.fromEntries([...(/let allowed: \[String: Int\] = \[([\s\S]*?)\n\s*\]/.exec(test)?.[1] ?? '').matchAll(/^\s*"([^"]+)": (\d+),/gm)].map((m) => [m[1]!, Number(m[2])]))

  it('reads the same codes and counts as the Swift test', () => {
    expect(at).toBeGreaterThan(0)
    expect(codes).toContain('not_supported_cloud')
    expect(codes).toContain('needs_leader')
    expect(allowed['API/Models.swift']).toBeGreaterThan(0)
  })

  it('each file names the codes on as many lines as the Swift test allows', () => {
    const found: Record<string, number> = {}
    for (const rel of swiftUnder('Walnut')) {
      for (const line of read(rel).split('\n')) {
        if (line.trim().startsWith('//')) continue
        if (codes.some((c) => line.includes(`"${c}"`))) found[path.relative('Walnut', rel)] = (found[path.relative('Walnut', rel)] ?? 0) + 1
      }
    }
    expect(found, 'read APIError.isLeaderUnreachableForNow / isLeaderUnreachable (or isNotSupportedCloud) instead').toEqual(allowed)
  })
})

describe('PreviewDockFloorGuardTests: every bar at the bottom of a page is a floor of the preview seat, or never under it', () => {
  const swift = read('WalnutTests/PreviewDockFloorGuardTests.swift')
  /** Its `code(_:)`: the lines that are a comment whole are dropped. */
  const code = (text: string) => text.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')
  const app = swiftUnder('Walnut').map((rel) => ({ f: path.relative('Walnut', rel), text: code(read(rel)) }))
  const reporters = [...(/let allowed = \[([\s\S]*?)\n\s*\]/.exec(swift)?.[1] ?? '').matchAll(/"([^"]+\.swift)":/g)].map((m) => m[1]!)
  const probe = /code\(composer\)\.contains\("([^"]+)"\)/.exec(swift)?.[1]
  const bars = Object.fromEntries([...(/static let bars: [^\n]*= \[([\s\S]*?)\n {4}\]/.exec(swift)?.[1] ?? '')
    .matchAll(/^\s*"([^"]+\.swift)": \((\d+), \.(floor|notUnderSeat)/gm)].map((m) => [m[1]!, { sites: Number(m[2]), floor: m[3] === 'floor' }]))
  const floorMarks = [...(/let floorMarks = \[([^\]]+)\]/.exec(swift)?.[1] ?? '').matchAll(/"([^"]+)"/g)].map((m) => m[1]!)
  const BAR = '.safeAreaInset(edge: .bottom'

  it('reads the same lists as the Swift test', () => {
    expect(swift).toContain('text.contains("reportComposer(")')
    expect(swift).toContain(`count("${BAR}", in: text)`)
    expect(reporters).toContain('Views/Chat/ComposerView.swift')
    expect(probe).toContain('DockFloorProbe(')
    expect(Object.keys(bars).length).toBeGreaterThan(10)
    expect(floorMarks).toContain('.previewDockFloor(')
  })

  it('only a floor with a probe reports a height to the dock', () => {
    const others = app.filter((s) => s.text.includes('reportComposer(') && !reporters.includes(s.f)).map((s) => s.f)
    expect(others, 'a height with no probe hangs the seat over a pushed page: use .previewDockFloor(key:surface:) on the bar').toEqual([])
    expect(app.find((s) => s.f === 'Views/Chat/ComposerView.swift')?.text, 'ComposerBar lost its DockFloorProbe').toContain(probe!)
  })

  it('every bar at the bottom of a page is listed, as a floor that marks one or as never under the seat', () => {
    const found = Object.fromEntries(app.map((s) => [s.f, s.text.split(BAR).length - 1] as const).filter(([, n]) => n > 0))
    expect(found, 'a new bar: add .previewDockFloor(key:) and list its file as .floor, or as .notUnderSeat with why (a sheet)')
      .toEqual(Object.fromEntries(Object.entries(bars).map(([f, b]) => [f, b.sites])))
    const unmarked = app.filter((s) => bars[s.f]?.floor && !floorMarks.some((m) => s.text.includes(m))).map((s) => s.f)
    expect(unmarked, `listed as a floor and marks none (${floorMarks.join(', ')})`).toEqual([])
  })
})

describe('ChatSendOnceTests: no test ends a turn before the POST it saw recorded is answered', () => {
  const swift = read('WalnutTests/ChatSendOnceTests.swift')
  const at = swift.indexOf('func testNoTestEndsATurnBeforeTheRecordedPOSTIsAnswered')
  const test = swift.slice(at)
  /** Its pieces, joined as the Swift test joins them (built from parts so its own lines never match). */
  const piece = (name: string) => {
    const m = new RegExp(`${name} = "([^"]+)" \\+ "([^"]+)"`).exec(test)
    return m ? m[1]! + m[2]! : undefined
  }
  const wait = piece('wait')
  const recordedOnly = piece('recordedOnly')
  const ended = piece('ended')
  const answered = [...(/let answered = \[([^\]]+)\]/.exec(test)?.[1] ?? '').matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]!.replace(/\\"/g, '"'))

  it('reads the same pieces as the Swift test', () => {
    expect(at).toBeGreaterThan(0)
    expect({ wait, recordedOnly, ended }).toEqual({ wait: 'waitUntil(', recordedOnly: 'requests.count', ended: '.streaming = false' })
    expect(answered).toContain('awaitQueueDrainForTesting()')
  })

  it('no WalnutTests test ends a turn after waiting only for a POST to be recorded', () => {
    const offenders: string[] = []
    for (const rel of swiftUnder('WalnutTests')) {
      for (const body of read(rel).split('func test').slice(1)) {
        let recorded = false
        for (const line of body.split('\n')) {
          const code = line.trim()
          if (code.startsWith('//')) continue
          if (code.includes(wait!) && code.includes(recordedOnly!)) recorded = true
          else if (answered.some((a) => code.includes(a)) || code.includes(wait!)) recorded = false
          else if (recorded && code.includes(ended!)) offenders.push(`${path.basename(rel)}: func test${body.slice(0, body.indexOf('('))}`)
        }
      }
    }
    expect(offenders, 'wait on the POST\'s answer (awaitQueueDrainForTesting) before ending the turn').toEqual([])
  })
})

describe('RowWatchesTests: the Threads views never read the task store\'s whole list', () => {
  const swift = read('WalnutTests/RowWatchesTests.swift')
  // The Swift test's own pattern (a raw string `#"..."#`), so the two never disagree.
  const pattern = /NSRegularExpression\(pattern: #"(.+?)"#\)/.exec(swift)?.[1]

  it('reads the same pattern as the Swift test', () => {
    expect(pattern, 'RowWatchesTests no longer names its pattern as a raw string').toBeTruthy()
    expect(swift).toContain('$0.hasPrefix("OrgThread") || $0 == "OrgNodePage.swift"')
  })

  it('no Threads view finds a task or session by reading the whole list', () => {
    const files = fs.readdirSync(path.join(IOS, 'Walnut/Views/Org'))
      .filter((f) => (f.startsWith('OrgThread') || f === 'OrgNodePage.swift') && f.endsWith('.swift'))
    expect(files.length).toBeGreaterThan(5)
    const re = new RegExp(pattern!)
    const hits = files.flatMap((f) => read(`Walnut/Views/Org/${f}`).split('\n').map((line, i) => ({ f, i, line }))
      .filter(({ line }) => !line.trim().startsWith('//') && re.test(line)).map(({ f, i, line }) => `${f}:${i + 1}: ${line.trim()}`))
    expect(hits, 'use taskRows.row(id) / sessionRows.row(id)').toEqual([])
  })
})
