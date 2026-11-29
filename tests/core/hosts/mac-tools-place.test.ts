/**
 * Work that needs a Mac's tools on a server that is no Mac (src/core/hosts/mac-tools-place.ts): which
 * hosts are Macs (their recorded tags), which one takes it, and the words when none can.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { macHostsFor, macToolsDecision, macToolsMustLeave, NoMacHostError, noMacSentence, type MacHostsDeps } from '../../../src/core/hosts/mac-tools-place.js'
import { macToolsWhy, needsMacTools } from '../../../src/core/hosts/placement.js'
import type { HostLoadView } from '../../../src/core/hosts/placement.js'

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

  it('macToolsWhy says why, in the words a refusal quotes; needsMacTools is the same rule', () => {
    expect(macToolsWhy('Run the xcodebuild tests', undefined)).toBe('it mentions "xcodebuild"')
    expect(macToolsWhy('x', '/work/ios-native/App')).toBe('its folder /work/ios-native/App is iOS or Xcode work')
    expect(macToolsWhy('x', undefined, ['mac-only'])).toBe('it is tagged mac-only')
    expect(macToolsWhy('Make the parser faster', '/work/marina')).toBeNull()
    expect(needsMacTools('Fix the iOS share sheet', undefined)).toBe(true)
    expect(needsMacTools('Make the parser faster', undefined)).toBe(false)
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
