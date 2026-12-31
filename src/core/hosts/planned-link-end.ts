/**
 * A host this Walnut is about to stop or delete itself: a pod it puts to sleep, closes or sets
 * aside. Its link goes down with the machine, before the host's row is off or removed, and that loss
 * is the plan working, not a broken link (providers/link-lost-metric.ts, 'ending').
 *
 * Said right before the stop is asked for, and taken back when the stop was refused. It ends when the
 * host links up again, and after PLANNED_MS, so a machine that stayed up is judged as any other again.
 */
const PLANNED_MS = 5 * 60_000

const planned = new Map<string, number>()

/** `host` is being stopped or deleted by this Walnut from now. The answer takes it back. */
export function planLinkEnd(host: string, now = Date.now()): () => void {
  // A deleted host never links again: what it said is dropped here.
  for (const [h, at] of planned) if (now - at >= PLANNED_MS) planned.delete(h)
  planned.set(host, now)
  return () => { if (planned.get(host) === now) planned.delete(host) }
}

/** The host's link is up again: the next loss is judged on its own. */
export function linkEndOver(host: string): void {
  planned.delete(host)
}

export function linkEndPlanned(host: string, now = Date.now()): boolean {
  const at = planned.get(host)
  if (at === undefined) return false
  if (now - at < PLANNED_MS) return true
  planned.delete(host)
  return false
}
