/**
 * Which focus space each app page in this window's history belongs to, by its key prefix
 * (app-space.ts). One router draws the apps of a window, so there is one of these per window.
 *
 * The router draws a move in slices, and the person can enter and leave again before it is drawn,
 * so "the page on screen is this space's" is never assumed: an entry keeps the space it was made
 * in, and the move between spaces names the space of the entry it opens (`opened`).
 */
const MAX_ENTRIES = 200

export class AppPlaces {
  /** Newest last. */
  private readonly entries = new Map<string, string>()
  /** The app's entry on screen: a page opened from it is the same space's. */
  private shown: { appId: string; prefix: string } | null = null

  /** The space the entry belongs to; `prefix`, the one the person is in, when nothing says so. */
  spaceOf(key: string, appId: string | null, prefix: string, opened?: string): string {
    if (!appId) return prefix
    return opened ?? this.entries.get(`${key} ${appId}`) ?? (this.shown?.appId === appId ? this.shown.prefix : prefix)
  }

  /** The entry is on screen while the person is in `prefix`'s space. True: it is another's, move on. */
  arrive(key: string, appId: string | null, prefix: string, opened?: string): boolean {
    const own = this.spaceOf(key, appId, prefix, opened)
    this.shown = appId ? { appId, prefix: own } : null
    if (!appId) return false
    this.entries.delete(`${key} ${appId}`)
    this.entries.set(`${key} ${appId}`, own)
    if (this.entries.size > MAX_ENTRIES) this.entries.delete(this.entries.keys().next().value!)
    return own !== prefix
  }
}
