/**
 * A changed answer of a host-judged transcript read as a delta of the answer the leader keeps, both
 * ends (sessions/host-history-answer.ts finds it, sessions/host-history-reads.ts applies it), and the
 * leader's line for a slow read on its host. See host-history-answer.ts `deltas` and `timing`.
 */
import type { SessionHistoryMessage } from '../session-history.js'
import type { HistoryAnswer, HistoryWire, HostAnswerTiming } from './host-history-answer.js'

/** How many of the answer's first rows a delta looks for in the held rows (a sliding window's first row may be cut differently). */
const DELTA_LEAD_SEARCH = 8

/**
 * The answer `e` as a change of the rows of version `base`: the longest run of the held rows it
 * starts with (after at most DELTA_LEAD_SEARCH rows of its own), or null when it has none or the
 * rows it must carry are more than a page.
 */
export function findRowDelta(held: readonly string[], now: readonly string[], rowChars: readonly number[], maxChars: number):
  { lead: number; from: number; keep: number; sent: number } | null {
  if (held.length === 0 || now.length === 0) return null
  const at = new Map<string, number>()
  held.forEach((h, i) => { if (!at.has(h)) at.set(h, i) })
  for (let lead = 0; lead < Math.min(DELTA_LEAD_SEARCH, now.length); lead++) {
    const from = at.get(now[lead]!)
    if (from === undefined) continue
    let keep = 0
    while (from + keep < held.length && lead + keep < now.length && held[from + keep] === now[lead + keep]) keep++
    let sent = 0
    for (let i = 0; i < lead; i++) sent += rowChars[i]!
    for (let i = lead + keep; i < now.length; i++) sent += rowChars[i]!
    return sent <= maxChars ? { lead, from, keep, sent } : null
  }
  return null
}

/** A read on its host this slow logs its steps: the host's read and encoding, the link's part, the pages. */
export const HOST_READ_SLOW_MS = 2_000

/** The steps of one read on its host (logSlowRead): its calls and their time, what the host spent, what kind of answer, its pages. */
export interface ReadSteps { calls: number; firstMs: number; host?: HostAnswerTiming; kind?: string; delta?: number; pages: number; pagesMs: number; again?: string }

/** The rows of a kept answer (a reader's rows, or a value with `messages`), or null for a value that has none. */
function keptRows(value: unknown): SessionHistoryMessage[] | null {
  if (Array.isArray(value)) return value as SessionHistoryMessage[]
  const messages = value && typeof value === 'object' ? (value as { messages?: unknown }).messages : undefined
  return Array.isArray(messages) ? messages as SessionHistoryMessage[] : null
}

/** A delta of the kept answer `held` as the whole answer it stands for, or null when `held` is not the version it changes. */
export function applyDelta(d: Extract<HistoryAnswer, { k: 'delta' }>, held: { version: string; value: unknown } | undefined): Extract<HistoryAnswer, { k: 'full' }> | null {
  const head = d.head
  const base = held && held.version === d.base && head.k !== 'v' ? keptRows(held.value) : null
  if (!base || head.k === 'v' || d.from < 0 || d.keep < 1 || d.from + d.keep > base.length) return null
  const rows = [...(d.lead ?? []), ...base.slice(d.from, d.from + d.keep), ...(d.rows ?? [])]
  const wire: HistoryWire = head.k === 'with' ? { ...head, rows } : { k: 'rows', ...(head.meta ? { meta: head.meta } : {}), rows }
  return { k: 'full', version: d.version, chars: d.chars, wire }
}

/**
 * Which step a slow read on its host waited on (2026-12-08: 22 reads at the 4.5 s request ceiling, no
 * line on either end saying where): the host's read and encoding (`hostReadMs`, `hostEncodeMs`), the rest
 * of the first call (`linkMs`: the ask's way there, the host's queue before it began, the answer's
 * way back), the pages after it, and what moved (`chars` of the whole answer, `sent` of a delta).
 */
export async function logSlowRead(host: string, sid: string, member: string, ms: number, steps: ReadSteps, answer: HistoryAnswer | null, error?: string): Promise<void> {
  const { log } = await import('../../logging/index.js')
  const hostMs = steps.host ? steps.host.readMs + steps.host.encodeMs : undefined
  log.session.info('host history read slow', {
    host, sessionId: sid, member, ms, calls: steps.calls, answer: steps.kind,
    ...(steps.host ? { hostReadMs: steps.host.readMs, hostEncodeMs: steps.host.encodeMs, linkMs: Math.max(0, steps.firstMs - hostMs!) } : { firstCallMs: steps.firstMs }),
    ...(steps.pages ? { pages: steps.pages, pagesMs: steps.pagesMs } : {}),
    ...(answer && 'chars' in answer ? { chars: answer.chars } : {}), ...(steps.delta !== undefined ? { sent: steps.delta } : {}),
    ...(steps.again ? { again: steps.again } : {}), ...(error ? { failed: error, during: steps.pagesMs || steps.pages ? 'pages' : 'ask' } : {}),
  })
}
