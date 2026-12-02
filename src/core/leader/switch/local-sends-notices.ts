/**
 * What the solo send ledger (local-sends.ts) tells the person, as Walnut Health items (never a pop-up): which plugin, which
 * machine, and where to check, never an op id. Each is dismissed the way every Health item is.
 */
import { parsePluginSendOpId } from '../../../lib/plugin-backend-names.js'
import type { NotificationCallPath } from '../../../lib/notification-call-paths.js'
import type { SoloOp } from './local-sends-file.js'

const SOURCE = 'solo-send-ledger'
const CATEGORY = 'Outward sends'
export const BLOCKED_KEY = 'solo-send-ledger-blocked'
export const UNREADABLE_KEY = 'solo-send-ledger-unreadable'

/** The plugin a send belongs to: the one that began it, else the one its op id names. */
export function pluginOfOp(op: Pick<SoloOp, 'id' | 'plugin'>): string {
  return op.plugin ?? parsePluginSendOpId(op.id)?.pluginId ?? 'a plugin'
}

/** A mail plugin (Mail, IMAP Mail) tells the person of an unknown send in its own words. */
export function isMailPlugin(pluginId: string): boolean {
  return pluginId === 'mail' || pluginId.startsWith('mail-')
}

async function nameOf(pluginId: string): Promise<string> {
  try {
    const [{ registry }, { getPluginLifecycleRecords }] = await Promise.all([import('../../integration-registry.js'), import('../../integration-loader.js')])
    const name = getPluginLifecycleRecords(registry).find((r) => r.id === pluginId)?.name
    if (name) return name
  } catch { /* the registry is not up: the id says it */ }
  return pluginId === 'mail' ? 'Mail' : pluginId
}

/** The words for one send left with no known outcome. */
export async function unknownSendWords(op: Pick<SoloOp, 'id' | 'plugin' | 'host'>): Promise<{ title: string; body: string }> {
  const pluginId = pluginOfOp(op)
  const name = await nameOf(pluginId)
  const { hostLabel } = await import('../../notifications/health-items.js')
  // This Walnut's own sends of a plugin it once placed elsewhere name its own machine (`__local__`, outward-send.ts).
  const machine = op.host ? await hostLabel(op.host) : 'another machine'
  if (isMailPlugin(pluginId)) {
    return {
      title: `${name} may not have sent a message from ${machine}`,
      body: `${name} on ${machine} was sending a message when Walnut restarted, and Walnut never learned whether it went out. It will not be sent again. Check the Sent folder of the mail account it was sending from, then dismiss this.`,
    }
  }
  return {
    title: `${name} may not have finished a change from ${machine}`,
    body: `${name} on ${machine} was making a change in an outside service when Walnut restarted, and Walnut never learned whether it went through. It will not be repeated. Check the service itself for that change, then dismiss this.`,
  }
}

/** One Health item per send left with no known outcome, once each. */
export async function tellUnknownSends(ops: ReadonlyArray<Pick<SoloOp, 'id' | 'plugin' | 'host'>>): Promise<void> {
  const { raiseHealthItem } = await import('../../notifications/health-items.js')
  for (const op of ops) {
    const words = await unknownSendWords(op)
    await raiseHealthItem({ kind: 'operation-error', severity: 'warning', ...words, dedupKey: `solo-send-unknown:${op.id}`, category: CATEGORY }, SOURCE, { once: true })
  }
}

/** The ledger's file was damaged and read back as far as it could be. */
export async function tellLedgerRecovered(o: { count: number; fromBackup: boolean; scraped: number }): Promise<void> {
  const { raiseHealthItem } = await import('../../notifications/health-items.js')
  await raiseHealthItem({
    kind: 'operation-error', severity: 'warning', category: CATEGORY,
    title: 'Walnut\'s record of the sends of plugins that ran on another machine was damaged',
    body: `Walnut read it back as far as it could (${o.count} send${o.count === 1 ? '' : 's'}${o.scraped ? `, ${o.scraped} of them with no known outcome` : ''}${o.fromBackup ? ', from the last good copy' : ''}). Nothing it knows of is sent again. A send it had no record of is not known to it: check the Sent folder of your mail accounts, and the outside services your plugins write to, for anything such a plugin sent just before the damage.`,
    dedupKey: `solo-send-ledger-recovered:${Date.now()}`,
  }, SOURCE, { once: true })
}

/** The one call of the button on the blocked item: the person's own click (the route needs it to be the person: plugin-jobs-routes.ts); it is on NOTIFICATION_CALL_PATHS, the only paths a `call` button may run. */
export const RESET_PATH: NotificationCallPath = '/api/plugin-runtime/send-ledger/reset'

/** The ledger's file could not be read at all: no send it counts goes until the person says they checked. */
export async function tellLedgerBlocked(why: string): Promise<void> {
  const { raiseHealthItem } = await import('../../notifications/health-items.js')
  await raiseHealthItem({
    kind: 'operation-error', severity: 'error', category: CATEGORY,
    title: 'Plugins that ran on another machine cannot send until you check one thing',
    body: `Walnut's record of what its plugins sent while one of them ran on another machine is damaged (${why}) and nothing could be read back from it, so it cannot tell a send it already made from a new one: it refuses every send of a plugin that ran on another machine, there or here, rather than risk sending twice. Check the Sent folder of your mail accounts and the outside services your plugins write to, then press "I checked, start again" to start the record again.`,
    dedupKey: BLOCKED_KEY, recoveryKey: BLOCKED_KEY,
    actions: [{ kind: 'call', label: 'I checked, start again', path: RESET_PATH, args: { checked: true } }],
  }, SOURCE)
}

/** The person checked and started the record again. */
export async function tellLedgerReset(): Promise<void> {
  const { recoverHealthItems } = await import('../../notifications/health-items.js')
  await recoverHealthItems([BLOCKED_KEY], SOURCE)
}

let unreadableRaised = false

/** The ledger's file could not be read just now (not damage): a notice with no button, gone once it reads again. */
export async function tellLedgerUnreadable(why: string): Promise<void> {
  const { raiseHealthItem } = await import('../../notifications/health-items.js')
  unreadableRaised = true
  await raiseHealthItem({
    kind: 'operation-error', severity: 'warning', category: CATEGORY,
    title: 'Plugins that ran on another machine cannot send for now',
    body: `Walnut could not read its record of what its plugins sent while they ran on another machine just now (${why}), so it refuses the sends of those plugins, there or here, until it can. It reads the record again at the next send; nothing needs doing unless this stays.`,
    dedupKey: UNREADABLE_KEY, recoveryKey: UNREADABLE_KEY,
  }, SOURCE)
}

/** The ledger's file read again: the notice of a read that failed ends. */
export async function tellLedgerReadable(): Promise<void> {
  if (!unreadableRaised) return
  unreadableRaised = false
  const { recoverHealthItems } = await import('../../notifications/health-items.js')
  await recoverHealthItems([UNREADABLE_KEY], SOURCE)
}
