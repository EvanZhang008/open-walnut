/**
 * Guard, the class "every act of his on one box reads that box only" (the user's standing rule: each
 * box is read by his own Acknowledge of it; acknowledging one never acknowledges the others). The acts
 * are enumerated from the source, never copied here:
 *
 *   - every mark a message of his carries when it is his act on one box (reads-nothing.ts
 *     ONE_BOX_MARKS: `re` and `inBox`, a Follow up typed in a box; `chose`, his choice or typed answer
 *     on the decision, threads_choice_reads_box);
 *   - every `ack_*` field the threads PATCH route reads (src/web/routes/org-threads-v1.ts): an
 *     Acknowledge naming one box, or a field that only qualifies one.
 *
 * And every door into fileMessage (by the source file calling it) and every `via` a filed message
 * carries: each files `chose` with a walk, or says why it files none. A door's input that answers the
 * decision another way (his words in the decision's own box of the new Threads screen, `re` naming its
 * reply) is listed with its walk and why it files no `chose`.
 *
 * Each has a walk through the store on a temp home: a card holding three unread boxes (the node's
 * opening post, an answer to his question, the node's update), his act on one, and every other box is
 * still unread on the server, after a reload too. A new mark or a new ack field fails here until its
 * walk is written (or, for a qualifier, until it says why it is none). Invented garden data.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import fsp from 'node:fs/promises'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-one-box-acts'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { cardView } from '../../../src/core/org/thread-view.js'
import { ONE_BOX_MARKS } from '../../../src/core/org/reads-nothing.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { forgetChoiceReads } from '../../../src/core/org/choice-reads-switch.js'
import { answerMark } from '../../../src/core/org/thread-requests.js'

const ROOT = path.resolve(__dirname, '../../..')
const NODE = 'node-one-box-acts'
const T0 = Date.now() - 60 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const ID = 'th-000000b50001'
const M1 = 'tm-b50001'

/**
 * Three unread boxes: the opening post, his question's answer, the update. `needs`: waiting on his
 * decision, asked after the update (a box of its own, drawn from no entry); `needs-update`: asked
 * before the update was written, so the decision is drawn from the update and his choice reads it.
 */
/**
 * `numbered`: the same `needs` card as the requests layer stores it (threads_requests): the first
 * post is request 1 (its reply A1), his question request 2 (its answer B1, the decision B2).
 */
type CardState = 'answered' | 'needs' | 'needs-update' | 'numbered'
const ASK = 'Green netting or string for the peas?'
const OPENER = 'The peas are up and reaching for something to climb.'
const card = (state: CardState) => ({
  id: ID, title: 'Pea netting', titled: true, createdAt: at(0), updatedAt: at(6), state: state === 'answered' ? 'answered' : 'needs', by: `task:${NODE}`,
  ...(state !== 'answered' ? { ask: ASK, needsAt: at(state === 'needs-update' ? 4 : 6), options: [{ id: 'o-net', label: 'Green netting' }, { id: 'o-str', label: 'String' }] } : {}),
  ...(state === 'numbered' ? { askId: 'ask-b5num', tno: 1 } : {}),
  opener: { text: OPENER, at: at(0), from: 'node', by: `task:${NODE}`, ...(state === 'numbered' ? { req: 1, round: 'A', replies: [{ name: 'A1', at: at(0), filedAt: at(0), kind: 'update', text: OPENER, from: 'opener' }] } : {}) },
  reply: 'Netting goes up in ten minutes; string takes an hour.', replyAt: at(5),
  messages: [{
    id: M1, at: at(1), text: 'How high do they climb?', via: 'chat', readsNothing: true, answer: { text: 'About five feet.', at: at(3), part: true },
    ...(state === 'numbered' ? { req: 2, round: 'B', answerFiled: answerMark({ text: 'About five feet.', at: at(3) }), replies: [
      { name: 'B1', at: at(3), filedAt: at(3), kind: 'answer', text: 'About five feet.', from: 'answer' },
      { name: 'B2', at: at(6), filedAt: at(6), kind: 'ask', text: ASK, from: 'ask', ask: ASK, options: ['Green netting', 'String'], askId: 'ask-b5num' },
    ] } : {}),
  }],
})
const ALL = ['opener', M1, 'description']

