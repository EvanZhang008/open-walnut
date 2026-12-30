/**
 * The transcript sweep (session-projection.ts exportSessionTranscripts) and the stopped sessions
 * whose host Walnut does not dial: turned off (a sleeping pod's row is), waiting for a yes, or no
 * longer in Settings.
 *
 * Such a session's read fails before anything is tried, and the sweep used to try it again every
 * minute: each failure took one of the few re-freezes a sweep makes, so ten sessions on sleeping
 * pods would have kept every older session on a host that answers from being rebuilt. So a read
 * that failed is not made again while its host is refused for the same reason. It is still made
 * once: the kept copy of a deleted pod, or the kept answer of a session its host judges, may serve
 * it. A host that is dialled again, a new reason or a later end is a new try, and so is
 * RETRY_MS: the failure may have been this machine's own (a full disk, a slow first load).
 */
import { getConfig } from '../config-manager.js'
import { refusalOf, type HostRefusal } from '../hosts/link.js'

interface SweepRow { id: string; host: string; last_active_at: string }

const MAX = 5_000
/** How long a failed read stands with nothing else changed. */
export const RETRY_MS = 30 * 60_000
/** sid → the end and the refusal its read failed under, and when. */
const failedFor = new Map<string, { key: string; at: number }>()

export interface RefusedHosts {
  /** Its read failed already, and nothing that could change that has. */
  waits(row: SweepRow): boolean
  /** Its read failed: with its host refused, no more until that changes. */
  failed(row: SweepRow): void
}

/** The refusals of these sessions' hosts as Settings has them now, for one sweep. */
export async function refusedHosts(rows: readonly SweepRow[]): Promise<RefusedHosts> {
  const byHost = new Map<string, HostRefusal | null>()
  try {
    const config = await getConfig()
    for (const host of new Set(rows.map((r) => r.host))) byHost.set(host, await refusalOf(host, config))
  } catch { byHost.clear() /* unread: no host is known to be refused, every read is made */ }
  const keyOf = (row: SweepRow): string | null => {
    const why = byHost.get(row.host)
    return why ? `${row.last_active_at} ${why}` : null
  }
  return {
    waits: (row) => {
      const key = keyOf(row)
      const last = failedFor.get(row.id)
      return key !== null && last?.key === key && Date.now() - last.at < RETRY_MS
    },
    failed: (row) => {
      const key = keyOf(row)
      if (key === null) return void failedFor.delete(row.id)
      if (failedFor.size >= MAX) failedFor.clear()
      failedFor.set(row.id, { key, at: Date.now() })
    },
  }
}
