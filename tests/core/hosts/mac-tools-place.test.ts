/**
 * Work that needs a Mac's tools on a server that is no Mac (src/core/hosts/mac-tools-place.ts): which
 * hosts are Macs (their recorded tags), which one takes it, and the words when none can.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  macHostsFor, macLackSentence, macToolsDecision, macToolsMustLeave, macToolsNeed, needsMacTools, macOnlyReason, NoMacHostError, noMacSentence, type MacHostsDeps,
} from '../../../src/core/hosts/mac-tools-place.js'
import type { HostLoadView } from '../../../src/core/hosts/host-loads.js'

afterEach(() => { vi.unstubAllEnvs() })

const view = (host: string, over: Partial<HostLoadView> = {}): HostLoadView => ({
  host, label: host, known: true, running: 0, runningLimit: 7, busy: false, reasons: [], full: false, fullReasons: [], score: 1, weight: 50, ...over,
})

function deps(over: { tags?: Record<string, string[] | null>; views?: HostLoadView[]; weights?: Record<string, number> } = {}): MacHostsDeps {
  const tags = over.tags ?? { studio: ['macos', 'ios'], laptop: ['macos'], devbox: ['linux'], fresh: null }
  return {
    hosts: async () => Object.keys(tags).map((h) => [h, {}] as [string, Record<string, unknown>]),
    tags: async (h) => tags[h] ?? null,
    loads: async (hosts) => (over.views ?? hosts.map((h) => view(h))).filter((v) => hosts.includes(v.host)),
    weight: async (h) => over.weights?.[h] ?? 50,
  }
}

describe('whether Mac-tools work must leave a host', () => {
  it('only the server\'s own machine, and only where it is no Mac', () => {
    for (const h of [undefined, '', 'local', '__local__']) {
      expect(macToolsMustLeave(h, 'darwin')).toBe(false)
      expect(macToolsMustLeave(h, 'linux')).toBe(true)
    }
    expect(macToolsMustLeave('devbox', 'linux')).toBe(false)
    vi.stubEnv('WALNUT_LEADER_PLATFORM', 'linux')
    expect(macToolsMustLeave('__local__')).toBe(true)
    vi.stubEnv('WALNUT_LEADER_PLATFORM', 'darwin')
    expect(macToolsMustLeave('__local__')).toBe(false)
  })

  it('macToolsNeed says why, in the words a refusal quotes, and how sure: a tag, an iOS folder or a command the launch names is strong', () => {
    expect(macToolsNeed('Run the xcodebuild tests', undefined)).toEqual({ why: 'it mentions "xcodebuild"', strong: true })
    expect(macToolsNeed('x', '/work/ios-native/App')).toEqual({ why: 'its folder /work/ios-native/App is iOS or Xcode work', strong: true })
    expect(macToolsNeed('x', undefined, ['mac-only'])).toEqual({ why: 'it is tagged mac-only', strong: true })
    expect(macToolsNeed('Build it', undefined, [], 'open Marina.xcodeproj and archive it')).toEqual({ why: 'it mentions "Marina.xcodeproj"', strong: true })
    expect(macToolsNeed('Make the parser faster', '/work/marina')).toBeNull()
  })

  it('a host:local tag keeps the work on the machine Walnut runs on: no Mac need, it stays and says so (2026-11-30 review)', () => {
    expect(macToolsNeed('Run xcodebuild', undefined, ['host:local'], 'Run xcodebuild')).toEqual({ why: 'it is tagged host:local', strong: false, stays: true })
    // A tag that asks for a Mac wins over it.
    expect(macToolsNeed('x', undefined, ['host:local', 'host:mac'])).toEqual({ why: 'it is tagged host:mac', strong: true })
    // A Mac leader reads it as it always has: it stays on this Mac.
    expect(needsMacTools('x', undefined, ['host:local'])).toBe(true)
    expect(macOnlyReason('x', undefined, ['host:local'])).toBe('it is tagged to stay on the Mac')
  })

  it('words alone are weak: a brief that names the phone a web change is checked on, or a command only the brief names', () => {
    const brief = 'Fix the share card layout in the web console.\nCheck it on the iOS app and in Safari after it lands.'
    expect(macToolsNeed(brief, '/work/marina', [], 'Share card layout')).toEqual({ why: 'it mentions "iOS"', strong: false })
    expect(macToolsNeed('Run xcodebuild once the web part lands', undefined, [], 'Web part')).toEqual({ why: 'it mentions "xcodebuild"', strong: false })
    expect(macToolsNeed('Keep the Keychain note current', undefined, [], 'Notes')?.strong).toBe(false)
  })

  it('needsMacTools is the rule a Mac leader has always read, unchanged: a Mac-only command that is no Mac tool by name does not count there', () => {
    expect(needsMacTools('Fix the iOS share sheet', undefined)).toBe(true)
    expect(needsMacTools('do it on this Mac', undefined)).toBe(true)
    expect(needsMacTools('x', '/work/ios-native/App')).toBe(true)
    expect(needsMacTools('x', undefined, ['host:mac'])).toBe(true)
    expect(needsMacTools('Make the parser faster', undefined)).toBe(false)
    expect(needsMacTools('codesign the helper and run notarytool', undefined)).toBe(false)
  })
})

describe('the sentence for Mac-tools work that runs on no Mac', () => {
  it('says where, why it would want a Mac, why it is not on one, and what it may lack', () => {
    expect(macLackSentence('it mentions "iOS"', 'this computer', 'the start names this host'))
      .toBe('Walnut runs this on this computer, which is not a Mac, though it mentions "iOS" (the start names this host): a Mac\'s tools (Xcode, simulators, the Keychain) are not there.')
    expect(macLackSentence('it mentions "iOS"', 'devbox', { candidates: [{ host: 'studio', label: 'Studio', why: 'not connected now' }] }))
      .toBe('Walnut runs this on devbox, which is not a Mac, though it mentions "iOS" (no Mac can take it now (Studio (studio): not connected now)): a Mac\'s tools (Xcode, simulators, the Keychain) are not there.')
    expect(macLackSentence('it mentions "iOS"', 'this computer', { candidates: [] })).toContain('(no host Walnut knows is a Mac)')
  })
})

describe('the Mac that takes it', () => {
  it('a connected Mac with room first; a Linux host is never one, and a host with no system on record is named as not known', async () => {
    const got = await macHostsFor({}, deps({ views: [view('studio', { busy: true, score: 0 }), view('laptop', { score: 3 })] }))
    expect(got.pick).toEqual({ host: 'laptop', label: 'laptop', why: null })
    expect(got.candidates.map((c) => c.host)).toEqual(['laptop', 'studio'])
    expect(got.unknown).toEqual(['fresh'])
  })

  it('the caller\'s own check runs in order until one Mac passes; one out of reach or never picked says why', async () => {
    const asked: string[] = []
    const got = await macHostsFor({ eligible: async (h) => { asked.push(h); return h === 'studio' ? 'Claude Code is not signed in there' : null } }, deps({
      tags: { studio: ['macos'], laptop: ['macos'], spare: ['macos'] },
      views: [view('studio'), view('laptop', { known: false, error: 'the daemon is not connected' }), view('spare')],
      weights: { spare: 0 },
    }))
    expect(got.pick).toBeNull()
    expect(asked).toEqual(['studio'])
    expect(got.candidates).toEqual([
      { host: 'spare', label: 'spare', why: 'placement never picks it (its placement weight is 0)' },
      { host: 'studio', label: 'studio', why: 'Claude Code is not signed in there' },
      { host: 'laptop', label: 'laptop', why: 'not connected now (the daemon is not connected)' },
    ])
  })

  it('none: a NoMacHostError that names each Mac and why, and which ones a start may wait for', async () => {
    vi.stubEnv('WALNUT_LEADER_PLATFORM', 'linux')
    const err = await macToolsDecision('__local__', 'it mentions "xcodebuild"', undefined, deps({
      tags: { studio: ['macos'] }, views: [view('studio', { known: false, label: 'Studio' })],
    })).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(NoMacHostError)
    expect((err as NoMacHostError).message).toBe('it needs a Mac\'s tools (it mentions "xcodebuild"), and this computer, where Walnut runs now, is not a Mac. No Mac can take it now: Studio (studio): not connected now. host_list shows each host.')
    expect((err as NoMacHostError)).toMatchObject({ code: 'no_capable_host', status: 409, outOfReach: ['studio'] })
  })

  it('one: the work goes there, set up as a move for its files', async () => {
    vi.stubEnv('WALNUT_LEADER_PLATFORM', 'linux')
    const d = await macToolsDecision('__local__', 'it mentions "xcodebuild"', undefined, deps({ tags: { studio: ['macos'] }, views: [view('studio', { label: 'Studio' })] }))
    expect(d).toMatchObject({ host: 'studio', moved: true, from: '__local__', forFiles: true })
    expect(d.reason).toBe('it needs a Mac\'s tools (it mentions "xcodebuild"), and this computer is not a Mac; Studio is a Mac')
  })

  it('no Mac known at all says so', () => {
    vi.stubEnv('WALNUT_LEADER_PLATFORM', 'linux')
    expect(noMacSentence('it is tagged mac-only', [], ['fresh'])).toBe('it needs a Mac\'s tools (it is tagged mac-only), and this computer, where Walnut runs now, is not a Mac. No host Walnut knows is a Mac. Not known yet whether fresh is a Mac (no system reported). host_list shows each host\'s system.')
  })
})
