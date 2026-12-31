/**
 * One block of a turn stored twice, as a decision and as the answer beside it, is one message after the step `decision_pairs`
 * (src/core/org/thread-decision-pairs.ts): found by what was stored of the two, joined only where one says all of the other to the
 * letter. No word is lost, his pick and his read marks stay, nothing else he sees moves, not at the next write either, and the way
 * back leaves the store as it was. A card for each case, then many made up. On both stores. Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-decision-pairs'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { inShape } from '../../../src/core/org/thread-one-shape-steps.js'
import { answerMark } from '../../../src/core/org/answer-mark.js'
import { askSaidKey } from '../../../src/core/org/ask-in-words.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'
import { storedReplies } from '../../../src/core/org/thread-one-shape.js'
import { afterNextWrite, seesOf } from '../../../src/core/org/thread-step-check.js'
import { normalizeThreads } from '../../../src/core/org/threads-model.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { patchThread, readThreads, storedThreads } from '../../../src/core/org/threads-store.js'

type Raw = any
const step = 'decision_pairs' as const, N = 'bed-a', AWAY = 'bed-b', SID = 'sess-bed'
const T0 = Date.now() - 6 * 3600_000, at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const WORDS = 'The red ones are in the basket.\n\nThey need a bed of forty centimetres, and the near bed is full of roots.', PART = 'The red ones are in the basket.', MORE = `${WORDS}\n\nThe hedge can wait.`, OTHER = 'The frost is over.'
const ASK = 'Clear it on Friday?', D = 'rp-0000000000d1', A = 'rp-0000000000a1', TM = (n: number) => `tm-00000000000${n}`
const pick = { acted: { at: at(60.1), how: 'choice', by: 'human', pick: { id: 'o1', label: 'Yes' } } }, ack = { acted: { at: at(70), how: 'ack', by: 'human' } }

const said = (id: string, more: Raw = {}): Raw => ({ id, name: id === D ? 'A2' : 'A1', at: at(60), filedAt: at(60), kind: 'answer', from: 'answer', placed: true, text: WORDS, sid: SID, write: 'msg-9', msgId: 'msg-9', ...more })
const decision = (more: Raw = {}): Raw => said(D, { kind: 'ask', from: 'ask', at: at(60.02), ask: ASK, askId: 'ask-000000000001', options: ['Yes', 'No'], msgId: undefined, ...more })
/** The decision was put by a thread_update, whose name is no chat message's. */
const byCall = { write: 'oc-bed00000001', at: at(60) }, atEnd = { write: undefined, at: at(61), filedAt: at(61) }
const his = (n: number, min: number, replies: Raw[], more: Raw = {}): Raw => ({ id: TM(n), at: at(min), text: `Question ${n} of his?`, via: 'chat', readsNothing: true, req: n, round: 'A', ...(replies.length ? { replies } : {}), ...more })
const D2 = 'rp-0000000000d2', PRESSED = { acted: { ...pick.acted, at: at(60.3) } }, LEGACY = { acted: { at: at(60.03), how: 'legacy' } }, BARE = { sid: undefined, by: undefined, write: undefined }
const older = () => ({ ...said('rp-0000000000a0', { ...ack, text: OTHER, at: at(5), write: 'msg-2', msgId: 'msg-2' }), name: 'A0' })
/** The decision once more, an id of its own, a moment later in the store. */
const again = (more: Raw = {}): Raw => decision({ id: D2, name: 'A3', askId: 'ask-000000000002', filedAt: at(60.03), ...more })
const card = (messages: Raw[], more: Raw = {}): Raw => {
  const d = messages.flatMap((m) => m.replies ?? []).find((r: Raw) => r.kind === 'ask'), waits = d && !d.acted
  return { title: 'Bulbs', titled: true, by: `task:${N}`, tno: 1, createdAt: at(0), updatedAt: at(61), ...(waits ? { state: 'needs', ask: ASK, askId: d.askId, options: [{ label: 'Yes' }, { label: 'No' }], needsAt: d.at } : { state: 'answered' }), reply: d?.text ?? OTHER, replyAt: d?.at ?? at(60), reply_by: `task:${N}`, reply_sid: SID, messages, ...more }
}
const two = (a: Raw = {}, d: Raw = {}, more: Raw = {}): Raw => card([his(1, 1, [said(A, a)]), his(2, 8, [decision(d)])], more)

