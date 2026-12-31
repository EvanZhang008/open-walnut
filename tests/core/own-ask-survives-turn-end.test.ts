/**
 * An ask a session wrote itself with task_report_set stays its ask when its turn ends still asking
 * (src/core/sessions/own-ask-write.ts). ask_more can hold the exact text to approve; if the turn's
 * status answer, a summary that may be in another language, were stored over it, the card would ask
 * for approval of words that are not that text.
 *
 * The class: every report a turn end stores (the status question, the summary with status lines)
 * goes through saveStatusAnswer, which keeps the own write; the ratchet below fails when another
 * file stores a status_report without it.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import fss from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-own-ask'))

import { WALNUT_HOME } from '../../src/constants.js'
import { applyStatusAnswer } from '../../src/core/sessions/status-question.js'
import { setTaskReport } from '../../src/core/sessions/report-set.js'
import { cardForOwnAsk, keepOwnAskWrite } from '../../src/core/sessions/own-ask-write.js'
import { noteTurnEnd, resetTurnEnds } from '../../src/core/sessions/turn-ends.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import type { StatusReport } from '../../src/core/user-status.js'
import { askDecisionQuestion } from '../../src/core/ask-decision.js'

const ROOT = path.resolve(__dirname, '../..')
const iso = (ms: number) => new Date(ms).toISOString()
const MESSAGE = 'Hello, please print 200 copies of the attached garden club flyer on A5 matte paper by Friday. Thank you.'
const OWN = {
  state: 'needs', ask: 'Send this order to the print shop in your name through its web form?',
  ask_kind: 'single', ask_options: [{ label: 'Send it as written', recommended: true }, { label: 'Keep it unsent' }], ask_more: MESSAGE, user_kind: 'user_own', user_kind_why: 'It speaks to the print shop in his name',
}

describe('an ask the session wrote itself survives its turn end', () => {
  const SID = '2a3b4c5d-6e7f-4801-92a3-b4c5d6e7f809'
  let id = ''
  beforeAll(async () => {
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
    await fs.mkdir(WALNUT_HOME, { recursive: true })
    id = (await addTask({ title: 'Order the club flyers', project: 'Garden' })).task.id
    await createSessionRecord(SID, id, 'Garden', WALNUT_HOME)
  })
  afterAll(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

  // The turn that writes began when the one before it ended (60 s before its end); its end is noted
  // as the turn-end hook notes it, unless the test asks mid-turn first (`ended: false`).
  const ownWriteInTurn = async (turnEnd: number, o: { ended?: boolean } = {}) => {
    resetTurnEnds()
    noteTurnEnd(SID, turnEnd - 60_000)
    await updateTaskRaw(id, { phase: 'IN_PROGRESS', status_report: undefined }, { source: 'test' })
    await updateSessionRecord(SID, { process_status: 'running' })
    await setTaskReport(id, OWN, { taskId: id, sessionId: SID, title: 'Order the club flyers' } as never, turnEnd - 20_000)
    await updateSessionRecord(SID, { process_status: 'idle' })
    expect((await getTask(id)).status_report?.ask_more).toBe(MESSAGE)
    if (o.ended !== false) noteTurnEnd(SID, turnEnd)
  }
  /** He typed in the task's chat at `ms`: the send stamps both (claude-code-session.ts stampHuman). */
  const saidInChat = (ms: number) => updateSessionRecord(SID, { humanInputAt: iso(ms), chatInputAt: iso(ms) })
  /** A later turn of the session ended at `ms`. */
  const endTurn = (ms: number) => { noteTurnEnd(SID, ms) }

  const summary = (end: number, extra: Partial<StatusReport> = {}): StatusReport => ({
    state: 'needs', ask: 'Approve the order to the print shop?', ask_more: '\u628a\u8ba2\u5355\u53d1\u7ed9\u5370\u5237\u5e97',
    ask_own: { kind: 'user_own', why: 'his name' }, now: 'Drafted the message', at: iso(end + 5_000), ...extra,
  })
  const asked = async () => (await getTask(id)).status_report!
  /** A later turn's answer that asks it in other words, by its id: with none it would be another question. */
  const again = async (end: number, extra: Partial<StatusReport> = {}) => summary(end, { ask_id: (await asked()).ask_id, ...extra })

  it('the turn-end answer that still asks keeps the ask, its options, its detail and its kind as written', async () => {
    const end = Date.now() - 90_000
    await ownWriteInTurn(end)
    expect(await applyStatusAnswer(id, SID, summary(end), end)).toBe(true)
    const r = await asked()
    expect(r).toMatchObject({ state: 'needs', ask: OWN.ask, ask_kind: 'single', ask_more: MESSAGE, ask_by_self: true, ask_own: { kind: 'user_own', why: OWN.user_kind_why } })
    expect(r.ask_options?.map((o) => o.label)).toEqual(['Send it as written', 'Keep it unsent'])
    // The rest of the turn's report is its own: where it stands, and the turn-end stamp.
    expect(r.now).toBe('Drafted the message')
    expect(r.rule).toBeDefined()
  })

  it('the next turn on the same decision keeps it too (the user only asked a follow-up)', async () => {
    const end = Date.now() - 80_000
    await ownWriteInTurn(end)
    await applyStatusAnswer(id, SID, summary(end), end)
    const later = end + 20_000
    endTurn(later)
    expect(await applyStatusAnswer(id, SID, await again(later, { now: 'Said which paper it is' }), later)).toBe(true)
    expect(await asked()).toMatchObject({ ask: OWN.ask, ask_more: MESSAGE, now: 'Said which paper it is' })
  })

  it('a watch asked mid-turn, then the turn end: both keep it', async () => {
    const end = Date.now() - 60_000
    await ownWriteInTurn(end, { ended: false })
    expect(await applyStatusAnswer(id, SID, summary(end - 10_000), end, { midTurn: true, askedAtMs: end - 10_000 })).toBe(true)
    endTurn(end)
    expect(await applyStatusAnswer(id, SID, summary(end), end)).toBe(true)
    expect(await asked()).toMatchObject({ ask: OWN.ask, ask_more: MESSAGE })
  })

  it('a later turn\'s answer that says its ask is another decision replaces it, and the mark goes', async () => {
    const end = Date.now() - 40_000
    await ownWriteInTurn(end)
    // The turn that wrote it keeps it as written, whatever its answer says (own-ask-write.ts ownWriteOfTurn).
    const other = (at: number) => summary(at, { ask: 'Which pickup day suits the club?', ask_more: undefined, ask_id: 'new' })
    expect(await applyStatusAnswer(id, SID, other(end), end)).toBe(true)
    expect(await asked()).toMatchObject({ ask: OWN.ask, ask_more: MESSAGE, ask_by_self: true })
    const later = end + 10_000
    endTurn(later)
    expect(await applyStatusAnswer(id, SID, other(later), later)).toBe(true)
    const r = await asked()
    expect(r.ask).toBe('Which pickup day suits the club?')
    expect(r.ask_more).toBeUndefined()
    expect(r.ask_by_self).toBeUndefined()
  })

  // A turn that replies to an answered ask can end "needs you" only so the reply gets read, asking
  // nothing. The answered question and its options must not come back on the card.
  it('the ask is answered, and the turn that replies asks nothing: the ask is over, its options and mark gone', async () => {
    const end = Date.now() - 30_000
    await ownWriteInTurn(end)
    await applyStatusAnswer(id, SID, summary(end), end)
    const shown = Date.parse((await asked()).at)
    const later = Math.max(end, shown) + 20_000
    endTurn(later)
    await saidInChat(later - 10_000)
    const read: StatusReport = { state: 'needs', now: 'Noted his answer; nothing for him to do', at: iso(later + 1_000) }
    expect(await applyStatusAnswer(id, SID, read, later)).toBe(true)
    const r = await asked()
    expect(r.ask).toBeUndefined()
    expect(r.ask_options).toBeUndefined()
    expect(r.ask_more).toBeUndefined()
    expect(r.ask_by_self).toBeUndefined()
    expect(r.answered_person).toBe(true)
    await updateSessionRecord(SID, { humanInputAt: undefined, chatInputAt: undefined })
  })

  it('he wrote since (a follow-up), and the turn end still asks it, by its id, in its own words: still its ask, as written', async () => {
    const end = Date.now() - 25_000
    await ownWriteInTurn(end)
    await applyStatusAnswer(id, SID, summary(end), end)
    const later = Math.max(end, Date.parse((await asked()).at)) + 20_000
    endTurn(later)
    await saidInChat(later - 10_000)
    expect(await applyStatusAnswer(id, SID, await again(later, { now: 'Said which paper it is' }), later)).toBe(true)
    expect(await asked()).toMatchObject({ ask: OWN.ask, ask_more: MESSAGE, ask_by_self: true })
    await updateSessionRecord(SID, { humanInputAt: undefined, chatInputAt: undefined })
  })

  // Review 2026-11-26: the stored report's time moves to each answer, so these two read his answer as older than the ask.
  it('he answered before the writing turn\'s status answer was stored: the reply turn that asks nothing ends the ask', async () => {
    const end = Date.now() - 200_000
    await ownWriteInTurn(end)
    await saidInChat(end + 3_000)
    expect(await applyStatusAnswer(id, SID, summary(end + 15_000), end)).toBe(true)
    expect((await asked()).ask).toBe(OWN.ask)
    const later = end + 60_000
    endTurn(later)
    expect(await applyStatusAnswer(id, SID, { state: 'needs', now: 'Noted his answer', at: iso(later + 1_000) }, later)).toBe(true)
    const r = await asked()
    expect(r.ask).toBeUndefined()
    expect(r.ask_by_self).toBeUndefined()
    await updateSessionRecord(SID, { humanInputAt: undefined, chatInputAt: undefined })
  })

  it('a watch\'s mid-turn answer stored after his answer does not hide it: the reply turn that asks nothing ends the ask', async () => {
    const end = Date.now() - 150_000
    await ownWriteInTurn(end)
    await applyStatusAnswer(id, SID, summary(end), end)
    const said = Math.max(end, Date.parse((await asked()).at)) + 5_000
    await saidInChat(said)
    expect(await applyStatusAnswer(id, SID, await again(said + 10_000), end, { midTurn: true, askedAtMs: said + 9_000 })).toBe(true)
    expect((await asked()).ask).toBe(OWN.ask)
    const later = said + 30_000
    endTurn(later)
    expect(await applyStatusAnswer(id, SID, { state: 'needs', now: 'Noted his answer', at: iso(later + 1_000) }, later)).toBe(true)
    const r = await asked()
    expect(r.ask).toBeUndefined()
    // The decision it asked is over: the next turn's question does not name it as its ask.
    expect(askDecisionQuestion(r)).toBe('')
    await updateSessionRecord(SID, { humanInputAt: undefined, chatInputAt: undefined })
  })

  it('a later turn that asks nothing keeps the ask while he said nothing, and ends it once he said yes in the chat', async () => {
    const end = Date.now() - 20_000
    await ownWriteInTurn(end)
    await applyStatusAnswer(id, SID, summary(end), end)
    const later = end + 5_000
    endTurn(later)
    expect(await applyStatusAnswer(id, SID, { state: 'working', now: 'Checking the paper sizes', at: iso(later + 1_000) }, later)).toBe(true)
    expect(await asked()).toMatchObject({ state: 'needs', ask: OWN.ask, ask_more: MESSAGE })
    const said = Math.max(later, Date.parse((await asked()).at)) + 2_000
    await saidInChat(said)
    endTurn(said + 3_000)
    expect(await applyStatusAnswer(id, SID, { state: 'working', now: 'Sending it after his yes in chat', at: iso(said + 5_000) }, said + 3_000)).toBe(true)
    const r = await asked()
    expect(r.state).toBe('working')
    expect(r.ask_more).toBeUndefined()
    expect(r.ask_by_self).toBeUndefined()
    await updateSessionRecord(SID, { humanInputAt: undefined, chatInputAt: undefined })
  })
})

