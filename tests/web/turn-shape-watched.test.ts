/**
 * Guard: a finished turn reads the same in the view that watched it stream and after a reload.
 * The watched view keeps the turn `open` (SessionChatHistory `watchedReplies`, turn-shape.ts
 * watchedTurn) so the answer keeps the row it streamed in; every row up to the turn's last step must
 * still fold exactly as the reload's `answered` turn folds it, through the one read both use
 * (fold-rows.ts placeRead, which reads the turn by turn-shape.ts turnReadAt) and the one fold rule
 * (fold-rows.ts joinsQuiet). The cases call that real read; the source check ties the chat to it.
 *
 * 2026-12-12 QA: a lead's turn started by a notice; its first reply was sent back by a Stop hook note
 * ("read it now and answer again"), the session read its source and answered again. Live drew the
 * first reply as its own row, a reload folded it into the turn's steps: 7 rows live, 6 after reload.
 * Such a reply stands both ways now (fold-rows.ts wordsAre).
 * Invented garden data.
 *
 * Review r23b-1: `place` also read the watched turn by hand for its before-the-end mark. In a turn
 * an Asked-from list keeps open, that folded a short line before the last step live which showed
 * after a reload (live N rows, reload N+1): the `forced open` cases.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { noActionRows } from '@/utils/turn-end-marker'
import { shapeTurns, turnRows, watchedTurn, type PagedTurnShape } from '@/utils/turn-shape'
import { joinsQuiet, placeRead, wordsAre, type RowRole } from '@/components/sessions/fold-rows'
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

/**
 * Whether each row of the last turn folds, through the chat's own read (placeRead, joinsQuiet).
 * The facts beside the turn are the ones `place` passes a finished turn: not the turn running now,
 * and `forcedOpen` when an Asked-from list hangs off one of its rows (the same both ways).
 */
function folds(rows: Row[], t: PagedTurnShape, forcedOpen: boolean): boolean[] {
  const range = turnRows(t)
  const personAt = range.find((g) => rows[g].role === 'user' && isHistoryUserTurn(rows[g] as Parameters<typeof isHistoryUserTurn>[0]))
  return range.map((g) => {
    const m = rows[g]
    return joinsQuiet(placeRead(t, g, {
      role: roleOf(m),
      labelled: false,
      // Words and the call right after them are the two parts of one message.
      ...(m.role === 'assistant' && !(m.tools?.length) && (m.text ?? '').trim()
        ? { words: wordsAre({ text: m.text!, calls: !!rows[g + 1]?.tools?.length }, new Set()) } : {}),
      forcedOpen,
      personAt,
      liveBeforeEnd: false,
    }))
  })
}

/** Rows of the newest turn up to its last step: what the reader watched and the reload reads alike. */
function liveAndReload(rows: Row[], forcedOpen = false): { live: boolean[]; reload: boolean[]; stepsTo: number; from: number } {
  const shapes = finishedShapes(rows)
  const last = shapes[shapes.length - 1]
  const watched = watchedTurn(last, rows)
  const from = Math.max(last.start, 0)
  const upTo = (watched.watchedStepsTo ?? -1) - from + 1
  return {
    live: folds(rows, watched, forcedOpen).slice(0, upTo),
    reload: folds(rows, last, forcedOpen).slice(0, upTo),
    stepsTo: watched.watchedStepsTo ?? -1,
    from,
  }
}

describe('a watched turn reads as the reload reads it, up to its last step', () => {
  it('QA shape: a notice, a reply a Stop hook sent back, a read, the answer again: the first reply stands both ways', () => {
    const rows = [
      person('Ask the seed tray task why the heap is wet.'), said('Asked.'),
      notice('2 tasks you follow changed.'), said(REPLY), READ_BACK, said('', [{ name: 'task_history' }]), said(AGAIN),
    ]
    const shapes = finishedShapes(rows)
    expect(shapes.map((t) => [t.kind, t.start, t.answer])).toEqual([['answered', 0, 1], ['answered', 2, 6]])
    const { live, reload, stepsTo } = liveAndReload(rows)
    expect(stepsTo).toBe(5)
    // The notice, the note and the read are steps; the sent-back reply is where the model stopped to speak.
    expect(reload).toEqual([true, false, true, true])
    expect(live).toEqual(reload)
  })

  it('a reply sent back and answered again with no call in between: the note is the step', () => {
    const rows = [notice('The rain barrel task finished.'), said(REPLY), READ_BACK, said(AGAIN)]
    const { live, reload, stepsTo } = liveAndReload(rows)
    expect(stepsTo).toBe(2)
    expect(reload).toEqual([true, false, true])
    expect(live).toEqual(reload)
  })

  it('forced open (an Asked-from list hangs off the turn): a short line before the call shows both ways', () => {
    const rows = [person('Is the heap ready to turn?'), said(NARRATION), said('', [{ name: 'Read' }]), said(AGAIN)]
    const { live, reload, stepsTo } = liveAndReload(rows, true)
    expect(stepsTo).toBe(2)
    // his message, the short line, the call: only the call folds.
    expect(reload).toEqual([false, false, true])
    expect(live).toEqual(reload)
  })

  // The class: every kind of row before the last step, in a turn a person started and in one a notice
  // started, read as is and forced open. A new row kind or a new override of the watched read in
  // placeRead fails here until it reads alike.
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
  for (const forcedOpen of [false, true]) {
    for (const [openName, opener] of openers) {
      for (const [a, rowA] of before) {
        for (const [b, rowB] of before) {
          it(`${forcedOpen ? 'forced open: ' : ''}${openName}, then ${a}, then ${b}, a call, the answer`, () => {
            const rows = [opener, rowA, rowB, said('', [{ name: 'Grep' }]), said(AGAIN)]
            const { live, reload } = liveAndReload(rows, forcedOpen)
            expect(live.length).toBe(4)
            expect(live).toEqual(reload)
          })
        }
      }
    }
  }
})

describe('the chat reads a row\'s turn through placeRead only', () => {
  it('SessionChatHistory keeps the watched turn by watchedTurn and reads rows by placeRead, never by hand', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../web/src/components/sessions/SessionChatHistory.tsx'), 'utf8')
    expect(src).toMatch(/watchedTurn\(last, messages\)/)
    // The fold rule is called once, on the shared read.
    expect(src.match(/joinsQuiet\(/g)).toHaveLength(1)
    expect(src).toMatch(/joinsQuiet\(placeRead\(t, g, \{/)
    // A second, hand-made copy of the watched read is how live and reload came apart: the chat
    // never reads a turn's watched steps, its kind or its answer row for the fold itself.
    expect(src).not.toMatch(/watchedStepsTo/)
    expect(src).not.toMatch(/turnReadAt/)
    // The only fact `place` passes for a finished turn's shape is that something keeps it open.
    const call = src.slice(src.indexOf('joinsQuiet(placeRead(t, g, {'), src.indexOf('}));', src.indexOf('joinsQuiet(placeRead(t, g, {')))
    expect(call).not.toMatch(/\.kind\b|\.answer\b/)
    const rows = fs.readFileSync(path.join(__dirname, '../../web/src/components/sessions/fold-rows.ts'), 'utf8')
    expect(rows.slice(rows.indexOf('export function placeRead'))).toMatch(/turnReadAt\(t, g\)/)
  })
})
