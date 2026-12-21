/**
 * React with its useSyncExternalStore watched, for a test that counts what one change of a store
 * sets off: each time a store tells a hook, the telling is recorded with whether the hook's
 * snapshot then differs from the one it last drew with (the tellings React draws again for).
 *
 * In the test, before anything of the app loads:
 *   const watch = vi.hoisted(() => ({ told: [] as Array<{ changed: boolean }> }))
 *   vi.mock('../../web/node_modules/react/index.js', async (orig) => {
 *     const { reactWithWatchedStores } = await import('./helpers/store-hook-watch')
 *     return reactWithWatchedStores(await orig<Record<string, unknown>>(), watch)
 *   })
 *
 * The wrapper hands React the same snapshot functions and a subscribe that wraps the listener; it
 * subscribes again exactly when the caller's subscribe is another function, as React's own does.
 * It adds three hooks to each call (two refs and a callback) and one snapshot read to each telling.
 * Loads nothing of React itself: the real module is handed in.
 */
export interface StoreHookWatch { told: Array<{ changed: boolean }> }

type Listener = () => void
type Uses = <T>(subscribe: (l: Listener) => () => void, get: () => T, getServer?: () => T) => T

export function reactWithWatchedStores(real: Record<string, unknown>, watch: StoreHookWatch): Record<string, unknown> {
  const uses = real.useSyncExternalStore as Uses
  const useRef = real.useRef as <T>(v: T) => { current: T }
  const useCallback = real.useCallback as <F>(f: F, deps: unknown[]) => F
  const over = {
    useSyncExternalStore: (<T,>(subscribe: (l: Listener) => () => void, get: () => T, getServer?: () => T): T => {
      const snap = useRef(get)
      snap.current = get
      const shown = useRef<T | undefined>(undefined)
      const sub = useCallback((listener: Listener) => subscribe(() => {
        watch.told.push({ changed: !Object.is(snap.current(), shown.current) })
        listener()
      }), [subscribe])
      const value = uses(sub, get, getServer)
      shown.current = value
      return value
    }) as Uses,
  }
  const def = (real as { default?: Record<string, unknown> }).default
  return { ...real, ...over, ...(def ? { default: { ...def, ...over } } : {}) }
}
