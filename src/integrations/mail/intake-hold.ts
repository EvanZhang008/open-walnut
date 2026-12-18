/**
 * A filter waits for the router: Walnut's own "keep out of the inbox" filter (mail-filter-moves.ts)
 * does not move a new mail out of a folder its router watches until that router decided it (its
 * ledger holds a route for the mail), at most INTAKE_HOLD_MAX_MS from the first hold. The router
 * decides on the copy it was handed, so the move after it loses nothing.
 *
 * Why (2026-12-16/17): a filter rule filed every "[owner/repo] Run failed" GitHub mail into "CI
 * notifications" 1.5 s after it was listed and deleted its cached inbox row. The intake enters an
 * arrival only after the poll's body prefetch, found no row and dropped it; an arrival it did enter
 * could still be dropped by the router's wake (account-intake.ts followOpenArrivals) when the moved
 * copy was not cached yet. 13 of 15 run failure mails in a day never reached the router.
 *
 * Only new mail waits (received in the last NEW_MAIL_MS), and only while the mailbox's router is
 * open and deciding (it decided something in the last ROUTER_DECIDING_MS): a mailbox no router
 * reads, or whose router decides nothing (a new one, one whose session never runs), moves as before,
 * since that router would not take the mail inside the hold anyway. A move the person asked for
 * (mail-filter-moves.ts `byPerson`) never asks the hold.
 */
import { accountRouterState } from '../../core/router/account-intake.js'
import { accountBinding, allAreaItems, readRouterAreas, routerFolders, type RouterAreasFile } from '../../core/router/areas.js'
import { routerKey } from '../../core/router/store.js'
import type { RouterSource } from '../../core/router/types.js'
import { MAIL_ROUTER_DEFAULT_FOLDERS, watchesFolder } from './router-intake.js'
import type { MailboxRow, MailStore } from './store.js'

/** The longest a filter waits for the router, from the first hold: past the router's 5 minute wake and its turn. */
export const INTAKE_HOLD_MAX_MS = 15 * 60_000
/** How soon a held move is asked about again. */
export const INTAKE_HOLD_RECHECK_MS = 30_000
/** Only mail this new waits: a rule sorting old mail never does. */
export const NEW_MAIL_MS = 24 * 60 * 60_000
/** A router that decided nothing this long is not deciding: no mail waits for it. */
export const ROUTER_DECIDING_MS = 24 * 60 * 60_000

export interface IntakeHoldDeps {
  home: string
  store: Pick<MailStore, 'listMailboxes' | 'messagesByIds'>
  readAreas?: (home: string) => Promise<RouterAreasFile>
  /** The area's ledger rows for these sources, keyed by routerKey; default the router store. */
  routesFor?: (areaId: string, sources: readonly RouterSource[]) => Promise<Map<string, unknown>>
  routerOpen?: (taskId: string) => Promise<boolean>
  /** When the area's router last decided a mail of this account itself; default the router store. */
  routerDecidedAt?: (areaId: string, accountId: string) => Promise<number | undefined>
  now?: () => number
  log?: { info?(message: string, data?: Record<string, unknown>): void }
}

/** Of these queued moves (one account), the message ids whose move waits for the router. */
export type IntakeHold = (accountId: string, moves: ReadonlyArray<{ message_id: string; mailbox_id: string }>) => Promise<Set<string>>

async function defaultRoutesFor(areaId: string, sources: readonly RouterSource[], home: string): Promise<Map<string, unknown>> {
  const { routerStore } = await import('../../core/router/runtime.js')
  return await routerStore(areaId, home).getSources(sources)
}

async function defaultDecidedAt(areaId: string, accountId: string, home: string): Promise<number | undefined> {
  const { routerStore } = await import('../../core/router/runtime.js')
  return await routerStore(areaId, home).latestDecisionAt('mail', accountId)
}

export function createIntakeHold(deps: IntakeHoldDeps): IntakeHold {
  const readAreas = deps.readAreas ?? readRouterAreas
  const now = deps.now ?? Date.now
  const routesFor = deps.routesFor ?? ((areaId: string, sources: readonly RouterSource[]) => defaultRoutesFor(areaId, sources, deps.home))
  const decidedAt = deps.routerDecidedAt ?? ((areaId: string, accountId: string) => defaultDecidedAt(areaId, accountId, deps.home))
  // When each held move was first held: in memory, so a restart holds a move at most once more.
  const firstHeld = new Map<string, number>()
  return async (accountId, moves) => {
    const held = new Set<string>()
    if (moves.length === 0) return held
    const at = now()
    // A hold its move never came back for (its rule went, the mail moved by hand): forgotten well after its limit.
    for (const [key, since] of firstHeld) if (at - since >= 2 * INTAKE_HOLD_MAX_MS) firstHeld.delete(key)
    const file = await readAreas(deps.home)
    // The intake's own rule (account-intake.ts): no open router, nothing will take the mail.
    if (await accountRouterState(file, 'mail', accountId, deps.routerOpen) !== 'open') return held
    const area = file.areas.find((one) => one.id === accountBinding(file, 'mail', accountId)?.areaId)!
    const folders = routerFolders(area, MAIL_ROUTER_DEFAULT_FOLDERS)
    const mailboxes = new Map<string, MailboxRow>((await deps.store.listMailboxes(accountId)).map((one) => [one.mailbox_id, one]))
    const rows = new Map((await deps.store.messagesByIds(accountId, moves.map((one) => one.message_id))).map((row) => [row.message_id, row]))
    const listed = new Map<string, RouterSource>()
    for (const one of allAreaItems(file)) if (one.areaId === area.id && one.source.kind === 'mail' && one.source.account === accountId) listed.set(one.source.message, one.source)
    const waiting: Array<{ id: string; key: string; source?: RouterSource }> = []
    for (const move of moves) {
      const key = `${accountId}\u0000${move.message_id}`
      const row = rows.get(move.message_id)
      const fresh = !!row && at - (row.received_at ?? row.sent_at ?? 0) < NEW_MAIL_MS
      if (!fresh || !watchesFolder(folders, mailboxes.get(move.mailbox_id))) { firstHeld.delete(key); continue }
      waiting.push({ id: move.message_id, key, source: listed.get(move.message_id) })
    }
    if (waiting.length === 0) return held
    // A router deciding nothing would not take the mail inside the hold: the hold would only delay it.
    const decided = await decidedAt(area.id, accountId)
    if (decided === undefined || at - decided >= ROUTER_DECIDING_MS) {
      for (const one of waiting) firstHeld.delete(one.key)
      return held
    }
    const sources = waiting.flatMap((one) => one.source ? [one.source] : [])
    const routes = sources.length ? await routesFor(area.id, sources) : new Map<string, unknown>()
    let released = 0
    for (const one of waiting) {
      // Decided: the router has its route, the move loses nothing.
      if (one.source && routes.has(routerKey(one.source))) { firstHeld.delete(one.key); continue }
      const since = firstHeld.get(one.key) ?? at
      if (at - since >= INTAKE_HOLD_MAX_MS) { firstHeld.delete(one.key); released += 1; continue }
      firstHeld.set(one.key, since)
      held.add(one.id)
    }
    if (released > 0) deps.log?.info?.('mail filter moves new mail its router has not decided after the wait', { accountId, count: released })
    return held
  }
}
