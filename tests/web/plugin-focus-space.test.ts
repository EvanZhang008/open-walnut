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
}))
vi.mock('@/focus-spaces/focus-store', () => ({
  focusSnapshot: () => h.snap,
  onFocusChange: (fn: () => void) => { h.listeners.add(fn); return () => { h.listeners.delete(fn) } },
  whenFocusLoaded: async () => undefined,
}))
vi.mock('@/api/client', () => ({ apiGet: vi.fn(), apiGetText: vi.fn(async () => 'source'), apiPost: vi.fn() }))
vi.mock('@/api/ws', () => ({
  wsClient: { subscribeAll: vi.fn(() => () => undefined), sendRpc: vi.fn(), onEvent: vi.fn(), onConnectionChange: vi.fn() },
}))
vi.mock('@/api/device-token', () => ({ getDeviceToken: vi.fn(() => null) }))
vi.mock('@/hooks/useApps', () => ({ refreshAppsCatalogue: vi.fn(async () => undefined) }))
vi.mock('@/utils/log', () => ({ log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../../web/src/plugins/views.tsx', () => ({ createPluginViews: () => ({}) }))

import { apiGet } from '../../web/src/api/client.js'
import { appKeyPrefixIn, appIdOfPath } from '../../web/src/focus-spaces/app-space.js'
import { linkTargetFor, rememberLocation } from '../../web/src/utils/last-location.js'
import { isForAnotherSpace } from '../../web/src/plugins/generation.js'
import { disposeWebPluginsForTesting, initWebPlugins, refreshWebPlugins, setWebPluginImporterForTesting } from '../../web/src/plugins/loader.js'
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
  vi.mocked(apiGet).mockImplementation(async () => ({
    plugins: ['fresh', 'same'].map((id) => ({ id, state: 'active' })),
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
    await refreshWebPlugins()
    expect(isForAnotherSpace('fresh')).toBe(false)
    expect(apis.fresh).toHaveLength(2)
    expect(apis.same).toHaveLength(1)
    expect(apis.fresh![1]!.focus.spaceId).toBe('fs-0a1b2c3d')
    expect(apis.fresh![1]!.focus.storage('local').getItem('open')).toBeNull()
    apis.fresh![1]!.focus.storage('local').setItem('open', 'space doc')

    go(inMain())
    await refreshWebPlugins()
    expect(apis.fresh).toHaveLength(3)
    expect(apis.fresh![2]!.focus.spaceId).toBeNull()
    expect(localStorage.getItem('open')).toBe('main doc')
    expect(localStorage.getItem('left-at')).toBe('run 1')
    expect(localStorage.getItem('ws.fs-0a1b2c3d.open')).toBe('space doc')
    expect(localStorage.getItem('ws.fs-0a1b2c3d.left-at')).toBe('run 2')
  })
})

describe('the keys an app takes', () => {
  it('its own only in a saved space where it is fresh', () => {
    expect(appKeyPrefixIn(inMain(), 'fresh')).toBe('')
    expect(appKeyPrefixIn(inSpace(), 'fresh')).toBe('ws.fs-0a1b2c3d.')
    expect(appKeyPrefixIn(inSpace({ fresh: 'inherit' }), 'fresh')).toBe('')
    expect(appKeyPrefixIn(inSpace(), 'same')).toBe('')
    expect(appKeyPrefixIn(inSpace(), 'quiet')).toBe('')
    expect(appIdOfPath('/apps/fresh~main/q/1')).toBe('fresh')
    expect(appIdOfPath('/tasks')).toBeNull()
  })

  it("the place an app was left at is each space's own", () => {
    const at = (pathname: string) => ({ pathname, search: '', hash: '' })
    rememberLocation(at('/apps/fresh~main/q/1'))
    h.snap = inSpace()
    expect(linkTargetFor('/apps/fresh~main')).toBe('/apps/fresh~main')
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
