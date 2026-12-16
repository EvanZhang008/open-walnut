/**
 * Session record self-heal — rebuild a lost sessions.sqlite row from the
 * canonical JSONL that still exists on disk.
 *
 * WHY THIS EXISTS (inc-2026-08-10, "Untitled session"): a session's SQLite
 * record can be lost while its canonical transcript survives — observed for
 * three 2026-07-14 sessions whose JSONLs are intact under ~/.claude/projects
 * but whose rows are absent from sessions.sqlite (same-day neighbors kept
 * theirs; the reaper archive has no trace, so this was record loss, not
 * retention). A missing record poisons every metadata consumer at once:
 *   - GET /api/sessions/:id → 404 → the panel header settles into
 *     "Untitled session" while /history (which globs the JSONL directly)
 *     still returns the full conversation — the confusing split the user saw.
 *   - processNext() → "No active session found" → any queued message for the
 *     session is stranded pending FOREVER and retried on every server boot
 *     (observed: one message stuck for 27 days, failing on every startup).
 *
 * The transcript is the durable source of truth, so when a lookup misses and
 * the JSONL exists, rebuild a minimal 'stopped' record from its evidence
 * instead of failing. Deliberately NARROW:
 *   - Only fires where this Walnut holds evidence it owned the session: a
 *     delivery of a message its own queue holds for it (processNext). Never on
 *     a read: GET /api/sessions/:id used to rebuild from any transcript on disk,
 *     and one agent's script that looked up 2998 transcript ids (2026-11-16)
 *     minted 129 records, 111 for Walnut's own helper calls and 18 for other
 *     Walnut servers' sessions and probes, which share ~/.claude/projects. The
 *     callers are pinned by tests/core/sessions/session-record-recovery-guard.test.ts.
 *   - Never inside getSessionByClaudeId: hot paths (status snapshots, health
 *     scans) must not pay a disk probe per miss.
 *   - Local-only probe: without a record there is no host to route a remote
 *     find to; every known loss case is local. A remote session's record loss
 *     still 404s (recovering it would require asking every configured host).
 *   - In-flight dedup + a short negative cache so a retried delivery can't
 *     stampede the disk or the write lock.
 */

import { withoutCredentials } from '../credential-text.js'
import { log } from '../../logging/index.js'
import type { SessionRecord } from '../types.js'

/** JSONLs smaller than this are noise (an aborted spawn), not worth reviving. */
const MIN_JSONL_BYTES = 256

/** Negative-result cache TTL — the panel polls every 500ms on 404; one probe
 *  per window is plenty. */
const NEGATIVE_TTL_MS = 60_000

/**
 * The evidence comes from the head and the tail of the transcript, never the
 * whole file: the first user line carries cwd, title and the start time, the
 * last lines the end time. A missing record is asked for by every session panel
 * that opens before its row is written, so the old whole-file read (fs.find
 * with the 30 s default, then the entire JSONL over the socket and a JSON.parse
 * per line on the event loop) ran on the hot path of opening a new session;
 * GET /api/sessions/:id maxed at 29.9 s on the live server, exactly that timeout.
 */
const HEAD_BYTES = 256 * 1024
/**
 * A first user line that carries pictures (image blocks, about 0.2 to 1 MB each
 * after Claude Code downsizes them) is longer than the head: read on to this many
 * bytes once, only when the head held no user line whole (a line carries at
 * most 6 MB of pictures, 8 MB as base64: user-line-images-core.ts).
 */
const LONG_HEAD_BYTES = 8 * 1024 * 1024
const TAIL_BYTES = 64 * 1024
const FIND_TIMEOUT_MS = 5_000

const negativeCache = new Map<string, number>()
const inflight = new Map<string, Promise<SessionRecord | null>>()

/** Extract recovery evidence from canonical JSONL content. */
export function extractRecoveryEvidence(content: string, tail?: string): {
  cwd?: string
  firstUserText?: string
  firstTimestamp?: string
  lastTimestamp?: string
  /** Lines seen; a lower bound when `tail` is given (the middle was not read). */
  messageCount: number
} {
  let cwd: string | undefined
  let firstUserText: string | undefined
  let firstTimestamp: string | undefined
  let lastTimestamp: string | undefined
  let messageCount = 0
  // A window cut mid-line yields one unparsable fragment at each cut; skipped.
  const lines = tail === undefined ? content.split('\n') : [...content.split('\n'), ...tail.split('\n')]
  for (const line of lines) {
    if (!line) continue
    let parsed: Record<string, unknown>
    try { parsed = JSON.parse(line) } catch { continue }
    const type = parsed.type as string | undefined
    const ts = typeof parsed.timestamp === 'string' ? parsed.timestamp : undefined
    if (ts) {
      if (!firstTimestamp) firstTimestamp = ts
      lastTimestamp = ts
    }
    if ((type === 'user' || type === 'human') && !cwd && typeof parsed.cwd === 'string') {
      cwd = parsed.cwd
    }
    if (type === 'user' || type === 'assistant') {
      messageCount++
      if (type === 'user' && !firstUserText && parsed.subtype !== 'walnut-injected' && !parsed.isMeta) {
        const msg = parsed.message as Record<string, unknown> | undefined
        const content = msg?.content
        if (typeof content === 'string') {
          firstUserText = content
        } else if (Array.isArray(content)) {
          const textBlock = content.find(
            (b: Record<string, unknown>) => b?.type === 'text' && typeof b.text === 'string',
          ) as { text: string } | undefined
          if (textBlock) firstUserText = textBlock.text
        }
      }
    }
  }
  return { cwd, firstUserText, firstTimestamp, lastTimestamp, messageCount }
}

