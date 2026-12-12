/**
 * Guard: a finished turn reads the same in the view that watched it stream and after a reload.
 * The watched view keeps the turn `open` (SessionChatHistory `watchedReplies`, turn-shape.ts
 * watchedTurn) so the answer keeps the row it streamed in; every row up to the turn's last step must
 * still fold exactly as the reload's `answered` turn folds it, through the one read both use
 * (turn-shape.ts turnReadAt) and the one fold rule (fold-rows.ts joinsQuiet).
 *
 * 2026-12-12 QA: a lead's turn started by a notice; its first reply was sent back by a Stop hook note
 * ("read it now and answer again"), the session read its source and answered again. Live drew the
 * first reply as its own row, a reload folded it into the turn's steps: 7 rows live, 6 after reload.
 * Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { noActionRows } from '@/utils/turn-end-marker'
import { shapeTurns, turnReadAt, watchedTurn, type PagedTurnShape } from '@/utils/turn-shape'
import { isNarration, joinsQuiet, type RowRole } from '@/components/sessions/fold-rows'
import { isHistorySentRow, isHistoryUserTurn } from '../../src/lib/history-turn-window.js'
import { buildWalnutMessage } from '../../src/core/peers/walnut-message-tag.js'

type Row = Parameters<typeof shapeTurns>[0][number]

const person = (text: string): Row => ({ role: 'user', text })
const notice = (body: string): Row => ({ role: 'user', text: buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut', outcome: 'status' }, body }) })
const said = (text: string, tools?: { name: string }[]): Row => ({ role: 'assistant', text, ...(tools ? { tools } : {}) })
const stopNote = (why: string): Row => ({ role: 'user', text: `Stop hook feedback:\n${why}`, injected: true })
const REPLY = 'The compost heap is too wet to turn this week:\n\n- add dry leaves first\n- turn it on Saturday\n- check the smell again on Monday'
const AGAIN = 'I read the heap log again: it is still too wet.\n\n- add dry leaves first\n- turn it on Saturday'
const NARRATION = 'Checking the heap log.'
const READ_BACK = stopNote('Walnut readback: your reply says it did not check what it passes on. Read it now and answer again. Asked once.')

function finishedShapes(rows: Row[]): PagedTurnShape[] {
  const clean = noActionRows(rows, false, undefined, undefined, isHistorySentRow, isHistoryUserTurn)
  return shapeTurns(rows, { isSent: isHistorySentRow, isPerson: isHistoryUserTurn, isCleanNoAction: (i) => clean.has(i), streaming: false })
}

/** The chat's role of a row (SessionChatHistory msgKindOf, the part the cases use): words and his own message are read, the rest are steps. */
const roleOf = (m: Row): RowRole => (m.role === 'assistant' && (m.tools?.length ?? 0) === 0 && (m.text ?? '').trim() ? 'reads'
  : m.role === 'user' && isHistoryUserTurn(m as Parameters<typeof isHistoryUserTurn>[0]) ? 'reads' : 'step')

/** Whether each row of the last turn folds, as SessionChatHistory's `place` reads it. */
function folds(rows: Row[], t: PagedTurnShape): boolean[] {
  const range = t.rows ?? Array.from({ length: t.end - Math.max(t.start, 0) }, (_, k) => Math.max(t.start, 0) + k)
  const personAt = range.find((g) => rows[g].role === 'user' && isHistoryUserTurn(rows[g] as Parameters<typeof isHistoryUserTurn>[0]))
  return range.map((g) => {
    const read = turnReadAt(t, g)
    const m = rows[g]
    return joinsQuiet({
      role: roleOf(m),
      turn: read.turn,
      personStart: t.byPerson && g === t.start,
      labelled: false,
      beforeAnswer: read.beforeAnswer,
      afterPerson: personAt !== undefined && g >= personAt,
      narration: m.role === 'assistant' && !(m.tools?.length) && isNarration(m.text ?? ''),
      beforeEnd: t.watchedStepsTo !== undefined && g <= t.watchedStepsTo,
    })
  })
}

