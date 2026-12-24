/**
 * Stream→archive convergence sentinel (P3-lite of the reliability plan).
 *
 * The one invariant that matters at a turn boundary: every assistant message
 * the user WATCHED stream (identified by its API `msg_…` id, threaded through
 * the whole pipeline by the ACP-dialect work) must exist in the persisted
 * canonical history shortly after the turn ends. A streamed-but-never-persisted
 * id is the "reply visible while streaming, gone when done" class
 * (inc-1783357192826) caught at the moment it happens instead of via a user
 * report hours later.
 *
 * Direction matters: we only check streamed ⊆ persisted. The reverse
 * (persisted id never streamed) is normal — replayed turns, mid-turn
 * reconnects, and subagent output all persist without streaming through this
 * client's buffer.
 *
 * Only TEXT ids are checked. Thinking is frequently redacted from persisted
 * history by design (see promote-blocks.thinkingMsgIds), so its absence is not
 * a defect.
 *
 * The parse we compare against may be a WINDOW, not the whole file: a transcript
 * over DaemonFileReader's byte ceiling degrades to its last 4 MiB
 * (readSessionHistory → readSessionHistoryTailWindow), and one long agentic turn
 * easily writes more than that (tool results included). Treating that window as
 * the full persisted set flagged every id written before the window started as
 * "missing" — 6/59 on a 42 MB remote session, 13/19 on a 155 MB local one, all
 * of them verifiably in the file a few MB before the window. The window is a
 * SUFFIX of the file and the CLI appends in stream order, so presence inside it
 * is monotonic: once one streamed id is in the window, every id streamed after
 * it must be too. Ids before that first hit are unverifiable from the window
 * (counted, not flagged); ids from it onward are checked exactly as before.
 *
 * A turn the person takes back is not a loss. An in-place rewind (sessions/session-rewind.ts)
 * leaves the turns after its point out of the history on purpose, so a rewind made within the
 * check's delay of a turn's end had both reads miss the whole turn and raised the error card
 * (2026-12-24, a walk that went back right after an answer). The check counts the session's
 * in-place rewinds when the turn ends, and again once a read finds something missing: one more
 * since the turn ended, and what is missing proves nothing. It knows only that the session went
 * back, not which turns that took: a turn really lost just before a rewind is excused with it.
 * Known gap: a host's row reaches the leader in batches, rows before events, so after a stall the
 * rewind can be in the count taken at the turn's end, and the card is still raised.
 */

import { log } from '../../logging/index.js'
import { trackInFlight } from '../../utils/in-flight.js'
import { isCardOnlyReply } from '../../lib/card-only-reply.js'

/** Streamed text msgIds that have no persisted twin. */
export interface ConvergenceDiff {
  /** Ids streamed to the client but absent from persisted history. */
  missing: string[]
  /** How many streamed ids were checked (0 = nothing to verify, vacuously converged). */
  checked: number
  /**
   * Streamed ids written BEFORE a windowed parse's first line, in stream order
   * ahead of the first id the window holds — the window cannot say whether they
   * persisted. Always 0 for a full parse. Reported, never flagged.
   */
  unverifiable: number
}

export interface DiffOptions {
  /** The persisted set came from a bounded tail window (isWindowedHistory). */
  windowed?: boolean
}

/**
 * Pure comparison: which streamed text ids never made it into persisted
 * history? `persistedMsgIds` is the id set of the current history parse —
 * position within it is irrelevant (a /compact may reorder/renumber freely;
 * only id PRESENCE matters, which is the whole point of stable ids).
 *
 * `streamedTextMsgIds` must be in STREAM order (the stream buffer's block order)
 * for the windowed rule to hold: with `windowed`, ids ahead of the first one the
 * window holds are unverifiable rather than missing. A window holding NONE of
 * them is still a full loss: the turn's LAST text is the newest thing in the
 * file when the turn ends, so 15 s later it cannot sit outside the last 4 MiB.
 */
export function diffStreamedVsPersisted(
  streamedTextMsgIds: readonly string[],
  persistedMsgIds: ReadonlySet<string>,
  opts?: DiffOptions,
): ConvergenceDiff {
  const unique = [...new Set(streamedTextMsgIds)]
  let from = 0
  if (opts?.windowed) {
    const firstHit = unique.findIndex((id) => persistedMsgIds.has(id))
    if (firstHit > 0) from = firstHit
  }
  const missing: string[] = []
  for (let i = from; i < unique.length; i++) {
    if (!persistedMsgIds.has(unique[i])) missing.push(unique[i])
  }
  return { missing, checked: unique.length - from, unverifiable: from }
}

/** A stream buffer block as far as the sentinel reads it (web/session-stream-buffer.ts). */
export interface StreamedBlockLike {
  type: string
  msgId?: string
  parentToolUseId?: string
  content?: string
}

