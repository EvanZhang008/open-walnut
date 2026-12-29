/**
 * An app's own state in a focus space, the one place every app gets it from. In a space where an
 * app starts fresh (scope.ts `focusAppMode` says `isolated`) each key it keeps carries the space
 * (`ws.<space id>.`): its view choices, drafts, stored prefs and the place it was left at.
 * In Main, and where the app is the same as Main's, the prefix is '' and every key is as it was,
 * so nothing Main shows moves. Accounts and their data (messages, mail, events, practice records)
 * are never keyed by this: they are one copy everywhere.
 *
 * A plugin does not see the switch: the loader activates its web half again with the new space's
 * keys (plugins/loader.ts), so what the old one still writes goes to the space it was made for.
 */
import { FOCUS_BUILTIN_PAGES, focusAppMode, type FocusAppMode } from '@open-walnut/focus-scope'
import { focusSnapshot, type FocusSnapshot } from './focus-store'
import { spaceKey, spaceKeyPrefix } from './space-keys'

/** The mode of `appId`'s App (its plugin id) in the current focus. */
export function appModeIn(snap: FocusSnapshot, appId: string): FocusAppMode {
  const { active } = snap
  // The focus carries the space's own choices; an older server's does not, so the list has them.
  const chosen = active?.apps ?? (active?.spaceId ? snap.spaces.find((s) => s.id === active.spaceId)?.apps : undefined)
  if (FOCUS_BUILTIN_PAGES.includes(appId)) return focusAppMode(chosen?.[appId], 'scoped')
  const app = snap.apps.find((a) => a.pluginId === appId)
  return focusAppMode(chosen?.[appId], app ? app.declared : snap.declared?.[appId])
}

/** `ws.<space id>.` where the app is fresh, '' everywhere else. */
export function appKeyPrefixIn(snap: FocusSnapshot, appId: string | null): string {
  if (!appId || !snap.active?.spaceId) return ''
  return appModeIn(snap, appId) === 'isolated' ? spaceKeyPrefix(snap.active.spaceId) : ''
}

/** The prefix now, for code outside React. */
export function appKeyPrefix(appId: string | null): string {
  return appKeyPrefixIn(focusSnapshot(), appId)
}

/** Every prefix an app's keys can have, Main's first: for what is one copy and changed everywhere at once. */
export function everySpacePrefix(): string[] {
  return ['', ...focusSnapshot().spaces.map((s) => spaceKeyPrefix(s.id))]
}

/** The part of Storage an app keeps its state with. */
export type AppStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/** `base` with every key the space's own (`spaceKey`; '' : `base`'s own keys). Throws where `base` throws. */
export function prefixedStorage(prefix: string | (() => string), base: () => AppStorage): AppStorage {
  const under = (key: string) => spaceKey(typeof prefix === 'string' ? prefix : prefix(), key)
  return {
    getItem: (key) => base().getItem(under(key)),
    setItem: (key, value) => { base().setItem(under(key), value) },
    removeItem: (key) => { base().removeItem(under(key)) },
  }
}

/**
 * The app a page belongs to, by its plugin id: `/apps/<plugin id>~<app>/...`, or a built-in page
 * that can be a space's own (`/mail`); null for any other page.
 */
export function appIdOfPath(pathname: string): string | null {
  const [root, app] = pathname.split('/').filter(Boolean)
  if (root && FOCUS_BUILTIN_PAGES.includes(root)) return root
  if (root !== 'apps' || !app) return null
  return app.split('~')[0] || null
}

/** The same, of a registered app: the id its mode in a space goes by. */
export function focusIdOf(app: { id: string; kind: string; pluginId?: string }): string | null {
  return app.pluginId ?? (app.kind === 'core' && FOCUS_BUILTIN_PAGES.includes(app.id) ? app.id : null)
}