/** Derive a human title from the first real user message (same spirit as the
 *  live session title: short prefix of what the user asked). */
function deriveTitle(firstUserText: string | undefined): string | undefined {
  if (!firstUserText) return undefined
  // A code or a password never names the session (credential-text.ts).
  const flat = withoutCredentials(firstUserText).replace(/\s+/g, ' ').trim()
  if (!flat) return undefined
  return flat.length > 80 ? flat.slice(0, 80) + '…' : flat
}

/**
 * Attempt to rebuild a lost session record from the local canonical JSONL.
 * Returns the recovered record, or null when there is no transcript evidence
 * (genuine 404). Never throws — recovery is best-effort by design.
 */
export async function recoverSessionRecordFromJsonl(
  sessionId: string,
): Promise<SessionRecord | null> {
  // The id lands in fs.find patterns and log lines — refuse anything odd.
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(sessionId)) return null

  const cachedAt = negativeCache.get(sessionId)
  if (cachedAt && Date.now() - cachedAt < NEGATIVE_TTL_MS) return null

  const existing = inflight.get(sessionId)
  if (existing) return existing

  const run = (async (): Promise<SessionRecord | null> => {
    try {
      // Re-check under the dedup guard: a concurrent recovery may have won.
      const [{ getSessionByClaudeId, importSessionRecord }, { ownRowHostKey }] = await Promise.all([import('../session-tracker.js'), import('../session-db.js')])
      const already = await getSessionByClaudeId(sessionId)
      if (already) return already

      const [{ DaemonFileReader }, { thisMachineReadHost }] = await Promise.all([import('../daemon-file-reader.js'), import('./session-row-owner.js')])
      // This machine's files: on a host replica by its own key, as '__local__' is refused there.
      const reader = new DaemonFileReader(thisMachineReadHost())
      const jsonlPath = await reader.findSessionPath(sessionId, FIND_TIMEOUT_MS)
      const size = jsonlPath ? (await reader.stat(jsonlPath))?.size : undefined
      if (!jsonlPath || size === undefined || size < MIN_JSONL_BYTES) {
        negativeCache.set(sessionId, Date.now())
        return null
      }
      const head = await reader.readRangeBytes(jsonlPath, 0, Math.min(size, HEAD_BYTES))
      // Read on in 1 MB windows (the reader's frame size) to the end of a long first line.
      if (head && size > HEAD_BYTES && extractRecoveryEvidence(head.buf.toString('utf-8')).cwd === undefined) {
        const parts = [head.buf]
        let at = head.buf.length
        while (at < Math.min(size, LONG_HEAD_BYTES)) {
          const more = await reader.readRangeBytes(jsonlPath, at, Math.min(1024 * 1024, Math.min(size, LONG_HEAD_BYTES) - at))
          if (!more || more.buf.length === 0) break
          parts.push(more.buf)
          at += more.buf.length
          if (more.buf.includes(10)) break
        }
        head.buf = Buffer.concat(parts)
      }
      if (!head) {
        negativeCache.set(sessionId, Date.now())
        return null
      }
      let tail: string | undefined
      if (size > head.buf.length) {
        const tailStart = Math.max(head.buf.length, size - TAIL_BYTES)
        tail = (await reader.readRangeBytes(jsonlPath, tailStart, size - tailStart))?.buf.toString('utf-8')
      }
      const found = { path: jsonlPath, bytesRead: head.buf.length + (tail?.length ?? 0), size }

      const evidence = extractRecoveryEvidence(head.buf.toString('utf-8'), tail)
      // A transcript with zero conversational lines is not a session worth
      // reviving (e.g. a bare queue-operation stub).
      if (evidence.messageCount === 0) {
        negativeCache.set(sessionId, Date.now())
        return null
      }

      // importSessionRecord is the exact primitive for this: a 'stopped'
      // interactive record with caller-supplied timestamps (so the recovered
      // row sorts where the session actually lived, not at "now"). cwd comes
      // only from the JSONL's own field — the encoded project dir name is
      // lossy; without it readSessionHistory still globs/finds the file.
      const record = await importSessionRecord({
        claudeSessionId: sessionId,
        taskId: '', // the task link was part of the lost row
        project: '',
        cwd: evidence.cwd,
        // On a host that runs its sessions the transcript is its own, so the row is too: host = its key,
        // judge 'host' (importSessionRecord's bornJudge, as the host port's createSessionRecord). Null elsewhere.
        ...(ownRowHostKey() ? { host: ownRowHostKey()! } : {}),
        title: deriveTitle(evidence.firstUserText),
        startedAt: evidence.firstTimestamp,
        lastActiveAt: evidence.lastTimestamp,
        messageCount: evidence.messageCount,
      })
      log.session.warn('session record self-healed from canonical JSONL', {
        sessionId,
        jsonlPath: found.path,
        fileBytes: found.size,
        bytesRead: found.bytesRead,
        messageCount: evidence.messageCount,
        cwd: evidence.cwd,
        firstSeen: evidence.firstTimestamp,
        lastSeen: evidence.lastTimestamp,
      })
      return record
    } catch (err) {
      log.session.warn('session record recovery failed', {
        sessionId,
        error: err instanceof Error ? err.message : String(err),
      })
      negativeCache.set(sessionId, Date.now())
      return null
    } finally {
      inflight.delete(sessionId)
    }
  })()

  inflight.set(sessionId, run)
  return run
}

export function _resetSessionRecordRecoveryForTesting(): void {
  negativeCache.clear()
  inflight.clear()
}
