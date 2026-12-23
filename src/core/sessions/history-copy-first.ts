/**
 * The copy a page's open of a host's session may be shown before the host answers, when this side
 * holds it only on disk (after a restart): the kept answer of the very read the open makes
 * (readProviderSessionHistory's readSessionHistory, by its arguments), loaded back and vouched for
 * by its side record (host-history-kept.ts vouchedCopy). The history route answers it as it answers
 * a copy held in memory (`copyHeld`: within COPY_HELD_READ_MS, marked stale and loading), and the
 * page's next ask joins the read for the host's delta. The host read starts first: the copy is
 * loaded beside it (copyMayShow, then historyCopyToShow at the cut).
 *
 * 2026-12-12 on the Mac: production restarts on every deploy (every 30 to 60 minutes on a busy day),
 * and the first open of each session after it waited for its host although its copy was on disk.
 */
import type { SessionRecord } from '../types.js'
import type { ReadHistoryOptions, SessionHistoryMessage } from '../session-history.js'
import { engineCaps } from '../agents/engine-registry.js'

/** The arguments readProviderSessionHistory reads a Claude transcript with (they key its kept answer). */
export function providerHistoryOptions(skipSubagents: boolean, opts?: { maxColdReadBytes?: number }): ReadHistoryOptions {
  return { skipSubagents, ...(opts?.maxColdReadBytes ? { maxColdReadBytes: opts.maxColdReadBytes } : {}) }
}

/**
 * Whether a page's open of readProviderSessionHistory(...) may have a copy to show before its host
 * answers, decided without loading one: a copy in memory the host answered in this run, or a copy on
 * disk whose side record names its version (host-history-kept.ts vouchedOnDisk). The history route
 * then cuts its wait at COPY_HELD_READ_MS and asks historyCopyToShow, which loads the copy beside the
 * host read (the read waits for the same load before it asks): the host is asked at once, never after
 * a load of MBs.
 */
export async function copyMayShow(
  sessionId: string, record: SessionRecord | null | undefined, host: string, skipSubagents: boolean, opts?: { maxColdReadBytes?: number },
): Promise<boolean> {
  const { getCachedSessionHistory } = await import('../session-history.js')
  if ((getCachedSessionHistory(sessionId, host, { confirmed: true })?.length ?? 0) > 0) return true
  // A session rewound in place shows no copy from disk before its host confirmed it (host-history-kept.ts
  // servesWhileAway: the copy may hold the turn taken back), so its open waits for the host, not for a cut.
  if (record?.inPlaceRewinds?.length) return false
  const key = await diskCopyKey(sessionId, record, host, skipSubagents, opts)
  return key !== undefined && (await import('./host-history-kept.js')).vouchedOnDisk(host, key)
}

/** The key of the kept answer the open's read makes, when that read goes to its host (none: a journal session, a read here). */
async function diskCopyKey(
  sessionId: string, record: SessionRecord | null | undefined, host: string, skipSubagents: boolean, opts?: { maxColdReadBytes?: number },
): Promise<string | undefined> {
  if (!record || engineCaps(record.engine).historySource === 'acp-journal') return undefined
  const extra = [providerHistoryOptions(skipSubagents, opts)]
  const { readGoesToHost } = await import('./host-history-reads.js')
  if (!(await readGoesToHost(sessionId, host, extra))) return undefined
  return (await import('./host-history-kept.js')).hostReadKey(sessionId, 'readSessionHistory', extra)
}

/**
 * The rows a page's open of readProviderSessionHistory(sessionId, record, host, skipSubagents, opts)
 * may be shown before its host answers, or undefined. A copy held in memory that the host answered in
 * this run (or this side's own parse), else the kept copy of that very read loaded back from disk,
 * when its side record vouches for it and it was used as lately as a copy in memory is still held
 * (servesWhileAway). None for a journal session, a read that runs here, a session rewound in place
 * (its copy on disk may hold the turn taken back), or a copy refused: a refused copy stays in memory
 * for its read's ask, and every later ask checks it again.
 */
export async function historyCopyToShow(
  sessionId: string, record: SessionRecord | null | undefined, host: string, skipSubagents: boolean, opts?: { maxColdReadBytes?: number },
): Promise<SessionHistoryMessage[] | undefined> {
  const { getCachedSessionHistory } = await import('../session-history.js')
  const held = getCachedSessionHistory(sessionId, host, { confirmed: true })
  if (held && held.length > 0) return held
  const key = await diskCopyKey(sessionId, record, host, skipSubagents, opts)
  if (key === undefined) return undefined
  const { servesWhileAway, vouchedCopy } = await import('./host-history-kept.js')
  const copy = await vouchedCopy(host, sessionId, 'readSessionHistory', key)
  return servesWhileAway(copy) && Array.isArray(copy.value) && copy.value.length > 0 ? copy.value as SessionHistoryMessage[] : undefined
}
