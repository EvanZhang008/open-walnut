/**
 * `call` buttons of a notification record: the person's own click on a Walnut Health item that Walnut itself wrote
 * ("I checked, start again" for the solo send ledger). A button is only ever run by the server, from the record it stored,
 * so a card that came from another machine can never turn into a POST in the person's name:
 *
 *   - a record imported from elsewhere (a card relayed by the cloud companion) loses its `call` buttons (withoutCallButtons);
 *   - the click goes to POST /api/notifications/<id>/actions/<n>, which runs the button at index n of the record the server
 *     holds, only when the record was written here (no `origin`), the path is on NOTIFICATION_CALL_PATHS, and with the
 *     record's own `args` (nothing of the request but what the target itself asks of its caller).
 */
import { isNotificationCallPath, type NotificationCallPath } from '../../lib/notification-call-paths.js'
import { writtenHere, type NotificationButton, type NotificationRecord } from './store.js'

type CallButton = Extract<NotificationButton, { kind: 'call' }>

/** `actions` without its `call` buttons; undefined when none is left. */
export function withoutCallButtons(actions: unknown): NotificationButton[] | undefined {
  if (!Array.isArray(actions)) return undefined
  const kept = actions.filter((a) => !(a && typeof a === 'object' && (a as { kind?: unknown }).kind === 'call')) as NotificationButton[]
  return kept.length > 0 ? kept : undefined
}

/**
 * A record as a reader that cannot run its `call` buttons sees it: the frozen /api/v1 feed (a v1 client has no word for the kind and no way to
 * run it), and the copy of the leader's feed a companion or a host replica shows (the button is the leader's own, run there).
 */
export function withoutCallsOf<T extends { actions?: unknown }>(n: T): T {
  if (!Array.isArray(n.actions) || !n.actions.some((a) => a && typeof a === 'object' && (a as { kind?: unknown }).kind === 'call')) return n
  const { actions: _own, ...rest } = n
  const kept = withoutCallButtons(n.actions)
  return (kept ? { ...rest, actions: kept } : rest) as T
}

export interface RunnableCall { path: NotificationCallPath; args: Record<string, unknown> }

/** The button at `index` of a record this server wrote, or why it cannot run. */
export function callButtonOf(record: NotificationRecord | undefined, index: number): RunnableCall | { refusal: 'no_notification' | 'no_such_button' | 'not_a_call_button' | 'not_written_here' | 'path_not_allowed' | 'expired' } {
  if (!record) return { refusal: 'no_notification' }
  const button = Number.isInteger(index) && index >= 0 ? record.actions?.[index] : undefined
  if (!button) return { refusal: 'no_such_button' }
  if (button.kind !== 'call') return { refusal: 'not_a_call_button' }
  if (!writtenHere(record)) return { refusal: 'not_written_here' }
  const call = button as CallButton
  if (!isNotificationCallPath(call.path)) return { refusal: 'path_not_allowed' }
  if (typeof call.expiresAt === 'number' && call.expiresAt <= Date.now()) return { refusal: 'expired' }
  const args = call.args && typeof call.args === 'object' && !Array.isArray(call.args) ? call.args : {}
  return { path: call.path, args }
}
