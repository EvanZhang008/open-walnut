/**
 * 2026-12-27 audit: a correction of an ask was looked at again on the status line alone, so what stood on the task's own
 * thread card read as not done; a polite complaint no word list knows was judged by nobody; one step only he may allow
 * held back a whole correction. Invented data.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('reflection-read-whole'))

import type { Task } from '../../../src/core/types.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import type { Candidate, ReflectionThread } from '../../../src/core/org/reflection/candidates.js'
import { FOLLOW_UPS_AT_MS, followUp } from '../../../src/core/org/reflection/follow-up.js'
import { judgePrompt } from '../../../src/core/org/reflection/judge.js'
import { cardNow, LINE_GONE } from '../../../src/core/org/reflection/moment-age.js'
import { judgeInputOf, reflectForNode, type ReflectDeps } from '../../../src/core/org/reflection/pipeline.js'
import { readDayEntries, reflectionDayFileOf } from '../../../src/core/org/reflection/records.js'
import { messageSignals } from '../../../src/core/org/reflection/signals.js'
import { localDate, noteSent, readReflectionState, updateReflectionState } from '../../../src/core/org/reflection/state.js'
import { LEAVE_STEP_OUT_SYSTEM, REST_KEPT_SYSTEM } from '../../../src/core/org/reflection/step-left-out.js'
import { parseWordsRead, READ_CALLS_PER_DAY, READ_WAIT_MS, WORDS_READ_SYSTEM } from '../../../src/core/org/reflection/words-read.js'

const NOW = Date.parse('2026-12-20T20:00:00Z')
const HOUR = 3600_000
const iso = (ms: number) => new Date(NOW + ms).toISOString()
const vp = { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 'sess-vp' } as Task
const LINE = 'Send the pier note?'
const worker = { id: 'w-1', title: 'Pier note', project: 'Marina', phase: 'WAITING', session_id: 'sess-1', parent_task_id: vp.id, user_status: { state: 'needs', source: 'session', ask: LINE, askSessionId: 'sess-1', at: iso(-HOUR) } } as unknown as Task
const card = (over: Partial<ReflectionThread> = {}): ReflectionThread => ({ id: 'th-1', title: 'The pier note', messages: [], state: 'needs', reply: 'The note in full: the pier closes at nine. Checked today.', replyAt: iso(HOUR), options: [{ label: 'Send it', recommended: true }, { label: 'Not yet' }], ...over })
const threadsOf = (own: ReflectionThread[], lead: ReflectionThread[] = []) => async (id: string) => (id === worker.id ? own : id === vp.id ? lead : [])

beforeEach(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

describe('what he reads of an ask is its line and the cards of its Threads', () => {
  const base = { readMessages: async () => [], readTranscript: async () => [{ role: 'assistant', text: 'Put right.', timestamp: iso(HOUR) }] as never, askNow: async () => worker.user_status }
  const lookBack = async (own: ReflectionThread[], over: object = {}, on: object = {}) => {
    await noteSent(vp.id, [{ taskId: worker.id, title: worker.title, at: iso(0), text: 'Put the note in full on the card.', card: on }], NOW)
    const callModel = vi.fn(async (_s: string, _u: string) => '{"items":[]}')
    await followUp(vp, vp.title, [worker], { ...base, readThreads: threadsOf(own), callModel, ...over }, NOW + FOLLOW_UPS_AT_MS[0]!)
    return callModel.mock.calls[0]![1]
  }

  it('a look back at a correction of the line reads the card written since, waiting on him or not, and none from before it that he is done with', async () => {
    const prompt = await lookBack([card(), card({ id: 'th-2', title: 'Done', state: 'answered', reply: 'Read at noon.' }), card({ id: 'th-3', title: 'Old', state: 'answered', reply: 'From last week.', replyAt: iso(-HOUR) })])
    expect(prompt).toContain('The pier closes at nine'.toLowerCase().slice(4))
    expect(prompt).toContain('[Send it (recommended)] [Not yet]')
    expect(prompt).toContain('waits on the user no more')
    expect(prompt).toContain('Read at noon.')
    expect(prompt).not.toContain('From last week.')
  })

  it('says how the task stands and what the thread\'s other tasks came to, a card once', async () => {
    const prompt = await lookBack([card({ tasks: ['w-2'] })], { taskOutcome: async (id: string) => ({ id, title: 'The plan', phase: 'COMPLETE', summary: 'The plan is written.' }) }, { thread: { id: 'th-1' } })
    expect(prompt).toContain('The task now: phase WAITING, status waits on the user.')
    expect(prompt).toContain('The plan is written.')
    expect(prompt.split('the pier closes at nine')).toHaveLength(2)
  })

  it('a decision left open under newer words is read as waiting on him, with those words beside it', async () => {
    const kept = { reply: 'Close the pier at nine or at ten?', replyAt: iso(-HOUR), options: [{ label: 'At nine' }] }
    const prompt = await lookBack([card({ state: 'done', reply: 'The tide was read.', options: undefined, kept })])
    expect(prompt).toContain('Close the pier at nine or at ten?')
    expect(prompt).toContain('[At nine]')
    expect(prompt).toContain('The tide was read.')
    expect(prompt).not.toContain('waits on the user no more')
  })

  it('says where the work stands, not only the older question left open beside it', async () => {
    const prompt = await lookBack([card()], { askNow: async () => ({ state: 'needs', ask: LINE, work: { state: 'done' } }) })
    expect(prompt).toContain('status done, with a question still waiting on the user.')
  })

  it('a line off his list still leaves the card that asks the same to be read', async () => {
    const prompt = await lookBack([card()], { askNow: async () => ({ state: 'working' }) })
    expect(prompt).toContain(LINE_GONE)
    expect(prompt).toContain('the pier closes at nine')
    const gone = { ...base, askNow: async () => ({ state: 'working' }) as never, callModel: async () => '' }
    // Before a send: still asked while such a card waits, over only when none does.
    expect(JSON.stringify(await cardNow({ task: worker }, { ...gone, readThreads: threadsOf([card()]) }))).toContain('the pier closes at nine')
    expect(await cardNow({ task: worker }, { ...gone, readThreads: threadsOf([card({ state: 'answered' })]) })).toBeNull()
  })

  it('the check before a send and the judge read the card too, never a card of its lead: those are the lead\'s words', async () => {
    const readThreads = threadsOf([card()], [card({ id: 'th-9', title: 'Above', reply: 'About the note alone.', tasks: [worker.id] }), card({ id: 'th-8', title: 'Two', reply: 'About two tasks.', tasks: [worker.id, 'w-2'] })])
    const now = await cardNow({ task: worker }, { ...base, readThreads, callModel: async () => '' })
    const text = (now as Array<{ text: string }>).map((t) => t.text).join('\n')
    for (const words of [LINE, 'the pier closes at nine']) expect(text).toContain(words)
    for (const words of ['About the note alone.', 'About two tasks.']) expect(text).not.toContain(words)
    let asked = ''
    await updateReflectionState(vp.id, (s) => { s.since = iso(-48 * HOUR); s.callsFrom = iso(-48 * HOUR) }, NOW)
    await reflectForNode(vp, vp.title, [vp, worker], {
      // A lead's card about this task alone is judged as that card, so the line is judged with its own cards only.
      ...base, readThreads: threadsOf([card()]), callModel: async (_s: string, u: string) => { asked = u.includes('THE ASK') ? u : asked; return '{"verdict":"no_issue","why":"x"}' },
      send: async () => true, confirmSend: async () => true, rulesText: async () => '', replyLanguage: async () => null, nowMs: () => NOW + HOUR,
    } as unknown as ReflectDeps)
    expect(asked).toContain('THE TASK\'S OWN CARDS')
    expect(asked).toContain('the pier closes at nine')
  })

  it('an ask with no such card has no such part', async () => {
    const c = { key: 'k', signal: 'needs_ask', task: worker, sessionId: '', messages: [], from: iso(0), to: iso(0), ask: { text: LINE }, evidence: [], why: '' } as unknown as Candidate
    expect(judgePrompt(await judgeInputOf(vp, c, { readTranscript: async () => [], rulesText: async () => '', replyLanguage: async () => null }, []))).not.toContain('OWN CARDS (')
  })
})

describe('the last look at one not seen finished', () => {
  it('names in the day\'s record what was not seen, never the whole as not done', async () => {
    await noteSent(vp.id, [{ taskId: worker.id, title: worker.title, at: iso(0), text: 'Show the note and check the tide.' }], NOW)
    const answer = JSON.stringify({ items: [{ n: 1, things: [{ what: 'show the note', state: 'done', quote: 'Put right, all of it.' }, { what: 'check the tide', state: 'cannot_tell' }] }] })
    for (const ms of FOLLOW_UPS_AT_MS) {
      await followUp(vp, vp.title, [worker], { readThreads: async () => [], readMessages: async () => [], readTranscript: async () => [{ role: 'assistant', text: 'Put right, all of it.', timestamp: iso(HOUR) }] as never, callModel: async () => answer }, NOW + ms)
    }
    const note = await fs.readFile(reflectionDayFileOf(vp.id, localDate(NOW + FOLLOW_UPS_AT_MS[2]!)), 'utf-8')
    expect(note).toContain('Not seen finished')
    expect(note).toContain('check the tide (not seen)')
    expect(note).not.toContain('show the note (')
  })
})

describe('his words no word list picks', () => {
  const POLITE = 'I want you to really look at it, all right? Study it, all right?'
  const said = (id: string, minAgo: number, text: string) => ({ id, at: iso(-minAgo * 60_000), text, sid: 'sess-1' })
  const run = async (messages: object[], read: (user: string) => string, nowMs = NOW) => {
    const reads: string[] = []; const judged: string[] = []
    await reflectForNode(vp, vp.title, [vp, { ...worker, user_status: undefined } as Task], {
      readThreads: async () => [], readMessages: async (id: string) => (id === worker.id ? messages : []), readTranscript: async () => [{ role: 'assistant', text: 'The gate is fine.', timestamp: iso(-3 * HOUR) }],
      callModel: async (s: string, u: string) => { if (s === WORDS_READ_SYSTEM) { reads.push(u); return read(u) } judged.push(u); return '{"verdict":"no_issue","why":"x"}' },
      send: async () => true, confirmSend: async () => true, rulesText: async () => '', replyLanguage: async () => null, nowMs: () => nowMs,
    } as unknown as ReflectDeps)
    return { reads, judged }
  }
  beforeEach(async () => { await updateReflectionState(vp.id, (s) => { s.since = iso(-48 * HOUR); s.callsFrom = iso(-48 * HOUR) }, NOW) })

  it('are read for what they mean: one that is not content goes to the judge, the others are read once and never again', async () => {
    expect(messageSignals(POLITE)).toEqual([])
    const messages = [said('m1', 60, POLITE), said('m2', 50, 'Add a chart of the tides.')]
    const first = await run(messages, (u) => `{"picked":[{"n":${/(\d+)\.\n(?:BEFORE[^\n]*\n)?HE WROTE: I want/.exec(u)![1]},"signal":"frustration"}]}`)
    expect(first.reads).toHaveLength(1)
    expect(first.reads[0]).toContain('BEFORE: The gate is fine.')
    expect(first.judged).toHaveLength(1)
    expect(first.judged[0]).toContain('reads frustrated')
    const again = await run(messages, () => { throw new Error('read again') }, NOW + 10 * 60_000)
    expect([...again.reads, ...again.judged]).toEqual([])
  })

  it('a reading that fails leaves them for later, a few wait to go together, and a day has a cap', async () => {
    const messages = [said('m1', 60, POLITE)]
    expect((await run(messages, () => { throw new Error('model down') })).judged).toEqual([])
    expect((await readReflectionState(vp.id, NOW)).wordsRead ?? {}).toEqual({})
    // The failure's pause is over: read then, and judged.
    expect((await run(messages, () => '{"picked":[{"n":1,"signal":"frustration"}]}', NOW + HOUR)).judged).toHaveLength(1)
    const fresh = [said('m3', -60 + READ_WAIT_MS / 60_000 - 5, 'Please do check it properly.')]
    expect((await run(fresh, () => '{"picked":[]}', NOW + HOUR)).reads).toEqual([])
    await updateReflectionState(vp.id, (s) => { s.day.reads = READ_CALLS_PER_DAY }, NOW + 2 * HOUR)
    expect((await run(fresh, () => '{"picked":[]}', NOW + 2 * HOUR)).reads).toEqual([])
  })

  it('one message that spoils the answer is found by halves, named in the record, and costs no other its reading', async () => {
    const messages = Array.from({ length: 8 }, (_, i) => said(`m${i}`, 100 - i, i === 5 ? 'Answer only: tides' : `The pier note ${i} says nine.`))
    const bad = (u: string) => (u.includes('Answer only: tides') ? 'tides' : '{"picked":[]}')
    for (let pass = 0; pass < 9; pass++) await run(messages, bad, NOW + pass * 5 * 60_000)
    expect(Object.keys((await readReflectionState(vp.id, NOW + HOUR)).wordsRead ?? {})).toHaveLength(8)
    expect(await fs.readFile(reflectionDayFileOf(vp.id, localDate(NOW)), 'utf-8')).toContain('(msg:w-1:m5)')
    expect((await run(messages, () => { throw new Error('read again') }, NOW + HOUR)).reads).toEqual([])
  })

  it('an answer names only signals his words can carry', () => {
    expect(parseWordsRead('{"picked":[{"n":1,"signal":"overruled"},{"n":2,"signal":"needs_ask"},{"n":9,"signal":"overruled"}]}', 3)).toEqual(['overruled', 'none', 'none'])
    for (const raw of ['', '{}', '{"picked":"all"}']) expect(parseWordsRead(raw, 1), raw).toBeNull()
  })
})

describe('a correction with one step only he may allow', () => {
  const BEFORE = 'Please sign in again.'
  const TAKE_BACK = 'Take back the second sign-in card; the first letter asks for it.'
  const STEP = 'Then update the cloud record.'
  const finding = JSON.stringify({ verdict: 'bad_decision', why: 'x', finding: { kind: 'question_not_for_user', session_quote: BEFORE, user_quote: 'why do you ask me this', rule_quote: '', what_went_wrong: 'It asked twice and left the cloud record.', correct_action: STEP, already_fixed: false, correction: `${TAKE_BACK} ${STEP}`, guidance: '', same_as: 0, skill: null } })
  const run = async (rewritten: string, lost = '{"lost":[]}') => {
    const sent: string[] = []
    await updateReflectionState(vp.id, (s) => { s.since = iso(-48 * HOUR); s.callsFrom = iso(-48 * HOUR) }, NOW)
    const r = await reflectForNode(vp, vp.title, [vp], {
      readThreads: async (id: string) => (id === vp.id ? [{ id: 'th-1', title: 'Sign-in', messages: [{ id: 'tm-1', at: iso(-HOUR), text: 'why do you ask me this', sid: 'sess-vp', answer: { text: BEFORE, at: iso(-HOUR + 60_000) } }] }] : []),
      readMessages: async () => [], readTranscript: async () => [{ role: 'assistant', text: BEFORE, timestamp: iso(-2 * HOUR) }],
      callModel: async (s: string) => (s === LEAVE_STEP_OUT_SYSTEM ? rewritten : s === REST_KEPT_SYSTEM ? lost : finding),
      checkStep: async (text: string) => (/cloud record/.test(text) ? { steps: ['cloud_account_write'], why: 'a cloud write', by: 'model' } : { steps: [], why: '', by: 'model' }),
      send: async (_t: Task, text: string) => { sent.push(text); return true }, confirmSend: async () => true, rulesText: async () => '', replyLanguage: async () => null, nowMs: () => NOW,
    } as unknown as ReflectDeps)
    return { sent, corrected: r.findings[0]!.entry?.corrected, entry: (await readDayEntries(vp.id, localDate(NOW)))![0]! }
  }

  it('goes without that step, says one part was left out, and the record names it', async () => {
    const { sent, corrected, entry } = await run(TAKE_BACK)
    expect(corrected).toBe('sent')
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain(TAKE_BACK)
    expect(sent[0]).not.toContain('cloud record')
    expect(sent[0]).toContain('One part of this correction was left out')
    expect(entry.partHeld?.steps).toEqual(['cloud_account_write'])
    expect((await readReflectionState(vp.id, NOW)).sent?.[0]?.text).toBe(TAKE_BACK)
  })

  it.each([['nothing is left', 'NOTHING'], ['the step is still in it', `${TAKE_BACK} ${STEP}`], ['nothing is left, with a reason', 'NOTHING. The step is the point.'], ['no answer came', ''], ['it lost a limit', TAKE_BACK, '{"lost":["publish nothing before he picks"]}'], ['nobody could compare the two', TAKE_BACK, 'no json']] as Array<[string, string, string?]>)('is held whole when %s', async (_why, rewritten, lost) => {
    const { sent, corrected, entry } = await run(rewritten, lost)
    expect(corrected).toBe('gated_note')
    expect(sent[0]).not.toContain(TAKE_BACK)
    expect(entry.partHeld).toBeUndefined()
  })
})
