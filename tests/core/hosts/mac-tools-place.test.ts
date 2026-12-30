/**
 * Work that needs a Mac's tools on a server that is no Mac (src/core/hosts/mac-tools-place.ts): which
 * hosts are Macs (their recorded tags), which one takes it, and the words when none can.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  macHostsFor, macLackSentence, macToolsDecision, macToolsMustLeave, macToolsNeed, NoMacHostError, noMacSentence, type MacHostsDeps,
} from '../../../src/core/hosts/mac-tools-place.js'
import { normalizeTags } from '../../../src/core/tag-model.js'
import type { HostLoadView } from '../../../src/core/hosts/host-loads.js'

afterEach(() => { vi.unstubAllEnvs() })

const view = (host: string, over: Partial<HostLoadView> = {}): HostLoadView => ({
  host, label: host, known: true, running: 0, runningLimit: 7, busy: false, reasons: [], full: false, fullReasons: [], score: 1, weight: 50, ...over,
})

function deps(over: { tags?: Record<string, string[] | null>; views?: HostLoadView[]; weights?: Record<string, number> } = {}): MacHostsDeps {
  const tags = over.tags ?? { 'home-pc': ['macos', 'ios'], laptop: ['macos'], devbox: ['linux'], fresh: null }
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

  it('macToolsNeed reads records only: a tag, an iOS or Xcode folder, a declared capability', () => {
    expect(macToolsNeed('/work/ios-native/App')).toEqual({ why: 'its folder /work/ios-native/App is iOS or Xcode work' })
    expect(macToolsNeed(undefined, ['mac-only'])).toEqual({ why: 'it is tagged mac-only' })
    // As a task stores it (tag-model.ts).
    expect(macToolsNeed(undefined, normalizeTags(['mac-only']))).toEqual({ why: 'it is tagged mac-only' })
    expect(macToolsNeed('/work/marina', [], ['linux', 'macos'])).toEqual({ why: 'its placement asks for macos' })
    expect(macToolsNeed('/work/marina', ['web'], ['linux'])).toBeNull()
  })

  it('a host:local tag keeps the work on the machine Walnut runs on: it stays and says so (2026-11-30 review)', () => {
    expect(macToolsNeed(undefined, ['host:local'])).toEqual({ why: 'it is tagged host:local', stays: true })
    // A tag that asks for a Mac wins over it.
    expect(macToolsNeed(undefined, ['host:local', 'host:mac'])).toEqual({ why: 'it is tagged host:mac' })
  })
})

describe('the sentence for Mac-tools work that runs on no Mac', () => {
  it('says where, why it would want a Mac, why it is not on one, and what it may lack', () => {
    expect(macLackSentence('it is tagged mac-only', 'this computer', 'the start names this host'))
      .toBe('Walnut runs this on this computer, which is not a Mac, though it is tagged mac-only (the start names this host): a Mac\'s tools (Xcode, simulators, the Keychain) are not there.')
  })
})

describe('the Mac that takes it', () => {
  it('a connected Mac with room first; a Linux host is never one, and a host with no system on record is named as not known', async () => {
    const got = await macHostsFor({}, deps({ views: [view('home-pc', { busy: true, score: 0 }), view('laptop', { score: 3 })] }))
    expect(got.pick).toEqual({ host: 'laptop', label: 'laptop', why: null })
    expect(got.candidates.map((c) => c.host)).toEqual(['laptop', 'home-pc'])
    expect(got.unknown).toEqual(['fresh'])
  })

  it('the caller\'s own check runs in order until one Mac passes; one out of reach or never picked says why', async () => {
    const asked: string[] = []
    const got = await macHostsFor({ eligible: async (h) => { asked.push(h); return h === 'home-pc' ? 'Claude Code is not signed in there' : null } }, deps({
      tags: { 'home-pc': ['macos'], laptop: ['macos'], spare: ['macos'] },
      views: [view('home-pc'), view('laptop', { known: false, error: 'the daemon is not connected' }), view('spare')],
      weights: { spare: 0 },
    }))
    expect(got.pick).toBeNull()
    expect(asked).toEqual(['home-pc'])
    expect(got.candidates).toEqual([
      { host: 'home-pc', label: 'home-pc', why: 'Claude Code is not signed in there' },
      { host: 'spare', label: 'spare', why: 'placement never picks it (its placement weight is 0)' },
      { host: 'laptop', label: 'laptop', why: 'not connected now (the daemon is not connected)' },
    ])
  })

  it('none: a NoMacHostError that names each Mac and why, and which ones a start may wait for', async () => {
    vi.stubEnv('WALNUT_LEADER_PLATFORM', 'linux')
    const err = await macToolsDecision('__local__', 'it is tagged mac-only', undefined, deps({
      tags: { 'home-pc': ['macos'] }, views: [view('home-pc', { known: false, label: 'Home PC' })],
    })).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(NoMacHostError)
    expect((err as NoMacHostError).message).toBe('it needs a Mac\'s tools (it is tagged mac-only), and this computer, where Walnut runs now, is not a Mac. No Mac can take it now: Home PC (home-pc): not connected now. host_list shows each host.')
    expect((err as NoMacHostError)).toMatchObject({ code: 'no_capable_host', status: 409, outOfReach: ['home-pc'] })
  })

  it('one: the work goes there, set up as a move for its files', async () => {
    vi.stubEnv('WALNUT_LEADER_PLATFORM', 'linux')
    const d = await macToolsDecision('__local__', 'it is tagged mac-only', undefined, deps({ tags: { 'home-pc': ['macos'] }, views: [view('home-pc', { label: 'Home PC' })] }))
    expect(d).toMatchObject({ host: 'home-pc', moved: true, from: '__local__', forFiles: true })
    expect(d.reason).toBe('it needs a Mac\'s tools (it is tagged mac-only), and this computer is not a Mac; Home PC is a Mac')
  })

  it('no Mac known at all says so', () => {
    vi.stubEnv('WALNUT_LEADER_PLATFORM', 'linux')
    expect(noMacSentence('it is tagged mac-only', [], ['fresh'])).toBe('it needs a Mac\'s tools (it is tagged mac-only), and this computer, where Walnut runs now, is not a Mac. No host Walnut knows is a Mac. Not known yet whether fresh is a Mac (no system reported). host_list shows each host\'s system.')
  })
})