async function seed(state: CardState): Promise<void> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads: [card(state)] }))
}
const read = async (): Promise<OrgThread> => (await store.readThreads(NODE)).threads.find((t) => t.id === ID)!
const boxes = (t: OrgThread) => (cardView(t, new Set(), { reply: true }).entries ?? []).map((e) => e.ackId ?? e.kind)
const follow = (text: string, more: object = {}) => store.fileThreadMessage(NODE, { text, via: 'follow-up', threadId: ID, at: at(20), ...more })

/** One walk: the card it starts from, his act, and the box it was about (null: none of the three). */
/** `chose`: his message is filed as his choice (true, a door's walk) or is not (false, a listed input). */
type Walk = { state: CardState; act: () => Promise<unknown>; box: string | null; chose?: boolean; then?: (t: OrgThread) => void }

/** A walk for each mark of ONE_BOX_MARKS. */
const MARK_WALKS: Record<string, Walk[]> = {
  re: [{ state: 'answered', box: M1, act: () => follow('Do they need tying in?', { re: M1, reAt: at(3) }) }],
  // Typed in a box the card does not hold (refused): it reads nothing.
  inBox: [{ state: 'answered', box: null, act: () => follow('And the old canes?', { re: 'tm-b5ffff' }) }],
  // His option click and his typed answer: the decision, asked after the update, is a box of its own;
  // asked before it, the decision is drawn from the update, and his choice reads that box alone.
  chose: [
    { state: 'needs', box: null, act: () => follow('Green netting') },
    { state: 'needs', box: null, act: () => follow('String, tied to the fence') },
    { state: 'needs-update', box: 'description', act: () => follow('Green netting') },
    { state: 'needs-update', box: 'description', act: () => follow('String, tied to the fence') },
  ],
}

/**
 * The ways his answer to a decision reaches fileMessage (the threads store's fileThreadMessage, or
 * fileMessage itself), by the source file that calls it: each files `chose` (its walks: the input that
 * door passes, on a card whose decision is drawn from the update, so the walk shows which box his
 * choice reads), or says why it files none. A new caller fails here until it is listed.
 */
const DOORS: Record<string, { walks: Walk[] } | { reason: string }> = {
  // The page's option click and the decision's own field, the phone's Follow up (POST /sessions/:id/messages
  // with a thread), a Follow up typed from a chat's card line naming the thread: a live Follow up named on the card.
  'src/core/org/thread-capture.ts': {
    walks: [
      { state: 'needs-update', box: 'description', act: () => follow('Green netting') },
      // A drained send (fileOnly): not live, sent before the decision's box changed, so it reads that box.
      { state: 'needs-update', box: 'description', act: () => follow('Green netting', { notLive: true }) },
      { state: 'needs-update', box: 'description', act: () => follow('Green netting', { filedLate: {} }) },
    ],
  },
  // His answer from a card above the task that owns the thread, relayed to it (replyOnThread), with its ask id.
  'src/core/org/thread-reply.ts': {
    walks: [{ state: 'needs-update', box: 'description', act: () => follow('String', { key: 'pr-b5relay', delivery: { state: 'pending', at: at(20), via: 'node-above' }, answers: { ask_id: 'ask-b5', stale: true } }) }],
  },
  // A Follow up on a thread that moved on, filed where it lives now (deliverMovedFollowUp), filed only: not live.
  'src/core/org/thread-follow.ts': {
    walks: [{ state: 'needs-update', box: 'description', act: () => follow('String', { key: 'fu-b5moved', notLive: true }) }],
  },
  // His own words to a decision letter or a Board choice, filed in the write that ends it (settleHeldInWords): live, on the item's thread
  // (the item's own words read with it, and its letter's `via`: choice-thread-model.test.ts).
  'src/core/org/held-his-words.ts': {
    walks: [{ state: 'needs-update', box: 'description', act: () => follow('String, tied to the fence', { key: `${ID}:${at(20)}` }) }],
  },
  'src/core/org/threads-store.ts': { reason: 'the store itself: fileThreadMessage, and its hop to the node a thread moved to, passing its caller\'s input on' },
  'src/web/routes/org-threads-v1.ts': { reason: 'a post on the node\'s own thread is filed `via: import` (an agent\'s or an import, never his answer from the card); his reply on a thread below goes through replyOnThread (thread-reply.ts)' },
}

