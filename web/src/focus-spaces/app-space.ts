/**
 * An app's own state in a focus space, the one place every app gets it from. In a space where an
 * app starts fresh (scope.ts `focusAppMode` says `isolated`) each key it keeps carries the space
 * (`ws.<space id>.<key>`): its view choices, drafts, stored prefs and the place it was left at.
 * In Main, and where the app is the same as Main's, the prefix is '' and every key is as it was,
 * so nothing Main shows moves. Accounts and their data (messages, mail, events, practice records)
 * are never keyed by this: they are one copy everywhere.
 *
 * A plugin does not see the switch: the loader activates its web half again with the new space's
 * keys (plugins/loader.ts), so what the old one still writes goes to the space it was made for.
 */
import { focusAppMode, type FocusAppMode } from '@open-walnut/focus-scope'
import { focusSnapshot, type FocusSnapshot } from './focus-store'
import { spaceKeyPrefix } from './space-keys'

/** The mode of `appId`'s App (its plugin id) in the current focus. */
export function appModeIn(snap: FocusSnapshot, appId: string): FocusAppMode {
  const { active } = snap
  // The focus carries the space's own choices; an older server's does not, so the list has them.
  const chosen = active?.apps ?? (active?.spaceId ? snap.spaces.find((s) => s.id === active.spaceId)?.apps : undefined)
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

/** The part of Storage an app keeps its state with. */
export type AppStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/** `base` with every key under `prefix` ('' : `base`'s own keys). Throws where `base` throws. */
export function prefixedStorage(prefix: string, base: () => AppStorage): AppStorage {
  return {
    getItem: (key) => base().getItem(prefix + key),
    setItem: (key, value) => { base().setItem(prefix + key, value) },
    removeItem: (key) => { base().removeItem(prefix + key) },
  }
}

/** The app a page belongs to: `/apps/<plugin id>~<app>/...`; null for a page that is no app's. */
export function appIdOfPath(pathname: string): string | null {
  const [root, app] = pathname.split('/').filter(Boolean)
  if (root !== 'apps' || !app) return null
  return app.split('~')[0] || null
}
