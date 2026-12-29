/**
 * Where Time keeps how the day was last looked at (the sub-view, the agents and screen toggles).
 *
 * In a focus space where Time starts fresh (the manifest's `focusSpaces: "scoped"`) these are the
 * space's own, and Main's stay as they were: the console activates this bundle again with the
 * space's keys and hands them out here. In Main, and on an older Walnut, they are the plain keys.
 *
 * The time itself is one record everywhere: every space reads the same day.
 */
import type { WalnutWebApi } from '@open-walnut/plugin-api/web'

let focus: WalnutWebApi['focus']

/** Set once, as the console activates, before anything reads. */
export function setStorageOf(walnut: Pick<WalnutWebApi, 'focus'>): void {
  focus = walnut.focus
}

/** Throws where the browser refuses storage, as `window.localStorage` itself does. */
export function viewLocal(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  return focus?.storage('local') ?? window.localStorage
}
