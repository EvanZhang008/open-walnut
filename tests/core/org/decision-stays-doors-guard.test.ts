/**
 * Guard, the class "a decision leaves Needs you only by his choice or his close" (the requests write
 * layer's own rule, src/core/org/thread-requests-write.ts header: "Only a choice or a close answers a
 * decision"; QA 2026-12-16: a Branch out from A1 of a thread whose #2 asked a decision was reported to
 * answer it). His words typed anywhere else on the thread (a Reply on a card, a Follow up on a
 * request, a Branch out, his chat words, his reply from a card above, a Follow up that reached a
 * moved thread) never answer a decision of another request: after each, the decision still waits on
 * him on the server (its request in needs, its reply not acted on), and a Branch out still opens its
 * sub-thread.
 *
 * Every door is read from the source, never copied here:
 *  - the screen's doors: each call of the new Threads screen's one send (request-view-parts.tsx
 *    `sendTo`) and of a decision's choice (`choice.answer`), by file and kind. Each walk calls the
 *    screen's own sendTo with a stub send, so the box it files is the one the screen sends; a door of
 *    the decision itself (its field, Change answer, an option) answers it, every other keeps it;
 *  - the server's doors: every source file that calls fileThreadMessage or fileMessage. Each has its
 *    walks, or says why it carries no words of his.
 * A new door fails here until it is listed with its walk. Invented garden data, a temp home.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { blankComments } from '../../helpers/source-literals.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-decision-stays-doors'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { setThreadsLayers } from '../../../src/core/org/thread-layers-switch.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { answerMark, requestsOf } from '../../../src/core/org/thread-requests.js'
import { prepareThreadCapture } from '../../../src/core/org/thread-capture.js'
import { replyOnThread } from '../../../src/core/org/thread-reply.js'
import { boxRefOf, type BoxRef } from '../../../src/core/org/box-ref.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { sendTo, type RequestActs } from '../../../web/src/components/org/request-view-parts'
import { entriesOf, requestCards, type ReplyCard, type RequestEntry } from '../../../web/src/components/org/request-view-model'
import type { CardLeave } from '../../../web/src/components/org/useLeaveCard'
import type { OrgThread as WebThread } from '../../../web/src/api/org-threads'

const ROOT = path.resolve(__dirname, '../../..')
const NODE = 'node-decision-stays'
const BED = 'th-d5d5d5d5d5d5'
const M1 = 'tm-d5d50001'
const M2 = 'tm-d5d50002'
const ASK = 'Mulch the tomatoes with straw or bark?'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

/** #1 his question with its answer A1 (unread), #2 his question with the decision B1, the thread waiting on him. */
async function seed(): Promise<void> {
  const a1 = { text: 'Six hours at least, more is better.', at: ago(40) }
  await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: [{
    id: BED, title: 'Tomato bed', titled: true, state: 'needs', tno: 1, createdAt: ago(60), updatedAt: ago(20), by: `task:${NODE}`,
    ask: ASK, askId: 'ask-d5mulch', needsAt: ago(20), options: [{ id: 'straw', label: 'Straw' }, { id: 'bark', label: 'Bark' }],
    messages: [
      { id: M1, at: ago(60), text: 'How much sun do tomatoes need?', via: 'chat', readsNothing: true, req: 1, round: 'A', answer: a1, answerFiled: answerMark(a1),
        replies: [{ name: 'A1', at: a1.at, filedAt: a1.at, kind: 'answer', text: a1.text, from: 'answer' }] },
      { id: M2, at: ago(30), text: 'What should I mulch them with?', via: 'chat', readsNothing: true, req: 2, round: 'B',
        replies: [{ name: 'B1', at: ago(20), filedAt: ago(20), kind: 'ask', text: ASK, from: 'ask', ask: ASK, options: ['Straw', 'Bark'], askId: 'ask-d5mulch' }] },
    ],
  } as never] }, out: null }))
}

const threads = async (): Promise<OrgThread[]> => (await store.readThreads(NODE)).threads
const bed = async (): Promise<OrgThread> => (await threads()).find((t) => t.id === BED)!

/** The decision B1 as the server keeps it now: its request's status and whether a press of his settled it. */
async function decision(): Promise<{ status: string; acted: string | null }> {
  const r = requestsOf((await bed()) as never).find((x) => x.no === 2)!
  const b1 = r.replies.find((x) => x.name === 'B1')!
  return { status: r.status, acted: b1.acted?.how ?? null }
}

/** His words filed as the console's and the phone's send files them (thread-capture.ts), with the box the wire carries. */
async function capture(text: string, box?: BoxRef, threadId: string | undefined = BED): Promise<void> {
  const wire = box ? boxRefOf(box.re, box.at, box.replies?.join(',')) : undefined
  if (box) expect(wire, 'the box passes the wire whole').toEqual(box)
  const cap = await prepareThreadCapture({ task: { id: NODE, threads_on: true }, message: text, inChat: true, ...(threadId ? { threadId } : {}), ...(wire ? { box: wire } : {}) })
  expect(cap).toBeTruthy()
  await cap!.commit({ told: false })
}

