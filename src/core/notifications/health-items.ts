/**
 * Walnut Health items a server raises about its hosts: one record per condition (its dedupKey),
 * counted again when it happens again, recovered by its recoveryKey. They carry no `needsYou`,
 * so audienceOf (audience.ts) keeps them in Walnut Health: never a toast or a bell row.
 *
 * The one writer of these items (tests/core/notifications/notice-audience.test.ts lists it).
 * Nothing here throws: a failed write is a log line.
 */

import { log } from '../../logging/index.js'
import type { NewNotification, UpsertOutcome } from './store.js'

/** A host's name without its Settings label: "this machine" for the local one, else its key. */
export function plainHostLabel(hostKey: string | undefined): string {
  return !hostKey || hostKey === '__local__' ? 'this machine' : hostKey
}

/** The name a person reads for a host: its label in Settings, else plainHostLabel. */
export async function hostLabel(hostKey: string): Promise<string> {
  try {
    const { getConfig } = await import('../config-manager.js')
    return (await getConfig()).hosts?.[hostKey]?.label?.trim() || plainHostLabel(hostKey)
  } catch {
    return plainHostLabel(hostKey)
  }
}

/**
 * Raise (or count again) one item: what the store did with it, false when it could not be written.
 *
 * Every item is one of two shapes (tests/core/notifications/health-item-shape-ratchet.test.ts):
 * a CONDITION that stands and recovers (it carries a recoveryKey; raising it again while it stands
 * is the same cause seen again), or an EVENT that happened once (`{ once: true }`; its dedupKey
 * names the event, and raising it again, after a restart say, is the same event told again and
 * counts nothing).
 */
export async function raiseHealthItem(item: NewNotification, source: string, opts: { once?: boolean } = {}): Promise<false | UpsertOutcome> {
  try {
    const [{ upsertNotification }, { bus }] = await Promise.all([import('./store.js'), import('../event-bus.js')])
    const { record, outcome } = await upsertNotification(item, opts)
    if (outcome !== 'suppressed') bus.emit(outcome === 'inserted' ? 'notification:new' : 'notification:updated', record, ['web-ui'], { source })
    return outcome
  } catch (err) {
    log.session.warn(`${source}: the Walnut Health item could not be written`, { host: item.host, error: err instanceof Error ? err.message : String(err) })
    return false
  }
}

/** The condition is over: its items recover. False when the store could not be read. */
export async function recoverHealthItems(keys: string[], source: string): Promise<boolean> {
  try {
    const [{ recoverNotifications }, { bus }] = await Promise.all([import('./store.js'), import('../event-bus.js')])
    const { recovered } = await recoverNotifications(keys)
    for (const record of recovered) bus.emit('notification:updated', record, ['web-ui'], { source })
    return true
  } catch (err) {
    log.session.warn(`${source}: the Walnut Health item could not be recovered`, { keys, error: err instanceof Error ? err.message : String(err) })
    return false
  }
}

/**
 * Conditions that each raise one item and recover it (keyed by the item's recoveryKey). Writes
 * of one key go one at a time, in the order they came: a quick recovery never lands before the
 * failure it recovers. What was told is kept per process; after a restart the first recovery
 * reads the store once.
 */
export function healthConditions(source: string) {
  const told = new Map<string, 'raised' | 'clear'>()
  const queues = new Map<string, Promise<void>>()
  function inTurn(key: string, step: () => Promise<void>): Promise<void> {
    const next = (queues.get(key) ?? Promise.resolve()).then(step)
    queues.set(key, next)
    void next.finally(() => { if (queues.get(key) === next) queues.delete(key) })
    return next
  }
  return {
    /** Raise (or count again) the condition's item. */
    raise(key: string, item: () => Promise<NewNotification | null>): Promise<void> {
      return inTurn(key, async () => {
        // A condition is recovered by its key (recover below), so its item carries it.
        const it = await item()
        if (!it) return // nothing to say of this one after all
        if (await raiseHealthItem({ ...it, recoveryKey: it.recoveryKey ?? key }, source)) told.set(key, 'raised')
      })
    },
    /** The condition is over: its item, if any, recovers. */
    recover(key: string): Promise<void> {
      return inTurn(key, async () => {
        if (told.get(key) === 'clear') return
        if (await recoverHealthItems([key], source)) told.set(key, 'clear')
      })
    },
    /** Drop what this process told for the key: the store showed it out of date (the next recover writes). */
    forget(key: string): void { told.delete(key) },
    /** What this process told for the key (undefined: nothing yet). */
    toldOf: (key: string) => told.get(key),
    /** Every write queued so far (a raise or recover started before the call) has ended, so a test waits on the work, not a clock. */
    async settled(): Promise<void> {
      while (queues.size > 0) await Promise.allSettled([...queues.values()])
    },
    /** Tests only. */
    reset(): void { told.clear(); queues.clear() },
  }
}
