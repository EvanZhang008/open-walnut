/**
 * A card part's words go only to the thread it names (2026-12-16, a lead's own threads, shape only:
 * his message M on thread Y waited; the next reply held two parts, for X1 and X2, none for Y; the words
 * of a reply row were stored as M's answer on Y). M gets an answer only from a part that names Y (or a
 * merge line into Y), never from a part naming another thread. Text outside every part (after the last
 * line) may still answer M (review of the fix): Y's line with no words of its own takes it (the line
 * first, the answer below), and on a thread no line names the answered check may file it, judged. A
 * reply whose words all sit in other threads' parts leaves M unanswered, and the reminder asks for its line.
 *
 * Every door that files an answer under his message is listed here with the case that holds it to the
 * rule; a new module that writes answers fails the ratchet until it is listed with its case. The turn
 * end's chat read and part filing run in tests/e2e/reply-card-other-threads-answer.test.ts; the answered
 * check never runs there (no status answer is stored), so its door is held by answerOfRow's cases and
 * the unpairedOf case below, and run whole by tests/core/org/thread-answered-verdict.test.ts. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { cardOpenLine, cardTagLine, readCardTags } from '../../../src/lib/card-tag.js'
import { splitInternalLines } from '../../../src/lib/internal-lines.js'
import { byMessage, heldBackAnswers, partAnswers } from '../../../src/core/org/reply-part-answers.js'
import type { QueuedLine, QueuedLines } from '../../../src/core/org/reply-queued.js'
import { answerOfRow, answersFromRows, type AnswerRow } from '../../../src/core/org/thread-answer-rows.js'
import { emptyThreads, fileMessage, setAnswers, updateThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { setCardStream } from '../../../src/core/org/card-stream-switch.js'
import { partsFromTurn } from '../../../src/core/org/reply-card-earlier.js'
import { unpairedOf } from '../../../src/core/org/turn-unpaired.js'
import { cardReadNow } from '../../../src/core/org/card-read-now.js'

const ROOT = path.resolve(__dirname, '../../..')
const at = (min: number) => new Date(Date.UTC(2026, 11, 16, 0, min)).toISOString()
const BY = 'task:lead-1' as const
const SAW = () => true
const TURN = { after: at(20), upTo: at(37) }
const M = 'and does the compost need water in a dry spell?'
const X1_WORDS = 'The seed order is in.'
const X2_WORDS = 'The fence posts are set a third deep.'
const j = (...l: string[]) => l.join('\n')

/** X1, X2 and Y, each with an answered question, then M on Y in this turn. */
function threeThreads(): { f: ThreadsFile; x1: string; x2: string; y: string; m: string } {
  let f = emptyThreads('lead-1')
  const ids: string[] = []
  for (const [k, q] of ['which seeds this spring?', 'how deep do the fence posts go?', 'when is the compost turned?'].entries()) {
    f = fileMessage(f, { text: q, via: 'chat', at: at(k * 2) }).file
    const t = f.threads[f.threads.length - 1]
    ids.push(t.id)
    f = setAnswers(f, new Map([[t.messages[0].id, { text: 'Answered then.', at: at(k * 2 + 1) }]])).file
  }
  const [x1, x2, y] = ids
  f = fileMessage(f, { text: M, via: 'chat', threadId: y, at: at(23) }).file
  const m = f.threads.find((t) => t.id === y)!.messages.at(-1)!.id
  return { f, x1, x2, y, m }
}
const mOf = (f: ThreadsFile, y: string, m: string) => f.threads.find((t) => t.id === y)!.messages.find((x) => x.id === m)!
const open = (t: string, w: string) => j(cardOpenLine(t), w, cardTagLine(t, 'answered'))
const plain = (t: string, w: string) => j(w, cardTagLine(t, 'answered'))
const SHAPES = [{ name: 'opening lines', line: open }, { name: 'plain lines', line: plain }] as const

const switches = (on: boolean, stream = on) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on); setCardStream(stream) }
beforeEach(() => switches(true))
afterEach(() => switches(false))

describe('the part door (reply-part-answers.ts): each part only on its own thread', () => {
  for (const { name, line } of SHAPES) {
    it(`${name}: parts for X1 and X2 file nothing under M on Y`, () => {
      const { f, x1, x2, y, m } = threeThreads()
      const cards = readCardTags(j(line(x1, X1_WORDS), line(x2, X2_WORDS)), { reply: true }).cards
      const parts = partAnswers(f, cards, SAW, TURN, TURN.upTo)
      expect(parts.some((p) => p.thread === y || p.messages.includes(m))).toBe(false)
      // M is still queued on Y at the turn's end: the held-back door files only the lines' own threads too.
      const row: QueuedLine = { id: 'qm-row-y', sid: 'sess-1', text: M, at: at(23), sentBy: 'person', taken: true } as QueuedLine
      const queued: QueuedLines = new Map([[y, [row]]])
      expect(heldBackAnswers(f, cards, new Set(), queued, TURN, TURN.upTo).some((p) => p.thread === y)).toBe(false)
      expect(mOf(setAnswers(f, byMessage(parts)).file, y, m).answer).toBeUndefined()
    })
  }

  it('a part that names Y is M\'s answer (the rule\'s other half)', () => {
    const { f, x1, y, m } = threeThreads()
    const cards = readCardTags(j(open(x1, X1_WORDS), open(y, 'Yes, once a week in a dry spell.')), { reply: true }).cards
    expect(mOf(setAnswers(f, byMessage(partAnswers(f, cards, SAW, TURN, TURN.upTo))).file, y, m).answer?.text).toBe('Yes, once a week in a dry spell.')
  })
})

