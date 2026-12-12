/**
 * The copy a page's open of a host's session may be shown before the host answers, when this side
 * holds it only on disk (after a restart): the kept answer of the very read the open makes
 * (readProviderSessionHistory's readSessionHistory, by its arguments), loaded back and vouched for
 * by its side record (host-history-kept.ts vouchedCopy). The history route then answers it as it
 * answers a copy held in memory (`copyHeld`: within COPY_HELD_READ_MS, marked stale and loading),
 * and the page's next ask joins the read for the host's delta.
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
 * The rows a page's open of readProviderSessionHistory(sessionId, record, host, skipSubagents, opts)
 * may be shown before its host answers, or undefined. A copy held in memory that the host answered in
 * this run (or this side's own parse), else the kept copy of that very read loaded back from disk,
 * when its side record vouches for it and it was used as lately as a copy in memory is still held
 * (servesWhileAway). None for a journal session, a read that runs here, or a copy refused: a refused
 * copy stays in memory for its read's ask, and every later ask checks it again.
 */
export async function historyCopyToShow(
  sessionId: string, record: SessionRecord | null | undefined, host: string, skipSubagents: boolean, opts?: { maxColdReadBytes?: number },
): Promise<SessionHistoryMessage[] | undefined> {
  const { getCachedSessionHistory } = await import('../session-history.js')
  const held = getCachedSessionHistory(sessionId, host, { confirmed: true })
  if (held && held.length > 0) return held
  if (!record || engineCaps(record.engine).historySource === 'acp-journal') return undefined
  const extra = [providerHistoryOptions(skipSubagents, opts)]
  const { readGoesToHost } = await import('./host-history-reads.js')
  if (!(await readGoesToHost(sessionId, host, extra))) return undefined
  const { hostReadKey, servesWhileAway, vouchedCopy } = await import('./host-history-kept.js')
  const copy = await vouchedCopy(host, sessionId, 'readSessionHistory', hostReadKey(sessionId, 'readSessionHistory', extra))
  return servesWhileAway(copy) && Array.isArray(copy.value) && copy.value.length > 0 ? copy.value as SessionHistoryMessage[] : undefined
}
