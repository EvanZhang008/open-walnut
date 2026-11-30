import type { ComponentType } from 'react'
import type { PluginApp } from '@/api/apps'
import { disposable } from '@/plugins/disposable'
import type {
  PluginAppBadge,
  PluginAppContribution,
  PluginAppPlacement,
  PluginAppProps,
  PluginSessionAppProps,
  RuntimePluginState,
} from '@/plugins/types'

/** A number is a count (red); `{ text }` is a short muted status such as a countdown. */
export type AppBadge = PluginAppBadge
export const APP_BADGE_TEXT_MAX = 6
export type AppKind = 'core' | 'native' | 'webview'

/**
 * Whether an app's entry row is on the Sidebar (`'sidebar'`) or not (`'settings'`, the
 * historic name: such Apps once had a row in the Settings nav; now the Apps page is
 * where they open from, and the stored value kept its name for older data and windows).
 * Everything else about an app is placement-blind — same route, same deep links, same
 * Command Palette entry, same owner lifecycle — so moving its row can never change what
 * it can do.
 */
export type AppPlacement = PluginAppPlacement

export const APP_PLACEMENTS: readonly AppPlacement[] = ['sidebar', 'settings']

// One definition each, the host's mirror of the public plugin API (plugins/types.ts), so the
// registry, the host API and the contract typecheck cannot drift apart.
export type AppComponentProps = PluginAppProps
/** What an App's pane beside a session's chat gets (SessionPluginAppPane). */
export type SessionAppProps = PluginSessionAppProps
/** placement default 'settings' (off the Sidebar, opened from the Apps page); the person can switch it either way. */
export type AppContribution = PluginAppContribution

export interface CoreAppContribution {
  id: string
  title: string
  path: string
  icon?: ComponentType<{ size?: number }>
  component: ComponentType<AppComponentProps>
  order?: number
  fullBleed?: boolean
  persistent?: boolean
  lockVisibility?: boolean
  /**
   * Show this app only while the named PLUGIN is active.
   *
   * For a console whose data lives entirely in a capability plugin (Mail): the screen is core
   * code, because it needs host components a plugin bundle cannot import, but it has nothing
   * to show while the plugin that owns its routes is off. See `filterAppsByPlugin`.
   */
  requiresPlugin?: string
  /**
   * Match only this exact path, never its subtree. For an app whose path is the
   * parent of other apps' paths: Apps lives at `/apps` and every plugin App lives
   * under `/apps/<id>`, which must not count as being on the Apps page.
   */
  exactPath?: boolean
  /**
   * Off the Sidebar by default while the experiment quiet_rail is on: an app used now and
   * then (Tasks, Routines, Passwords, Calendar) that the Apps page opens. The person's own
   * pin on the Apps page puts it back (stored as its placement). See `effectiveAppPlacement`.
   */
  quietRail?: boolean
}

export interface RegisteredApp {
  key: string
  id: string
  owner: string
  kind: AppKind
  title: string
  path: string
  routeId: string
  icon?: ComponentType<{ size?: number }>
  iconUrl?: string | null
  component?: ComponentType<AppComponentProps>
  /** Native plugin Apps only: the App drawn beside a session's chat (`sessionPaneApps`). */
  sessionPane?: ComponentType<SessionAppProps>
  badge: AppBadge
  order: number
  fullBleed: boolean
  /**
   * The app's DECLARED placement, the default while the person never placed it (and only
   * while open apps do not stay on the Sidebar: see `SidebarDefault`). The user can override it per app,
   * so read `effectiveAppPlacement(app, preferences, sidebarDefault)` instead of this field anywhere
   * the answer decides what a surface renders.
   */
  placement: AppPlacement
  persistent: boolean
  lockVisibility: boolean
  generation: number
  /** Set only by `registerCore`; see `CoreAppContribution.requiresPlugin`. */
  requiresPlugin?: string
  /** Set only by `registerCore`; see `CoreAppContribution.exactPath`. */
  exactPath?: boolean
  /** Set only by `registerCore`; see `CoreAppContribution.quietRail`. */
  quietRail?: boolean
  pluginId?: string
  pluginName?: string
  webview?: PluginApp
}

interface AppEntry extends RegisteredApp {
  token: symbol
}

export interface AppSnapshot {
  version: number
  apps: RegisteredApp[]
}

export interface AppHandle {
  readonly path: string
  setBadge(value: AppBadge): void
  dispose(): void | Promise<void>
}

function clean(entry: AppEntry): RegisteredApp {
  const { token: _token, ...app } = entry
  return app
}

function pluginRouteId(pluginId: string, localId: string): string {
  return `${pluginId}~${localId}`
}

export function assertBadge(value: AppBadge): void {
  if (value === null || value === 'dot') return
  if (typeof value === 'object') {
    const text = typeof value.text === 'string' ? value.text.trim() : ''
    if (!text || text.length > APP_BADGE_TEXT_MAX) {
      throw new Error(`App badge text must be 1 to ${APP_BADGE_TEXT_MAX} characters`)
    }
    return
  }
  if (!Number.isInteger(value) || value < 0) {
    throw new Error('App badge must be a non-negative integer, dot, text, or null')
  }
}