/**
 * Which streamed text ids, in stream order, persisted history can be asked about: every
 * main-lane text id except a reply the parser draws no row for by design.
 *
 * - A subagent's text: its transcript is a file of its own (0b253ffe).
 * - A reply of only thread card lines (lib/card-only-reply.ts, the parser's own rule): its id is
 *   in the transcript but never a row, so checking it raised "lost" on every turn that ended on
 *   its card (2026-12-12: 65 warnings and 2 user alarms in two days, all in the transcript). A
 *   reply that also called a tool is a row and stays checked (the buffer stamps a tool call with
 *   its message's msgId; one without would be skipped here, a missed check, never a false alarm).
 *   One with thinking is skipped even though the parser keeps a row for it when the thinking
 *   persisted: thinking is often redacted from the file (then there is no row, and checking it
 *   would bring this false alarm back), and a card-only reply has no words the user watched
 *   stream, which is the loss this sentinel exists for.
 * - A message whose streamed text is only white space: the parser drops a message with no text
 *   and no tool.
 * - A reply sent back for its language is not here at all: the buffer drops it
 *   (dropSentBackReply) before the turn's result.
 *
 * A new kind of reply the parser leaves out must be left out here too:
 * tests/core/observability/stream-convergence-rowless-replies.test.ts parses each one.
 */
export function streamedTextIdsToCheck(blocks: readonly StreamedBlockLike[]): string[] {
  const textOf = new Map<string, string>()
  const withTool = new Set<string>()
  for (const b of blocks) {
    if (!b.msgId || b.parentToolUseId) continue
    if (b.type === 'text') {
      const had = textOf.get(b.msgId)
      textOf.set(b.msgId, had === undefined ? (b.content ?? '') : `${had}\n${b.content ?? ''}`)
    } else if (b.type === 'tool_call') withTool.add(b.msgId)
  }
  return [...textOf].flatMap(([id, text]) => {
    if (withTool.has(id)) return [id]
    const words = text.trim()
    // No words (the parser drops a message with no text and no tool) or only card lines.
    return !words || isCardOnlyReply(words) ? [] : [id]
  })
}

/** Delay before the check runs: covers the archive flush after `result` plus a
 *  slow remote (SSH) history read. A turn's messages not persisted after this
 *  long is a defect, not lag. */
const CHECK_DELAY_MS = 15_000
/**
 * A whole turn missing on the first look is read AGAIN this much later before
 * anything reaches the user. The one full-loss alarm on record (2026-09-29, 1/1)
 * named a message that is in the file today: the CLI wrote it late and the
 * file was later rewritten around it. A loss that is real is still a loss a
 * minute later; a write that was merely late is not.
 */
const CONFIRM_DELAY_MS = 60_000
/** Per-session incident dedupe window — a flapping session opens ONE case file. */
const INCIDENT_DEDUPE_MS = 30 * 60_000

const lastIncidentAt = new Map<string, number>()

/**
 * Arm a one-shot convergence check for a just-finished turn. Called from the
 * server's session:result path with the text ids captured from the stream
 * buffer BEFORE clearSoon wipes it. Fire-and-forget: never throws, never
 * blocks the turn pipeline; an unreadable history (SSH down, daemon timeout)
 * skips silently rather than false-alarming.
 *
 * What reaches the USER (an error card with "Ask AI to fix") is only a whole
 * turn missing from history on two reads a minute apart. Everything else is a
 * `warn` log line plus a case file in the incident store: 13 alarms in the four
 * days before this policy were 0 real losses (12 the window class above, 1 a
 * late write), and each one cost a notification and an AI session.
 */
export function armStreamConvergenceCheck(sessionId: string, streamedTextMsgIds: string[]): void {
  if (streamedTextMsgIds.length === 0) return
  scheduleCheck(sessionId, streamedTextMsgIds, CHECK_DELAY_MS, false, inPlaceRewindsOf(sessionId))
}

/**
 * How many times the session has gone back in place so far. Asked when a turn ends, as a promise so
 * that arming never waits; undefined when its row could not be read (then no check is ended early).
 */
function inPlaceRewindsOf(sessionId: string): Promise<number | undefined> {
  return import('../session-tracker.js')
    .then(({ getSessionByClaudeId }) => getSessionByClaudeId(sessionId))
    .then((record) => record?.inPlaceRewinds?.length ?? 0, () => undefined)
}

/** Has the session gone back in place since the count taken at the turn's end? Unknown counts as no. */
async function wentBackSince(sessionId: string, rewindsAtTurnEnd: Promise<number | undefined>): Promise<boolean> {
  const before = await rewindsAtTurnEnd
  if (before === undefined) return false
  const now = await inPlaceRewindsOf(sessionId)
  return now !== undefined && now > before
}

/** Checks whose timer fired and whose read and judgement are still running. */
const runningChecks = new Set<Promise<void>>()

