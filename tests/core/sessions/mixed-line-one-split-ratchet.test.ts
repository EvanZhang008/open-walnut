/**
 * Ratchet: a reader that treats a user line as the person's reads his part through the one split
 * (core/sessions/his-rows-own.ts splitHisLine, on transcript-sent-by.ts personTextOf), never the whole
 * line (2026-12-17 and 12-18 audits: Walnut's notices ride his message, and the CLI joins lines
 * written while a turn runs, so 52% of his lines in one day's sample also held Walnut's words; rows
 * read sentBy person showed a notice as his text). Walnut cannot keep them apart at the write: the
 * CLI joins pending lines itself. The boundary is exact, though: every word of Walnut's is in an
 * envelope (sessions/send-frame.ts), so the split finds it.
 *
 * A unit (a top-level function or const) that decides a line is his (sentBy "person", the transcript's
 * sender rule) and reads its text is a member: it must apply the split in that unit, or be listed in
 * ALLOWED_UNITS with why its text is not handed on as his words. A new member fails here.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p, out) } else if (/\.tsx?$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(p)
  }
  return out
}

/** Code only: comments name the rule in prose. */
function code(file: string): string {
  return fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
}

/** It decides a line is the person's. */
const DECIDES_HIS = /\bsentBy\s*[!=]==\s*['"]person['"]|\btranscriptSentBy\(|\bisHistoryUserTurn\(/
/** It reads the line's text. */
const READS_TEXT = /\.(?:text|message)\b(?!\s*\()/
/** It reads his part through the one split (or a reader built on it). */
const SPLITS = /\b(?:personTextOf|splitHisLine|personLinesOwn|hisRowsOwn|typedUserText|hisWordsInRow|userWordsOf)\(|\.personText\b/

const UNIT_START = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\b|^(?:export\s+)?const\s+\w+\s*=|^\w+Router\.\w+\(|^\w+\.(?:get|post|put|patch|delete|use)\(|^\s{2}(?!(?:if|for|while|switch|catch|return|else|await|try)\b)(?:(?:private|public|protected|static|async)\s+)*\w+\s*\([^)]*\)\s*(?::[^{\n]+)?\{\s*$/m

/** Each unit that decides a line is his and reads its text with no split in it: `<file> :: <first line>`. */
function unsplitUnits(file: string, src: string): string[] {
  const starts = [0, ...[...src.matchAll(new RegExp(UNIT_START.source, 'gm'))].map((m) => m.index!), src.length]
  const out: string[] = []
  for (let i = 0; i + 1 < starts.length; i++) {
    const unit = src.slice(starts[i], starts[i + 1])
    if (DECIDES_HIS.test(unit) && READS_TEXT.test(unit) && !SPLITS.test(unit)) out.push(`${path.relative(ROOT, file)} :: ${unit.trim().split('\n')[0]!.trim().slice(0, 100)}`)
  }
  return out
}

/** Units that decide a line is his and read its text, but hand no text on as his words; each says why. */
const ALLOWED_UNITS: Record<string, string> = {
  // The sender rule itself.
  "src/lib/history-turn-window.ts :: export function isHistoryUserTurn(message: HistoryTurnRow): boolean {": 'the rule that a row starts a turn of his; it reads the text to decide, and hands none on',
  "src/core/sessions/transcript-sent-by.ts :: export function transcriptSentBy(row: { role: string; text: string; injected?: boolean; agentOrigin?": 'the sender rule itself; his part is personTextOf, in the same file',
  "src/core/sessions/line-taken.ts :: export function bringsReport(row: { message: string; sentBy?: 'person' | 'agent' }): boolean {": 'whether a line brings a task\'s report: none of his does; it hands no text on',
  'src/core/history-reactions.ts :: function hisRow(rows: readonly ReactedRow[], r: { no?: number; sent: boolean }, isChild: (i: number)': 'answers which row an emoji goes on, by its place; hands no text on',
  // Where a line is written: the readers above split it.
  'src/core/session-message-queue.ts :: export async function enqueueMessage(': 'writes the row, in its edited words when an edit came first; hands no text on as his',
  'src/core/session-message-queue.ts :: export async function editMessage(': 'rewrites the row in place: whose row it is decides what an envelope in it means (queue-edit-frame.ts); hands no text on as his',
  'src/core/sessions/queued-change.ts :: export async function editQueued(sessionId: string, messageId: string, text: string, caller: RowCall': 'rewrites the row in place, or asks whether it reads so already; hands no text on as his',
  'src/core/session-message-queue.ts :: export async function sendMessageToSession(': 'writes the line (person-words-first.ts composeLine puts Walnut\'s notes after his words); every reader splits it',
  'src/core/session-message-queue.ts :: export async function markProcessing(': 'orders the rows that go out as one line, his first; hands no text on as his',
  'src/core/session-message-queue.ts :: export async function markNextProcessing(sessionId: string): Promise<QueuedMessage[]> {': 'takes the next rows to deliver; hands no text on as his',
  'src/core/sessions/handed-holds.ts :: export async function queueLinesOnHost(sid: string, lines: readonly QueuedLine[], source: string): P': 'forwards the leader\'s queue rows to a host\'s queue as they are, their sender kept',
  'src/providers/claude-code-session.ts :: private clearCancelledLine(uuid: string, rows: QueuedMessage[], markers: LineMarker[] | undefined): ': 'queue bookkeeping of a cancelled line; hands no text on as his',
  'src/core/session-queue-lines.ts :: export async function removeTaken(sessionId: string, ids: string[], opts?: { ran?: boolean; rows?: Q': 'takes rows out of the queue, or leaves a cancelled one parked in place, whole; the sender only says whose removal it was, and the text is read for Walnut\'s own notice',
  'src/providers/stopped-rows.ts :: export async function setStoppedRowsAside(sessionId: string, ids: readonly string[]): Promise<{ park': 'gives the person\'s own row back to their composer with what they sent (asSent), which the page shows; the sender says whose row it is',
  // The send's own words, before Walnut composes its notes into the line.
  'src/core/hints/hint-send.ts :: async function reportAsksOf(record: HintRecord | null | undefined, task: Task | undefined, opts: Hin': 'reads which questions of the report wait on him; the sender says whose send it is, and no text is read or handed on',
  'src/core/hints/hint-send.ts :: async function captureThread(record: HintRecord | null | undefined, task: Task | undefined, message:': 'files the send\'s own message, read before any note is composed into the line',
  'src/core/hints/hint-send.ts :: async function captureUserAsk(record: HintRecord | null | undefined, task: Task | undefined, message': 'files the send\'s own message as his ask, read before any note is composed into the line',
  'src/core/hints/hint-send.ts :: async function hintedSendInScope(': 'prepareHintedSend\'s own work: prepares the send\'s own message; notes are composed after (session-message-queue.ts sendMessageToSession)',
  // Owed lines kept for a resend: split where they are handed on.
  "src/core/sessions/safeguard-stop.ts :: export function resendNoteText(fromName: string, toName: string, count: number, category: string | u": 'imports nothing by design (light readers take it): its one caller hands it rows split by personLinesOwn (safeguard-switch.ts)',
  'src/core/sessions/safeguard-stop.ts :: export function carryNoteText(rows: ReadonlyArray<OwedWords>): string {': 'imports nothing by design: its one caller hands it rows split by personLinesOwn (safeguard-switch.ts)',
  // Whether a view has rows to draw: no text handed on.
  "src/web/routes/sessions.ts :: sessionsRouter.get('/:sessionId/history', async (req: Request, res: Response, next: NextFunction) =>": 'counts turns for the window it answers; the rows go to the chat, which folds Walnut\'s notes (history-walnut-riders.ts)',
  'src/providers/history-ready-core.ts :: export function isReadableView(rows: readonly SessionHistoryMessage[]): boolean {': 'whether a view has a readable row; hands no text on',
  'web/src/utils/session-open-latency.ts :: export function hasReadableOpenRows(rows: readonly SessionHistoryMessage[]): boolean {': 'whether the opened chat has a readable row (a timing); hands no text on',
  'web/src/hooks/useSessionSend.ts :: export function queueRowBubble(m: QueueRowWire, draftOrigin?: DraftOrigin): OptimisticMessage | null': 'draws a queued row; queuedRowText folds Walnut\'s notes out of the bubble, as the chat does',
}

const offenders = () => [...walk(path.join(ROOT, 'src')), ...walk(path.join(ROOT, 'web/src'))]
  .filter((f) => !/\.test\.tsx?$/.test(f))
  .flatMap((f) => unsplitUnits(f, code(f)))

describe('a user line read as his goes through the one split', () => {
  it('every unit that reads a line as his applies the split, or says why not', () => {
    expect(offenders().filter((u) => !(u in ALLOWED_UNITS)), 'read his part with splitHisLine (core/sessions/his-rows-own.ts), or list the unit in ALLOWED_UNITS with why').toEqual([])
  })

  it('every ALLOWED_UNITS entry still names a unit the check flags (a stale entry goes)', () => {
    const now = new Set(offenders())
    expect(Object.keys(ALLOWED_UNITS).filter((u) => !now.has(u))).toEqual([])
  })

  it('the check flags a reader that hands the whole line on as his', () => {
    const planted = "export function quoteHim(r) {\n  return r.sentBy === 'person' ? `the user said: ${r.text}` : ''\n}\n"
    expect(unsplitUnits(path.join(ROOT, 'src/x.ts'), planted)).toEqual(['src/x.ts :: export function quoteHim(r) {'])
    const split = "export function quoteHim(r) {\n  return r.sentBy === 'person' ? `the user said: ${splitHisLine(r.text).his}` : ''\n}\n"
    expect(unsplitUnits(path.join(ROOT, 'src/x.ts'), split)).toEqual([])
  })
})