/** The screen's entry of request `no` on the thread as stored, and its card `name` (requestCards: in sight or read). */
async function screen(no: number, name: string): Promise<{ e: RequestEntry; c: ReplyCard }> {
  const t = (await bed()) as unknown as WebThread
  const e = entriesOf(t).find((x) => x.r.no === no)!
  const cards = requestCards(e.r, Date.now())
  const c = [...cards.cards, ...cards.read].find((x) => x.name === name || (x.kind !== 'compact' && x.reply.name === name))!
  expect(c, `card ${name} of #${no}`).toBeTruthy()
  return { e, c }
}

/** The screen's own send (sendTo) of his words from `which`, with a stub send: the box it hands the send, filed as the server files it. */
async function fromScreen(which: 'reply' | 'branch' | 'follow' | 'decision-field', text: string): Promise<void> {
  const { e, c } = which === 'decision-field' ? await screen(2, 'B1') : await screen(1, 'A1')
  const sent: Array<{ threadId: string; text: string; box?: BoxRef }> = []
  const acts = {
    canSend: true, entries: () => undefined,
    onFollowUp: async (threadId: string, words: string, _images?: unknown, box?: BoxRef) => { sent.push({ threadId, text: words, ...(box ? { box } : {}) }); return true },
  } as unknown as RequestActs
  const leave = { words: (_k: string, _t: string, send: () => Promise<boolean>) => send(), boxWords: (_b: unknown, _t: string, send: () => Promise<boolean>) => send() } as unknown as CardLeave
  const ok = which === 'follow' ? await sendTo(acts, leave, e, null, text, undefined, true)
    : which === 'branch' ? await sendTo(acts, leave, e, c, text, undefined, false, () => {})
    : await sendTo(acts, leave, e, c, text)
  expect(ok).toBe(true)
  expect(sent).toHaveLength(1)
  await capture(sent[0]!.text, sent[0]!.box, sent[0]!.threadId)
}

type Walk = { name: string; act: () => Promise<void>; then?: (all: OrgThread[]) => void }

/** A Branch out opened its sub-thread under the thread, from #1 A1, with his words. */
const branched = (words: string) => (all: OrgThread[]) => {
  const sub = all.find((t) => t.messages.some((m) => m.text === words))!
  expect(sub.id, 'his words are a sub-thread, never filed into the thread').not.toBe(BED)
  expect(sub.branchOf).toMatchObject({ id: BED, from: { req: 1, name: 'A1' } })
}

/**
 * The new Threads screen's doors, by file: each call of `sendTo` and `choice.answer` there, in source
 * order, with its kind. `keeps`: his words on another request (the decision stays); `answers`: a door
 * of the decision itself, his answer to it.
 */
const SCREEN_DOORS: Record<string, Array<{ call: 'sendTo' | 'choice.answer'; kind: string; keeps: boolean }>> = {
  'web/src/components/org/request-view-cards.tsx': [
    { call: 'sendTo', kind: 'branch', keeps: true },
    { call: 'sendTo', kind: 'reply', keeps: true },
    { call: 'sendTo', kind: 'follow', keeps: true },
  ],
  'web/src/components/org/request-view-decision.tsx': [
    { call: 'sendTo', kind: 'change-answer', keeps: false },
    { call: 'choice.answer', kind: 'option', keeps: false },
    { call: 'sendTo', kind: 'decision-field', keeps: false },
  ],
}

/** The walk of each screen kind. */
const SCREEN_WALKS: Record<string, Walk> = {
  branch: { name: 'Branch out on A1', act: () => fromScreen('branch', 'Do cherry tomatoes need less sun?'), then: branched('Do cherry tomatoes need less sun?') },
  reply: { name: 'Reply on A1', act: () => fromScreen('reply', 'And in a greenhouse?') },
  follow: { name: 'Follow up on #1', act: () => fromScreen('follow', 'What about peppers?') },
  // The decision's own doors answer it (the rule's other side): its field and Change answer send to its box, an option is his choice.
  'decision-field': { name: 'his words in B1\'s own field', act: () => fromScreen('decision-field', 'Straw, the bark is too acid') },
  'change-answer': { name: 'Change answer on B1', act: () => fromScreen('decision-field', 'Bark') },
  option: { name: 'his click on Straw', act: () => capture('Straw') },
}

/**
 * The server's doors into fileMessage, by the source file calling it: each with the walks of his words
 * on another request (the decision stays), or why it carries no words of his.
 */
