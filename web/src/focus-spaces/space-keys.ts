/**
 * The keys an app's state takes in a focus space it starts fresh in (app-space.ts says when):
 * a name takes `ws.<space id>.` before it, a storage key takes it after (`spaceKey`). A leaf file,
 * so the store can drop them too.
 */
export function spaceKeyPrefix(spaceId: string): string {
  return `ws.${spaceId}.`
}

/**
 * `key` for the space whose prefix is `prefix` ('' : Main's own). The space comes after the key: how a
 * key begins says if it is mirrored to the server (utils/ui-prefs-sync.ts), so a space's own pick
 * travels to the phone exactly when Main's does, past older servers and replicas too.
 */
export function spaceKey(prefix: string, key: string): string {
  return prefix ? `${key}:${prefix}` : key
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