describe('keepOwnAskWrite', () => {
  const SID = 'sid-own'
  const prev: StatusReport = { state: 'needs', ask: 'Send it?', ask_more: MESSAGE, ask_own: { kind: 'user_own', why: 'his name' }, ask_id: 'ask-1a2b', ask_by_self: true, at: iso(1), session_id: SID }
  it('a kindless answer (turned into a report to the lead) still asks the own ask', () => {
    const kindless: StatusReport = { state: 'waiting', waiting_kind: 'lead', waiting_on: 'Send it?', kindless_ask: true, at: iso(2) }
    const kept = keepOwnAskWrite(kindless, prev, SID)
    expect(kept).toMatchObject({ state: 'needs', ask: 'Send it?', ask_more: MESSAGE })
    expect(kept.waiting_on).toBeUndefined()
    expect(kept.kindless_ask).toBeUndefined()
  })
  it('only its own session\'s marked write, and not over an answer naming another decision', () => {
    const answer: StatusReport = { state: 'needs', ask: 'Approve?', at: iso(2) }
    expect(keepOwnAskWrite(answer, { ...prev, session_id: 'another' }, SID)).toBe(answer)
    const { ask_by_self: _m, ...unmarked } = prev
    expect(keepOwnAskWrite(answer, unmarked, SID)).toBe(answer)
    const other = { ...answer, ask_id: 'ask-3c4d' }
    expect(keepOwnAskWrite(other, prev, SID)).toBe(other)
    expect(keepOwnAskWrite({ ...answer, ask_id: 'ask-1a2b' }, prev, SID).ask_more).toBe(MESSAGE)
  })
  it('"different" of an answer that still asks it takes a card it was pointed at by mistake back; any other answer keeps the pointer', () => {
    const pointed: StatusReport = { ...prev, same_as: 'task-above', decision_owner: { taskId: 'task-above', askKey: 'k', thread: 'th-0a0b0c0d' } }
    const answer: StatusReport = { state: 'needs', ask: 'Send it?', at: iso(2) }
    const apart = keepOwnAskWrite({ ...answer, ask_distinct: true }, pointed, SID)
    expect(apart).toMatchObject({ ask: 'Send it?', ask_more: MESSAGE, ask_id: 'ask-1a2b', ask_by_self: true, ask_distinct: true })
    expect([apart.same_as, apart.decision_owner]).toEqual([undefined, undefined])
    const still = keepOwnAskWrite(answer, pointed, SID)
    expect(still).toMatchObject({ same_as: 'task-above', decision_owner: pointed.decision_owner })
    expect(still.ask_distinct).toBeUndefined()
  })
  it('after he wrote since the ask was shown, only an answer that asks, or names the decision, keeps it', () => {
    const wrote = iso(5)
    const nothing: StatusReport = { state: 'needs', now: 'Replied to him', at: iso(9) }
    // The bug: needs with no ask after his answer copied the answered question back.
    expect(keepOwnAskWrite(nothing, prev, SID, wrote)).toBe(nothing)
    // Still its ask: named by its id, or a kindless line.
    expect(keepOwnAskWrite({ ...nothing, ask: 'Approve?', ask_id: 'ask-1a2b' }, prev, SID, wrote).ask_more).toBe(MESSAGE)
    expect(keepOwnAskWrite({ state: 'waiting', waiting_kind: 'lead', waiting_on: 'Send it?', kindless_ask: true, at: iso(9) }, prev, SID, wrote).ask_more).toBe(MESSAGE)
    // He wrote before the ask was written (the turn that wrote it), or never: the write stands, as before.
    expect(keepOwnAskWrite(nothing, prev, SID, iso(0)).ask_more).toBe(MESSAGE)
    expect(keepOwnAskWrite(nothing, prev, SID).ask_more).toBe(MESSAGE)
    expect(keepOwnAskWrite(nothing, prev, SID, 'not a time').ask_more).toBe(MESSAGE)
    // The anchor is when the decision began being asked, not the stored report's own (later) time.
    const later = { ...prev, ask_since: iso(1), at: iso(8) }
    expect(keepOwnAskWrite(nothing, later, SID, wrote)).toBe(nothing)
    expect(keepOwnAskWrite(nothing, { ...later, ask_since: iso(6) }, SID, wrote).ask_more).toBe(MESSAGE)
  })
})

