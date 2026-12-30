/**
 * A question that waits is ONE message (src/core/org/ask-wordings.ts): explained anew, by any door, the same message says the new words,
 * and what it said before is kept in its list, never a message, never served to a page, found by search. The step `older_wordings`
 * (thread-older-wordings.ts) brings those stored before into the same shape and back. On both stores. Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import type { Server } from 'node:http'
import path from 'node:path'
import express from 'express'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ask-wordings'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { threadToDocs } from '../../../src/core/search/thread-docs.js'
import { addTask } from '../../../src/core/task-manager.js'
import { earlierAsksOf } from '../../../src/core/org/ask-earlier.js'
import { countsOnly } from '../../../src/core/org/thread-one-shape-counts.js'
import { runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { seesOf } from '../../../src/core/org/thread-step-check.js'
import { sayOnPlace } from '../../../src/core/org/report-said.js'
import { splitBack } from '../../../src/core/org/thread-merge-back.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { fileThreadMessage, mergeThread, openNodeThread, patchThread, readThreads, setThreadAnswers, storedThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { orgThreadsV1Router } from '../../../src/web/routes/org-threads-v1.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type Raw = Record<string, any>
const ASK = 'Which bed gets the beans?', OPTIONS = [{ label: 'North' }, { label: 'South' }]
const ONE = 'The north bed is dug and dry.', TWO = 'Rain came in the night, so the north bed is wet now.', THREE = 'Both beds are dry again since noon.'
const KIND = { user_kind: 'user_own', user_kind_why: 'it is his garden and he picks where things grow' }
const step = 'older_wordings' as const

let N = ''
const stored = async (): Promise<Raw[]> => JSON.parse(JSON.stringify((await storedThreads(N)).stored)).threads
const replies = (t: Raw): Raw[] => [t.opener, ...t.messages].flatMap((h: Raw | undefined) => h?.replies ?? [])
const asks = (t: Raw): Raw[] => replies(t).filter((r) => r.kind === 'ask')
const later = async () => { const was = Date.now(); await vi.waitUntil(() => Date.now() > was + 2, { interval: 1 }) }

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['the JSON files', false], ['the Threads database', true]] as const)('on %s', (_name, onDb) => {
  const by = () => `task:${N}` as never
  const put = async (threads: Raw[]) => {
    closeThreadsDb()
    await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
    _resetThreadsBackendForTesting(onDb)
    await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads }))
    expect(await useThreadsDb()).toBe(onDb)
  }
  beforeEach(async () => {
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never)
    await refreshPromptInputs()
    N = (await addTask({ title: 'Beans', project: 'Garden' } as never) as Raw).task.id
    await put([])
  })
  const one = async (id: string): Promise<Raw> => (await stored()).find((t) => t.id === id)!
  const word = async (id: string, reply: string) => status5Of((await readThreads(N)).threads.find((t) => t.id === id) as never, Date.now()).messages[reply]
  /** The agent puts the question on the card with `reply` for its explanation. */
  const say = (id: string, reply: string, more: Raw = {}, who: unknown = by()) => patchThread(N, id, { state: 'needs', ask: ASK, options: OPTIONS, reply, ...KIND, ...more } as never, who as never)
  const open = async (): Promise<string> => (await openNodeThread(N, { from: 'node', title: 'Beans', text: ONE, state: 'needs', ask: ASK, options: OPTIONS, reply: ONE, ...KIND } as never, by())).id

  it('explained anew three times: one message, asked when it was asked, with what it said before kept and drawn nowhere', async () => {
    const id = await open(), [was] = asks(await one(id))
    for (const words of [TWO, THREE, TWO]) { await later(); await say(id, words) }
    const t = await one(id), [now] = asks(t)
    expect(replies(t)).toHaveLength(1)
    expect([now!.id, now!.at, now!.askId, now!.options, now!.acted, now!.text]).toEqual([was!.id, was!.at, was!.askId, was!.options, undefined, TWO])
    expect(now!.wordings.map((w: Raw) => w.text)).toEqual([ONE, THREE])
    expect(now!.wordings.every((w: Raw, i: number, all: Raw[]) => !i || w.at > all[i - 1]!.at), 'each with the time it was said').toBe(true)
    expect([t.opener.text, t.reply, await word(id, now!.id)]).toEqual([TWO, TWO, 'decide'])
  })

  it('put by another task, it is that one message too', async () => {
    const id = await open(); await later()
    await say(id, TWO, {}, 'task:shed0001')
    expect(asks(await one(id)).map((r) => [r.text, r.wordings?.map((w: Raw) => w.text)])).toEqual([[TWO, [ONE]]])
  })

  it('other choices, or another question, are another message, and what he snoozed stays so', async () => {
    const id = await open(), [was] = asks(await one(id)); await later()
    await say(id, TWO, { options: [{ label: 'North' }, { label: 'The pots' }] })
    const two = asks(await one(id))
    expect(two.map((r) => [r.text, r.acted?.how, r.wordings])).toEqual([[ONE, 'legacy', undefined], [TWO, undefined, undefined]])
    expect(two[1]!.id).not.toBe(was!.id); await later()
    await say(id, THREE, { ask: 'When do the beans go in?' })
    expect(asks(await one(id))).toHaveLength(3)
  })

  it('words that came as an answer of his stay a message when the new explanation does not hold them', async () => {
    const id = await open()
    await fileThreadMessage(N, { text: 'How wet is it?', at: new Date().toISOString(), via: 'follow-up', threadId: id } as never); await later()
    await say(id, ONE)
    const t = await one(id), its = asks(t).at(-1)!
    await put([{ ...t, messages: t.messages.map((m: Raw) => ({ ...m, ...(m.replies ? { replies: m.replies.map((r: Raw) => (r.id === its.id ? { ...r, from: 'answer' } : r)) } : {}) })), ...(t.opener ? { opener: { ...t.opener, replies: t.opener.replies.map((r: Raw) => (r.id === its.id ? { ...r, from: 'answer' } : r)) } } : {}) }]); await later()
    await say(id, TWO)
    const after = replies(await one(id))
    expect([after.some((r) => r.text === ONE), after.some((r) => r.wordings)]).toEqual([true, false])
  })

  // The turn's end files the same words as the answer to his message: they stand in the message that asks, or are in it alone. He has to be able to read them till he acts.
  it.each([['the agent', false, ONE], ['the agent, with no answer kept on his message', false, undefined], ['the report', true, ONE]] as const)('a question that is the answer to a message of his, explained anew by %s: that answer stays one message, his to read till he acts, and only the asking after it changes in place', async (_who, byReport, slot) => {
    const id = (await fileThreadMessage(N, { text: 'Which bed first?', via: 'chat', at: new Date().toISOString() } as never)).thread.id; await later()
    const keeps = async () => setThreadAnswers(N, new Map([[(await one(id)).messages[0].id, { text: slot!, at: new Date().toISOString() }]]) as never)
    if (byReport) await writeThreadsFor(N, ((c: Raw) => ({ file: { ...c, threads: c.threads.map((t: Raw) => ({ ...t, reportAsk: { id: 'ask-bed1', at: new Date().toISOString(), ask: ASK, options: ['North', 'South'], explained: ONE },
      messages: t.messages.map((m: Raw) => ({ ...m, replies: [{ name: 'A1', id: 'rp-000000000001', n: 1, at: m.at, filedAt: m.at, kind: 'ask', from: 'ask', text: ONE, ask: ASK, askId: 'ask-bed1', options: ['North', 'South'], placed: true }] })) })) }, out: undefined })) as never)
    else await say(id, ONE)
    if (slot) await keeps()
    const reworded = async (words: string, tub: string) => {
      await later(); const now = new Date().toISOString()
      if (!byReport) return say(id, words)
      return writeThreadsFor(N, ((c: Raw) => ({ file: { ...c, threads: c.threads.map((t: Raw) => sayOnPlace(t as never, { id: 'ask-bed1', ask: ASK, explained: words, choices: ['North', tub] }, now, now)) }, out: undefined })) as never)
    }
    const stand = async () => { const t = await one(id), s = status5Of((await readThreads(N)).threads.find((x) => x.id === id) as never, Date.now()).messages as Raw; return [Object.values(s).filter((w) => w === 'read').length, replies(t).map((r) => [r.text, r.acted?.how, r.wordings?.map((w: Raw) => w.text)]).sort()] }
    await reworded(TWO, 'The tub'); expect(await stand()).toEqual([1, [[ONE, undefined, undefined], [TWO, undefined, undefined]].sort()])
    await reworded(THREE, 'The pots'); expect(await stand()).toEqual([1, [[ONE, undefined, undefined], [THREE, undefined, [TWO]]].sort()])
    // His next message reads nothing new into the card: no answer comes back, and the question is still asked.
    await fileThreadMessage(N, { text: 'Is the spade back?', at: new Date(Date.now() - 1).toISOString(), via: 'chat', threadId: id } as never)
    expect(replies(await one(id)).map((r) => [r.kind, r.text, r.acted?.how]).sort()).toEqual([[byReport ? 'update' : 'answer', ONE, undefined], ['ask', THREE, undefined]].sort())
    if (byReport) return
    const asked = asks(await one(id)).find((r) => !r.acted)!
    expect(await word(id, asked.id)).toBe('decide')
    // He makes the choice: he had both before him, and nothing is left to read.
    await later(); await fileThreadMessage(N, { text: 'North', at: new Date().toISOString(), via: 'follow-up', threadId: id, re: (await one(id)).messages[0].id, drewTo: new Date().toISOString(), answers: { ask_id: asked.askId } } as never)
    expect(replies(await one(id)).map((r) => [r.text, !!r.acted]).sort()).toEqual([[ONE, true], [THREE, true]].sort())
  })

  it('the beginning of that answer is a message by itself already: the whole words stay one too, and no word of them is in the list alone', async () => {
    const id = (await fileThreadMessage(N, { text: 'Which bed first?', via: 'chat', at: new Date().toISOString() } as never)).thread.id; await later()
    await setThreadAnswers(N, new Map([[(await one(id)).messages[0].id, { text: `${ONE.slice(0, 14)}\u2026`, at: new Date().toISOString() }]]) as never); await later()
    await say(id, ONE); await later(); await say(id, TWO); await later(); await say(id, THREE)
    expect(replies(await one(id)).map((r) => [r.kind, r.text, r.acted?.how, r.wordings?.map((w: Raw) => w.text)])).toEqual([['answer', `${ONE.slice(0, 14)}\u2026`, undefined, undefined], ['answer', ONE, undefined, undefined], ['ask', THREE, undefined, [TWO]]])
  })

  it('the turn that answered him in its question ends on other words: the answer stays a message all the same', async () => {
    const id = (await fileThreadMessage(N, { text: 'Which bed first?', via: 'chat', at: new Date().toISOString() } as never)).thread.id; await later()
    await say(id, ONE); await later()
    await setThreadAnswers(N, new Map([[(await one(id)).messages[0].id, { text: 'I put it on the card.', at: new Date().toISOString() }]]) as never)
    for (const words of [TWO, THREE]) { await later(); await say(id, words) }
    expect(replies(await one(id)).map((r) => [r.kind, r.text, r.acted?.how, r.wordings?.map((w: Raw) => w.text)]).sort()).toEqual([['answer', ONE, undefined, undefined], ['answer', 'I put it on the card.', undefined, undefined], ['ask', THREE, undefined, [TWO]]].sort())
  })

  it('he types in the Request before his page drew the new words: they are not read, and the question asks on', async () => {
    const id = await open(), drewTo = new Date().toISOString(); await later(); await say(id, TWO); await later()
    await fileThreadMessage(N, { text: 'North', at: new Date().toISOString(), via: 'follow-up', threadId: id, re: 'opener', drewTo } as never)
    const t = await one(id), [asked] = asks(t)
    expect([t.state, asked!.acted, await word(id, asked!.id)]).toEqual(['needs', undefined, 'decide'])
  })

  it('a question only the card shows, given other choices twice: one message for what it said before, which a merge and its way back leave alone', async () => {
    const [a, b] = [(await fileThreadMessage(N, { text: 'How are the beds?', via: 'chat', at: new Date().toISOString() } as never)).thread.id, (await fileThreadMessage(N, { text: 'How is the shed?', via: 'chat', at: new Date().toISOString() } as never)).thread.id]
    const edit = (f: (t: Raw) => Raw) => writeThreadsFor(N, ((c: Raw) => ({ file: { ...c, threads: c.threads.map((t: Raw) => (t.id === a ? f(t) : t)) }, out: undefined })) as never)
    const put = new Date().toISOString(); await later()
    await edit((t) => ({ ...t, reportAsk: { id: 'ask-bed1', at: put, ask: ASK, options: ['North', 'South'], explained: ONE } }))
    for (const [explained, choices] of [[TWO, ['North', 'The pots']], [THREE, ['North', 'The tub']]] as const) {
      await later(); const now = new Date().toISOString()
      await edit((t) => sayOnPlace(t as never, { id: 'ask-bed1', ask: ASK, explained, choices }, now, now))
    }
    const its = async () => replies(await one(a)).filter((r) => r.stoodUnder).map((r) => [r.text, r.options, r.acted.how, r.wordings.map((w: Raw) => [w.text, w.options])])
    const want = [[ONE, ['North', 'South'], 'legacy', [[TWO, ['North', 'The pots']]]]]
    expect([(await one(a)).reportAsk.explained, await its()]).toEqual([THREE, want])
    await mergeThread(N, b, a, 'human'); expect(await its()).toEqual(want)
    await splitBack(N, a, b, 'human'); expect(await its()).toEqual(want)
  })

  // The older card stays in a merge, so each of the two texts is once on the card that stays; `asks`: the cards with a message that asks it.
  const HELD = [
    ['no message asks it', [], ONE, TWO], ['no message asks it, the texts the other way round', [], TWO, ONE],
    ['a message of the card that stays asks it', ['stays'], ONE, TWO], ['a message of the card that goes asks it', ['goes'], ONE, TWO], ['a message of each asks it', ['stays', 'goes'], ONE, TWO],
  ] as const
  /** Two cards that hold the same question, each with words of its own under it. */
  async function twoHeld(asking: readonly string[], first: string, second: string): Promise<{ stays: string; goes: string }> {
    const at = (m: number): string => new Date(Date.now() - m * 60_000).toISOString()
    const [stays, goes] = [(await fileThreadMessage(N, { text: 'How are the beds?', via: 'chat', at: at(60) } as never)).thread.id, (await fileThreadMessage(N, { text: 'How is the shed?', via: 'chat', at: at(59) } as never)).thread.id]
    const held = (t: Raw, who: 'stays' | 'goes', n: number, explained: string, options: string[]): Raw => ({
      ...t, reportAsk: { id: 'ask-bed1', at: at(40 - n), ask: ASK, options, explained },
      ...(asking.includes(who) ? { messages: t.messages.map((m: Raw) => ({ ...m, replies: [{ name: 'A1', id: `rp-00000000000${n}`, n: 1, at: at(50), filedAt: at(50), kind: 'ask', from: 'ask', text: `${n} said first.`, ask: ASK, askId: 'ask-bed1', options, placed: true }] })) } : {}),
    })
    await writeThreadsFor(N, ((c: Raw) => ({ file: { ...c, threads: c.threads.map((t: Raw) => (t.id === stays ? held(t, 'stays', 1, first, ['North', 'South']) : held(t, 'goes', 2, second, ['North', 'The pots']))) }, out: undefined })) as never)
    return { stays, goes }
  }
  const card = async (id: string) => { const t = await one(id); return [t.reportAsk, t.state, replies(t)] }
  it.each(HELD)('two cards hold the same question with other words, merged into one: %s. The words of the card that goes are an earlier wording, and the way back gives both cards as they were', async (_what, asking, first, second) => {
    const { stays, goes } = await twoHeld(asking, first, second)
    const before = [await card(stays), await card(goes)]
    expect(before.map(([, , r]) => r.length)).toEqual((['stays', 'goes'] as const).map((w) => ((asking as readonly string[]).includes(w) ? 1 : 0)))

    await mergeThread(N, goes, stays, 'human')
    const t = await one(stays), all = replies(t), kept = [...all.filter((r) => r.text === second), ...all.flatMap((r) => r.wordings ?? []).filter((w: Raw) => w.text === second)]
    expect([t.reportAsk.explained, kept.map((w) => w.options)]).toEqual([first, [['North', 'The pots']]])
    expect(all.filter((r) => r.kind === 'ask' && r.acted)).toEqual([])
    expect(Object.values(status5Of(t as never, Date.now()).messages).filter((w) => w === 'read')).toEqual([])

    await splitBack(N, stays, goes, 'human')
    expect([await card(stays), await card(goes)]).toEqual(before)
  })

  it.each(HELD)('the same, and he answers on it before the merge is taken back: %s. The question stays there, and what each card said about it stands once, with the message that asks it', async (_what, asking, first, second) => {
    const { stays, goes } = await twoHeld(asking, first, second)
    await mergeThread(N, goes, stays, 'human'); await later()
    await fileThreadMessage(N, { text: 'The north one.', via: 'follow-up', threadId: stays, at: new Date().toISOString() } as never)
    await splitBack(N, stays, goes, 'human')
    const said = async (id: string): Promise<string[]> => { const t = await one(id), all = replies(t); return [t.reportAsk?.explained, ...all.map((r) => r.text), ...all.flatMap((r) => r.wordings ?? []).map((w: Raw) => w.text)].filter((x) => x === first || x === second) }
    // Words kept on a message of the card that goes home go with it.
    const home = (asking as readonly string[]).includes('goes')
    expect([(await said(stays)).includes(first), (await said(stays)).filter((x) => x === second), await said(goes)]).toEqual([true, home ? [] : [second], home ? [second] : []])
    expect((await Promise.all([stays, goes].map(one))).flatMap(replies).flatMap((r) => [r, ...(r.wordings ?? [])]).filter((w: Raw) => w.mergeOf === goes && w.kind !== 'update')).toEqual([])
  })

  it('what the card that stays said before, once more words came after a merge, is on it still when the merge is taken back', async () => {
    const at = (m: number): string => new Date(Date.now() - m * 60_000).toISOString()
    const [stays, goes] = [(await fileThreadMessage(N, { text: 'How are the beds?', via: 'chat', at: at(60) } as never)).thread.id, (await fileThreadMessage(N, { text: 'How is the shed?', via: 'chat', at: at(59) } as never)).thread.id]
    const edit = (f: (t: Raw) => Raw) => writeThreadsFor(N, ((c: Raw) => ({ file: { ...c, threads: c.threads.map(f) }, out: undefined })) as never)
    await edit((t) => ({ ...t, reportAsk: { id: 'ask-bed1', at: at(40), ask: ASK, options: ['North', 'South'], explained: t.id === stays ? ONE : TWO } }))
    await mergeThread(N, goes, stays, 'human'); await later()
    const now = new Date().toISOString()
    await edit((t) => (t.id === stays ? sayOnPlace(t as never, { id: 'ask-bed1', ask: ASK, explained: THREE, choices: ['North', 'The tub'] }, now, now) : t))
    await splitBack(N, stays, goes, 'human')
    const said = replies(await one(stays)).flatMap((r) => [r.text, ...(r.wordings ?? []).map((w: Raw) => w.text)])
    expect([(await one(stays)).reportAsk.explained, said, (await one(goes)).reportAsk.explained]).toEqual([THREE, [ONE], TWO])
  })

  it('he wrote after the first words: those stay a message, which the decision\'s box opens', async () => {
    const id = await open(); await later()
    await fileThreadMessage(N, { text: 'Is the spade back?', at: new Date().toISOString(), via: 'follow-up', threadId: id } as never); await later()
    await say(id, TWO)
    const t = await one(id)
    expect(replies(t).filter((r) => r.kind === 'ask').map((r) => [r.text, r.wordings])).toEqual([[ONE, undefined], [TWO, undefined]])
    expect(earlierAsksOf(t).map((r) => r.text)).toEqual([ONE])
  })

  it('he answers: what he answered is its last wording, and the ones before stay with it', async () => {
    const id = await open(), [was] = asks(await one(id)); await later(); await say(id, TWO); await later()
    await fileThreadMessage(N, { text: 'North', at: new Date().toISOString(), via: 'follow-up', threadId: id, answers: { ask_id: was!.askId } } as never)
    expect(asks(await one(id)).map((r) => [r.text, r.acted?.how, r.wordings.map((w: Raw) => w.text)])).toEqual([[TWO, 'choice', [ONE]]])
  })

  it('no list and no thread read serves them, search finds them', async () => {
    const id = await open(); await later(); await say(id, TWO)
    const app = express().use(express.json()).use('/api/v1', orgThreadsV1Router)
    const server = await new Promise<Server>((done) => { const s = app.listen(0, '127.0.0.1', () => done(s)) })
    try {
      const at = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1/tasks/${N}/threads`
      for (const url of [at, `${at}?delta=1&known=`, `${at}/${id}`]) for (const headers of [{}, { 'x-walnut-caller-sid': '00000011-dddd-4fff-8aaa-bbbbbbbbbbbb' }] as Array<Record<string, string>>) {
        const r = await fetch(url, { headers }), text = await r.text()
        expect([r.status, text.includes(TWO), text.includes(ONE), /ordings"/.test(text)], url).toEqual([200, true, false, false])
      }
    } finally { server.close() }
    const t = (await readThreads(N)).threads.find((x) => x.id === id)!
    expect(JSON.stringify(threadToDocs(t, { taskId: N } as never))).toContain(ONE)
  })

  it('a merge takes the list with the message, and the way back brings both home', async () => {
    const id = await open(); await later(); await say(id, TWO); await later()
    await fileThreadMessage(N, { text: 'North', at: new Date().toISOString(), via: 'follow-up', threadId: id, answers: { ask_id: asks(await one(id))[0]!.askId } } as never)
    await patchThread(N, id, { state: 'answered', reply: 'The north bed it is.' } as never, by())
    const into = (await openNodeThread(N, { from: 'node', title: 'The beds', text: 'Both beds are dug.', state: 'working' } as never, by())).id, before = asks(await one(id))
    await mergeThread(N, id, into, 'human')
    expect(replies(await one(into)).filter((r) => r.wordings).map((r) => [r.text, r.wordings.map((w: Raw) => w.text)])).toEqual([[TWO, [ONE]]])
    await splitBack(N, into, id, 'human')
    expect(asks(await one(id)).map((r) => [r.id, r.text, r.wordings])).toEqual(before.map((r) => [r.id, r.text, r.wordings]))
    expect(JSON.stringify(await one(into))).not.toContain(ONE)
  })

  // As a card was stored before: each older wording a message of its own, beside the question.
  const at = (min: number) => new Date(Date.parse('2026-12-20T08:00:00.000Z') + min * 60_000).toISOString()
  const th = (n: number) => `th-${String(n).padStart(12, '0')}`, rp = (n: number) => `rp-${String(n).padStart(12, '0')}`
  const LEGACY = (min: number) => ({ acted: { at: at(min), how: 'legacy' } })
  const asked = (n: number, more: Raw = {}): Raw => ({ name: 'A1', id: rp(n), n: 1, at: at(1), filedAt: at(1), kind: 'ask', from: 'ask', text: THREE, ask: ASK, askId: `ask-bed${n}`, options: ['North', 'South'], placed: true, ...more })
  const under = (n: number, i: number, text: string, more: Raw = {}): Raw => ({ name: `A${i}`, id: rp(n + i), n: i, at: at(i), filedAt: at(i + 1), kind: 'update', from: 'summary', text, noAnswer: true, placed: true, stoodUnder: `ask-bed${n}`, ...LEGACY(i + 1), ...more })
  const old = (n: number, its: Raw[], more: Raw = {}): Raw => ({
    id: th(n), title: `Bed ${n}`, state: 'needs', ask: ASK, askId: `ask-bed${n}`, options: OPTIONS, needsAt: at(1), reply: THREE, replyAt: at(1), reply_by: `task:${N}`, by: `task:${N}`, tno: n, nextN: 99, createdAt: at(0), updatedAt: at(60), ...KIND,
    messages: [{ id: `tm-${String(n).padStart(12, '0')}`, n: 90, at: at(0), text: 'Sow the beans.', via: 'chat', by: 'human', delivery: { state: 'delivered' }, seen: at(0), req: n, round: 'A', replies: its }], ...more,
  })
  const wait = { acted: undefined }
  const cards = () => [
    old(100, [asked(100), under(100, 2, ONE, { filedAt: at(1), at: at(0) }), under(100, 3, TWO), under(100, 4, THREE)]),
    // Asked again with the older asking read, and with other choices then.
    old(200, [asked(200, { name: 'A1', id: rp(209), text: ONE, options: ['North'], ...LEGACY(5) }), asked(200, { name: 'A2', n: 2, at: at(5), filedAt: at(5), replaces: 'A1' })]),
    // What he acted on, what he marked unread himself, what no message asks.
    old(300, [asked(300), under(300, 2, ONE, { acted: { at: at(9), how: 'ack', by: 'human' } }), under(300, 3, TWO, { unread: { at: at(9), by: 'human' } })]),
    old(400, [asked(400), under(400, 2, ONE, { stoodUnder: 'ask-gone' })]),
    old(500, [asked(500)]),
    // Three askings that all wait, two left open, and an explanation he has not read. The first is all he was told under his message.
    old(600, [asked(600, { name: 'A1', id: rp(609), text: ONE, keptOpen: at(3), undecided: true }), asked(600, { name: 'A2', id: rp(608), n: 2, at: at(3), filedAt: at(3), text: TWO, keptOpen: at(4), undecided: true }), under(600, 3, 'The south bed is sandy.', { ...wait, at: at(5), stoodUnder: undefined, explains: 'ask-bed600', noAnswer: undefined }), asked(600, { name: 'A4', n: 4, at: at(9), filedAt: at(9) })]),
    // An answer of the agent he has not read, which the newest words do not hold.
    old(700, [asked(700, { name: 'A1', id: rp(709), text: 'The spade is in the shed. The north bed is dug.', from: 'answer' }), asked(700, { name: 'A2', n: 2, at: at(5), filedAt: at(5) })]),
    // He wrote between the two askings: the decision's box opens the first.
    old(800, [], { messages: [
      { id: 'tm-000000000800', n: 90, at: at(0), text: 'Sow the beans.', via: 'chat', by: 'human', delivery: { state: 'delivered' }, seen: at(0), req: 800, round: 'A', replies: [asked(800, { name: 'A1', id: rp(809), text: ONE, ...LEGACY(5) })] },
      { id: 'tm-000000000801', n: 91, at: at(3), text: 'Is the spade back?', via: 'chat', by: 'human', delivery: { state: 'delivered' }, seen: at(3), req: 801, round: 'A', replies: [asked(800, { name: 'A1', at: at(5), filedAt: at(5) })] },
    ] }),
    // The older asking had details at its choices, and a short line of its own.
    old(900, [asked(900, { name: 'A1', id: rp(909), text: ONE, tldr: 'Dug and dry.', choices: [{ label: 'North', detail: 'It has the sun till noon.' }, { label: 'South' }], ...LEGACY(5) }), asked(900, { name: 'A2', n: 2, at: at(5), filedAt: at(5), choices: [{ label: 'North' }, { label: 'South' }] })]),
    // A report said it after the question, and he has not read it.
    old(1000, [asked(1000, { at: at(40), filedAt: at(40) }), under(1000, 45, ONE, wait)]),
  ]
  const seen = async () => Object.fromEntries((await readThreads(N)).threads.map((t) => { const s = seesOf(t, Date.now()); return [t.id, [s.thread, s.unread, s.waits, s.closed]] }))

  const back = async (name: 'waiting_wordings' | 'older_wordings', written: string) => { const dry = await takeOneShapeBack('all', { step: name, dryRun: true, written }); await takeOneShapeBack('all', { step: name, dryRunAt: dry.at, written }) }
  const listOf = async (n: number) => replies(await one(th(n))).map((r) => [r.id, r.wordings?.map((w: Raw) => w.text)])

  it('first those alone that wait for him: beside the first words he was told the newest is all that waits on the card, and all of it goes back', async () => {
    await put(cards())
    const before = await stored(), dry = await runOneShape({ dryRun: true, step: 'waiting_wordings' })
    expect(await stored(), 'a dry run writes nothing').toEqual(before)
    expect([dry.steps, dry.not_adding_up]).toMatchObject([['waiting_wordings'], { count: 0, first: [] }])
    expect(dry.older_wordings).toMatchObject({ moved: { messages: 2, threads: 1, questions: 1, unread: 1, asks: 1 }, stays: { messages: 2, why: { newer_words: 1, an_answer: 1 } } })
    expect(dry.older_wordings!.by_thread.first[0]).toMatchObject({ thread: th(600), moved: 2, unread: 1, asks: 1 })
    const wrote = await runOneShape({ dryRunAt: dry.at, step: 'waiting_wordings' })
    expect(await listOf(600)).toEqual([[rp(609), undefined], [rp(600), [TWO, 'The south bed is sandy.']]])
    expect([await word(th(600), rp(600)), (await seen())[th(600)]!.slice(0, 2)]).toEqual(['decide', ['decide', 0]])
    for (const n of [100, 200, 300, 400, 500, 700, 800, 900, 1000]) expect(replies(await one(th(n)))).toEqual(replies(before.find((t) => t.id === th(n))!))
    await back('waiting_wordings', wrote.at)
    expect(await stored()).toEqual(before)
  })

  it('then the ones he is through with: named what stays, nothing he sees is otherwise, and all of it goes back', async () => {
    await put(cards()); const first = await runOneShape({ dryRun: true, step: 'waiting_wordings' }); await runOneShape({ dryRunAt: first.at, step: 'waiting_wordings' })
    const before = await stored(), saw = await seen(), dry = await runOneShape({ dryRun: true, step })
    expect(dry.not_adding_up).toMatchObject({ count: 0, first: [] })
    expect(dry.older_wordings).toMatchObject({ moved: { messages: 5, threads: 3, questions: 3, unread: 0, asks: 0, characters: 3 * ONE.length + TWO.length + THREE.length }, stays: { messages: 7, why: { newer_words: 1, his_act: 2, no_question: 1, an_answer: 2, shown_earlier: 1 } } })
    const wrote = await runOneShape({ dryRunAt: dry.at, step })
    expect(wrote.older_wordings).toEqual(dry.older_wordings)
    expect(await listOf(100)).toEqual([[rp(100), [ONE, TWO]]])
    expect(replies(await one(th(900))).map((r) => [r.id, r.wordings])).toEqual([[rp(900), [{ text: ONE, at: at(1), tldr: 'Dug and dry.', choices: [{ label: 'North', detail: 'It has the sun till noon.' }, { label: 'South' }] }]]])
    expect(replies(await one(th(200))).map((r) => [r.id, r.replaces, r.wordings])).toEqual([[rp(200), undefined, [{ text: ONE, at: at(1), options: ['North'] }]]])
    for (const n of [300, 400, 500, 700, 800, 1000]) expect(replies(await one(th(n)))).toEqual(replies(before.find((t) => t.id === th(n))!))
    expect(await seen()).toEqual(saw)
    expect((await runOneShape({ dryRun: true, step })).older_wordings!.moved.messages, 'nothing again').toBe(0)
    await back(step, wrote.at)
    expect(await stored()).toEqual(before)
  })

  it('in counts alone, for a task nobody opens, both in one run', async () => {
    await put(cards())
    const dry = await countsOnly({ tasks: [N] }) as Raw
    expect(dry).toMatchObject({ ok: true })
    expect(dry.counts.older_wordings).toMatchObject({ made: 7, threads: 4, unread: 1, asks: 1, left: { newer_words: 1, his_act: 2, no_question: 1, an_answer: 2, shown_earlier: 1 } })
    expect(await countsOnly({ tasks: [N], dryRunAt: dry.at })).toMatchObject({ ok: true, counts: dry.counts })
    expect([await listOf(100), await listOf(600)].map((x) => x.length)).toEqual([1, 2])
  })
})
