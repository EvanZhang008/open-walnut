/**
 * This host's rows pass what an older leader's or companion's link takes in one frame (channel.ts
 * rows over the cap): the host refuses that reader and closes the link, so the reader's copy of
 * this host's sessions stands still until it is updated to read rows in parts. ONE Walnut Health
 * item per role (`rows-over-cap:<role>`), raised at each refusal with the numbers (or the one row
 * no part can carry), recovered at each rows send to that role that goes, so an item kept from
 * before a restart of this host clears too. Nothing here throws, and nothing waits for it.
 */
import type { NewNotification } from '../notifications/store.js'
import { healthConditions } from '../notifications/health-items.js'
import type { RowsOverCap } from './channel.js'

const conditions = healthConditions('rows-over-cap')

export function rowsCapHealthKey(role: RowsOverCap['role']): string {
  return `rows-over-cap:${role}`
}

function itemOf(over: RowsOverCap): NewNotification {
  const who = over.role === 'leader' ? 'the Walnut that leads this host' : 'the companion'
  const mb = (n: number): string => `${(n / (1024 * 1024)).toFixed(1)} MB`
  return {
    kind: 'operation-error',
    severity: 'warning',
    title: `This host's sessions cannot reach ${who}`,
    body: over.sessionId !== undefined
      ? `One session's row on this host, ${over.sessionId}, is ${mb(over.bytes)}, past the ${mb(over.capBytes)} ${who} takes in one frame. No build sends a row in pieces, so ${who}'s copy of this host's sessions does not move while that row is there. Delete that session in Walnut: the host removes its row at the next link, and the rest of its sessions go at the try after it. The next try is in ${Math.round(over.holdMs / 1000)} s.`
      : `This host's ${over.rows} sessions make ${mb(over.bytes)}, past the ${mb(over.capBytes)} ${who} takes in one frame, and it runs an older build that does not take them in parts. Its copy of this host's sessions does not move until it is updated; once it is, it links at once. Otherwise the next try is in ${Math.round(over.holdMs / 1000)} s.`,
    detail: `session channel rows over the cap: role ${over.role}, ${over.rows} rows, ${over.bytes} bytes, cap ${over.capBytes} bytes${over.sessionId !== undefined ? `, one row (${over.sessionId})` : ''}`,
    dedupKey: rowsCapHealthKey(over.role),
    recoveryKey: rowsCapHealthKey(over.role),
    category: 'Sessions',
  }
}

/** HostChannelOptions.onRowsCap: raised with the numbers, or recovered (null). */
export function noteRowsCap(role: RowsOverCap['role'], over: RowsOverCap | null): void {
  if (over) void conditions.raise(rowsCapHealthKey(role), async () => itemOf(over)).catch(() => {})
  else void conditions.recover(rowsCapHealthKey(role)).catch(() => {})
}

/** Tests only. */
export function _resetRowsCapHealthForTesting(): void {
  conditions.reset()
}
