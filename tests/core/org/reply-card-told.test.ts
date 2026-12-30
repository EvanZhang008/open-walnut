/**
 * Every card line a turn's end did not write is told to its session once (src/core/org/reply-card-told.ts):
 * on its thread's row of the status question when the question lists the thread, else on the
 * session's next message; once per turn end, and the very same mistake at a later turn end in one short
 * line (src/core/org/reply-card-again.ts); an unread line the Stop check sent back is told all the same,
 * short once the session read the check's words, whole when its hook may have timed out at the CLI.
 */
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import { globSync, readFileSync } from 'node:fs'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reply-card-told'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { lineAnswers, LINE_TOLD_TEXTS, lostResultText, readRefusals, refusal, refusalText, resetToldRefusals, tellRefusals, threadIn, type LineRefusal, yieldedQuestionText, yieldedText } from '../../../src/core/org/reply-card-told.js'
import { LATER_WORDS_ON_NO_CARD } from '../../../src/lib/card-merge-line.js'
import { readCardTurn } from '../../../src/lib/card-turn.js'
import { CARD_STOP_LINES } from '../../../src/core/org/reply-card-stop.js'
import { noteStopSent, refusalMark } from '../../../src/core/org/reply-card-again.js'
import { clearRiding, flushRidingForTest, loadRiding, pendingRiding, rideLine, ridingKeys } from '../../../src/core/sessions/status-riding.js'
import { deleteMessage, editMessage, enqueueMessage } from '../../../src/core/session-message-queue.js'
import { markAsks, refusedMark, refusedRowsFor, REFUSED_RULE, resetLineAsks, toldOnRows } from '../../../src/core/sessions/status-thread-asked.js'
import { threadQuestionBlock } from '../../../src/core/sessions/status-threads.js'
import type { CardTag } from '../../../src/lib/card-tag.js'

const SID = 'garden-session'
const TASK = 'garden-task'
const FENCE = 'th-00000000f0'
const SHED = 'th-00000000f1'
const card = (c: Partial<CardTag>): CardTag => ({ thread: FENCE, state: 'answered', ...c }) as CardTag
const END = '2026-11-30T09:00:00.000Z'
const LATER = '2026-11-30T09:05:00.000Z'

beforeEach(async () => {
  clearRiding()
  resetLineAsks()
  resetToldRefusals()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})