interface Case { t: () => Raw; /** What tells the two for one, whose words stay, and whether the answer stood unread. */ is?: [string, string, boolean]; why?: string; for?: number[]; /** What speaks against one turn, or the field that holds the pair back. */ but?: string[]; /** The decision that stays, where it is stored twice. */ stays?: string; /** The id it is known by, where that is the other's. */ id?: string }
const CASES: Record<string, Case> = {
  'a card line, the answer not read': { t: () => two(), is: ['write', 'same', true], for: [1] },
  'the same, the answer acknowledged': { t: () => two(ack), is: ['write', 'same', false], for: [1] },
  'the turn end filed both': { t: () => two({}, { from: 'answer', at: at(60), msgId: 'msg-9' }), is: ['write', 'same', true], for: [1] },
  'the decision holds the answer': { t: () => two({ text: PART }), is: ['write', 'decision', true], for: [1] },
  'the answer holds the decision': { t: () => two({ text: MORE }), is: ['write', 'answer', true], for: [1] },
  'the same, its question marked as said in its words': { t: () => two({ text: `${WORDS} ${ASK}\n\nThe hedge can wait.` }, { text: `${WORDS} ${ASK}`, askSaid: askSaidKey(ASK, `${WORDS} ${ASK}`) }), is: ['write', 'answer', true], for: [1] },
  'a thread_update, and he chose before the turn ended': { t: () => two(atEnd, { ...byCall, ...pick }), is: ['turn', 'same', true], for: [1] },
  'the same, he answered in his own words': { t: () => card([his(1, 1, [said(A, atEnd)]), his(2, 8, [decision({ ...byCall, acted: { at: at(60.5), how: 'reply', by: 'human', ended: true } })]), his(3, 60.5, [], { reactsTo: { name: 'A2' }, req: undefined })]), is: ['turn', 'same', true], for: [1] },
  'a thread_update that still waits': { t: () => two(atEnd, byCall), is: ['turn', 'same', true], for: [1] },
  'no write named, the very time of the end': { t: () => two({ write: undefined }, { at: at(60), write: undefined, sid: undefined }), is: ['moment', 'same', true], for: [1] },
  // Before a message named its write: the card's line a second after the end of its turn, whose answer has the time of the chat's row.
  'an older card line': { t: () => two({ write: undefined }, { write: undefined, sid: undefined }), is: ['end', 'same', true], for: [1] },
  'the same, the answer says more, and both read': { t: () => two({ write: undefined, text: MORE, ...ack }, { write: undefined, ...pick }), is: ['end', 'answer', false], for: [1] },
  'the same, he chose, and the answer he has not read says more': { t: () => two({ write: undefined, text: MORE }, { write: undefined, ...pick }), why: 'still_to_read' },
  'the same, he wrote in between': { t: () => card([his(1, 1, [said(A, { write: undefined })]), his(2, 8, [decision({ write: undefined })]), his(3, 60.01, [])]), why: 'unproven', but: ['his_between'] },
  // His choice may have begun the turn that said them again.
  'the same, the words said again under his choice': { t: () => card([his(1, 1, []), his(2, 8, [decision({ write: undefined, ...PRESSED })]), his(3, 60.3, [said(A, { write: undefined, at: at(60.7), filedAt: at(60.7) })], { reactsTo: { name: 'A2' }, onQuestion: { askId: 'ask-000000000001', named: true } })]), why: 'unproven', but: ['his_between'] },
  'the same, under his older question, after his choice': { t: () => two({ write: undefined, at: at(60.7), filedAt: at(60.7) }, { write: undefined, ...PRESSED }), why: 'still_to_read' },
  'the same words an hour later': { t: () => two({ write: undefined, at: at(1) }, { write: undefined }), why: 'unproven', but: ['call', 'his_between', 'time'] },
  'the first post and a decision, no write named': { t: () => ({ ...card([his(2, 8, [decision({ write: undefined })])]), opener: { id: 'rp-0000000000f1', text: WORDS, at: at(60), from: 'node', by: `task:${N}`, req: 1, round: 'A' } }), why: 'first_post' },
  // The store's own reading of a slot written again: both are answers he was given.
  'an answer written where an older one stood': { t: () => card([his(1, 1, [older(), said(A, { replaces: 'A0', ...ack })]), his(2, 8, [decision(pick)])]), is: ['write', 'same', false], for: [1] },
  'the same decision twice, the first put aside for the second': { t: () => card([his(1, 1, [decision(LEGACY), again({ ...BARE, ...pick })])]), is: ['moment', 'same', false], stays: D2 },
  'the same, he answered the first': { t: () => card([his(1, 1, [decision(pick), again({ ...BARE, acted: { at: at(75), how: 'legacy' } })])]), is: ['moment', 'same', false], stays: D },
  'the same, the second waits': { t: () => card([his(1, 1, [decision(LEGACY), again(BARE)])], { askId: 'ask-000000000002', state: 'needs', ask: ASK, options: [{ label: 'Yes' }, { label: 'No' }], needsAt: at(60.02) }), is: ['moment', 'same', false], stays: D2 },
  // The id that something on the card names is the one that is kept.
  'the same, and his choice names the first': { t: () => card([his(1, 1, [decision(LEGACY), again({ ...BARE, ...pick })]), his(3, 60.2, [], { onQuestion: { askId: 'ask-000000000001', named: true } })]), is: ['moment', 'same', false], stays: D2, id: 'ask-000000000001' },
  'the same, and the report names the first': { t: () => card([his(1, 1, [decision(LEGACY), again({ ...BARE, ...pick })])], { reportAsk: { id: 'ask-000000000001', at: at(60.02), kind: 'decision', ask: ASK } }), is: ['moment', 'same', false], stays: D2, id: 'ask-000000000001' },
  'the same, the card asks by the first, which was put aside': { t: () => card([his(1, 1, [decision(LEGACY), again(BARE)])], { askId: 'ask-000000000001', state: 'needs', ask: ASK, options: [{ label: 'Yes' }, { label: 'No' }], needsAt: at(60.02) }), why: 'would_change' },
  'the same, and two messages of his name one each': { t: () => card([his(1, 1, [decision(LEGACY), again({ ...BARE, ...pick })]), his(3, 60.2, [], { onQuestion: { askId: 'ask-000000000001', named: true } }), his(4, 60.4, [], { onQuestion: { askId: 'ask-000000000002', named: true } })]), why: 'named' },
  'the same decision twice, and he chose two things': { t: () => card([his(1, 1, [decision(pick), again({ ...BARE, acted: { ...pick.acted, pick: { id: 'o2', label: 'No' } } })])]), why: 'other_question' },
  'one write, two questions under the same words': { t: () => card([his(1, 1, [decision(LEGACY), again({ ...BARE, ...pick, ask: 'Clear it on Monday?' })])]), why: 'other_question' },
  'the same decision asked again an hour later': { t: () => card([his(1, 1, [decision(LEGACY), again({ ...BARE, ...pick, at: at(125), filedAt: at(125) })])]), why: 'unproven', but: ['call', 'time'] },
  'both under one message of his': { t: () => card([his(1, 1, [said(A, ack), decision(pick)])]), is: ['write', 'same', false] },
  'a card he closed': { t: () => two(ack, pick, { closed: { how: 'dropped', at: at(80), by: 'human' } }), is: ['write', 'same', false], for: [1] },
  'the answer still in the slot of his message, not marked as filed': { t: () => card([his(1, 1, [said(A)], { answer: { text: WORDS, at: at(60), part: true, sid: SID, msgId: 'msg-9' } }), his(2, 8, [decision()])]), is: ['write', 'same', true], for: [1] },
  'two blocks of one write': { t: () => two({ text: OTHER }), why: 'other_words' },
  'the first post and a decision': { t: () => ({ ...card([his(2, 8, [decision()])]), opener: { id: 'rp-0000000000f1', text: WORDS, at: at(60), from: 'node', by: `task:${N}`, req: 1, round: 'A', replies: [said(A, { kind: 'update', from: 'opener' })] } }), why: 'first_post' },
  'a message another task numbered': { t: () => card([his(1, 1, [said(A)], { reqNode: 'bed-c' }), his(2, 8, [decision()])]), why: 'another_node' },
  'a decision that ended by no act of his, the answer not read': { t: () => two({}, { acted: { at: at(75), how: 'done' } }), why: 'still_to_read' },
  // His press is no reading of words he never had before him.
  'he chose, and the answer he has not read says more': { t: () => two({ text: MORE }, pick), why: 'still_to_read' },
  'the same, put by a thread_update': { t: () => two({ ...atEnd, text: MORE }, { ...byCall, ...pick }), why: 'still_to_read' },
  'he chose, and what a later end said stands in the decision': { t: () => two({ ...atEnd, at: at(75), text: PART }, { ...byCall, ...pick }), why: 'still_to_read' },
  'he chose, and acknowledged the answer that says more': { t: () => two({ text: MORE, ...ack }, pick), is: ['write', 'answer', false], for: [1] },
  'an answer that corrects another, the agent said so': { t: () => card([his(1, 1, [older(), said(A, { replaces: 'A0', corrects: true })]), his(2, 8, [decision()])]), why: 'holds_more', but: ['replaces', 'corrects'] },
  'a decision that does not say which call put it': { t: () => two({ ...atEnd, at: at(66) }, { ...byCall, ...pick, write: undefined }), why: 'unproven', but: ['call'] },
  // Nothing stored says that these came from one turn: they stay, and are named.
  'he asked something else before the turn ended': { t: () => card([his(1, 1, [said(A, atEnd)]), his(2, 8, [decision({ ...byCall, ...pick })]), his(3, 60.6, [])]), why: 'unproven' },
  'another session said the same later': { t: () => two({ ...atEnd, sid: 'sess-hedge' }, { ...byCall, ...pick }), why: 'unproven', but: ['session'] },
  'he asked again after the decision and had the same words': { t: () => card([his(2, 8, [decision({ ...byCall, ...pick })]), his(3, 60.9, [said(A, atEnd)])]), why: 'unproven', but: ['his_between'] },
  'two chat messages of two turns': { t: () => two({ write: 'msg-12', msgId: 'msg-12', at: at(75) }, { msgId: 'msg-9', ...pick }), why: 'unproven', but: ['time', 'write'] },
}
const NAMES = Object.keys(CASES), th = (i: number) => `th-${String(i + 1).padStart(12, '0')}`
const cards = (): Raw[] => NAMES.map((k, i) => ({ ...CASES[k]!.t(), id: th(i) }))
const readOne = (t: Raw): Raw => normalizeThreads({ version: 1, taskId: N, threads: [t] }, N).threads[0]
const stored = async (n = N): Promise<Raw[]> => JSON.parse(JSON.stringify((await storedThreads(n)).stored)).threads
const replies = (t: Raw): Raw[] => storedReplies(t) as Raw[]
/** What he sees, but for the message that went. */
const sees = (t: Raw, gone = A) => { const { words, ...s } = seesOf(t, Date.now()), { [gone]: _gone, ...rest } = words; return { ...s, words: rest } }

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['the JSON files', false], ['the Threads database', true]] as const)('on %s', (_name, onDb) => {
  beforeEach(async () => {
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    await fsp.mkdir(dir, { recursive: true })
    _resetThreadsBackendForTesting(onDb)
    for (const n of [N, AWAY]) await fsp.writeFile(path.join(dir, `${n}.json`), JSON.stringify({ version: 1, taskId: n, threads: n === N ? cards() : [{ ...cards()[0], id: 'th-000000000099' }] }))
    expect(await useThreadsDb()).toBe(onDb)
  })

  it('counts and writes nothing; joins what it counted; finds no more; and goes back', async () => {
    const was = await stored(), away = await stored(AWAY), before = Object.fromEntries((await readThreads(N)).threads.map((t) => [t.id, t]))
    const dry = await runOneShape({ dryRun: true, step, skip: [AWAY] }), got = dry.decision_pairs!
    expect(await stored(), 'a dry run writes nothing').toEqual(was)
    const told = Object.fromEntries(NAMES.map((k, i) => { const p = got.pairs.first.find((x) => x.thread === th(i)), s = got.stays.first.find((x) => x.thread === th(i)); return [k, p ? { is: [p.found, p.words, p.unread], for: p.answers } : s ? { why: s.why, ...(CASES[k]!.but ? { but: (s.holds ?? [...(s.lacks ?? [])].sort()) } : {}) } : {}] }))
    expect(told).toEqual(Object.fromEntries(NAMES.map((k) => { const { is, why, for: f, but } = CASES[k]!; return [k, is ? { is, for: f ?? [] } : why ? { why, ...(but ? { but } : {}) } : {}] })))
    const joins = NAMES.filter((k) => CASES[k]!.is), unread = joins.filter((k) => CASES[k]!.is![2])
    expect([dry.steps, dry.not_adding_up.count, dry.left_out, got.joined, got.unread, got.stay]).toEqual([[step], 0, { named: 1, tasks: 1, threads: 0 }, joins.length, unread.length, NAMES.filter((k) => CASES[k]!.why).length])
    expect(dry.before.unread - dry.after.unread).toBe(unread.length)
    expect(JSON.stringify(dry)).not.toMatch(/basket|frost|hedge|Friday|of his\?/i)

    const wrote = await runOneShape({ dryRunAt: dry.at, step })
    expect([wrote.decision_pairs, wrote.left_out, await stored(AWAY)]).toEqual([got, dry.left_out, away])
    const now = await stored(), read = (await readThreads(N)).threads
    for (const [i, k] of NAMES.entries()) {
      const [x, y] = [was[i], now.find((t) => t.id === th(i))], c = CASES[k]!
      if (!c.is) { expect(y, k).toEqual(x); continue }
      const stays = c.stays ?? D, went = c.stays ? [D, D2].find((id) => id !== stays) : A
      const [d, e] = [x, y].map((t) => replies(t).find((r) => r.id === stays)), gone = replies(x).find((r) => r.id === went)
      expect(replies(y).map((r) => r.id), k).toEqual(replies(x).map((r) => r.id).filter((id) => id !== went))
      expect([d.text, gone.text].every((w) => e.text.includes(w)) && [d.text, gone.text].includes(e.text), k).toBe(true)
      // His pick, his read mark and all else of the decision.
      const { text: _t, for: _f, askSaid: _s, msgId: _m, sid: _i, write: _w, askId, tookIds, ...rest } = e
      expect(tookIds, k).toEqual([went])
      expect(askId, k).toBe(c.id ?? d.askId)
      if (c.stays) expect(e.sid, k).toBe(SID)
      expect(d, k).toMatchObject(rest)
      expect(e.for, k).toEqual(c.for)
      const [b, z] = [sees(before[th(i)], went), sees(read.find((t) => t.id === th(i)), went)]
      expect(z, k).toEqual({ ...b, unread: b.unread - (c.is[2] ? 1 : 0), thread: c.is[2] && b.thread === 'read' ? z.thread : b.thread })
    }
    // The next write on the node brings none of them back.
    await patchThread(N, th(NAMES.indexOf('another session said the same later')), { tldr: 'Bulbs, again' } as never, `task:${N}`)
    for (const [i, k] of NAMES.entries()) if (CASES[k]!.is) expect(replies((await stored()).find((t) => t.id === th(i))).filter((r) => r.text.includes(PART)), k).toHaveLength(1)
    expect((await runOneShape({ dryRun: true, step, skip: [AWAY] })).decision_pairs).toMatchObject({ joined: 0, unread: 0, stay: got.stay })
  })

  it('goes back to what was stored, to the letter; leaves out a card it is told to; and is never made without its name', async () => {
    const was = await stored(), skip = [AWAY, th(0)], dry = await runOneShape({ dryRun: true, step, skip })
    expect([dry.decision_pairs!.pairs.first.some((x) => x.thread === th(0)), dry.left_out]).toEqual([false, { named: 2, tasks: 1, threads: 1 }])
    const wrote = await runOneShape({ dryRunAt: dry.at, step })
    expect((await stored())[0]).toEqual(was[0])
    const back = await takeOneShapeBack('all', { step, written: wrote.at, dryRun: true })
    await takeOneShapeBack('all', { step, written: wrote.at, dryRunAt: back.at })
    expect(await stored()).toEqual(was)
    expect((await runOneShape({ dryRun: true })).steps).not.toContain(step)
  })
})