describe('cardForOwnAsk: a card the turn\'s end names is taken for the own ask only when the answer names that ask by its id, whatever the words', () => {
  const CARD = 'th-0a0b0c0d'
  const own = (ask: string, over: Partial<StatusReport> = {}): StatusReport => ({ state: 'needs', ask, ask_id: 'ask-1a2b', ask_by_self: true, at: iso(1), session_id: 'sid-own', ...over })
  const names = (ask: string, over: Partial<StatusReport> = {}): StatusReport => ({ state: 'needs', ask, same_as: CARD, at: iso(2), ...over })

  it.each([
    ['other words', 'Can I do it?', 'Is this ok?', 'ask-1a2b'],
    ['the id in other case', 'Can I do it?', 'Can I do it?', 'ASK-1A2B'],
    ['words of another script', '\u53ef\u4ee5\u5417\uff1f', '\u597d\u5417\uff1f', 'ask-1a2b'],
  ] as const)('its id, with %s: taken', async (_what, mine, said, ask_id) => {
    expect(await cardForOwnAsk('no-such-task', own(mine), names(said, { ask_id }))).toEqual({ card: CARD })
  })

  it.each([
    ['no id and the same words', 'Order forty new seed trays for the spring sowing?', {}],
    ['no id and other words', 'Restart the boiler tonight?', {}],
    ['the word new', 'Order forty new seed trays for the spring sowing?', { ask_id: 'new' }],
    ['another id', 'Order forty new seed trays for the spring sowing?', { ask_id: 'ask-3c4d' }],
  ] as const)('%s: not taken, and the session is told which question stays before him', async (_what, said, over) => {
    const got = await cardForOwnAsk('no-such-task', own('Order forty new seed trays for the spring sowing?'), names(said, over))
    expect(got.card).toBeUndefined()
    expect(got.unused).toContain(`The card ${CARD} you named was not used for your question "Order forty new seed trays for the spring sowing?" (ask-1a2b), which stays before him`)
    expect(got.unused).toContain(`same_as "${CARD}"`)
  })

  const PLACES = [['letter', 'lt-abcd1234-5678'], ['place', 'abcd1234-5678']] as const
  it.each(PLACES)('a %s it may leave the ask to: by the same rule', async (kind, named) => {
    const at = (over: Partial<StatusReport>) => cardForOwnAsk('no-such-task', own('Approve 400 for the paint?'), names('Restart the boiler tonight?', { same_as: named, ...over }), kind)
    expect(await at({ ask_id: 'ask-1a2b' })).toEqual({ card: named })
    for (const over of [{}, { ask_id: 'new' }, { ask_id: 'ask-3c4d' }]) {
      const got = await at(over)
      expect(got.card).toBeUndefined()
      expect(got.unused).toContain(`The ${kind} ${named} you named was not used for your question "Approve 400 for the paint?" (ask-1a2b), which stays before him`)
      expect(got.unused).toContain(`If that ${kind} asks this same decision, send it again with same_as "${named}"`)
    }
  })

  it.each(PLACES)('a %s beside a place the ask waits at already moves nothing, and an ask the session did not write itself is none of this', async (kind, named) => {
    const waits = own('Approve 400 for the paint?', { same_as: 'lt-eeee1234-5678', decision_owner: { taskId: 'lt-eeee1234-5678', letter: 'lt-eeee1234-5678', askKey: 'k' } })
    expect(await cardForOwnAsk('no-such-task', waits, names('Restart the boiler tonight?', { same_as: named, ask_id: 'ask-1a2b' }), kind)).toEqual({})
    expect(await cardForOwnAsk('no-such-task', own('Approve 400 for the paint?', { ask_by_self: undefined }), names('Restart the boiler tonight?', { same_as: named }), kind)).toEqual({})
  })
})

