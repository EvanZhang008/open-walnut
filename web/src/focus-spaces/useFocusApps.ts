/**
 * How each plugin's App works in the focus the person is in (scope.ts `focusAppMode`, the rule
 * the server's `walnut.focus.current()` follows too): hidden (`off`), Main's own (`inherit`), or
 * fresh, with its views and drafts kept per space (`isolated`). Core apps are Walnut's own and
 * always shown. No focus, or the experiment off: every App as it is (null).
 */
import { useMemo } from 'react'
import type { FocusAppMode } from '@open-walnut/focus-scope'
import { useFocusSnapshot } from './focus-store'
import { appKeyPrefixIn, appModeIn, focusIdOf } from './app-space'
import { useFocusOn } from './useFocusView'

/** null = no focus; else the mode of each plugin's App, by plugin id, read on demand. */
export function useFocusAppModes(): ((pluginId: string) => FocusAppMode) | null {
  const on = useFocusOn()
  const snap = useFocusSnapshot()
  return useMemo(() => (on && snap.active ? appModeIn.bind(null, snap) : null), [on, snap])
}

type FocusApp = Parameters<typeof focusIdOf>[0]

function hiddenIn(modes: ((pluginId: string) => FocusAppMode) | null, app: FocusApp): boolean {
  const id = modes && focusIdOf(app)
  return !!id && modes(id) === 'off'
}

/** Is this App hidden in the focus the person is in? Never in Main. */
export function useHiddenInFocus(): (app: FocusApp) => boolean {
  const modes = useFocusAppModes()
  return useMemo(() => hiddenIn.bind(null, modes), [modes])
}

/**
 * The name a built-in page keeps its view choices under (utils/view-memory.ts): its own, with the
 * space's prefix where the page is a space's own.
 */
export function useAppPageName(appId: string): string {
  return `${useAppKeyPrefix(appId)}${appId}`
}

/** The key prefix `appId`'s state takes now (app-space.ts), live; null for a page that is no app's. */
export function useAppKeyPrefix(appId: string | null): string {
  const snap = useFocusSnapshot()
  return appKeyPrefixIn(snap, appId)
}