it.each([['the first was put aside', LEGACY, pick], ['he answered the first', pick, LEGACY], ['neither is answered', {}, {}]] as const)('one decision stored twice and its answer beside it, under an older message where an answer stood: one message (%s)', (_how, first, second) => {
  const t = { ...card([his(1, 1, [older(), said(A, { replaces: 'A0', ...ack })]), his(2, 8, [decision(first), again({ ...BARE, ...second })])], 'acted' in second || 'acted' in first ? { state: 'answered', ask: undefined, askId: undefined, options: undefined, needsAt: undefined } : { askId: 'ask-000000000002' }), id: th(0) }
  const kept = JSON.parse(JSON.stringify(t)), x = inShape(kept, readOne, Date.now(), [step], { named: new Set() }), left = replies(x.made)
  expect([x.faults, x.decided!.stays, x.decided!.done.length]).toEqual([[], [], 2])
  expect(left.map((r) => r.text)).toEqual([OTHER, WORDS])
  expect(left[1]).toMatchObject({ kind: 'ask', sid: SID, for: [1], id: first === pick ? D : D2, ...('acted' in first || 'acted' in second ? pick : {}) })
  const [b, z] = [seesOf(readOne(kept), Date.now()), seesOf(readOne(x.made), Date.now())]
  expect([z.thread, z.unread, z.waits, z.words['rp-0000000000a0']]).toEqual([b.thread, b.unread, b.waits, b.words['rp-0000000000a0']])
})

