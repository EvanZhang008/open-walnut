/** A host removed from Settings for good (its row is gone, not turned off): told once to whoever set something up for it. */
type Listener = (host: string) => void
const listeners = new Set<Listener>()

export function addOnHostRemoved(listener: Listener): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function tellHostRemoved(host: string): void {
  for (const l of [...listeners]) { try { l(host) } catch { /* one listener's own */ } }
}

/** The hosts in `before` with no row in `after` at all: a pod asleep, or a host turned off, still has one. */
export function hostsRemoved(before: Readonly<Record<string, unknown>>, after: Readonly<Record<string, unknown>>): string[] {
  return Object.keys(before).filter((h) => h !== '__local__' && !Object.hasOwn(after, h))
}
