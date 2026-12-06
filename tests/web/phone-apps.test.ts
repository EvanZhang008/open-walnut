/**
 * The phone's plugin launcher (`/popout?view=phone-apps`, web/src/popout/PopoutPhoneApps.tsx),
 * which the iPhone app opens in a web view signed in as the phone
 * (ios-native/Walnut/Views/Apps/PluginAppsView.swift): it lists the Apps plugins added, never a
 * core App (the phone draws its own), and a row opens its App alone in the same window.
 *
 * 2026-12-06, the user: "the plugin, it can be used on the phone too".
 */
import { describe, expect, it } from 'vitest'
import type { RegisteredApp } from '../../web/src/apps/registry.js'
import { phoneAppRows } from '../../web/src/popout/phone-apps-model.js'
import { isPopoutView } from '../../web/src/popout/popout-views.js'

function app(over: Partial<RegisteredApp> & Pick<RegisteredApp, 'key' | 'kind' | 'title'>): RegisteredApp {
  return {
    id: over.key.split(':')[1] ?? 'main',
    owner: over.pluginId ?? 'core',
    path: `/apps/${over.key}`,
    routeId: over.key,
    badge: null,
    order: 500,
    fullBleed: true,
    placement: 'settings',
    persistent: false,
    lockVisibility: false,
    generation: 1,
    ...over,
  }
}

describe('the phone launcher rows', () => {
  const catalog: RegisteredApp[] = [
    app({ key: 'core:notes', kind: 'core', title: 'Notes' }),
    app({ key: 'core:mail', kind: 'core', title: 'Mail', requiresPlugin: 'mail' }),
    app({ key: 'walnut-rhythm:main', kind: 'native', title: 'Rhythm', pluginId: 'walnut-rhythm', pluginName: 'Rhythm' }),
    app({ key: 'walnut-drawing:main', kind: 'native', title: 'Drawing', pluginId: 'walnut-drawing', pluginName: 'Drawing' }),
    app({ key: 'acme:board', kind: 'webview', title: 'Board', pluginId: 'acme', pluginName: 'Acme Tools' }),
  ]

  it('lists plugin Apps only, native and webview, by title', () => {
    expect(phoneAppRows(catalog).map((row) => row.key)).toEqual(['acme:board', 'walnut-drawing:main', 'walnut-rhythm:main'])
  })

  it('names the plugin only when it says more than the App title', () => {
    const rows = phoneAppRows(catalog)
    expect(rows.find((row) => row.key === 'walnut-drawing:main')?.pluginName).toBeUndefined()
    expect(rows.find((row) => row.key === 'acme:board')?.pluginName).toBe('Acme Tools')
  })

  it('opens each App alone in the same pop-out window', () => {
    const drawing = phoneAppRows(catalog).find((row) => row.key === 'walnut-drawing:main')!
    const [pathname, query] = drawing.to.split('?')
    expect(pathname).toBe('/popout')
    const params = new URLSearchParams(query)
    expect(params.get('view')).toBe('app')
    expect(params.get('app')).toBe('walnut-drawing:main')
  })

  it('is a view the pop-out window knows', () => {
    expect(isPopoutView('phone-apps')).toBe(true)
  })

  it('has no rows when no plugin added an App', () => {
    expect(phoneAppRows(catalog.filter((a) => a.kind === 'core'))).toEqual([])
  })
})
