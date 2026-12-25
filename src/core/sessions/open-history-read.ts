/**
 * The whole read a page's open of a chat makes (GET /api/sessions/:id/history, not a delta): the
 * transcript's newest part, and one window of older rows when that part holds fewer of the main
 * conversation's turns than the page shows. Apart from the route, so that a read made for a chat before
 * it is opened is the very read its open makes.
 */
import type { SessionRecord } from '../types.js'
import { log } from '../../logging/index.js'
import { isHistoryUserTurn, isQuestionTurnRow, questionTurnIds, type HistoryRowIds, type HistoryTurnRow } from '../../lib/history-turn-window.js'
import { engineCaps } from '../agents/engine-registry.js'
import { HISTORY_COLD_TAIL_READ_BYTES } from '../session-history.js'
import { readProviderSessionHistory } from './session-lifecycle.js'

/** A full history read this slow logs its steps ('history read slow'). */
const SLOW_HISTORY_READ_MS = 2_000
/**
 * A tail read this slow says the host link is slow: the older turns of a windowed answer
 * would cost about as much again, inside the read the person waits on. They are left to
 * "Load earlier" (the answer stays windowed). 2026-11-17: a 119 MB session on clouddev,
 * 14.6 s for the tail and 65 s more for the backfill, 60 s before the chat was current.
 */
const BACKFILL_AFTER_SLOW_READ_MS = 3_000

export type OpenHistory = Awaited<ReturnType<typeof readProviderSessionHistory>>

export interface OpenHistoryAsk {
  /** The answer is cut to the page's window: a cold read takes the transcript's last few MB only. */
  tailed: boolean
  /** The main conversation's turns the page shows (0: rows alone, no older window). */
  turns: number
  /** A read nobody waits on: the older window is read however long the first part took. */
  background?: boolean
}

/** The reader's arguments for such a read; they key its kept answer (history-copy-first.ts). */
export const openReadBounds = (tailed: boolean): { maxColdReadBytes: number } | undefined =>
  (tailed ? { maxColdReadBytes: HISTORY_COLD_TAIL_READ_BYTES } : undefined)

export async function readOpenHistory(sessionId: string, record: SessionRecord | null | undefined, ask: OpenHistoryAsk): Promise<OpenHistory> {
  // The turns a window counts are the main conversation's: an Ask here
  // question's turns fold under one row each (history-turn-window.ts).
  const questionIds = questionTurnIds(record?.threadAnchors)
  const isMainTurn = (m: HistoryTurnRow & HistoryRowIds): boolean => isHistoryUserTurn(m) && !isQuestionTurnRow(m, questionIds)
  const readAt = Date.now()
  const history = await readProviderSessionHistory(sessionId, record, record?.host, true, openReadBounds(ask.tailed))
  const readMs = Date.now() - readAt
  const readWindowed = history.windowed
  let backfill: { ms: number; windows: number; messages: number } | { skipped: 'slow-read' } | undefined
  const wantsBackfill = ask.turns > 0 && history.windowed && record
    && engineCaps(record.engine).historySource !== 'acp-journal'
    && history.messages.filter(isMainTurn).length < ask.turns
  if (wantsBackfill && !ask.background && readMs >= BACKFILL_AFTER_SLOW_READ_MS) backfill = { skipped: 'slow-read' }
  else if (wantsBackfill && record) {
    const before = history.messages[0]?.timestamp
    if (before) {
      const { readSessionHistoryBefore } = await import('../session-history-pages.js')
      const backfillAt = Date.now()
      const page = await readSessionHistoryBefore(sessionId, record.cwd, record.host, before,
        // One window: the cold read's own byte budget. 2026-11-16: a 440 MB tool-heavy
        // session's ten turns spanned more than 16 MB, so every page load of its (hidden)
        // column pulled four windows, 5 s on the host link, and still fell short. What is
        // older stays one "Load earlier" away (the answer stays windowed).
        { minMessages: 0, minText: ask.turns, isText: isMainTurn, maxWindows: 1, beforeId: history.messages[0]?.msgId }, history.windowStart)
      backfill = { ms: Date.now() - backfillAt, windows: page?.windowsRead ?? 0, messages: page?.messages.length ?? 0 }
      if (page?.messages.length) {
        const { olderNotHeld } = await import('../history-same-send.js')
        const older = olderNotHeld(page.messages, history.messages)
        history.messages = [...older, ...history.messages]
        if (page.reachedStart) history.windowed = false
      }
    }
  }
  // Which step a slow full read waited on (2026-11-16: 10.5 s with nothing to say
  // where): the read itself, or the older-turns backfill and its windows.
  if (readMs + (backfill && 'ms' in backfill ? backfill.ms : 0) >= SLOW_HISTORY_READ_MS) {
    log.web.info('history read slow', {
      sessionId, host: record?.host ?? '__local__', readMs, windowed: readWindowed, reachedStart: !history.windowed,
      ...(history.windowStart ? { windowStartByte: history.windowStart.byte } : {}),
      ...(backfill ? { backfill } : {}), messages: history.messages.length,
    })
  }
  return history
}