describe('every stored status_report goes through the turn-end gate or is the explicit write', () => {
  it('no other file stores a status_report', () => {
    const files: string[] = []
    const walk = (dir: string) => {
      for (const e of fss.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.ts$/.test(e.name) && /\{\s*status_report:\s*[A-Za-z_$]/.test(fss.readFileSync(p, 'utf-8'))) files.push(path.relative(ROOT, p))
      }
    }
    walk(path.join(ROOT, 'src'))
    // report-set.ts is the explicit write; status-question.ts stores every turn-end report through keepOwnAskWrite.
    // thread-report-ask.ts stores no report of a turn: it only takes an ask off the stored one once the
    // task's own needs thread asks that decision (the ask lives on as the thread), through withoutOwnAsk,
    // and brings that same ask back on the same report when the card stops asking without his answer
    // (askTakenBack, ask-taken.ts): the fields it puts back are the ones it took, as stamped then.
    // ask-answer.ts and ask-withdraw.ts only take the question he has an answer to off the ones the report keeps beside its own, and put it back.
    // ask-named-again.ts only asks again, on the stored report, a question it asked before, by the id the next report names.
    expect(files.sort()).toEqual(['src/core/org/ask-named-again.ts', 'src/core/org/thread-report-ask.ts', 'src/core/sessions/ask-answer.ts', 'src/core/sessions/ask-withdraw.ts', 'src/core/sessions/report-set.ts', 'src/core/sessions/status-question.ts'])
    expect(fss.readFileSync(path.join(ROOT, 'src/core/org/thread-report-ask.ts'), 'utf-8')).toMatch(/status_report:\s*takenOff\(stampSaidDecision\(withoutOwnAsk\(/)
    expect(fss.readFileSync(path.join(ROOT, 'src/core/org/thread-report-ask.ts'), 'utf-8')).toMatch(/status_report:\s*takenAskedBack\(now, back, settled, /)
    expect(fss.readFileSync(path.join(ROOT, 'src/core/sessions/status-question.ts'), 'utf-8')).toMatch(/keepOwnAskWrite\(report, prev, sessionId, rec\?\.humanInputAt\)/)
  })
})