it('many made-up cards: every number adds up, each goes back, no word is lost, nothing he sees moves now or at the next write', () => {
  let n = 7
  const rnd = () => ((n = (n * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff), any = <X,>(xs: readonly X[]): X => xs[Math.floor(rnd() * xs.length)]!
  const TEXTS = [WORDS, WORDS, WORDS, PART, MORE, OTHER], ACTS = [{}, {}, ack, { acted: { at: at(60), how: 'told' }, told: true }, { acted: { at: at(75), how: 'done' } }], PICKS = [{}, {}, pick, { acted: { at: at(75), how: 'done' } }, ack]
  const count = { joined: 0, unread: 0, longer: 0, elsewhere: 0 }, why = new Set<string>()
  for (let i = 0; i < 1500; i++) {
    const door = any([[{}, {}], [atEnd, byCall], [{ write: undefined, msgId: undefined }, { at: at(60), write: undefined }], [{ write: undefined }, { write: undefined }]] as const)
    const a = said(A, { ...door[0], text: any(TEXTS), ...any(ACTS), ...(rnd() < 0.2 ? { noAnswer: true } : {}) }), d = decision({ ...door[1], text: any(TEXTS), ...any(PICKS), ...(rnd() < 0.2 ? { for: [3] } : {}) })
    const slot = rnd() < 0.5 ? { answer: { text: a.text, at: a.at, part: true, sid: SID, msgId: 'msg-9' } } : {}, filed = 'answer' in slot && rnd() < 0.6 ? { answerFiled: answerMark(slot.answer as never) } : {}
    const beside = rnd() < 0.4 ? [{ ...said('rp-0000000000c1', { text: any(TEXTS), at: at(30), write: 'msg-5', msgId: 'msg-5', ...any(ACTS) }), name: 'A9' }] : [], one = rnd() < 0.25, first = rnd() < 0.5
    const messages = one ? [his(1, 1, [...beside, a, d], { ...slot, ...filed })] : [his(1, 1, first ? [...beside, a] : [d], first ? { ...slot, ...filed } : {}), his(2, 8, first ? [d] : [...beside, a], first ? {} : { ...slot, ...filed })]
    const t = { ...card([...messages, his(3, 9, rnd() < 0.5 ? [] : [{ ...said('rp-0000000000c2', { text: OTHER, at: at(12), write: 'msg-6', msgId: 'msg-6', ...ack }), name: 'A8' }])], rnd() < 0.2 ? { closed: { how: 'dropped', at: at(80), by: any(['human', 'agent']) } } : {}), id: th(i) }
    const kept = JSON.parse(JSON.stringify(t)), x = inShape(kept, readOne, Date.now(), [step], { named: new Set() }), p = x.decided!
    expect([x.faults, kept], `card ${i}`).toEqual([[], JSON.parse(JSON.stringify(t))])
    for (const s of p.stays) why.add(s.why)
    if (!p.done.length) { expect(x.changes, `card ${i}`).toBe(false); continue }
    const [was, is] = [readOne(kept), readOne(x.made)], [b, z] = [sees(was), sees(is)]
    expect(z, `card ${i}`).toEqual({ ...b, unread: z.unread, thread: z.thread })
    // On a closed card nothing is his to read, so none is counted as one less.
    if (was.closed) expect(p.done.some((y) => y.unread), `card ${i}`).toBe(false)
    else expect(b.unread - z.unread, `card ${i}`).toBe(p.done.filter((y) => y.unread).length)
    if (b.unread === z.unread) expect(z.thread, `card ${i}`).toBe(b.thread)
    // What went unread was in the decision when he acted on it, and nothing was added to it after.
    for (const y of p.done) if (d.acted && !a.acted) expect([replies(x.made).find((r) => r.id === D).text === d.text, !['turn', 'end'].includes(y.found) || y.words === 'same'], `card ${i} what he had before him`).toEqual([true, true])
    const texts = replies(x.made).map((r) => r.text)
    for (const r of replies(kept)) expect(texts.some((w) => w.includes(r.text)), `card ${i} ${r.id}`).toBe(true)
    // The next write files the answer a second time on none.
    expect(replies(afterNextWrite(is, Date.now())).filter((r) => !replies(is).some((o) => o.id === r.id) && r.text === a.text), `card ${i} after a write`).toEqual([])
    expect(inShape(x.made, readOne, Date.now(), [step], { named: new Set() }).changes, `card ${i} again`).toBe(false)
    const work = (q: Raw) => requestsOf(q).filter((v) => v.status === 'working' && v.shared?.length && !v.replies.length).length
    expect(work(is), `card ${i} answered elsewhere`).toBe(work(was))
    count.elsewhere += requestsOf(is).filter((v) => v.status === 'done' && v.shared?.length && !v.replies.length).length
    count.joined++; count.unread += p.done.filter((y) => y.unread).length; count.longer += p.done.filter((y) => y.words === 'answer').length
  }
  // Its answer is the decision under another message now: it is done as it was, and the step says so where it is not.
  expect(count.elsewhere).toBeGreaterThan(50)
  expect(count.joined).toBeGreaterThan(300); expect(count.unread).toBeGreaterThan(100); expect(count.longer).toBeGreaterThan(30)
  expect([...why]).toEqual(expect.arrayContaining(['other_words', 'still_to_read']))
})
