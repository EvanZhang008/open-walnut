/**
 * The only API paths a notification's `call` button may name. A `call` button is a POST the person makes by pressing a
 * Walnut Health item's button ("I checked, start again"); it is stored in Walnut's own record and run by the SERVER
 * (POST /api/notifications/<id>/actions/<n>, core/notifications/call-buttons.ts), never by a client posting a path it
 * read from a record. The list is the one copy: the server refuses a path not on it, a card relayed from another machine
 * loses its `call` buttons, and the console draws only buttons that name one of these.
 */
export const NOTIFICATION_CALL_PATHS = ['/api/plugin-runtime/send-ledger/reset'] as const

export type NotificationCallPath = (typeof NOTIFICATION_CALL_PATHS)[number]

export function isNotificationCallPath(path: unknown): path is NotificationCallPath {
  return typeof path === 'string' && (NOTIFICATION_CALL_PATHS as readonly string[]).includes(path)
}