const SERVER_DOORS: Record<string, { walks: Walk[] } | { reason: string }> = {
  'src/core/org/thread-capture.ts': {
    // The screen's walks above file through it too (fromScreen); and:
    walks: [
      // His chat words naming the thread with no box (a Follow up from an older card, the phone), and his chat words naming none.
      { name: 'chat words naming the thread', act: () => capture('Is it too late to plant more?') },
      { name: 'chat words naming no thread', act: () => capture('Should I water them at night?', undefined, undefined) },
    ],
  },
  // His reply from a card above the task that owns the thread, relayed to it, typed under A1.
  'src/core/org/thread-reply.ts': {
    walks: [{ name: 'his reply from a card above', act: async () => { await replyOnThread({ viewer: 'node-above', node: NODE, threadId: BED, text: 'Does the variety matter?', by: 'human', at: new Date().toISOString(), re: M1 }) } }],
  },
  // A Follow up that reached a thread moved here (deliverMovedFollowUp): filed only, with its box's message.
  'src/core/org/thread-follow.ts': {
    walks: [{ name: 'a Follow up delivered after a move', act: async () => { await store.fileThreadMessage(NODE, { text: 'How deep is the mulch?', via: 'follow-up', threadId: BED, key: 'fu-d5moved', at: new Date().toISOString(), notLive: true, re: M1 }) } }],
  },
  'src/core/org/threads-store.ts': { reason: 'the store itself: fileThreadMessage, and its hop to the node a thread moved to, passing its caller\'s input on' },
  'src/web/routes/org-threads-v1.ts': { reason: 'a post filed `via: import` on the node\'s own thread: an agent\'s or an import, never his words' },
}

/** The source files under src/ that call fileThreadMessage or fileMessage (their own definitions aside, comments blanked). */
function filingCallers(): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`
      if (e.isDirectory()) walk(rel)
      else if (/\.tsx?$/.test(e.name)) {
        const src = blankComments(fs.readFileSync(path.join(ROOT, rel), 'utf8')).replace(/function (fileThreadMessage|fileMessage)\(/g, '')
        if (/\b(fileThreadMessage|fileMessage)\(/.test(src)) out.push(rel)
      }
    }
  }
  walk('src')
  return out.sort()
}

/** Each file under web/src calling `sendTo(` or `choice.answer(`, with those calls in source order (comments blanked; sendTo's own definition aside). */
function screenCalls(): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`
      if (e.isDirectory()) walk(rel)
      else if (/\.tsx?$/.test(e.name)) {
        const src = blankComments(fs.readFileSync(path.join(ROOT, rel), 'utf8')).replace(/function sendTo\(/g, '')
        const found = [...src.matchAll(/\b(sendTo|choice\.answer)\(/g)].map((m) => m[1]!)
        if (found.length) out[rel] = found
      }
    }
  }
  walk('web/src')
  return out
}

afterAll(async () => {
  setThreadsRequests(false)
  setThreadsLayers(false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('every door that files his words into a thread is listed', () => {
  it('each call of the screen\'s send and choice is listed with its kind and walk', () => {
    const found = screenCalls()
    expect(Object.keys(found).sort()).toEqual(Object.keys(SCREEN_DOORS).sort())
    for (const [file, doors] of Object.entries(SCREEN_DOORS)) {
      expect(found[file], file).toEqual(doors.map((d) => d.call))
      for (const d of doors) expect(SCREEN_WALKS[d.kind], `${file} ${d.kind}`).toBeDefined()
    }
  })
  it('each door into fileMessage has its walks, or says why it carries no words of his', () => {
    expect(filingCallers()).toEqual(Object.keys(SERVER_DOORS).sort())
  })
})

describe('his words elsewhere on the thread leave the decision waiting on him', () => {
  beforeEach(async () => {
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(false)
    _forgetNumberMarks()
    setThreadsRequests(true)
    setThreadsLayers(true)
    await seed()
  })

  const keeping = [
    ...Object.values(SCREEN_DOORS).flat().filter((d) => d.keeps).map((d) => [`screen: ${SCREEN_WALKS[d.kind]!.name}`, SCREEN_WALKS[d.kind]!] as const),
    ...Object.entries(SERVER_DOORS).flatMap(([file, d]) => ('walks' in d ? d.walks.map((w) => [`${file}: ${w.name}`, w] as const) : [])),
  ]
  it.each(keeping)('%s', async (_name, w) => {
    expect(await decision()).toEqual({ status: 'needs', acted: null })
    await w.act()
    expect(await decision(), 'B1 still waits on him').toEqual({ status: 'needs', acted: null })
    w.then?.(await threads())
  }, 30_000)

  const answering = Object.values(SCREEN_DOORS).flat().filter((d) => !d.keeps).map((d) => [`screen: ${SCREEN_WALKS[d.kind]!.name}`, SCREEN_WALKS[d.kind]!] as const)
  it.each(answering)('%s answers it', async (_name, w) => {
    await w.act()
    expect((await decision()).status, 'his answer on the decision itself settles it').not.toBe('needs')
  }, 30_000)
})
