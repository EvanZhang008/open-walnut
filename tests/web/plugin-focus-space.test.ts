/**
 * An app that starts fresh in a focus space (manifest `focusSpaces: 'scoped'`): entering or
 * leaving the space activates its web half again with that space's own keys, what the old
 * activation still writes stays in the space it was made for, and Main's keys never change.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FocusSnapshot } from '../../web/src/focus-spaces/focus-store'

const h = vi.hoisted(() => ({
  snap: { loaded: true, spaces: [], active: null, apps: [] } as unknown,
  listeners: new Set<() => void>(),
  told: [] as unknown[],
  known: Promise.resolve() as Promise<void>,
}))
vi.mock('@/focus-spaces/focus-store', () => ({
  focusSnapshot: () => h.snap,
  onFocusChange: (fn: () => void) => { h.listeners.add(fn); return () => { h.listeners.delete(fn) } },
  whenFocusLoaded: () => h.known,
  noteAppDeclarations: (rows: Array<{ id: string; focusSpaces?: string }>) => { h.told.push(rows) },
}))
vi.mock('@/api/client', () => ({ apiGet: vi.fn(), apiGetText: vi.fn(async () => 'source'), apiPost: vi.fn() }))
vi.mock('@/api/ws', () => ({
  wsClient: { subscribeAll: vi.fn(() => () => undefined), sendRpc: vi.fn(), onEvent: vi.fn(), onConnectionChange: vi.fn() },
}))
vi.mock('@/api/device-token', () => ({ getDeviceToken: vi.fn(() => null) }))
vi.mock('@/hooks/useApps', () => ({ refreshAppsCatalogue: vi.fn(async () => undefined) }))
vi.mock('@/utils/log', () => ({ log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../../web/src/plugins/views.tsx', () => ({ createPluginViews: () => ({}) }))

import { apiGet, apiGetText } from '../../web/src/api/client.js'
import { appKeyPrefixIn, appIdOfPath } from '../../web/src/focus-spaces/app-space.js'
import { linkTargetFor, placeOfPage, rememberLocation } from '../../web/src/utils/last-location.js'
import { AppPlaces } from '../../web/src/focus-spaces/app-places.js'
import { isForAnotherSpace, isLoaded } from '../../web/src/plugins/generation.js'
import { disposeWebPluginsForTesting, getWebPluginRuntimeSnapshot, initWebPlugins, refreshWebPlugins, setWebPluginCleanupBudgetForTesting, setWebPluginImporterForTesting } from '../../web/src/plugins/loader.js'
import type { WalnutWebApiHost } from '../../web/src/plugins/types.js'

const kept = new Map<string, string>()
const storage = {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => { kept.set(k, v) },
  removeItem: (k: string) => { kept.delete(k) },
}
vi.stubGlobal('localStorage', storage)
vi.stubGlobal('window', { localStorage: storage, sessionStorage: storage, addEventListener: vi.fn(), removeEventListener: vi.fn() })

const space = (apps: Record<string, string> = {}) => ({ id: 'fs-0a1b2c3d', name: 'prep', projects: ['Work'], tasks: [], apps, createdAt: '', updatedAt: '' })
const inSpace = (apps?: Record<string, string>): FocusSnapshot => ({
  loaded: true,
  spaces: [space(apps)],
  active: { spaceId: 'fs-0a1b2c3d', name: 'prep', scope: { projects: ['Work'] }, since: 1, by: 'person' },
  apps: [{ pluginId: 'fresh', name: 'Fresh', declared: 'scoped' }, { pluginId: 'same', name: 'Same', declared: 'shared' }, { pluginId: 'quiet', name: 'Quiet' }],
} as unknown as FocusSnapshot)
const inMain = (): FocusSnapshot => ({ ...inSpace(), active: null })

function go(snap: FocusSnapshot): void {
  h.snap = snap
  for (const fn of [...h.listeners]) fn()
}

beforeEach(() => {
  kept.clear()
  h.snap = inMain()
  h.told = []
  h.known = Promise.resolve()
  vi.mocked(apiGet).mockImplementation(async () => ({
    plugins: [{ id: 'fresh', state: 'active', hasUi: true, focusSpaces: 'scoped' }, { id: 'same', state: 'active', hasUi: true }],
    tombstones: [],
    modules: ['fresh', 'same'].map((id) => ({ id, name: id, hash: 'h1', size: 1, url: `/m/${id}` })),
    moduleErrors: [],
  }))
})
afterEach(async () => { await disposeWebPluginsForTesting() })

describe('an app that starts fresh in a focus space', () => {
  it('is activated again on the way in and out, with keys of its own; the others stay up', async () => {
    const apis: Record<string, WalnutWebApiHost[]> = { fresh: [], same: [] }
    setWebPluginImporterForTesting(async (_source, descriptor) => ({
      activate: (api) => {
        apis[descriptor.id]!.push(api)
        // What an app writes as it goes: it belongs to the space it ran in.
        return { dispose: () => api.focus.storage('local').setItem('left-at', `run ${apis[descriptor.id]!.length}`) }
      },
    }))
    await initWebPlugins()
    apis.fresh![0]!.focus.storage('local').setItem('open', 'main doc')

    go(inSpace())
    expect(isForAnotherSpace('fresh')).toBe(true)
    await vi.waitFor(() => expect(isForAnotherSpace('fresh')).toBe(false))
    expect(apis.fresh).toHaveLength(2)
    expect(apis.same).toHaveLength(1)
    expect(apis.fresh![1]!.focus.spaceId).toBe('fs-0a1b2c3d')
    expect(apis.fresh![1]!.focus.storage('local').getItem('open')).toBeNull()
    apis.fresh![1]!.focus.storage('local').setItem('open', 'space doc')

    go(inMain())
    await vi.waitFor(() => expect(apis.fresh).toHaveLength(3))
    expect(apis.fresh![2]!.focus.spaceId).toBeNull()
    expect(localStorage.getItem('open')).toBe('main doc')
    expect(localStorage.getItem('left-at')).toBe('run 1')
    expect(localStorage.getItem('open:ws.fs-0a1b2c3d.')).toBe('space doc')
    expect(localStorage.getItem('left-at:ws.fs-0a1b2c3d.')).toBe('run 2')
  })

  it('asks the server for nothing on the way, and evaluates the bundle anew', async () => {
    const evaluated: string[] = []
    setWebPluginImporterForTesting(async (source, descriptor) => { evaluated.push(`${descriptor.id} ${source}`); return { activate: () => undefined } })
    await initWebPlugins()
    vi.mocked(apiGet).mockClear()
    vi.mocked(apiGetText).mockClear()
    go(inSpace())
    await vi.waitFor(() => expect(isForAnotherSpace('fresh')).toBe(false))
    expect(evaluated).toEqual(['same source', 'fresh source', 'fresh source'])
    expect(apiGet).not.toHaveBeenCalled()
    expect(apiGetText).not.toHaveBeenCalled()
  })

  it('left again while it is still starting for the space: it ends in Main', async () => {
    let starts = 0
    let release!: () => void
    setWebPluginImporterForTesting(async (_source, descriptor) => ({ activate: async () => {
      if (descriptor.id === 'fresh' && ++starts === 2) await new Promise<void>((r) => { release = r })
    } }))
    await initWebPlugins()
    go(inSpace())
    await vi.waitFor(() => expect(starts).toBe(2))
    go(inMain())
    release()
    await vi.waitFor(() => { expect(starts).toBe(3); expect(isLoaded('fresh')).toBe(true) })
    expect(isForAnotherSpace('fresh')).toBe(false)
  })

  it('failing to start for a moment is no bad build: it comes back by itself', async () => {
    let starts = 0
    setWebPluginImporterForTesting(async (_source, descriptor) => ({ activate: () => {
      if (descriptor.id === 'fresh' && (++starts === 2 || starts === 3)) throw new Error('503')
    } }))
    await initWebPlugins()
    go(inSpace())
    await vi.waitFor(() => expect(starts).toBe(2))
    go(inMain())
    await vi.waitFor(() => expect(isLoaded('fresh')).toBe(true), { timeout: 5_000 })
    expect(isForAnotherSpace('fresh')).toBe(false)
  })

  it('goes along when the server has no newer build of it to give', async () => {
    setWebPluginImporterForTesting(async () => ({ activate: () => undefined }))
    await initWebPlugins()
    vi.mocked(apiGet).mockImplementation(async () => ({
      plugins: [{ id: 'fresh', state: 'active', focusSpaces: 'scoped' }], tombstones: [], modules: [], moduleErrors: [{ id: 'fresh', error: 'build failed' }],
    }))
    await refreshWebPlugins()
    go(inSpace())
    await vi.waitFor(() => expect(isForAnotherSpace('fresh')).toBe(false))
    expect(isLoaded('fresh')).toBe(true)
  })

  it('one slow to stop is on its way, not gone', async () => {
    let stopped!: () => void
    setWebPluginCleanupBudgetForTesting(20)
    setWebPluginImporterForTesting(async (_source, descriptor) => ({
      activate: () => (descriptor.id === 'fresh' && !stopped ? { dispose: () => new Promise<void>((r) => { stopped = r }) } : undefined),
    }))
    await initWebPlugins()
    const before = getWebPluginRuntimeSnapshot().version
    go(inSpace())
    // The move says it began, then that it ended: it gave up waiting for the old one to stop.
    await vi.waitFor(() => expect(getWebPluginRuntimeSnapshot().version).toBeGreaterThanOrEqual(before + 2))
    expect(isLoaded('fresh')).toBe(false)
    expect(getWebPluginRuntimeSnapshot().loading).toBe(true)
    stopped()
    await vi.waitFor(() => expect(isLoaded('fresh')).toBe(true))
    expect(isForAnotherSpace('fresh')).toBe(false)
    expect(getWebPluginRuntimeSnapshot().loading).toBe(false)
  })

  it('only an app that keeps a state per space waits for the space to be known', async () => {
    let known!: () => void
    h.known = new Promise<void>((r) => { known = r })
    const started: string[] = []
    setWebPluginImporterForTesting(async (_source, descriptor) => ({ activate: () => { started.push(descriptor.id) } }))
    const boot = initWebPlugins()
    await vi.waitFor(() => expect(started).toEqual(['same']))
    known()
    await boot
    expect(started).toEqual(['same', 'fresh'])
    expect(h.told[0]).toMatchObject([{ id: 'fresh', focusSpaces: 'scoped' }, { id: 'same' }])
  })
})

describe('the space a page in the history belongs to', () => {
  const S = 'ws.fs-0a1b2c3d.'
  it("entering moves on from the page at hand, and what opens is the space's", () => {
    const places = new AppPlaces()
    expect(places.arrive('k1', 'fresh', '')).toBe(false)
    expect(places.spaceOf('k1', 'fresh', S)).toBe('')
    expect(places.arrive('k1', 'fresh', S)).toBe(true)
    expect(places.arrive('k2', 'fresh', S, S)).toBe(false)
    expect(places.arrive('k3', 'fresh', S)).toBe(false)
  })
  it("left, entered, left, entered before a move is drawn: each page is the space's its move was for", () => {
    const places = new AppPlaces()
    places.arrive('k1', 'fresh', S)
    expect(places.arrive('k1', 'fresh', '')).toBe(true) // opens k2, Main's, not drawn yet
    expect(places.arrive('k1', 'fresh', S)).toBe(false)
    expect(places.arrive('k1', 'fresh', '')).toBe(true) // opens k3, Main's too
    expect(places.arrive('k2', 'fresh', S, '')).toBe(true) // opens k4, the space's
    expect(places.spaceOf('k3', 'fresh', S, '')).toBe('')
    expect(places.arrive('k3', 'fresh', S, '')).toBe(true)
    expect(places.arrive('k4', 'fresh', S, S)).toBe(false)
  })
  it('Back to a page made in the space, from Main, moves on', () => {
    const places = new AppPlaces()
    places.arrive('k1', 'fresh', S)
    places.arrive('home', null, '')
    expect(places.arrive('k1', 'fresh', '')).toBe(true)
  })
  it('another app, or a page that is no app\'s, is where the person is', () => {
    const places = new AppPlaces()
    places.arrive('k1', 'fresh', S)
    expect(places.arrive('k2', 'same', '')).toBe(false)
    expect(places.arrive('k3', null, '')).toBe(false)
    expect(places.arrive('k4', 'fresh', '')).toBe(false)
  })
})

describe('the keys an app takes', () => {
  it('its own only in a saved space where it is fresh', () => {
    expect(appKeyPrefixIn(inMain(), 'fresh')).toBe('')
    expect(appKeyPrefixIn(inSpace(), 'fresh')).toBe('ws.fs-0a1b2c3d.')
    expect(appKeyPrefixIn(inSpace({ fresh: 'inherit' }), 'fresh')).toBe('')
    expect(appKeyPrefixIn(inSpace(), 'same')).toBe('')
    expect(appKeyPrefixIn(inSpace(), 'quiet')).toBe('')
    // A restarted server has not listed its plugins yet: what the app declared still holds.
    expect(appKeyPrefixIn({ ...inSpace(), apps: [], declared: { fresh: 'scoped' } }, 'fresh')).toBe('ws.fs-0a1b2c3d.')
    // Made in another window: the focus brings the space's choices, the list has no such space yet.
    const elsewhere = { ...inSpace(), spaces: [] }
    expect(appKeyPrefixIn({ ...elsewhere, active: { ...elsewhere.active!, apps: { fresh: 'inherit' } } }, 'fresh')).toBe('')
    expect(appIdOfPath('/apps/fresh~main/q/1')).toBe('fresh')
    expect(appIdOfPath('/tasks')).toBeNull()
  })

  it("the place an app was left at is each space's own", () => {
    const at = (pathname: string) => ({ pathname, search: '', hash: '' })
    rememberLocation(at('/apps/fresh~main/q/1'))
    h.snap = inSpace()
    expect(linkTargetFor('/apps/fresh~main')).toBe('/apps/fresh~main')
    // Entering with Main's page on screen: the space opens the app at its front, not at that page.
    expect(placeOfPage('/apps/fresh~main/q/1')).toBe('/apps/fresh~main')
    rememberLocation(at('/apps/fresh~main/q/2'))
    rememberLocation(at('/calendar'))
    h.snap = inMain()
    expect(linkTargetFor('/apps/fresh~main')).toBe('/apps/fresh~main/q/1')
    // Before the focus is known nothing is written: it could be another space's place.
    h.snap = { ...inMain(), loaded: false }
    rememberLocation(at('/apps/fresh~main/q/3'))
    h.snap = inMain()
    expect(linkTargetFor('/apps/fresh~main')).toBe('/apps/fresh~main/q/1')
  })
})