describe('text outside every part (review of the fix): it may still answer M, never a part of another thread', () => {
  const BELOW = 'Yes, once a week.'
  /** The turn's end: the lines of the reply, each with no words of its own given the turn's (reply-card-earlier.ts), filed as parts. */
  const filed = (f: ThreadsFile, reply: string) => {
    const cards = partsFromTurn(readCardTags(reply, cardReadNow(true)).cards, [reply], f)
    return setAnswers(f, byMessage(partAnswers(f, cards, SAW, TURN, TURN.upTo))).file
  }
  for (const stream of [true, false]) {
    it(`stream ${stream ? 'on' : 'off'}: Y's line first, the answer below it: M on Y is answered with those words`, () => {
      switches(true, stream)
      const { f, y, m } = threeThreads()
      expect(mOf(filed(f, j(cardTagLine(y, 'answered'), '', BELOW)), y, m).answer).toMatchObject({ text: BELOW, part: true })
    })
  }

  it('Y\'s line first, then X1\'s part, then words below the last line: Y takes only those, never X1\'s', () => {
    const { f, x1, y, m } = threeThreads()
    const next = filed(f, j(cardTagLine(y, 'answered'), plain(x1, X1_WORDS), BELOW))
    expect(mOf(next, y, m).answer?.text).toBe(BELOW)
  })

  it('two lines with no words of their own: whose the words below are cannot be told, so neither takes them', () => {
    const { f, x2, y, m } = threeThreads()
    const next = filed(f, j(cardTagLine(x2, 'answered'), cardTagLine(y, 'answered'), BELOW))
    expect(mOf(next, y, m).answer).toBeUndefined()
  })

  it('no words below the last line: M stays unanswered, as for X1 and X2 alone', () => {
    const { f, x1, y, m } = threeThreads()
    // Y's line first (a line stacked right under X1's part would share it: card-tag.ts partsOf).
    expect(mOf(filed(f, j(cardTagLine(y, 'answered'), plain(x1, X1_WORDS))), y, m).answer).toBeUndefined()
  })

  // Item 2: the answered check's text (ReplyTurn.unpaired) on a reply of end lines only, the switch rule turnNamesThreads uses.
  for (const stream of [true, false]) {
    it(`stream ${stream ? 'on' : 'off'}: Y's progress and line, then M's answer below: the check may file the words below only`, () => {
      switches(true, stream)
      const reply = j('The compost is turning, halfway through.', cardTagLine('th-cccccccccccc', 'working'), '', BELOW)
      expect(unpairedOf({ reply })).toBe(BELOW)
      expect(unpairedOf({ reply, replies: [j(X1_WORDS, cardTagLine('th-aaaaaaaaaaaa')), reply] })).toBe(BELOW)
      // Every word inside a part: nothing the check may file; no line at all: read whole as before (undefined).
      expect(unpairedOf({ reply: j(plain('th-aaaaaaaaaaaa', X1_WORDS), plain('th-bbbbbbbbbbbb', X2_WORDS)) })).toBe('')
      expect(unpairedOf({ reply: BELOW })).toBeUndefined()
      // The chat's read files none of it whole.
      const r = [row('user', M, 23), row('assistant', reply, 37)]
      expect(answerOfRow(r, 1)).toBeNull()
    })
  }

  it('switch off: no text outside is read, as before', () => {
    switches(false)
    expect(unpairedOf({ reply: j(cardTagLine('th-cccccccccccc', 'working'), BELOW) })).toBeUndefined()
  })
})

/** A transcript row as a rich read gives it: an assistant row's hidden lines apart. */
function row(role: string, text: string, min: number): AnswerRow {
  const h = role === 'assistant' ? splitInternalLines(text) : { text }
  return { role, text: h.text, timestamp: at(min), ...(h.hidden ? { hidden: h.hidden } : {}) }
}

