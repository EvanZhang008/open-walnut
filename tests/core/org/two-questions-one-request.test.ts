/**
 * Two questions wait in one Request. He answers one of them, the task replies through any door and asks that one again: the other
 * waits on through all of it, for nothing answered it (undecided-write.ts leaveWaiting). An old record whose question went
 * quiet before that rule stays quiet, whatever is written after. Both stores. Invented garden data in a temp home.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-two-questions-one-request'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { resetToldRefusals } from '../../../src/core/org/reply-card-told.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { messageStatus, status5Of, statusItemsOf } from '../../../src/core/org/thread-status5.js'
import { afterNextWrite } from '../../../src/core/org/thread-step-check.js'
import { questionsOn } from '../../../src/core/org/undecided.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type Raw = Record<string, any>
let NODE = '', n = 0
const SID = '5e55104a-0000-4000-8000-0000000a5c07', NOW = Date.parse('2026-12-28T12:00:00.000Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const SOW = 'When shall I sow the carrots?', DOOR = 'Which colour for the shed door?', MONTHS = ['In April', 'In May'], COLOURS = ['Green', 'Blue']
const KIND = { user_kind: 'user_own', user_kind_why: 'It is his garden.' }
const clock = (min: number) => vi.setSystemTime(NOW - min * 60_000)
const by = () => `task:${NODE}` as const
const read = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)! as Raw
const op = (id: string, min: number, patch: Raw) => { clock(min); return store.patchThread(NODE, id, patch as never, by(), { sid: SID } as never, { author: true }) }
const asks = (ask: string, options: string[], reply: string) => ({ state: 'needs', ask, reply, options: options.map((label) => ({ label })), ...KIND })
const ends = (reply: string, prev: number, min: number) => { clock(min); return applyReplyCards({ task: { id: NODE, title: 'Garden', threads_on: true } as never, sessionId: SID, reply, replies: [reply], endedAt: ago(min), prevEndedAt: ago(prev), turn: { after: ago(prev), upTo: ago(min) } as never }) }
/** Each question the card serves as his to decide, with its choices, as his page and phone read it. */
const waits = async (id: string) => statusItemsOf(await read(id) as never).flatMap((x) => (messageStatus(x.item, Date.now()) === 'decide' && x.reply ? [`${x.reply.r.ask} ${(x.reply.r.options ?? []).join('/')}`] : [])).sort()
const S = `${SOW} ${MONTHS.join('/')}`, D = `${DOOR} ${COLOURS.join('/')}`

const opened = async (title: string, min: number, ask: string, options: string[]) => {
  clock(min)
  const { id } = await store.openNodeThread(NODE, { title, text: `${title} came up.`, state: 'working', from: 'node', separate_reason: 'It is its own decision.' } as never, by())
  await op(id, min - 2, asks(ask, options, `${title} can go two ways.`))
  return id
}
const merged = async (goes: string, stays: string) => { clock(70); await store.mergeThread(NODE, goes, stays, by(), { sameDecision: true } as never); return stays }
const STARTS: Record<string, () => Promise<string>> = {
  'a merge, the door\'s card kept': async () => { const door = await opened('Door', 95, DOOR, COLOURS); return merged(await opened('Carrots', 90, SOW, MONTHS), door) },
  'a merge, the carrots\' card kept': async () => { const sow = await opened('Carrots', 95, SOW, MONTHS); return merged(await opened('Door', 90, DOOR, COLOURS), sow) },
  'asked in turn on one card': async () => { const id = await opened('Garden', 95, SOW, MONTHS); await op(id, 85, { state: 'working', reply: 'The bed is dug.' }); await op(id, 80, asks(DOOR, COLOURS, 'The paint is in.')); return id },
}
const REPLIES: Record<string, (id: string, his: string) => Promise<unknown>> = {
  'filed under his answer at the turn\'s end': async (_id, his) => { clock(60); expect(await store.setThreadAnswers(NODE, new Map([[his, { at: ago(60), text: 'April it is.', sid: SID, msgId: 'msg-1' }]]) as never, { upTo: ago(60) } as never)).toBe(1) },
  'a card line': (id) => ends(`April it is.\n\n<walnut-card thread="${id}" state="done" latest="April"/>`, 66, 60),
  'a thread_update': (id) => op(id, 60, { state: 'answered', reply: 'April it is.' }),
}
const HIS: Record<string, (q: Raw, under: string) => Raw> = {
  'a press': (q) => ({ press: { ask: q.askId, pick: MONTHS[0], drewTo: ago(65) } }),
  'words in its box': (q, under) => ({ re: under, reReplies: [q.name] }),
}

