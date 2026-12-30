/**
 * A decision that stands only on the card, with no message that asks it (a card from before every reply was kept), is one
 * like any other (src/core/org/ask-unfiled.ts; 2026-12-28): a plain write of the agent, which used to take it from him with
 * its choices, leaves it open, and what ended it before still does. Both backends, the stored card written as it was then.
 * Invented garden data in a temp home.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ask-unfiled'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { waitingOnCard } from '../../../src/core/org/asked-answer.js'
import { applyReplyCards } from '../../../src/core/org/reply-card.js'
import { withAskFiled } from '../../../src/core/org/ask-unfiled.js'
import { unansweredOf } from '../../../src/core/org/thread-status5.js'
import { validReplies } from '../../../src/core/org/thread-requests.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { fileThreadMessage, mergeThread, patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type Raw = Record<string, any>
const N = 'bed-a', BY = `task:${N}` as const, ID = 'th-00000000000a', TWO = 'th-00000000000b', SID = '5e55104a-0000-4000-8000-0000000b0a01'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const dir = path.join(WALNUT_HOME, 'org', 'threads')
const tm = (n: number) => `tm-${String(n).padStart(12, '0')}`, rp = (n: number) => `rp-${String(n).padStart(12, '0')}`
const ASK = 'Oak or pine?', WORDS = 'Two posts of the fence are rotten. Oak lasts longer, and pine is half the price.', PICKS = ['Oak', 'Pine']
const FIRST = 'Two posts of the fence are rotten.', LAST = 'Oak lasts longer, and pine is half the price.'

const told = (n: number, req: number, text: string, at: number): Raw => ({ name: `A${n}`, id: rp(req * 10 + n), at: ago(at), filedAt: ago(at), kind: 'answer', text, from: 'answer', placed: true, by: BY, sid: SID, acted: { at: ago(at - 1), how: 'ack' } })
const asked = (req: number, text: string, at: number, more: Raw = {}): Raw => ({ id: tm(req), at: ago(at), text, via: 'chat', req, round: 'A', sid: SID, replies: [told(1, req, `Answer ${req}.`, at - 1)], ...more })
const base = (more: Raw = {}): Raw => ({ id: ID, title: 'Fence', titled: true, state: 'needs', by: BY, tno: 1, createdAt: ago(90), updatedAt: ago(30), ask: ASK, options: PICKS.map((label, i) => ({ id: `o${i}`, label })), needsAt: ago(30),
  reply: WORDS, replyAt: ago(30), reply_by: BY, reply_sid: SID, messages: [asked(1, 'How is the fence?', 80), asked(2, 'And the gate?', 60)], ...more })
const QUESTION = { kind: 'ask', from: 'ask', ask: ASK, options: PICKS, askId: 'ask-aaaaa1', acted: undefined }
/** Each way such a card is stored. */
const SHAPES: Array<[string, () => Raw]> = [
  ['with an id', () => base({ askId: 'ask-aaaaa1' })],
  ['with no id', () => base()],
  ['with no choices', () => base({ options: undefined })],
  ['with no words but the question', () => base({ reply: undefined, replyAt: undefined, reply_by: undefined, reply_sid: undefined })],
  ['with its words a message that asks nothing', () => { const t = base({ askId: 'ask-aaaaa1' }); t.messages[1].replies.push({ ...told(2, 2, WORDS, 30), kind: 'update', acted: undefined }); return t }],
  ['with a later result over its message', () => { const t = base({ askId: 'ask-aaaaa1' }); t.messages[1].replies.push({ ...told(2, 2, WORDS, 30), ...QUESTION }, { ...told(3, 2, 'The gate is painted.', 20), acted: undefined }); return t }],
  ['with an older wording and a later result over its message', () => { const t = base({ askId: 'ask-aaaaa1' }); t.messages[1].replies.push({ ...told(2, 2, 'Larch or pine for the posts?', 40), ...QUESTION, ask: 'Larch or pine?', options: ['Larch', 'Pine'] }, { ...told(3, 2, WORDS, 30), ...QUESTION }, { ...told(4, 2, 'The gate is painted.', 20), acted: undefined }); return t }],
  ['with an older wording, a later result and no id', () => { const t = base(); t.messages[1].replies.push({ ...told(2, 2, 'Larch or pine for the posts?', 40), ...QUESTION, askId: undefined, ask: 'Larch or pine?', options: ['Larch', 'Pine'] }, { ...told(3, 2, WORDS, 30), ...QUESTION, askId: undefined }, { ...told(4, 2, 'The gate is painted.', 20), acted: undefined }); return t }],
  ['with no id beside an older question', () => { const t = base(); t.messages[0].replies.push({ ...told(2, 1, 'Paint or oil for the gate?', 70), ...QUESTION, askId: undefined, ask: 'Paint or oil?', options: ['Paint', 'Oil'] }, { ...told(3, 1, 'The gate is dry.', 65), acted: undefined }); return t }],
  ['with messages that have no number yet', () => { const t = base({ askId: 'ask-aaaaa1' }); for (const m of t.messages) { delete m.req; delete m.round; delete m.replies } return t }],
  ['with answers kept the old way, and no numbers', () => { const t = base({ askId: 'ask-aaaaa1' }); for (const m of t.messages) { m.answer = { text: m.replies[0].text, at: m.replies[0].at }; m.readAt = m.replies[0].acted.at; delete m.req; delete m.round; delete m.replies } return t }],
  ...([['its task', { from: 'node', by: BY }], ['the task above it', { from: 'lead', by: 'task:shed-b' }], ['him', { from: 'human', by: 'human' }]] as const)
    .map(([who, writer]): [string, () => Raw] => [`with a first post by ${who} alone, and no number yet`, () => base({ askId: 'ask-aaaaa1', messages: [], opener: { id: rp(99), text: 'A new hose came.', at: ago(85), ...writer } })]),
]

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  const put = async (threads: Raw[]) => {
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs(); setAnswerBeforeAsk(true)
    await fsp.writeFile(path.join(dir, `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads }))
    if (onDb) { _resetThreadsBackendForTesting(true); await readThreads(N) }
  }
  const thread = async (id = ID): Promise<Raw> => (await readThreads(N)).threads.find((t) => t.id === id) as Raw
  const waits = async (id = ID) => waitingOnCard(await thread(id) as never).map((w) => [w.ask, w.labels.join()])
  const replies = async (id = ID): Promise<Raw[]> => { const t = await thread(id); return [t.opener, ...t.messages].flatMap((m: Raw) => validReplies(m?.replies) as Raw[]) }
  const node = (patch: Raw) => patchThread(N, ID, patch as never, BY, { sid: SID, host: '__local__' }, { author: true })
  const write = (text: string) => fileThreadMessage(N, { text, at: new Date().toISOString(), via: 'follow-up', threadId: ID, sid: SID } as never)

  describe.each(SHAPES)('a decision only its card shows, %s', (_shape, made) => {
    const labels = () => (made().options ?? []).map((o: Raw) => o.label).join()

    it.each<[string, Raw]>([
      ['done alone', { state: 'answered' }],
      ['done with a reply', { state: 'answered', reply: 'The gate is painted.' }],
      ['at work with a reply', { state: 'working', reply: 'I am painting the gate.' }],
      ['done with a reply that covers the others', { state: 'answered', reply: 'The fence and the gate, in short.', covers: 'now' }],
      ['a new title alone', { title: 'Fence and gate' }],
    ])('stays with its choices and its words when the agent writes %s', async (_how, patch) => {
      await put([made()])
      const now = await thread(), newest = [now.replyAt, ...(await replies()).map((r) => r.at)].filter(Boolean).sort().at(-1)
      await node(patch.covers ? { ...patch, covers: newest } : patch)
      expect(await waits()).toEqual([[ASK, labels()]])
      // No word of it is lost, and it is asked once.
      const all = await replies(), its = all.filter((r) => r.kind === 'ask' && r.ask === ASK)
      expect(its.map((r) => [r.ask, !!r.acted])).toEqual([[ASK, false]])
      if (made().reply) expect(all.some((r) => r.text.includes(WORDS))).toBe(true)
    })

    it.each<[string, () => Promise<unknown>]>([
      ['he types the choice', () => write('Oak')],
      ['he writes his own answer', () => write('Take steel posts, please.')],
      ['he closes the card', () => patchThread(N, ID, { close: 'dropped' } as never, 'human')],
      ['he acknowledges the whole card', () => patchThread(N, ID, { close: 'acked' } as never, 'human')],
      ['the agent says it is void, and why', () => node({ outdated: 'The fence was sold.' })],
    ])('ends when %s', async (_how, act) => {
      await put([made()]); const post = (await thread()).opener, other = post?.by === 'human' ? undefined : post?.text; await act()
      expect(await waits()).toEqual([])
      // Another message of the Request is read with his answer (request-replied.ts).
      if (other && _how.startsWith('he types')) expect((await replies()).filter((r) => r.text === other).map((r) => !!r.acted)).toEqual([true])
      await node({ state: 'answered', reply: 'Noted.' }).catch(() => {})
      expect(await waits(), 'a later write brings it back to him').toEqual([])
    })

    it('waits on when he acknowledges another message there', async () => {
      const t = made(); Object.assign(t.messages[0] ??= asked(1, 'How is the fence?', 80), { req: 1, round: 'A', replies: [{ ...told(1, 1, 'The fence has two bad posts.', 79), acted: undefined }] })
      await put([t]); await patchThread(N, ID, { ack_replies: [{ req: 1, name: 'A1' }] } as never, 'human')
      expect((await replies()).find((r) => r.text.startsWith('The fence has two'))?.acted?.how).toBe('ack')
      expect(await waits()).toEqual([[ASK, labels()]])
    })

    it('waits on beside the decision the agent asks next', async () => {
      await put([made()]); await node({ state: 'needs', ask: 'Paint or oil?', reply: 'Paint or oil for the gate?', options: ['Paint', 'Oil'], user_kind: 'user_own', user_kind_why: 'It is his gate.' })
      expect((await waits()).sort((a, b) => (a[0]! < b[0]! ? -1 : 1))).toEqual([[ASK, labels()], ['Paint or oil?', 'Paint,Oil']])
    })

    it('stays when another card is merged into it', async () => {
      await put([made(), base({ id: TWO, tno: 2, title: 'Gate', state: 'answered', ask: undefined, options: undefined, needsAt: undefined, reply: undefined, messages: [asked(3, 'Is the gate done?', 50)] })])
      await mergeThread(N, TWO, ID, 'human')
      expect(await waits()).toEqual([[ASK, labels()]])
      await node({ state: 'answered', reply: 'The gate is painted.' })
      expect(await waits()).toEqual([[ASK, labels()]])
    })
  })

  it('leaves a card whose decision is a message as it is', async () => {
    const t = base({ askId: 'ask-aaaaa1' })
    t.messages[1].replies.push({ name: 'A2', id: rp(9), at: ago(30), filedAt: ago(30), kind: 'ask', text: WORDS, ask: ASK, options: PICKS, askId: 'ask-aaaaa1', from: 'ask', by: BY, sid: SID })
    await put([t]); const now = await thread()
    expect(withAskFiled(now as never)).toBe(now)
  })

  it('is filed once: a card converted is left as it is', async () => {
    await put([base()]); const once = withAskFiled(await thread() as never)
    expect(once).not.toBe(await thread()); expect(withAskFiled(once)).toBe(once)
  })

  describe.each<[string, () => Raw]>([
    ['waits', () => { const t = base({ askId: 'ask-aaaaa1' }); t.messages[1].replies.push({ ...told(2, 2, FIRST, 30), ...QUESTION }); return t }],
    ['was left open', () => { const t = base({ askId: 'ask-aaaaa1', state: 'answered', ask: ASK, options: undefined }); t.messages[1].replies.push({ ...told(2, 2, FIRST, 30), ...QUESTION, undecided: true, keptOpen: ago(29) }); return t }],
    ['he wrote on', () => { const t = base({ askId: 'ask-aaaaa1', state: 'working', ask: ASK, options: undefined }); t.messages[1].replies.push({ ...told(2, 2, FIRST, 30), ...QUESTION, acted: { at: ago(20), how: 'reply' } }); return t }],
  ])('a card whose question %s, with words over it that its message does not say', (_state, made) => {
    const line = (more: string) => `<walnut-card thread="${ID}" needs="you" options="${PICKS.join('; ')}" kind="spending" why="It is a choice about the garden." latest="Fence: oak or pine"${more}/>`
    const ends = (reply: string) => applyReplyCards({ task: { id: N, title: 'Fence', threads_on: true } as never, sessionId: SID, reply, replies: [reply], endedAt: ago(5), prevEndedAt: ago(15), turn: { after: ago(15), upTo: ago(5) } as never })
    it.each<[string, () => Promise<unknown>]>([
      ['a card line that answers him and asks again', () => ends(`Oak lasts forty years.\n\n${line(` ask="${ASK}"`)}`)],
      ['a card line that asks another question', () => ends(line(' ask="Nails or screws?"'))],
      ['a thread_update that answers him and asks again', () => node({ state: 'needs', ask: ASK, options: PICKS.map((label) => ({ label })), user_kind: 'spending', user_kind_why: 'It is a choice about the garden.', reply: 'Oak lasts forty years.' })],
      ['a result', () => node({ state: 'answered', reply: 'The gate is painted.' })],
    ])('%s loses none of them, and brings none back unread', async (_how, act) => {
      const t = made(); t.messages.push({ id: tm(3), at: ago(20), text: 'How long does oak last?', via: 'chat', req: 3, round: 'A', sid: SID, replies: [] })
      await put([t])
      // His words ended it and have no answer: a write that only asks is refused, and the words over the card stand.
      const refused = _state === 'he wrote on' && !/^a (result|card line that answers)/.test(_how), before = await thread()
      if (refused) { await act().catch((e) => { if (e.code !== 'returned_ask') throw e }); expect(await thread()).toEqual(before); return }
      await act()
      const all = await replies(), its = all.filter((r) => r.text.includes(LAST))
      expect(its).toHaveLength(1)
      expect(all.some((r) => r.text.includes(FIRST))).toBe(true)
      expect(its.every((r) => !!r.acted || r.kind === 'ask')).toBe(true)
    })
  })

  it('an older card with no time it was asked at: another question with no words does not take the words of the one before', async () => {
    const t = base({ askId: 'ask-aaaaa1', state: 'working', options: undefined, needsAt: undefined, replyAt: ago(30) }), at = ago(30)
    t.replyAt = at
    t.messages[1].replies.push({ ...told(2, 2, WORDS, 30), at, ...QUESTION, acted: { at: ago(20), how: 'reply' } })
    t.messages.push({ id: tm(3), at: ago(20), text: 'How long does oak last?', via: 'chat', req: 3, round: 'A', sid: SID, replies: [] })
    await put([t]); await node({ state: 'answered', reply: 'Oak lasts forty years.' }); await node({ state: 'needs', ask: 'Nails or screws?', options: [{ label: 'Nails' }, { label: 'Screws' }], user_kind: 'spending', user_kind_why: 'It is a choice about the garden.' })
    expect((await thread()).reply ?? '').not.toContain(WORDS)
    expect((await replies()).filter((r) => r.kind === 'ask' && !r.acted).map((r) => [r.ask, r.text.includes(WORDS)])).toEqual([['Nails or screws?', false]])
    expect((await replies()).filter((r) => r.text === WORDS)).toHaveLength(1)
  })

  describe.each<[string, Raw]>([
    ['as it is stored now', {}],
    ['with no time it was asked at', { needsAt: undefined }],
    ['with neither that time nor an id', { needsAt: undefined, askId: undefined }],
  ])('a card at rest, its question open and a later answer unread, %s', (_shape, more) => {
    it.each([['decision="same"', ' decision="same"'], ['its question', ` ask="${ASK}"`], ['both', ` ask="${ASK}" decision="same"`]])('he writes, and the agent only asks again by %s: it is refused with his words, and neither the question nor the unread answer loses a word', async (_n, how) => {
      // One write gives the card and its message one time.
      const at = ago(20), t = base({ askId: 'ask-aaaaa1', state: 'answered', options: undefined, reply: 'The gate is painted.', replyAt: at, ...more })
      t.messages[1].replies.push({ ...told(2, 2, WORDS, 30), ...QUESTION, undecided: true, keptOpen: ago(20) }, { ...told(3, 2, 'The gate is painted.', 20), at, acted: undefined })
      await put([t])
      const his = (await write('How long does oak last?') as { message: { id: string } }).message.id
      const reply = `<walnut-card thread="${ID}" needs="you" options="${PICKS.join('; ')}" kind="spending" why="It is a choice about the garden." latest="Fence: oak or pine"${how}/>`
      const end = new Date(Date.now() + 1000).toISOString()
      const heard = await applyReplyCards({ task: { id: N, title: 'Fence', threads_on: true } as never, sessionId: SID, reply, replies: [reply], endedAt: end, prevEndedAt: ago(15), turn: { after: ago(15), upTo: end } as never })
      expect((await thread()).state).not.toBe('needs')
      expect(unansweredOf(await thread() as never)).toEqual([his])
      expect(heard.refused.map((x) => x.reason).join('\n')).toContain('he wrote "How long does oak last?", which has no answer yet')
      expect((await replies()).filter((r) => r.kind === 'ask').map((r) => [r.text, r.acted?.how])).toEqual([[WORDS, 'reply']])
      expect((await replies()).filter((r) => r.text === 'The gate is painted.').map((r) => !!r.acted)).toEqual([false])
    })
  })
})