/**
 * Inputs of a door above that answer the decision and file no `chose`, each with its walk and why.
 * His words sent to the decision's own box (the new Threads screen's field on the decision's card,
 * Change answer: `re` with `reReplies` naming the decision's reply, thread-requests-ack.ts
 * boxAnswersDecision) answer it on both layers and move the thread to working, but the message is a box
 * message (`re`, `inBox`): it already reads that box alone (readsOneBox), and reads the old entries the
 * named replies hold (replyBoxSeen; a decision holds none). It files no `chose`, so a box it left
 * unread does not keep the card listed (thread-view.ts choiceLeftUnread) the way an option click does.
 */
const ANSWER_INPUTS: Record<string, { helper: string; walks: Walk[]; reason: string }> = {
  'decision box (re + reReplies)': {
    helper: 'boxAnswersDecision',
    reason: 'a box message of the new Threads screen: it reads its named replies alone (replyBoxSeen), filed through thread-capture.ts with `re` and `reReplies`; no `chose` (see the report on whether it should)',
    walks: [{ state: 'numbered', box: null, chose: false, act: () => follow('Green netting', { re: M1, reReplies: ['B2'] }), then: (t) => expect(t.state, 'his answer moved the thread').toBe('working') }],
  },
}

/** Every `via` a filed message can carry (thread-row-words.ts ThreadVia): files `chose`, or why not. */
const VIAS: Record<string, string> = {
  'follow-up': 'chose: a Follow up named on a thread in needs, from its card (DOORS)',
  chat: 'his words in the chat composer, or his answer from a chat\'s ask card (card-answer-thread.ts): not the thread\'s card, no box of it named; read as before (readsNothingNow)',
  letter: 'the letter door: his note on a letter row in the chat; the card of a thread holding a live letter draws its decision apart (choice-reads.ts decisionApart), answered by the letter\'s own route. With threads_answer_before_ask on, his words to the letter the thread holds: chose (held-his-words.ts), reading the letter\'s own words',
  import: 'a post filed by the threads route for an agent or an import: never his answer',
  split: 'a message moved out of another thread (thread-layers.ts), never filed through fileMessage',
}

