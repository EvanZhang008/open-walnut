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
 * folder has a twin here or is on WITHOUT_TWIN, a list that only shrinks.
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

const TWINS = ['UITestLaunchRatchetTests.swift', 'LeaderUnreachableTests.swift']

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

describe('UITestLaunchRatchetTests: no UI test launches the app by hand', () => {
  const swift = read('WalnutTests/UITestLaunchRatchetTests.swift')
  const helper = /private static let helper = "([\w.]+)"/.exec(swift)?.[1]
  const sources = fs.readdirSync(path.join(IOS, 'WalnutUITests')).filter((f) => f.endsWith('.swift') && f !== helper)
    .map((f) => ({ f, text: cutComments(read(`WalnutUITests/${f}`)) }))

  it('reads the same rules as the Swift test', () => {
    expect(helper).toBe('UITestLaunch.swift')
    expect(swift).toContain('source.text.contains("XCUIApplication()")')
    expect(swift).toContain('source.text.contains("launchArguments")')
    expect(sources.length).toBeGreaterThan(10)
  })

  it('no UI test source constructs its own app or names launchArguments', () => {
    expect(sources.filter((s) => s.text.includes('XCUIApplication()')).map((s) => s.f)).toEqual([])
    expect(sources.filter((s) => s.text.includes('launchArguments')).map((s) => `${s.f}: pass them to UITestLaunch.launch([...])`)).toEqual([])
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
