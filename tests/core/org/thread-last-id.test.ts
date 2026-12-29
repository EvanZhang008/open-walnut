/**
 * A card names the message its last word is (2026-12-29): the write that puts words on a card stores the id of the message it filed
 * them in (OrgThread.last), so nothing has to find that message by its words. Random runs of every kind of write through the real
 * store: after each one the message a card names is on the card and says those words. Made-up garden data.
 */
import fsp from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-last-id'))
import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { coversNow } from '../../../src/core/org/thread-keep-one.js'
import { beforeMerge, noteLeft } from '../../../src/core/org/thread-merge-left.js'
import { splitBack } from '../../../src/core/org/thread-merge-back.js'
import { undoThreadChange } from '../../../src/core/org/thread-change-undo.js'
import { requestsOf, validReplies } from '../../../src/core/org/thread-requests.js'
import { descriptionOf } from '../../../src/core/org/thread-said.js'
import { standsIn } from '../../../src/core/org/thread-text-stands.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import * as store from '../../../src/core/org/threads-store.js'
import { writtenByTurn } from '../../../src/core/org/turn-wrote.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'

type Any = any
const T0 = Date.parse('2026-12-20T08:00:00.000Z'), PARTS = 8, RUNS = 10, STEPS = 14
const random = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
const THINGS = ['beds', 'bulbs', 'hedge', 'gate', 'path', 'shed'], DID = ['is dug over', 'needs more sand', 'can wait for the frost to end', 'has two loose boards', 'was measured again']
const doors = ['he writes', 'he writes on a card', 'a line answers', 'a line answers', 'a line asks', 'a card is opened', 'its task asks', 'he acknowledges', 'three become one', 'two cards are merged', 'a merge is taken back', 'a message gets a card of its own'] as const

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  beforeAll(async () => {
    _resetThreadsBackendForTesting(onDb)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as Any); await refreshPromptInputs()
    vi.useFakeTimers({ toFake: ['Date'] })
  })
  afterAll(async () => { vi.useRealTimers(); closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

  let cards = 0
  const did: Record<string, number> = {}
  it.each(Array.from({ length: PARTS }, (_, i) => i))('the message a card names says its last word, after each of many random writes, part %i', async (part) => {
    const wrong: string[] = []
    for (let run = part * RUNS + 1; run <= (part + 1) * RUNS; run++) {
      const rnd = random(run * 7919), pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!
      const node = `garden-run-${onDb ? 'd' : 'f'}${run}`, by = `task:${node}` as Any, sid = `sess-${run}`, merged: Array<[string, string]> = [], bad = new Set<string>()
      let clock = T0, turn = 0
      const sentence = () => `The ${pick(THINGS)} ${pick(DID)}, says note ${Math.floor(rnd() * 1000)}.`, words = () => Array.from({ length: 1 + Math.floor(rnd() * 3) }, sentence).join('\n\n')
      const open = async (): Promise<Any[]> => (await store.readThreads(node)).threads.filter((t: Any) => !t.closed && !t.mergedInto && !t.movedTo)
      const owed = (t: Any): string[] => t.messages.filter((m: Any) => !m.answer && !validReplies(m.replies).length).map((m: Any) => m.id)
      /** One line of a turn on `t`, and the turn's end, which files its block again as the answer to what he wrote. */
      const line = async (t: Any, patch: Any, text: string) => {
        const row = `msg-${++turn}`, began = new Date(clock).toISOString(), under = owed(t)
        await writtenByTurn({ sid, at: began, ...(rnd() < 0.5 ? { row } : { op: 'thread_update', call: `toolu_garden_${turn}` }) } as Any, () => store.patchThread(node, t.id, patch, by, { sid, host: '__local__' } as Any))
        vi.setSystemTime(clock += 2_000)
        if (!under.length || rnd() < 0.2) return
        const slot = { text: rnd() < 0.7 ? text : `${sentence()}\n\n${text}`, at: new Date().toISOString(), sid, part: true, msgId: row }
        await store.setThreadAnswers(node, new Map(under.map((m) => [m, slot])) as Any, { asked: { sid, began, since: began, replies: new Map([[t.id, { ask: !!patch.ask, text, under }]]) } } as Any)
      }
      const act: Record<(typeof doors)[number], (t: Any, all: Any[]) => Promise<unknown>> = {
        'he writes': () => store.fileThreadMessage(node, { text: `What about the ${pick(THINGS)}, number ${turn++}?`, via: 'chat', at: new Date().toISOString(), sid } as Any),
        'he writes on a card': (t) => store.fileThreadMessage(node, { text: `And the ${pick(THINGS)}, number ${turn++}?`, via: 'follow-up', threadId: t.id, at: new Date().toISOString(), sid } as Any),
        'a line answers': (t) => { const text = words(); return line(t, { reply: text, state: pick(['answered', 'working', 'answered']) }, text) },
        'a line asks': (t) => { const text = words(); return line(t, { state: 'needs', ask: `Dig the ${pick(THINGS)} now?`, reply: text, user_kind: 'user_own', user_kind_why: 'It is his garden', options: [{ label: 'Yes' }, { label: 'No' }] }, text) },
        'a card is opened': () => store.openNodeThread(node, { title: `Note ${turn++} on the ${pick(THINGS)}`, text: words(), ...(rnd() < 0.5 ? { reply: words() } : {}), from: 'node', state: 'answered' } as Any, by, { sid } as Any),
        'its task asks': () => store.placeTaskAsk(node, { id: `ask-garden-${turn++}`, ask: `Buy the ${pick(THINGS)}?`, options: [{ id: 'o1', label: 'Yes' }, { id: 'o2', label: 'No' }], since: new Date().toISOString(), explained: words() } as Any),
        'he acknowledges': (t) => store.patchThread(node, t.id, { ack_replies: requestsOf(t).flatMap((v) => v.replies.filter((r) => r.kind !== 'ask' && !r.acted).map((r) => ({ req: v.no!, name: r.name }))).slice(0, 5) } as Any, 'human'),
        'three become one': (t) => store.patchThread(node, t.id, { reply: words(), covers: coversNow(t, Date.now()) } as Any, by, { sid, host: '__local__' } as Any, { author: true } as Any),
        'two cards are merged': async (t, all) => { const into = all.find((x) => x.id !== t.id); if (!into) return; await store.mergeThread(node, t.id, into.id, rnd() < 0.5 ? 'human' : by, { carry: true }); merged.push([into.id, t.id]) },
        'a merge is taken back': async () => { const last = merged.pop(); if (last) await splitBack(node, last[0], last[1], 'human') },
        'a message gets a card of its own': (t) => (t.messages.length > 1 ? store.splitThread(node, t.id, t.messages.at(-1).id, by) : Promise.resolve()),
      }
      for (let step = 0; step < STEPS; step++) {
        vi.setSystemTime(clock += 5 * 60_000)
        const all = await open(), door = all.length ? pick(doors) : pick(['he writes', 'a card is opened'] as const)
        // A write the store refuses changes nothing, and is no part of this.
        const done = await act[door](pick(all.length ? all : [undefined]), all).then(() => true, () => false)
        if (done) did[door] = (did[door] ?? 0) + 1
        for (const t of (await store.readThreads(node)).threads as Any[]) {
          const say = (what: string) => { if (!bad.has(`${t.id} ${what.slice(0, 9)}`)) { bad.add(`${t.id} ${what.slice(0, 9)}`); wrong.push(`run ${run}, step ${step}, ${door}: ${what}`) } }
          if (t.mergedInto || t.movedTo || !t.reply) { if (t.last && !t.reply) say('an id and no words'); continue }
          const its = [t.opener, ...t.messages].flatMap((m: Any) => [...(m === t.opener && m ? [m] : []), ...validReplies(m?.replies)]) as Any[], said = its.find((r) => r.id === t.last)
          cards++
          if (its.some((r) => r.onCard)) say('the mark was stored')
          if (!t.last) { if (t.reply_by !== 'human') say(`no id (${t.state}): ${JSON.stringify(t.reply.slice(0, 90))} in ${its.filter((r) => standsIn(t.reply, r.text)).map((r) => `${r.from}/${r.kind}`)}`) } else if (!said) say(`not here (${t.state})`)
          else if (!standsIn(descriptionOf(t)!, said.text)) say(`other words (${t.state}): ${JSON.stringify([descriptionOf(t), said.text])}`)
        }
      }
    }
    expect(wrong).toEqual([])
  })
  // The split took the message of the merge's words along, so the kept card filed them once more as its own last word.
  it.each([['the merge first', true], ['the split first', false]] as const)('a merge and then a split, taken back with %s, leave no message of the merge\'s words', async (_what, mergeFirst) => {
    const node = `garden-back-${onDb ? 'd' : 'f'}${mergeFirst ? 1 : 2}`, by = `task:${node}` as Any, at = (min: number) => new Date(T0 - min * 60_000).toISOString()
    vi.setSystemTime(T0)
    const card = (id: string, title: string, k: number) => ({ id, title, titled: true, state: 'answered', createdAt: at(300), updatedAt: at(60), reply: `${title}: where it stands.`, replyAt: at(70), reply_by: 'agent',
      messages: [1, 2].map((i) => ({ id: `tm-${id.slice(3)}0${i}`, at: at(280 - k - i * 20), text: `${title}, question ${i}`, via: 'chat', readsNothing: true, answer: { text: `${title}, answer ${i}`, at: at(278 - k - i * 20) } })) })
    await store.writeThreadsFor(node, () => ({ file: { version: 1, taskId: node, threads: [card('th-00000000ca01', 'Fence', 5), card('th-00000000ca02', 'Compost', 0)] } as Any, out: null }))
    const said = async () => Object.fromEntries((await store.readThreads(node)).threads.filter((t) => !t.mergedInto).map((t: Any) => [t.id, [t.reply, [t.opener, ...t.messages].flatMap((m: Any) => (m ? [m.text, ...validReplies(m.replies).map((r) => r.text)] : []))]]))
    for (const t of ['Fence', 'Compost']) await store.patchThread(node, t === 'Fence' ? 'th-00000000ca01' : 'th-00000000ca02', { title: `${t} now` } as Any, by)
    const was = await said(), text = (x: Any) => JSON.stringify(x)
    const left = 'The heap is still wet.', { from } = await beforeMerge({ writer: node, id: 'th-00000000ca02', into: 'th-00000000ca01', by, left, opts: {} })
    await store.mergeThread(node, 'th-00000000ca02', 'th-00000000ca01', by)
    await noteLeft({ node, into: 'th-00000000ca01', from, left, by })
    const { thread: apart } = await store.splitThread(node, 'th-00000000ca01', 'tm-00000000ca0202', by) as Any
    expect(text((await said())['th-00000000ca01']).split(left).length - 1, 'its last word is in a message of its own').toBe(2)
    const merge = () => splitBack(node, 'th-00000000ca01', 'th-00000000ca02', 'human'), split = async () => undoThreadChange(node, apart.id, { kind: 'split', at: (await store.readThreads(node)).threads.find((t) => t.id === apart.id)!.splitFrom!.at } as Any, 'human')
    for (const back of mergeFirst ? [merge, split] : [split, merge]) { vi.setSystemTime(Date.now() + 60_000); await back() }
    expect(await said()).toEqual(was)
  })
  it('and every kind of write went through, many times', () => {
    expect(cards).toBeGreaterThan(1_000)
    expect(doors.filter((d) => (did[d] ?? 0) < 10), JSON.stringify(did)).toEqual([])
  })
})