/** The source files under src/ that call fileThreadMessage or fileMessage (their own definitions aside). */
function filingCallers(): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`
      if (e.isDirectory()) walk(rel)
      else if (/\.tsx?$/.test(e.name)) {
        const src = fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/function (fileThreadMessage|fileMessage)\(/g, '')
        if (/\b(fileThreadMessage|fileMessage)\(/.test(src.split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l)).join('\n'))) out.push(rel)
      }
    }
  }
  walk('src')
  return out.sort()
}

/** The members of ThreadVia, read from its declaration. */
function threadVias(): string[] {
  const src = fs.readFileSync(path.join(ROOT, 'src/core/org/thread-row-words.ts'), 'utf8')
  const decl = /export type ThreadVia = ([^;]+);/.exec(src)?.[1] ?? ''
  return [...decl.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]!).sort()
}

/** A walk for each `ack_*` field of the PATCH route that names one box. */
const ACK_WALKS: Record<string, Walk[]> = {
  ack_answers: [
    { state: 'answered', box: M1, act: () => store.patchThread(NODE, ID, { ack_answers: [{ id: M1, at: at(3) }], ack_skip_stale: true }, 'human') },
    { state: 'answered', box: 'opener', act: () => store.patchThread(NODE, ID, { ack_answers: [{ id: 'opener', at: at(0) }], ack_skip_stale: true }, 'human') },
  ],
  ack_answer: [{ state: 'answered', box: M1, act: () => store.patchThread(NODE, ID, { ack_answer: M1, ack_answer_at: at(3) }, 'human') }],
  // His Acknowledge by reply name on the new Threads screen: B1 is the answer to his question, A1 the first post.
  ack_replies: [
    { state: 'numbered', box: M1, act: () => store.patchThread(NODE, ID, { ack_replies: [{ req: 2, name: 'B1' }] }, 'human') },
    { state: 'numbered', box: 'opener', act: () => store.patchThread(NODE, ID, { ack_replies: [{ req: 1, name: 'A1' }] }, 'human') },
  ],
}
/** The `ack_*` fields that name no box of their own, and why. */
const ACK_QUALIFIERS: Record<string, string> = {
  ack_answer_at: 'the time of the box ack_answer names, as his card drew it',
  ack_skip_stale: 'how a press on one box is answered when that box changed; it names no box',
}

/** The helpers threads-model.ts imports that judge a message his answer to the decision another way than `chose`. */
function decisionAnswerHelpers(): string[] {
  const src = fs.readFileSync(path.join(ROOT, 'src/core/org/threads-model.ts'), 'utf8')
  return [...new Set([...src.matchAll(/\b(\w*[Aa]nswers?Decision\w*)\(/g)].map((m) => m[1]!))].sort()
}

/** The `ack_*` fields the threads route reads. */
function routeAckFields(): string[] {
  const src = fs.readFileSync(path.join(ROOT, 'src/web/routes/org-threads-v1.ts'), 'utf8')
  return [...new Set([...src.matchAll(/\back_[a-z_]+\b/g)].map((m) => m[0]))].sort()
}

beforeEach(async () => {
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { threads_ack_stays: true, threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_choice_reads_box: true } })
  setReplyIsCard(true); setReplyTag(true); setOneMatter(true)
})
afterEach(() => { setReplyIsCard(false); setReplyTag(false); setOneMatter(false); forgetChoiceReads() })
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('every act of his on one box is enumerated', () => {
  it('each mark of ONE_BOX_MARKS has a walk', () => {
    expect([...ONE_BOX_MARKS].sort()).toEqual(Object.keys(MARK_WALKS).sort())
  })
  it('each door into fileMessage files his choice with a walk, or says why it files none', () => {
    const callers = filingCallers()
    expect(callers).toContain('src/core/org/thread-capture.ts')
    expect(callers).toEqual(Object.keys(DOORS).sort())
  })
  it('each via a filed message carries files his choice, or says why not', () => {
    const vias = threadVias()
    expect(vias).toContain('follow-up')
    expect(vias).toEqual(Object.keys(VIAS).sort())
  })
  it('each other way the filing reads his answer to the decision is listed with its walk', () => {
    const helpers = decisionAnswerHelpers()
    expect(helpers).toContain('boxAnswersDecision')
    expect(helpers).toEqual(Object.values(ANSWER_INPUTS).map((d) => d.helper).sort())
  })
  it('each ack field of the threads route has a walk, or says why it names no box', () => {
    const fields = routeAckFields()
    expect(fields.length).toBeGreaterThan(0)
    expect(fields).toEqual([...Object.keys(ACK_WALKS), ...Object.keys(ACK_QUALIFIERS)].sort())
  })
})

describe('after each act, every other unread box is still unread on the server', () => {
  const doorWalks = Object.entries(DOORS).flatMap(([file, d]) => ('walks' in d ? [[file, d.walks.map((w) => ({ ...w, chose: true as const }))] as const] : []))
  const inputWalks = Object.entries(ANSWER_INPUTS).map(([name, d]) => [name, d.walks] as const)
  const walks = [...Object.entries(MARK_WALKS), ...Object.entries(ACK_WALKS), ...doorWalks, ...inputWalks].flatMap(([name, ws]) => ws.map((w, i) => [`${name} #${i + 1}`, w] as const))
  for (const [name, w] of walks) {
    it(name, async () => {
      await seed(w.state)
      expect(boxes(await read())).toEqual(ALL)
      const r = await w.act()
      if (w.chose !== undefined) expect((r as { message?: { chose?: boolean } }).message?.chose === true, 'filed as his choice').toBe(w.chose)
      const left = ALL.filter((b) => b !== w.box)
      expect(boxes(await read())).toEqual(left)
      w.then?.(await read())
      closeThreadsDb()
      expect(boxes(await read()), 'after a reload').toEqual(left)
    })
  }
})
