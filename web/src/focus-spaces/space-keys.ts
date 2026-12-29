/**
 * The keys an app's state takes in a focus space it starts fresh in (app-space.ts says when):
 * `ws.<space id>.` before the app's own key. A leaf file, so the store can drop them too.
 */
export function spaceKeyPrefix(spaceId: string): string {
  return `ws.${spaceId}.`
}

/** A deleted space's app state goes with it: nothing can open it again. */
export function dropSpaceKeys(spaceId: string): void {
  const prefix = spaceKeyPrefix(spaceId)
  for (const storage of [() => window.localStorage, () => window.sessionStorage]) {
    try {
      const store = storage()
      const keys = Array.from({ length: store.length }, (_, i) => store.key(i)).filter((k): k is string => !!k?.includes(prefix))
      for (const key of keys) store.removeItem(key)
    } catch { /* storage refused: the keys stay, unread */ }
  }
}
