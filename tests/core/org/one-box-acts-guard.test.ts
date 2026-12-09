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

const ROOT = path.resolve(__dirname, '../../..')
const NODE = 'node-one-box-acts'
const T0 = Date.now() - 60 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const ID = 'th-000000b50001'
const M1 = 'tm-b50001'

/** Three unread boxes: the opening post, his question's answer, the update; `needs`: waiting on his decision, asked after the update. */
const card = (state: 'answered' | 'needs') => ({
  id: ID, title: 'Pea netting', titled: true, createdAt: at(0), updatedAt: at(6), state, by: `task:${NODE}`,
  ...(state === 'needs' ? { ask: 'Green netting or string for the peas?', needsAt: at(6), options: [{ id: 'o-net', label: 'Green netting' }, { id: 'o-str', label: 'String' }] } : {}),
  opener: { text: 'The peas are up and reaching for something to climb.', at: at(0), from: 'node', by: `task:${NODE}` },
  reply: 'Netting goes up in ten minutes; string takes an hour.', replyAt: at(5),
  messages: [{ id: M1, at: at(1), text: 'How high do they climb?', via: 'chat', readsNothing: true, answer: { text: 'About five feet.', at: at(3), part: true } }],
})
const ALL = ['opener', M1, 'description']

async function seed(state: 'answered' | 'needs'): Promise<void> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads: [card(state)] }))
}
const read = async (): Promise<OrgThread> => (await store.readThreads(NODE)).threads.find((t) => t.id === ID)!
const boxes = (t: OrgThread) => (cardView(t, new Set(), { reply: true }).entries ?? []).map((e) => e.ackId ?? e.kind)
const follow = (text: string, more: object = {}) => store.fileThreadMessage(NODE, { text, via: 'follow-up', threadId: ID, at: at(20), ...more })

/** One walk: the card it starts from, his act, and the box it was about (null: none of the three). */
type Walk = { state: 'answered' | 'needs'; act: () => Promise<unknown>; box: string | null }

/** A walk for each mark of ONE_BOX_MARKS. */
const MARK_WALKS: Record<string, Walk[]> = {
  re: [{ state: 'answered', box: M1, act: () => follow('Do they need tying in?', { re: M1, reAt: at(3) }) }],
  // Typed in a box the card does not hold (refused): it reads nothing.
  inBox: [{ state: 'answered', box: null, act: () => follow('And the old canes?', { re: 'tm-b5ffff' }) }],
  // His option click and his typed answer: the decision, asked after the update, is a box of its own.
  chose: [
    { state: 'needs', box: null, act: () => follow('Green netting') },
    { state: 'needs', box: null, act: () => follow('String, tied to the fence') },
  ],
}

/** A walk for each `ack_*` field of the PATCH route that names one box. */
const ACK_WALKS: Record<string, Walk[]> = {
  ack_answers: [
    { state: 'answered', box: M1, act: () => store.patchThread(NODE, ID, { ack_answers: [{ id: M1, at: at(3) }], ack_skip_stale: true }, 'human') },
    { state: 'answered', box: 'opener', act: () => store.patchThread(NODE, ID, { ack_answers: [{ id: 'opener', at: at(0) }], ack_skip_stale: true }, 'human') },
  ],
  ack_answer: [{ state: 'answered', box: M1, act: () => store.patchThread(NODE, ID, { ack_answer: M1, ack_answer_at: at(3) }, 'human') }],
}
/** The `ack_*` fields that name no box of their own, and why. */
const ACK_QUALIFIERS: Record<string, string> = {
  ack_answer_at: 'the time of the box ack_answer names, as his card drew it',
  ack_skip_stale: 'how a press on one box is answered when that box changed; it names no box',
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
  it('each ack field of the threads route has a walk, or says why it names no box', () => {
    const fields = routeAckFields()
    expect(fields.length).toBeGreaterThan(0)
    expect(fields).toEqual([...Object.keys(ACK_WALKS), ...Object.keys(ACK_QUALIFIERS)].sort())
  })
})

describe('after each act, every other unread box is still unread on the server', () => {
  const walks = [...Object.entries(MARK_WALKS), ...Object.entries(ACK_WALKS)].flatMap(([name, ws]) => ws.map((w, i) => [`${name} #${i + 1}`, w] as const))
  for (const [name, w] of walks) {
    it(name, async () => {
      await seed(w.state)
      expect(boxes(await read())).toEqual(ALL)
      await w.act()
      const left = ALL.filter((b) => b !== w.box)
      expect(boxes(await read())).toEqual(left)
      closeThreadsDb()
      expect(boxes(await read()), 'after a reload').toEqual(left)
    })
  }
})