describe('the chat\'s read (thread-answers.ts) and the answered check (thread-answered-check.ts): answerOfRow', () => {
  const his = { id: 'tm-m', at: at(23), text: M, via: 'chat' as const }
  const UNTIL = { wholeUntil: at(50) }
  for (const { name, line } of SHAPES) {
    for (const stream of [true, false]) {
      for (const rows of [1, 2]) {
        it(`${name}, stream ${stream ? 'on' : 'off'}, ${rows} row(s): no reply row is M's answer`, () => {
          switches(true, stream)
          const r = rows === 1
            ? [row('user', M, 23), row('assistant', j(line('th-aaaaaaaaaaaa', X1_WORDS), line('th-bbbbbbbbbbbb', X2_WORDS)), 37)]
            : [row('user', M, 23), row('assistant', line('th-aaaaaaaaaaaa', X1_WORDS), 30), row('assistant', line('th-bbbbbbbbbbbb', X2_WORDS), 37)]
          // The answered check files answerOfRow of the turn's last reply row (or the text outside every pair).
          expect(answerOfRow(r, r.length - 1)).toBeNull()
          expect(answersFromRows([his], r, UNTIL).size).toBe(0)
          // Known to be on Y, M still takes nothing of X1's and X2's words.
          expect(answersFromRows([his], r, { ...UNTIL, threadOf: new Map([[his.id, 'th-cccccccccccc']]) }).size).toBe(0)
        })
      }
    }
  }

  // The rule's other half for the chat's read (2026-12-16, a host's turns whose parts its leader could
  // not file): a reply whose only line names Y holds no other thread's words, so it is M's answer.
  const Y = 'th-cccccccccccc'
  it('a plain line naming Y alone: the reply is M\'s answer once M is known to be on Y, never when it is not', () => {
    const r = [row('user', M, 23), row('assistant', plain(Y, 'Yes, once a week.'), 37)]
    expect(answersFromRows([his], r, { ...UNTIL, threadOf: new Map([[his.id, Y]]) }).get(his.id)?.text).toBe('Yes, once a week.')
    expect(answerOfRow(r, 1, Y)?.text).toBe('Yes, once a week.')
    expect(answerOfRow(r, 1)).toBeNull()
    expect(answerOfRow(r, 1, 'th-aaaaaaaaaaaa')).toBeNull()
    // A merge line on Y: where its words land is the part door's call, never the chat's read.
    const merged = [row('user', M, 23), row('assistant', j('Yes, once a week.', `<walnut-card thread="${Y}" merge="th-aaaaaaaaaaaa"/>`), 37)]
    expect(answerOfRow(merged, 1, Y)).toBeNull()
  })

  it('lines naming Y and X1: none of it is M\'s whole answer, on Y or not', () => {
    const r = [row('user', M, 23), row('assistant', j(plain('th-aaaaaaaaaaaa', X1_WORDS), plain(Y, 'Yes, once a week.')), 37)]
    expect(answersFromRows([his], r, { ...UNTIL, threadOf: new Map([[his.id, Y]]) }).size).toBe(0)
    expect(answerOfRow(r, 1, Y)).toBeNull()
  })
})

describe('a node\'s thread_update (threads-model.ts updateThread): a summary on X2 is X2\'s', () => {
  it('leaves M on Y unanswered', () => {
    const { f, x2, y, m } = threeThreads()
    const next = updateThread(f, x2, { state: 'answered', reply: X2_WORDS }, BY, at(37), undefined, { line: true }).file
    expect(mOf(next, y, m).answer).toBeUndefined()
  })
})

/**
 * Every module that writes an answer under his message, and what holds it to the rule. A new one
 * fails here: give it a case above (or say why it never moves words between threads).
 */
const DOORS: Record<string, string> = {
  'src/core/org/thread-answer-write.ts': 'the write itself (setAnswers, fileAnswer): files what a door hands it, by message id',
  'src/core/org/threads-store.ts': 'the store\'s locked write of answers (setThreadAnswers): every door below goes through it',
  'src/core/org/threads-model.ts': 'updateThread: a summary answers only the thread written (case above)',
  'src/core/org/reply-part-answers.ts': 'the part door (cases above)',
  'src/core/org/thread-answers.ts': 'the chat\'s read, through answerOfRow (cases above)',
  'src/core/org/thread-answered-check.ts': 'the answered check, through answerOfRow and the text outside every part (unpairedOf case above; run whole with a judge in thread-answered-verdict.test.ts)',
  'src/core/org/thread-handed-settle.ts': 'a hand-off\'s result fills holding words on the same thread, never words of another thread',
}

describe('every door that files an answer is listed', () => {
  it('no module writes answers without a case here', () => {
    const found: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`
        if (e.isDirectory()) walk(rel)
        else if (/\.(ts|tsx)$/.test(e.name) && /\b(setThreadAnswers|setAnswers|fileAnswer)\(/.test(fs.readFileSync(path.join(ROOT, rel), 'utf8'))) found.push(rel)
      }
    }
    walk('src')
    walk('web/src')
    expect(found.sort()).toEqual(Object.keys(DOORS).sort())
  })
})