/**
 * A typo here would be silent — an unknown placement matches no consumer's filter, so
 * the app would register successfully and then appear NOWHERE. Refusing the value is
 * the only way the author finds out.
 */
function resolvePlacement(value: AppPlacement | undefined): AppPlacement {
  // Off the sidebar unless the plugin asks for it: the sidebar is the small, expensive
  // surface, so a row there is an explicit claim, never something an App gets by default.
  if (value === undefined) return 'settings'
  if (!APP_PLACEMENTS.includes(value)) {
    throw new Error(`App placement must be one of ${APP_PLACEMENTS.join(', ')}`)
  }
  return value
}

/** Where an App's `navigate(target)` goes: a `/path` as is, anything else under the App's own path. */
export function appNavigateTarget(appPath: string, target: string): string {
  return target.startsWith('/') ? target : `${appPath}/${target.replace(/^\.\//, '').replace(/^\//, '')}`
}

/** Is `pathname` this app's page? Its subtree counts unless the app is exact (or Home). */
export function appPathMatches(app: Pick<RegisteredApp, 'path' | 'exactPath'>, pathname: string): boolean {
  // As the router matches it: any case, and a trailing slash (`/APPS/` is the Apps page).
  let decoded = pathname
  try { decoded = decodeURI(pathname) } catch { /* a malformed escape reads as written */ }
  const at = decoded.toLowerCase().replace(/(.)\/+$/, '$1')
  const own = app.path.toLowerCase()
  if (own === '/' || app.exactPath) return at === own
  return at === own || at.startsWith(`${own}/`)
}

export class AppRegistry {
  private readonly entries = new Map<string, AppEntry>()
  private readonly listeners = new Set<() => void>()
  private generation = 0
  private snapshot: AppSnapshot = { version: 0, apps: [] }

  registerCore(contribution: CoreAppContribution): AppHandle {
    const key = `core:${contribution.id}`
    return this.register({
      key,
      id: contribution.id,
      owner: 'core',
      kind: 'core',
      title: contribution.title,
      path: contribution.path,
      routeId: contribution.id,
      icon: contribution.icon,
      component: contribution.component,
      badge: null,
      order: contribution.order ?? 100,
      fullBleed: contribution.fullBleed ?? false,
      // Core screens are the Sidebar; there is no reason for one to opt out, and
      // giving them the choice would only add a way to lose Chat or Home.
      placement: 'sidebar',
      persistent: contribution.persistent ?? false,
      lockVisibility: contribution.lockVisibility ?? false,
      ...(contribution.requiresPlugin ? { requiresPlugin: contribution.requiresPlugin } : {}),
      ...(contribution.exactPath ? { exactPath: true } : {}),
      ...(contribution.quietRail ? { quietRail: true } : {}),
    })
  }

  registerPlugin(pluginId: string, pluginName: string, contribution: AppContribution): AppHandle {
    assertBadge(contribution.badge ?? null)
    const placement = resolvePlacement(contribution.placement)
    const routeId = pluginRouteId(pluginId, contribution.id)
    return this.register({
      key: `${pluginId}:${contribution.id}`,
      id: contribution.id,
      owner: pluginId,
      kind: 'native',
      title: contribution.title,
      path: `/apps/${routeId}`,
      routeId,
      icon: contribution.icon,
      component: contribution.component,
      ...(contribution.sessionPane ? { sessionPane: contribution.sessionPane } : {}),
      badge: contribution.badge ?? null,
      order: contribution.order ?? 500,
      fullBleed: contribution.fullBleed ?? true,
      placement,
      persistent: false,
      lockVisibility: false,
      pluginId,
      pluginName,
    })
  }

  removeOwner(owner: string): number {
    let removed = 0
    for (const [key, entry] of this.entries) {
      if (entry.owner !== owner) continue
      this.entries.delete(key)
      removed++
    }
    if (removed > 0) this.publish()
    return removed
  }

  findByKey(key: string): RegisteredApp | undefined {
    return this.snapshot.apps.find((app) => app.key === key)
  }

  findByRouteId(routeId: string): RegisteredApp | undefined {
    return this.snapshot.apps.find((app) => app.routeId === routeId)
  }

  findByPath(pathname: string): RegisteredApp | undefined {
    return this.snapshot.apps.find((app) => appPathMatches(app, pathname))
  }

  getSnapshot = (): AppSnapshot => this.snapshot

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  clear(): void {
    if (this.entries.size === 0) return
    this.entries.clear()
    this.publish()
  }