afterAll(async () => {
  vi.useRealTimers(); setAnswerBeforeAsk(false)
  _resetThreadsBackendForTesting(undefined); closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  const fresh = async (threads?: Raw[]) => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    NODE = `node-two-questions-${++n}`
    closeThreadsDb(); resetHeldCards(); resetToldRefusals(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
    _forgetNumberMarks()
    await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never); await refreshPromptInputs(); setAnswerBeforeAsk(true)
    if (threads) await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads }))
    if (db) { _resetThreadsBackendForTesting(true); await store.readThreads(NODE) }
  }
  beforeEach(() => fresh())

  describe.each(Object.keys(STARTS))('two wait after %s', (start) => {
    it.each(Object.keys(HIS).flatMap((his) => Object.keys(REPLIES).flatMap((reply) => ['a card line', 'a thread_update'].map((again) => [his, reply, again] as const))))('he answers one by %s; the reply comes by %s; that one is asked again by %s: the other waits on through it all', async (his, reply, again) => {
      const id = await STARTS[start]!()
      expect(await waits(id)).toEqual([S, D])
      const m = (await read(id)), heads = [m.opener, ...m.messages].filter(Boolean), head = heads.find((h: Raw) => h.replies?.some((r: Raw) => r.ask === SOW))!, q = head.replies.find((r: Raw) => r.ask === SOW)
      clock(65)
      const sent = await store.fileThreadMessage(NODE, { text: MONTHS[0]!, via: 'follow-up', at: ago(65), threadId: id, ...HIS[his]!(q, head === m.opener ? 'opener' : head.id) } as never)
      expect(await waits(id), 'his answer ends that one alone').toEqual([D])
      await REPLIES[reply]!(id, sent.message.id)
      expect(await waits(id), 'the reply ends none').toEqual([D])
      if (again === 'a card line') await ends(`The soil is still cold.\n\n<walnut-card thread="${id}" needs="you" ask="${SOW}" options="${MONTHS.join('; ')}" kind="user_own" why="It is his garden." latest="Carrots"/>`, 60, 50)
      else await op(id, 50, asks(SOW, MONTHS, 'The soil is still cold.'))
      expect(await waits(id), 'asked again beside the other').toEqual([S, D])
      await op(id, 40, { state: 'answered', reply: 'The path is swept.' })
      expect(await waits(id)).toEqual([S, D])
    })
  })

  // An older record may lack the question's id, or its line, on the message, on the card or on both. The next write, on whatever card, files what is
  // missing: it is one question before and after, whatever the record leaves out.
  it.each<[string, (id: string) => Promise<unknown>]>([
    ['a write on another card', () => store.openNodeThread(NODE, { title: 'Pond', text: 'The pond came up.', state: 'working', from: 'node', separate_reason: 'It is another matter.' } as never, by())],
    ['a new title', (id) => op(id, 50, { title: 'Fence posts' })],
    ['an answer', (id) => op(id, 50, { state: 'answered', reply: 'The gate is painted.' })],
    ['a message of his', (id) => store.fileThreadMessage(NODE, { text: 'Is the paint dry?', via: 'chat', at: ago(50), threadId: id } as never)],
  ])('one question in an old record, whatever it leaves out, then %s: still one', async (_n, write) => {
    const PICK = 'Oak or pine?', TEXT = `Two posts are rotten.\n\n**Your pick: ${PICK}**`, ID = 'th-0000000000d1', PICKS = ['Oak', 'Pine'], yes = [true, false]
    const shapes = yes.flatMap((cardId) => yes.flatMap((cardAsk) => yes.flatMap((replyId) => yes.flatMap((replyAsk) => yes.map((later) => ({ cardId, cardAsk, replyId, replyAsk, later }))))))
    const wrong: Raw[] = []
    for (const s of shapes) {
      const base = { createdAt: ago(100), updatedAt: ago(70) }
      await fresh()
      const card = {
        ...base, by: by(), id: ID, title: 'Fence', titled: true, state: 'needs', tno: 1, nextN: 9, needsAt: ago(70), reply: TEXT, replyAt: ago(70), reply_by: by(), options: PICKS.map((label, i) => ({ id: `o${i}`, label })),
        ...(s.cardId ? { askId: 'ask-aaa111' } : {}), ...(s.cardAsk ? { ask: PICK } : {}),
        messages: [{ id: 'tm-000000000001', at: ago(90), text: 'And the gate?', via: 'chat', req: 1, round: 'A', n: 1, ownAnswer: true, replies: [
          { name: 'A1', id: 'rp-000000000001', n: 2, at: ago(85), filedAt: ago(85), kind: 'answer', text: 'The gate is fine.', from: 'answer', placed: true, by: by() },
          { name: 'A2', id: 'rp-000000000002', n: 3, at: ago(70), filedAt: ago(70), kind: 'ask', from: 'ask', text: TEXT, options: PICKS, placed: true, by: by(), ...(s.replyId ? { askId: 'ask-aaa111' } : {}), ...(s.replyAsk ? { ask: PICK } : {}) }] },
        ...(s.later ? [{ id: 'tm-000000000002', at: ago(60), text: 'How long does oak last?', via: 'chat', req: 2, round: 'B', n: 4, ownAnswer: true }] : [])],
      }
      const node = NODE
      await fresh([JSON.parse(JSON.stringify(card).replaceAll(node, `node-two-questions-${n + 1}`))])
      const count = async () => { const t = await read(ID); return questionsOn(t as never).length === (await waits(ID)).length ? (await waits(ID)).length : -1 }
      const seen = [await count()]
      seen.push(questionsOn(afterNextWrite(await read(ID) as never, Date.now()) as never).length)
      clock(50); await write(ID); seen.push(await count())
      if (seen.join() !== '1,1,1') wrong.push({ ...s, seen: seen.join() })
    }
    expect(wrong).toEqual([])
  })

  // A write repeated: a question that waits, put again in its very words with the same choices and no id, is that one, shown again.
  it.each(['a thread_update', 'a card line'])('two wait; the older, then the newer, put again word for word by %s: still two, each under its own id', async (door) => {
    const id = await STARTS['asked in turn on one card']!()
    const ids = async () => questionsOn(await read(id) as never).map((r) => r.askId).sort()
    const was = await ids()
    expect([was.length, await waits(id)]).toEqual([2, [S, D]])
    const again = (q: string, o: string[], min: number) => (door === 'a thread_update' ? op(id, min, asks(q, o, 'Still open.'))
      : ends(`Still open.\n\n<walnut-card thread="${id}" needs="you" ask="${q}" options="${o.join('; ')}" kind="user_own" why="It is his garden." latest="Garden"/>`, min + 5, min))
    await again(SOW, MONTHS, 60)
    expect([await ids(), await waits(id)]).toEqual([was, [S, D]])
    await again(DOOR, COLOURS, 50)
    expect([await ids(), await waits(id)]).toEqual([was, [S, D]])
  })

  // Two questions that begin alike are two, however many words they share; one put in other words is that one by its id alone.
  describe.each(['a thread_update', 'a card line'])('asked by %s with no id', (door) => {
    const TREE = 'Which tree goes by the gate?', TREES = ['Apple', 'Pear'], TIN = 'Which tin of paint do I open?', TINS = ['The green tin', 'The white tin']
    const put = (id: string, ask: string, options: string[], min: number, more: Raw = {}) => (door === 'a thread_update' ? op(id, min, { ...asks(ask, options, `${options[0]} came first.`), ...more })
      : ends(`${options[0]} came first.\n\n<walnut-card thread="${id}" needs="you" ask="${ask}" options="${options.join('; ')}"${more.decision ? ` decision="${more.decision}"` : ''} kind="user_own" why="It is his garden." latest="Garden"/>`, min + 5, min))
    const heads = async (id: string) => { const m = await read(id); return [m.opener, ...m.messages].filter(Boolean) as Raw[] }
    const press = async (id: string, askId: string, pick: string, min: number) => { clock(min); return store.fileThreadMessage(NODE, { text: pick, via: 'follow-up', at: ago(min), threadId: id, press: { ask: askId, pick, drewTo: ago(min + 1) } } as never) }
    const picked = async (id: string) => (await heads(id)).flatMap((h) => h.replies ?? []).flatMap((r: Raw) => (r.acted?.pick ? [[r.ask, r.acted.pick.label]] : [])).sort()
    const ids = async (id: string) => questionsOn(await read(id) as never).map((r) => r.askId!)

    it('"Which tree" and "Which tin": both stay, each answered on its own', async () => {
      const id = await opened('Garden', 95, TREE, TREES)
      await put(id, TIN, TINS, 60)
      expect(await waits(id)).toEqual([`${TIN} ${TINS.join('/')}`, `${TREE} ${TREES.join('/')}`])
      const q = questionsOn(await read(id) as never), of = (ask: string) => q.find((r) => r.ask === ask)!.askId!
      expect(of(TREE)).not.toBe(of(TIN))
      await press(id, of(TIN), TINS[0]!, 50)
      expect([await waits(id), await picked(id)]).toEqual([[`${TREE} ${TREES.join('/')}`], [[TIN, TINS[0]]]])
      await press(id, of(TREE), TREES[1]!, 45)
      expect([await waits(id), await picked(id)]).toEqual([[], [[TIN, TINS[0]], [TREE, TREES[1]]]])
    })

    // The one that is left holds what the write says, and what it leaves out is the newest one's, never the older one's. Every choice it
    // shows can be pressed, on the wording he has before him, and no other one is there.
    const OLDER = ['In March', 'In April'], NEWER = ['In March', 'In May'], FRESH = ['In March', 'In June'], WHEN = 'When do I sow the beans?', AGAIN = 'Which month for the beans?'
    const says = async (id: string) => questionsOn(await read(id) as never).map((r) => ({ id: r.askId, ask: r.ask, says: r.text, options: r.options, details: (r.choices ?? []).map((c) => c.detail ?? '').filter(Boolean), kind: (r as Raw).userKind }))
    const joins = (id: string, given: { options?: string[]; words?: string; kind?: string }, older: string) => {
      const { options, words = '', kind } = given
      if (door === 'a thread_update') return op(id, 50, { state: 'needs', ask: AGAIN, decision: older, ...(words ? { reply: words } : {}), ...(options ? { options } : {}), ...(kind ? { user_kind: kind, user_kind_why: 'The seed costs money.' } : {}) })
      return ends(`${words ? `${words}\n\n` : ''}<walnut-card thread="${id}" needs="you" ask="${AGAIN}"${options ? ` options="${options.join('; ')}"` : ''} decision="${older}"${kind ? ` kind="${kind}" why="The seed costs money."` : ''} latest="Beans"/>`, 55, 50)
    }
    it.each([
      ['the newest choices', { options: NEWER }, NEWER, ['Warm soil.']], ['the older choices', { options: OLDER }, OLDER, []], ['new choices', { options: FRESH }, FRESH, []], ['no choices', {}, NEWER, ['Warm soil.']],
      ['words and a kind of its own', { options: NEWER, words: 'The frost is over.', kind: 'spending' }, NEWER, ['Warm soil.']],
    ] as Array<[string, { options?: string[]; words?: string; kind?: string }, string[], string[]]>)('one put in other words, then named by its id with %s: one question, as the write says it, else as the newest', async (_n, given, options, details) => {
      for (const [k, pick] of options.entries()) for (const drawn of ['the older', 'the newer'] as const) {
        await fresh()
        const id = await opened('Garden', 95, WHEN, OLDER), [older] = await ids(id)
        await op(id, 60, { ...asks(AGAIN, NEWER, 'The soil is warm in May.'), options: [{ label: 'In March' }, { label: 'In May', detail: 'Warm soil.' }], user_kind: 'outward', user_kind_why: 'The neighbour hears of it.' })
        const newer = (await ids(id)).find((x) => x !== older)!
        expect(await waits(id)).toHaveLength(2)
        await joins(id, given, older!)
        // Named by its id, it is the same question, and the newest asking wrote the detail under these very words: a write that gives the
        // same labels alone says nothing new of them, so "In May" keeps its line at both doors. Other labels are a new list, with none.
        expect(await says(id)).toEqual([{ id: older, ask: AGAIN, says: given.words ?? 'The soil is warm in May.', options, details, kind: given.kind ?? 'outward' }])
        // The asking that stands says which it took the place of: the page then draws one decision, and names the pick once.
        const askings = (await heads(id)).flatMap((h) => (h.replies ?? []).filter((r: Raw) => r.kind === 'ask') as Raw[]), stands = askings.find((r) => !r.acted)!
        expect(askings.find((r) => r.name === stands.replaces)?.ask, 'the older asking is its earlier wording').toBe(WHEN)
        await press(id, drawn === 'the older' ? older! : newer, pick, 45)
        expect([await waits(id), await picked(id)], `choice ${k + 1}, pressed on ${drawn} wording`).toEqual([[], [[AGAIN, pick]]])
      }
    })

    it('one put in other words, then named by the newer id with its own choices: both wait on, each with its choices, and each pick is its own', async () => {
      for (const pick of NEWER) {
        const id = await opened('Garden', 95, WHEN, OLDER), [older] = await ids(id)
        await op(id, 60, asks(AGAIN, NEWER, 'The soil is warm in May.'))
        const newer = (await ids(id)).find((x) => x !== older)!
        await joins(id, { options: NEWER }, newer)
        expect(await waits(id)).toEqual([`${AGAIN} ${NEWER.join('/')}`, `${WHEN} ${OLDER.join('/')}`].sort())
        await press(id, newer, pick, 45)
        expect([await waits(id), await picked(id)]).toEqual([[`${WHEN} ${OLDER.join('/')}`], [[AGAIN, pick]]])
        await press(id, older!, OLDER[1]!, 44)
        expect([await waits(id), await picked(id)]).toEqual([[], [[AGAIN, pick], [WHEN, OLDER[1]]].sort()])
      }
    })

    it.each(['the older', 'the newer'] as const)('a choice the join took away, pressed on %s wording: his words are kept and no other choice is stored', async (drawn) => {
      const id = await opened('Garden', 95, WHEN, OLDER), [older] = await ids(id)
      await op(id, 60, asks(AGAIN, OLDER, 'The soil is warm in April.'))
      const newer = (await ids(id)).find((x) => x !== older)!
      await joins(id, { options: FRESH }, older!)
      await press(id, drawn === 'the older' ? older! : newer, 'In April', 45)
      expect([await picked(id), (await heads(id)).filter((h) => h.text === 'In April').length, await waits(id)]).toEqual([[], 1, []])
    })
  })

  // A question waits whatever state its card is in: his chat words on something else, or his Acknowledge of a reply, leave it with him.
  describe('a question that waits on a card not in needs', () => {
    const WALK = 'Gravel or bark for the path?', WALKS = ['Gravel', 'Bark'], P = `${WALK} ${WALKS.join('/')}`
    const BEFORE: Record<string, (id: string) => Promise<unknown>> = {
      'two wait, he wrote of something else in the chat, and was answered': async (id) => {
        await op(id, 80, asks(DOOR, COLOURS, 'The paint is in.'))
        clock(70); await store.fileThreadMessage(NODE, { text: 'Is the path dry?', via: 'chat', at: ago(70), threadId: id } as never)
        await op(id, 66, { state: 'answered', reply: 'The path is dry.' })
      },
      'a plain answer, which he acknowledged': async (id) => {
        await op(id, 70, { state: 'answered', reply: 'The bed is dug.' })
        const t = await read(id), head = [t.opener, ...t.messages].find((h: Raw) => h?.replies?.some((r: Raw) => r.text === 'The bed is dug.'))!
        clock(66); await store.patchThread(NODE, id, { ack_replies: [{ req: head.req, name: head.replies.find((r: Raw) => r.text === 'The bed is dug.').name }] } as never, 'human')
      },
    }
    /** The write that asks, given the questions that wait, and what waits after it. */
    const ASKS: Record<string, [(ids: string[]) => Raw, (was: string[], ids: string[]) => string[]]> = {
      'a new question': [() => asks(WALK, WALKS, 'The path is bare.'), (was) => [...was, P]],
      'the same matter, by decision="same"': [() => ({ ...asks(WALK, WALKS, 'The path is bare.'), decision: 'same' }), (was) => (was.length === 1 ? [P] : [...was, P])],
      'a new question with supersedes': [(ids) => ({ ...asks(WALK, WALKS, 'The path is bare.'), supersedes: [ids[0]] }), (was) => [...was.slice(1), P]],
    }
    const ids = async (id: string) => questionsOn(await read(id) as never).sort((a, b) => a.at.localeCompare(b.at)).map((r) => [r.askId!, `${r.ask} ${(r.options ?? []).join('/')}`] as const)
    it.each(Object.keys(BEFORE).flatMap((b) => Object.keys(ASKS).map((a) => [b, a] as const)))('%s, then %s: each that waited ends only where the write names it', async (before, how) => {
      const id = await opened('Garden', 95, SOW, MONTHS)
      await BEFORE[before]!(id)
      const was = await ids(id)
      expect(was.length, 'one waits at least').toBeGreaterThan(0)
      expect(await waits(id)).toEqual(was.map(([, q]) => q).sort())
      await op(id, 50, ASKS[how]![0](was.map(([x]) => x)))
      expect(await waits(id)).toEqual(ASKS[how]![1](was.map(([, q]) => q), was.map(([x]) => x)).sort())
      // The same matter keeps the id of the one it replaces.
      if (how.includes('same') && was.length === 1) expect((await read(id)).askId).toBe(was[0]![0])
    })
  })

  describe('an old record whose question went quiet with neither act nor mark', () => {
    const rp = (k: number) => `rp-${k.toString(16).padStart(12, '0')}`, ID = 'th-0000000000aa', OTHER = 'th-0000000000bb'
    const said = (k: number, min: number, text: string, more: Raw = {}): Raw => ({ id: rp(k), name: `A${k}`, at: ago(min), filedAt: ago(min), kind: 'answer', from: 'answer', text, placed: true, sid: SID, ...more })
    const quiet = (more: Raw = {}) => said(1, 80, SOW, { kind: 'ask', from: 'ask', ask: SOW, options: MONTHS, askId: 'ask-aaaaaa', ...more })
    const card = (replies: Raw[], more: Raw = {}, second: Raw[] = []): Raw => ({ id: ID, title: 'Garden', titled: true, state: 'answered', by: by(), tno: 1, createdAt: ago(90), updatedAt: ago(70), askId: 'ask-aaaaaa', reply: 'The bed is dug.', replyAt: ago(70), reply_by: by(),
      messages: [{ id: 'tm-0000000000a1', at: ago(85), text: 'How is the garden?', via: 'chat', req: 1, round: 'A', sid: SID, replies }, { id: 'tm-0000000000a2', at: ago(75), text: 'And the path?', via: 'chat', req: 2, round: 'A', sid: SID, replies: second }], ...more })
    const asking = { state: 'needs', ask: DOOR, askId: 'ask-bbbbbb', needsAt: ago(60), options: COLOURS.map((label, i) => ({ id: `o${i + 1}`, label })), reply: DOOR, replyAt: ago(60), ...KIND }
    const door = said(3, 60, DOOR, { kind: 'ask', from: 'ask', ask: DOOR, options: COLOURS, askId: 'ask-bbbbbb' })
    const OLD: Record<string, () => Raw> = {
      'a later answer in its Request': () => card([quiet(), said(2, 70, 'The bed is dug.')]),
      'a later answer, and no id': () => card([quiet({ askId: undefined }), said(2, 70, 'The bed is dug.')], { askId: undefined }),
      'a later question in its Request': () => card([quiet(), door], asking),
      'a later question in another Request': () => card([quiet()], asking, [door]),
      'a closed card': () => card([quiet()], { closed: { at: ago(65), how: 'acked', by: by() } }),
    }
    const WRITES: Record<string, () => Promise<unknown>> = {
      'nothing': async () => {},
      'a plain answer': () => op(ID, 40, { state: 'answered', reply: 'The path is swept.' }),
      'a word on the work': () => op(ID, 40, { state: 'working', reply: 'I am at the path.' }),
      'another question': () => op(ID, 40, asks('Gravel or bark for the path?', ['Gravel', 'Bark'], 'The path is bare.')),
      'an answer filed at the turn\'s end': () => { clock(40); return store.setThreadAnswers(NODE, new Map([['tm-0000000000a2', { at: ago(40), text: 'The path is swept.', sid: SID, msgId: 'msg-2' }]]) as never, { upTo: ago(40) } as never) },
      'words of his': () => { clock(40); return store.fileThreadMessage(NODE, { text: 'How long is the path?', via: 'follow-up', at: ago(40), threadId: ID } as never) },
      'a merge': () => { clock(40); return store.mergeThread(NODE, OTHER, ID, 'human') },
    }
    it.each(Object.keys(OLD).flatMap((kind) => Object.keys(WRITES).map((write) => [kind, write] as const)))('%s, then %s: it does not come back', async (kind, write) => {
      const bed = { ...card([], {}), id: OTHER, tno: 2, title: 'Path', askId: undefined, messages: [{ id: 'tm-0000000000b1', at: ago(50), text: 'Is the path dry?', via: 'chat', req: 3, round: 'A', sid: SID, replies: [{ ...said(9, 45, 'It is dry.'), name: 'A1' }] }] }
      await fresh([OLD[kind]!(), bed])
      expect(await waits(ID)).not.toContain(S)
      await WRITES[write]!().catch((e: { code?: string }) => { if (!e.code) throw e })
      expect(await waits(ID)).not.toContain(S)
    })
    // Not one of them: the card itself still asks it, so it says Needs you, and another question put there leaves it with him.
    it('one the card itself still asks waits, a later answer in its Request or not, and beside another question too', async () => {
      await fresh([card([quiet(), said(2, 70, 'The bed is dug.')], { state: 'needs', ask: SOW, needsAt: ago(80), options: MONTHS.map((label, i) => ({ id: `o${i + 1}`, label })), ...KIND })])
      expect(status5Of(await read(ID) as never, Date.now()).thread).toBe('decide')
      await WRITES['another question']!()
      expect(await waits(ID)).toEqual(['Gravel or bark for the path? Gravel/Bark', S])
    })
  })
})