/** Rows of the newest turn up to its last step: what the reader watched and the reload reads alike. */
function liveAndReload(rows: Row[]): { live: boolean[]; reload: boolean[]; stepsTo: number; from: number } {
  const shapes = finishedShapes(rows)
  const last = shapes[shapes.length - 1]
  const watched = watchedTurn(last, rows)
  const from = Math.max(last.start, 0)
  const upTo = (watched.watchedStepsTo ?? -1) - from + 1
  return { live: folds(rows, watched).slice(0, upTo), reload: folds(rows, last).slice(0, upTo), stepsTo: watched.watchedStepsTo ?? -1, from }
}

describe('a watched turn reads as the reload reads it, up to its last step', () => {
  it('QA shape: a notice, a reply a Stop hook sent back, a read, the answer again: the first reply folds both ways', () => {
    const rows = [
      person('Ask the seed tray task why the heap is wet.'), said('Asked.'),
      notice('2 tasks you follow changed.'), said(REPLY), READ_BACK, said('', [{ name: 'task_history' }]), said(AGAIN),
    ]
    const shapes = finishedShapes(rows)
    expect(shapes.map((t) => [t.kind, t.start, t.answer])).toEqual([['answered', 0, 1], ['answered', 2, 6]])
    const { live, reload, stepsTo } = liveAndReload(rows)
    expect(stepsTo).toBe(5)
    // notice, the sent-back reply, the note, the read: one fold.
    expect(reload).toEqual([true, true, true, true])
    expect(live).toEqual(reload)
  })

  it('a reply sent back and answered again with no call in between: the note is the step', () => {
    const rows = [notice('The rain barrel task finished.'), said(REPLY), READ_BACK, said(AGAIN)]
    const { live, reload, stepsTo } = liveAndReload(rows)
    expect(stepsTo).toBe(2)
    expect(reload).toEqual([true, true, true])
    expect(live).toEqual(reload)
  })

  // The class: every kind of row before the last step, in a turn a person started and in one a notice
  // started. A new row kind or a new override of the watched read fails here until it reads alike.
  const before: Array<[string, Row]> = [
    ['words with a list', said(REPLY)],
    ['narration', said(NARRATION)],
    ['a call', said('', [{ name: 'Read' }])],
    ['words and a call', said(NARRATION, [{ name: 'Bash' }])],
    ['a Stop hook note', READ_BACK],
  ]
  const openers: Array<[string, Row]> = [
    ['his message', person('Is the heap ready to turn?')],
    ['a notice', notice('The leaf bin task changed.')],
  ]
  for (const [openName, opener] of openers) {
    for (const [a, rowA] of before) {
      for (const [b, rowB] of before) {
        it(`${openName}, then ${a}, then ${b}, a call, the answer`, () => {
          const rows = [opener, rowA, rowB, said('', [{ name: 'Grep' }]), said(AGAIN)]
          const { live, reload } = liveAndReload(rows)
          expect(live.length).toBe(4)
          expect(live).toEqual(reload)
        })
      }
    }
  }
})

describe('the chat reads a row\'s turn through turnReadAt only', () => {
  it('SessionChatHistory keeps the watched turn by watchedTurn and reads rows by turnReadAt, never by hand', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../web/src/components/sessions/SessionChatHistory.tsx'), 'utf8')
    expect(src).toMatch(/watchedTurn\(last, messages\)/)
    expect(src).toMatch(/turnReadAt\(t, g\)/)
    // A second, hand-made copy of either read is how live and reload came apart.
    expect(src).not.toMatch(/watchedStepsTo:\s*stepsTo/)
    expect(src).not.toMatch(/beforeAnswer:\s*!!t && t\.kind === 'answered' && g < t\.answer/)
  })
})