afterAll(async () => { clearRiding(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

// Review answer-once r2, M1: the Stop check reads only the turn's last message, so an earlier message's line whose words
// went on no card is told by the turn's end, once; its other errors stay the Stop check's, as before.
describe('what a turn\'s reads tell (readRefusals)', () => {
  const open = `<walnut-card open="${FENCE}"/>`
  const lines = (...l: string[]) => l.join('\n')
  it('an earlier message\'s words on no card are told once; its other errors are not', () => {
    // A working line and a close of one thread refuse both (two plain state lines no longer do: the first is read).
    const lost = lines(open, 'The fence is up.', `<walnut-card thread="${FENCE}" state="working"/>`, `<walnut-card thread="${FENCE}" state="done" needs="nothing"/>`)
    const reads = readCardTurn([lost, lost.replace(FENCE, SHED).replace(FENCE, SHED).replace(FENCE, SHED), 'More.'], { reply: true, mergeCloses: true })
    const told = readRefusals(reads)
    expect(told.map((r) => [r.kind, r.thread])).toEqual([['unread', FENCE], ['unread', SHED]])
    expect(told.every((r) => r.reason.includes('the words above them went on no card'))).toBe(true)
    // The same lost words in the last message: told once, as the last message's.
    expect(readRefusals(readCardTurn([lost, lost], { reply: true, mergeCloses: true })).map((r) => r.thread)).toEqual([FENCE])
    // An earlier message's unknown attribute is the Stop check's to tell, not the turn end's.
    expect(readRefusals(readCardTurn([lines(`<walnut-card thread="${FENCE}" state="answered" colour="red"/>`), 'More.'], { reply: true }))).toEqual([])
  })
  // Review dupline r1, m2: two plain state lines of one thread in an earlier message read one of them (card-merge-line.ts
  // plainLineRead). Only a later line's own words are told lost, and the session is never asked for the read line's again.
  it('an earlier message\'s two plain lines of one thread: nothing told when the later has no words, its own words told when it has', () => {
    const working = `<walnut-card thread="${FENCE}" state="working"/>`
    const answered = `<walnut-card thread="${FENCE}" state="answered"/>`
    // The old input: the later line has no words of its own, the first's are filed; nothing to tell.
    const plain = lines(open, 'The fence is up.', working, answered)
    expect(readRefusals(readCardTurn([plain, 'More.'], { reply: true, mergeCloses: true }))).toEqual([])
    // Its own words above it went on no card: told once, as those words only.
    const worded = lines('The fence is up.', working, 'The gate is hung.', answered)
    const told = readRefusals(readCardTurn([worded, 'More.'], { reply: true, mergeCloses: true }))
    expect(told.map((r) => [r.kind, r.thread])).toEqual([['unread', FENCE]])
    expect(told[0].reason).toBe(`2 card lines name ${FENCE}: the first was read, the later one was not${LATER_WORDS_ON_NO_CARD}`)
    expect(told[0].reason).not.toContain('give them again')
  })
  it('a refused merge says where its words went', () => {
    expect(refusal.merge(card({ merge: SHED }), new Error('his own question'), { on: SHED }).reason).toBe(`his own question; the words above its merge line were filed as ${SHED}'s answer, not ${FENCE}'s`)
    expect(refusal.merge(card({ merge: SHED }), new Error('his own question'), 'nowhere').reason).toContain('filed on no card')
  })
})

describe('a refusal says which line was not written and why', () => {
  it('each kind reads from the one table; a line that could not be read says it in the Stop check\'s words', async () => {
    const needs = card({ state: 'needs', ask: 'Which supplier?' })
    expect(await refusalText(refusal.merge(card({ merge: SHED }), new Error('his own question'))))
      .toBe(LINE_TOLD_TEXTS.merge(FENCE, 'his own question'))
    expect(refusal.merge(card({ merge: SHED }), new Error('x')).key).toBe(`merge:${FENCE}:${SHED}`)
    expect(await refusalText(refusal.needs(needs, new Error('name its user_kind')))).toBe(LINE_TOLD_TEXTS.needs(FENCE, 'name its user_kind'))
    expect(await refusalText(refusal.unread('state is not "finished"', FENCE))).toBe(CARD_STOP_LINES.unread('state is not "finished"'))
    expect(await refusalText(refusal.unnamed('none'))).toBe(LINE_TOLD_TEXTS.unnamed('none'))
    expect(threadIn(`2 card lines name ${FENCE} and only one of them can stand`)).toBe(FENCE)
  })

  it('a line for a closed thread that carried a result says the result is on no card, and how to go on', async () => {
    const why = `${FENCE} is closed: a new ask about it is a new thread, which Walnut files and names to you`
    const lost = refusal.gone(card({ summary: 'Two metres.' }), why, true)
    expect(lost.lostResult).toBe(true)
    expect(await refusalText(lost)).toBe(`${LINE_TOLD_TEXTS.gone(why)} ${lostResultText(FENCE)}`)
    expect(await refusalText(lost)).toContain(`thread_update {"id":"${FENCE}","reopen":true}`)
    // Working on a closed thread, or a thread moved away: nothing was lost.
    expect(refusal.gone(card({ state: 'working' }), why, true).lostResult).toBeUndefined()
    expect(refusal.gone(card({ summary: 'x' }), why, false).lostResult).toBeUndefined()
  })
})

describe('told once', () => {
  it('rides the next message, and the question that lists its thread says it on its row instead', async () => {
    const told = await tellRefusals({ taskId: TASK, sessionId: SID, turnEnd: END, refusals: [refusal.merge(card({ merge: SHED }), new Error('his own question'))] })
    expect(told.map((r) => r.told)).toEqual([true])
    expect(ridingKeys(SID)).toEqual([`card-line:${FENCE}:merge`])
    const rows = refusedRowsFor(TASK, SID)
    expect(rows.get(FENCE)).toBe(LINE_TOLD_TEXTS.merge(FENCE, 'his own question'))
    // Another session's question does not say it.
    expect(refusedRowsFor(TASK, 'other-session').size).toBe(0)
    // The question listed it: it rides no more.
    expect(toldOnRows(TASK, SID, [FENCE])).toEqual([FENCE])
    expect(ridingKeys(SID)).toEqual([])
    expect(refusedRowsFor(TASK, SID).size).toBe(0)
  })

  it('a message told it first: the question says nothing of it', async () => {
    await tellRefusals({ taskId: TASK, sessionId: SID, turnEnd: END, refusals: [refusal.newer(FENCE)] })
    const note = pendingRiding(SID)!
    expect(note.text).toContain(await refusalText(refusal.newer(FENCE)))
    note.markTold()
    expect(refusedRowsFor(TASK, SID).size).toBe(0)
  })

  it('a closed thread, or a line naming no thread, only rides: the question never lists it', async () => {
    const why = `${FENCE} is closed: a new ask about it is a new thread, which Walnut files and names to you`
    await tellRefusals({ taskId: TASK, sessionId: SID, turnEnd: END, refusals: [refusal.gone(card({ summary: 'Two metres.' }), why, true), refusal.unnamed('none')] })
    expect(ridingKeys(SID).sort()).toEqual([`card-line:${FENCE}:gone`, 'card-line:unnamed:none:unnamed'])
    expect(refusedRowsFor(TASK, SID).size).toBe(0)
  })

  it('a line that was written, with something to tell of it, only rides: never "not written" on its thread\'s row, never answered as refused', async () => {
    const notices = [refusal.noUntil(card({ state: 'waiting' }), 'at most 24 h'), refusal.shortUntil(card({ thread: SHED, state: 'waiting', until: '1m' }), 'at least 5 minutes')]
    const wrong = refusal.until(card({ state: 'waiting', until: 'soon' }), new Error('not a time'))
    const told = await tellRefusals({ taskId: TASK, sessionId: SID, turnEnd: END, refusals: notices })
    expect(told.map((r) => r.told)).toContain(true)
    expect(pendingRiding(SID)?.text).toContain('you are woken in at most 24 h')
    expect(refusedRowsFor(TASK, SID).size).toBe(0)
    const answers = lineAnswers([...notices, wrong])
    expect(answers.refused.map((r) => r.reason)).toEqual([wrong.reason])
    expect(answers.notes.map((r) => r.reason)).toEqual(notices.map((r) => r.reason))
  })

  it('the same turn end announced again tells nothing; the same mistake at a later turn end is told again, in one short line', async () => {
    const r = refusal.merge(card({ merge: SHED }), new Error('his own question'))
    await tellRefusals({ taskId: TASK, sessionId: SID, turnEnd: END, refusals: [r] })
    pendingRiding(SID)!.markTold()
    expect((await tellRefusals({ taskId: TASK, sessionId: SID, turnEnd: END, refusals: [r, r] })).map((x) => x.told)).toEqual([undefined])
    expect(pendingRiding(SID)).toBeNull()
    // The session ignored it, and its next turn's lines make the same mistake: told again, short.
    expect((await tellRefusals({ taskId: TASK, sessionId: SID, turnEnd: LATER, refusals: [r] })).map((x) => x.told)).toEqual([true])
    expect(pendingRiding(SID)?.text).toContain(`${FENCE} was not merged: the reason is the one you were told before.`)
    expect(pendingRiding(SID)?.text).not.toContain('his own question')
  })

  it('a line that yielded to the turn\'s own thread_update says what stands and where a newer word goes', async () => {
    const r = refusal.yielded(card({ state: 'answered', summary: 'Done, proof attached.' }))
    expect(r).toMatchObject({ kind: 'yielded', thread: FENCE })
    expect(await refusalText(r)).toBe(yieldedText(FENCE))
    expect(yieldedText(FENCE)).toContain('your thread_update of this turn stands')
    expect(yieldedText(FENCE)).toContain(`thread_update {"id":"${FENCE}"`)
  })

  it('a line that yielded but gave the card its question says that, never that nothing of it was written', async () => {
    const asks = 'Cedar or steel for the trellis?'
    for (const unbounded of [false, true]) {
      const r = refusal.yielded(card({ state: 'needs', ask: asks }), unbounded, asks)
      expect(r).toMatchObject({ kind: 'yielded', thread: FENCE, key: refusal.yielded(card()).key })
      expect(r.reason).toContain('only the question of its line was written')
      expect(await refusalText(r)).toBe(yieldedQuestionText(FENCE, asks))
    }
    expect(yieldedQuestionText(FENCE, asks)).toContain(`"${asks}"`)
    expect(yieldedQuestionText(FENCE, asks)).not.toMatch(/not written|this turn/)
  })

  it('two refusals of one thread share its row, and both stop riding when it is told', async () => {
    await tellRefusals({ taskId: TASK, sessionId: SID, turnEnd: END, refusals: [refusal.unread(`2 card lines name ${FENCE} and only one of them can stand`, FENCE), refusal.merge(card({ merge: SHED }), new Error('his own question'))] })
    expect(refusedRowsFor(TASK, SID).get(FENCE)).toContain(LINE_TOLD_TEXTS.merge(FENCE, 'his own question'))
    expect(refusedRowsFor(TASK, SID).get(FENCE)).toContain('only one of them can stand')
    toldOnRows(TASK, SID, [FENCE])
    expect(ridingKeys(SID)).toEqual([])
  })

  it('a line whose continues and replaces were both refused: both are told, each riding on its own', async () => {
    const cont = refusal.said({ thread: FENCE, what: 'continues', code: 'unknown', text: `${FENCE}: its line's continues="#9" was not applied (#9 is no request of ${FENCE}; its requests: #1), so its reply was filed where Walnut places it by itself.` })
    const repl = refusal.said({ thread: FENCE, what: 'replaces', code: 'nothing', text: `${FENCE}: its line's replaces="#1" was not applied (nothing of yours to replace under #1), so its reply was filed where Walnut places it by itself.` })
    const told = await tellRefusals({ taskId: TASK, sessionId: SID, turnEnd: END, refusals: [cont, repl] })
    expect(told.map((r) => r.told)).toEqual([true, true])
    expect(ridingKeys(SID).sort()).toEqual([`card-line:${FENCE}:said:continues`, `card-line:${FENCE}:said:replaces`])
    const row = refusedRowsFor(TASK, SID).get(FENCE)!
    expect(row).toContain('continues="#9"')
    expect(row).toContain('replaces="#1"')
    expect(pendingRiding(SID)!.text).toContain('continues="#9"')
    expect(pendingRiding(SID)!.text).toContain('replaces="#1"')
  })
})

describe('the row of the status question', () => {
  it('names why the line was not written, asks it first, and adds its rule once', () => {
    const listed = [{ id: FENCE, title: 'Orchard fence', state: 'working' as const }, { id: SHED, title: 'Shed colour', state: 'working' as const }]
    const why = LINE_TOLD_TEXTS.merge(FENCE, 'A thread cannot be merged into itself')
    const marked = markAsks(listed, new Set(), new Map([[FENCE, why]]))
    expect(marked[0]).toMatchObject({ asked: true, refused: why })
    const { block } = threadQuestionBlock(marked, undefined, { org: true })
    expect(block).toContain(`t1 "Orchard fence" (wip, ${refusedMark(why)}`)
    expect(block.split(REFUSED_RULE)).toHaveLength(2)
    // Not the rule for a line that asked him to decide.
    expect(block).not.toContain('No line here puts a decision to him')
  })
})

// 2026-12-30, measured over six days: on one lead 12 of 45 notices of a line not written, on a VP 12 of 24, named a thread
// told of within the half hour, each in full. The same refusal is told whole once, then in one short line (reply-card-again.ts).
describe('the same refusal again', () => {
  const NEXT = '2026-11-30T09:10:00.000Z'
  const WHY = 'his own question'
  const merge = (why = WHY, thread = FENCE) => refusal.merge(card({ thread, merge: SHED }), new Error(why))
  const SHORT_MERGE = `${FENCE} was not merged: the reason is the one you were told before.`
  const tell = (r: LineRefusal, turnEnd: string, replies?: string[]) => tellRefusals({ taskId: TASK, sessionId: SID, turnEnd, refusals: [r], ...(replies ? { replies } : {}) })
  /** What the next message carries, told once it is queued. */
  const deliver = (): string => { const n = pendingRiding(SID); n?.markTold(); return n?.text ?? '' }

  it('whole once, then one short line while it repeats unchanged, over a restart too', async () => {
    await tell(merge(), END)
    expect(deliver()).toContain(WHY)
    for (const end of [LATER, NEXT]) {
      await tell(merge(), end)
      const again = deliver()
      expect(again).toContain(SHORT_MERGE)
      expect(again).not.toContain(WHY)
    }
    await flushRidingForTest(); clearRiding(); resetToldRefusals(); await loadRiding()
    await tell(merge(), '2026-11-30T09:20:00.000Z')
    expect(deliver()).toContain(SHORT_MERGE)
  })

  it('one that still waits to ride was never read: whole', async () => {
    await tell(merge(), END)
    await tell(merge(), LATER)
    expect(deliver()).toContain(WHY)
  })

  it('one dropped by the cap before it rode was never read: whole', async () => {
    await tell(merge(), END)
    for (let i = 0; i < 20; i++) rideLine(SID, `task-${i}`, `- Row ${i} is sown.`)
    expect(ridingKeys(SID)).not.toContain(`card-line:${FENCE}:merge`)
    deliver()
    await tell(merge(), LATER)
    expect(deliver()).toContain(WHY)
  })

  it('one whose queued row was removed or edited before the session read it: whole', async () => {
    let end = Date.parse(END)
    const next = () => new Date(end += 60_000).toISOString()
    for (const takeBack of [(id: string) => deleteMessage(SID, id), (id: string) => editMessage(SID, id, 'Water the beds.')]) {
      await tell(merge(), next())
      const row = await enqueueMessage(SID, deliver())
      expect(await takeBack(row.id)).toBe(true)
      await tell(merge(), next())
      expect(deliver()).toContain(WHY)
      // Control: with no row taken back it is short.
      await tell(merge(), next())
      expect(deliver()).toContain(SHORT_MERGE)
      clearRiding()
    }
  })

  it('every place that forgets the standing lines of a conversation forgets these too', () => {
    const files = globSync('src/**/*.ts').filter((f) => !f.endsWith('hints/standing-lines.ts'))
    const count = (src: string, name: string) => src.split(`.${name}(`).length - 1
    const doors = files.map((f) => ({ f, src: readFileSync(f, 'utf8') })).filter((x) => count(x.src, 'forgetStandingLines') > 0)
    expect(doors.length).toBeGreaterThanOrEqual(4)
    for (const { f, src } of doors) expect(count(src, 'forgetRefusalsTold'), f).toBe(count(src, 'forgetStandingLines'))
  })

  it('another reason, or another thread, is told whole; the first reason after another one too', async () => {
    await tell(merge(), END); deliver()
    await tell(merge('it waits on his decision'), LATER)
    expect(deliver()).toContain('it waits on his decision')
    await tell(merge(WHY, SHED), NEXT)
    expect(deliver()).toContain(LINE_TOLD_TEXTS.merge(SHED, WHY))
    await tell(merge(), '2026-11-30T09:20:00.000Z')
    expect(deliver()).toContain(WHY)
  })

  it('a decision that waits elsewhere under another question is told whole each time, with that question\'s way out', async () => {
    const unheard = (ask: string) => refusal.yielded(card({ state: 'needs', ask }), false, undefined, true)
    await tell(unheard('Oak or pine?'), END); deliver()
    await tell(unheard('Which height?'), LATER)
    expect(deliver()).toContain('decision="new" and its options for another')
    expect(refusalMark(SID, unheard('Oak or pine?'), null)).not.toBe(refusalMark(SID, unheard('Which height?'), null))
  })

  it('a decision for him that was not written is never left unsaid: its short line rides, and its row says it', async () => {
    const r = refusal.needs(card({ state: 'needs', ask: 'Which supplier?' }), new Error('name its user_kind'))
    const SHORT = `the decision on ${FENCE} was not put to him: the reason is the one you were told before. He does not see it until its line is written with that fixed.`
    await tell(r, END)
    expect(deliver()).toContain('name its user_kind')
    for (const end of [LATER, NEXT]) {
      await tell(r, end)
      expect(refusedRowsFor(TASK, SID).get(FENCE)).toBe(SHORT)
      expect(deliver()).toContain(SHORT)
    }
  })

  it('told whole on its row of the status question counts; a row cut to its length does not', async () => {
    await tell(merge(), END)
    toldOnRows(TASK, SID, [FENCE])
    await tell(merge(), LATER)
    expect(deliver()).toContain(SHORT_MERGE)
    const long = `it waits on his decision ${'about the posts '.repeat(40)}`
    await tell(merge(long), NEXT)
    toldOnRows(TASK, SID, [FENCE])
    await tell(merge(long), '2026-11-30T09:20:00.000Z')
    expect(deliver()).toContain('about the posts')
  })

  it('a compaction, a rewind or another session id is another conversation', () => {
    const marks = [refusalMark(SID, merge(), null), refusalMark(SID, merge(), { lastCompactUuid: 'c-1' }), refusalMark(SID, merge(), { inPlaceRewinds: [{}] } as never), refusalMark('renamed', merge(), null)]
    expect(new Set(marks).size).toBe(4)
    expect(refusalMark(SID, merge(), null)).toBe(marks[0])
  })

  describe('a line its Stop check sent back in the same turn', () => {
    const LINE = `<walnut-card thread="${FENCE}" state="finished"/>`
    const judged = `The fence is up.\n\n${LINE}`
    const WRONG = `${FENCE}: state is wip, snoozed, done, not "finished"`
    const unread = refusal.unread(WRONG, FENCE)

    it('given again with the same mistake, the turn\'s end always says it, short', async () => {
      noteStopSent(SID, judged, [LINE], [unread.key])
      expect((await tell(unread, END, [judged, LINE])).map((x) => x.told)).toEqual([true])
      const text = deliver()
      expect(text).toContain(`a card line for ${FENCE} was not read: the reason is the one you were told before.`)
      expect(text).not.toContain(WRONG)
    })

    it('one that asked him to decide says he does not see it', async () => {
      noteStopSent(SID, judged, [LINE], [unread.key])
      await tell({ ...unread, asks: true }, END, [judged, LINE])
      expect(deliver()).toContain(`a decision line for ${FENCE} was not read: the reason is the one you were told before. He does not see what it asks`)
    })

    it('whole when the session may not have read the check: the judged message is the turn\'s last, was not heard whole, or no messages are known', async () => {
      const cases: Array<[string, string[] | undefined]> = [[judged, ['Earlier.', judged]], [judged, ['Earlier.', `${judged}\nMore.`]], ['The fence is', ['The fence is', LINE]], [judged, undefined]]
      let end = Date.parse(END)
      for (const [heard, replies] of cases) {
        clearRiding()
        noteStopSent(SID, heard, [LINE], [unread.key])
        await tell(unread, new Date(end += 60_000).toISOString(), replies)
        expect(deliver()).toContain(WRONG)
      }
    })

    it('an unreadable line that asked him to decide is marked so', () => {
      const reads = readCardTurn([`The fence.\n\n<walnut-card thread="${FENCE}" state="needs" ask="Oak or pine?" colour="red"/>`], { reply: true })
      expect(readRefusals(reads)[0]).toMatchObject({ kind: 'unread', thread: FENCE, asks: true })
    })
  })
})