function scheduleCheck(
  sessionId: string, streamedTextMsgIds: string[], delayMs: number, confirming: boolean,
  rewindsAtTurnEnd: Promise<number | undefined>,
): void {
  const timer = setTimeout(() => {
    const check = runCheck(sessionId, streamedTextMsgIds, confirming, rewindsAtTurnEnd).catch((err) => {
      log.obs.warn('stream-convergence check failed', {
        sessionId, error: err instanceof Error ? err.message : String(err),
      })
    })
    trackInFlight(runningChecks, check)
  }, delayMs)
  timer.unref?.()
}

/** Tests only: resolves once every check whose timer has fired so far has finished. */
export function _settleStreamConvergenceChecksForTesting(): Promise<void> {
  return Promise.all([...runningChecks]).then(() => undefined)
}

async function runCheck(
  sessionId: string, streamedTextMsgIds: string[], confirming: boolean,
  rewindsAtTurnEnd: Promise<number | undefined>,
): Promise<void> {
  const { getSessionByClaudeId } = await import('../session-tracker.js')
  const record = await getSessionByClaudeId(sessionId)
  if (!record) return // session archived/deleted since — nothing to verify against

  const { readSessionHistory, isWindowedHistory } = await import('../session-history.js')
  let messages
  try {
    // skipSubagents: only main-thread text ids are checked (the server drops
    // subagent-lane ids before arming), and it is the shape the UI reads, so
    // this read shares the UI's cache, its in-flight read and its append-only
    // read. Without it every finished turn read the whole transcript again 15 s
    // later: 45 of 92 full reads (541 of 737 MB) in 2.7 h on 2026-10-26.
    messages = await readSessionHistory(sessionId, record.cwd, record.host, undefined, { skipSubagents: true })
  } catch {
    return // history unreadable (SSH down / daemon timeout) — skip, don't false-alarm
  }
  if (!messages || messages.length === 0) return // empty parse ≠ proof of loss

  const persisted = new Set<string>()
  for (const m of messages) {
    if (m.msgId) persisted.add(m.msgId)
  }
  // Ask about the exact array we were handed: a whale transcript's parse is a
  // bounded tail window, and only the ids inside it can be judged (see header).
  const windowed = isWindowedHistory(messages)
  const diff = diffStreamedVsPersisted(streamedTextMsgIds, persisted, { windowed })
  if (diff.missing.length === 0) {
    if (confirming) {
      // The first look missed the whole turn; a minute later every id is there.
      log.obs.info('stream-convergence: converged on the second read (late write, not a loss)', {
        sessionId, checked: diff.checked, windowed,
      })
    } else {
      log.obs.debug('stream-convergence: converged', {
        sessionId, checked: diff.checked, windowed, unverifiable: diff.unverifiable,
      })
    }
    return
  }

  // The session went back in place since this turn ended, so what is missing proves nothing (see
  // the header). Asked here, after the read, so that a rewind made while the read ran counts too.
  if (await wentBackSince(sessionId, rewindsAtTurnEnd)) {
    log.obs.info('stream-convergence: the session went back since this turn ended, so what is missing proves nothing', {
      sessionId, missing: diff.missing.length, checked: diff.checked, confirming,
    })
    return
  }

  const detail = {
    sessionId,
    missing: diff.missing,
    checked: diff.checked,
    unverifiable: diff.unverifiable,
    windowed,
    persistedCount: persisted.size,
    host: record.host ?? '__local__',
  }
  // The whole turn vanishing is the P0 class; a partial miss has only ever been
  // a parse edge. Only the former can become a user-facing card, and only once
  // a second read has confirmed it (see armStreamConvergenceCheck).
  const fullLoss = diff.missing.length === diff.checked
  if (!fullLoss) {
    log.obs.warn('stream-convergence: streamed message(s) missing from persisted history (partial, case file only)', detail)
  } else if (!confirming) {
    log.obs.warn('stream-convergence: whole turn missing from persisted history — re-reading before alarming', detail)
    scheduleCheck(sessionId, streamedTextMsgIds, CONFIRM_DELAY_MS, true, rewindsAtTurnEnd)
    return
  } else {
    // `error` is what the log bridge turns into the notification card.
    log.obs.error('stream-convergence VIOLATION: streamed message(s) missing from persisted history', detail)
  }

  const now = Date.now()
  const last = lastIncidentAt.get(sessionId) ?? 0
  if (now - last < INCIDENT_DEDUPE_MS) return
  lastIncidentAt.set(sessionId, now)

  try {
    const { createIncident } = await import('./incidents.js')
    await createIncident({
      sessionId,
      taskId: record.taskId,
      trigger: 'invariant',
      label: 'stream-convergence',
      summary: `${diff.missing.length}/${diff.checked} streamed message(s) never persisted (${fullLoss ? 'full turn lost' : 'partial'})`,
      severity: fullLoss ? 'error' : 'warn',
    })
  } catch (err) {
    log.obs.warn('stream-convergence: incident creation failed', {
      sessionId, error: err instanceof Error ? err.message : String(err),
    })
  }
}