  private register(value: Omit<AppEntry, 'generation' | 'token'>): AppHandle {
    if (this.entries.has(value.key)) throw new Error(`App "${value.key}" is already registered`)
    const pathCollision = [...this.entries.values()].find((entry) => entry.path === value.path)
    if (pathCollision) throw new Error(`App path "${value.path}" is already registered by "${pathCollision.key}"`)
    const token = Symbol(value.key)
    const entry: AppEntry = {
      ...value,
      generation: ++this.generation,
      token,
    }
    this.entries.set(value.key, entry)
    this.publish()

    const registration = disposable(() => {
      if (this.entries.get(value.key)?.token !== token) return
      this.entries.delete(value.key)
      this.publish()
    })
    return {
      path: value.path,
      setBadge: (badge) => {
        assertBadge(badge)
        const current = this.entries.get(value.key)
        if (current?.token !== token || current.badge === badge) return
        current.badge = badge
        this.publish()
      },
      dispose: () => registration.dispose(),
    }
  }

  private publish(): void {
    this.snapshot = {
      version: this.snapshot.version + 1,
      apps: [...this.entries.values()]
        .sort((a, b) => a.order - b.order || a.key.localeCompare(b.key))
        .map(clean),
    }
    for (const listener of this.listeners) listener()
  }
}

/** The part of the web plugin runtime snapshot the gate reads. */
export interface PluginRuntimeGate {
  ready: boolean
  plugins: RuntimePluginState[]
}

/**
 * The gate's whole input, as one primitive: the sorted ids of the ACTIVE plugins.
 *
 * A primitive because the runtime store publishes twice per refresh (loading, then the
 * result) and again on every unrelated plugin change, while the catalogue only cares about
 * this. Comparing a string keeps the catalogue memo from re-resolving for changes the gate
 * cannot see.
 *
 * NOT READY means the empty key, which means HIDDEN. The snapshot is empty until its first
 * fetch lands, so trusting it early would paint the row and then take it away; a row that
 * arrives a beat late is a delay, a row that flashes and vanishes reads as a bug. Only
 * `active` passes, and a plugin held here because another machine runs it (`heldElsewhere`, the
 * experiment plugin_backend_on_host): it is on and its routes are forwarded there, so its app stays
 * (2026-11-29 review, blocker 1: "on" is not "where it runs"; the page says when that machine is
 * away). Every other state (disabled, needs-dependency, failed, absent) means the plugin's routes
 * are not answering, so the console could only render an error.
 */
export function activePluginKey(runtime: PluginRuntimeGate): string {
  if (!runtime.ready) return ''
  return runtime.plugins
    .filter((plugin) => plugin.state === 'active' || plugin.heldElsewhere === true)
    .map((plugin) => plugin.id)
    .sort()
    .join(',')
}

/**
 * Drop every app whose `requiresPlugin` is not in `activeKey` (see `activePluginKey`).
 *
 * Applied where the catalogue is resolved, so the Sidebar, the Settings "Manage" group and
 * the Command Palette cannot disagree: they all read the resolved list.
 *
 * Returns the input array untouched when nothing is gated, so the catalogue's memo does not
 * see a new identity on every publish.
 */
export function filterAppsByPlugin(apps: RegisteredApp[], activeKey: string): RegisteredApp[] {
  if (!apps.some((app) => app.requiresPlugin)) return apps
  const active = new Set(activeKey ? activeKey.split(',') : [])
  return apps.filter((app) => !app.requiresPlugin || active.has(app.requiresPlugin))
}

/**
 * The Apps a session panel can open beside its chat: native plugin Apps that brought a
 * `sessionPane`, in catalogue order. Read from the resolved catalogue, so an App whose
 * plugin is off is not offered. Returns one shared empty array when there are none.
 */
const NO_PANE_APPS: RegisteredApp[] = []
export function sessionPaneApps(apps: RegisteredApp[]): RegisteredApp[] {
  const found = apps.filter((app) => app.kind === 'native' && !!app.sessionPane && !!app.pluginId)
  return found.length ? found : NO_PANE_APPS
}

export function findHostedAppByRouteId(
  apps: RegisteredApp[],
  routeId: string,
): RegisteredApp | undefined {
  return apps.find((app) => app.kind !== 'core' && app.routeId === routeId)
}

export function adaptWebviewApps(apps: PluginApp[]): RegisteredApp[] {
  return apps
    .map((webview, index): RegisteredApp => ({
      key: `webview:${webview.id}`,
      id: webview.id,
      owner: webview.pluginId,
      kind: 'webview',
      title: webview.title,
      path: `/apps/${webview.id}`,
      routeId: webview.id,
      iconUrl: webview.icon,
      badge: null,
      order: 500 + index,
      fullBleed: true,
      // A legacy webview has no way to ask for anything else.
      placement: 'sidebar',
      persistent: false,
      lockVisibility: false,
      generation: 0,
      pluginId: webview.pluginId,
      pluginName: webview.title,
      webview,
    }))
    .sort((a, b) => a.order - b.order || a.key.localeCompare(b.key))
}

export const appRegistry = new AppRegistry()
