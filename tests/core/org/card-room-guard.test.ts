/**
 * Class guard (2026-12-17): what the card check (card-whole.ts) asks a writer to put on a card that asks
 * the user can always be done. A text he was asked to approve, 3,000 characters long, was refused twice
 * at thread_create for not being in the summary, which holds at most 2,000, and the card check later told
 * its writer the same. Every door that reads a card has:
 *   - its room (DOOR_ROOM): the most characters the field its refusal names holds, read here from that
 *     field's own cap; a door with no entry below fails;
 *   - a refusal, under the stricter rules, that says the room and what a longer text does;
 *   - a card read (FACE_MAX) long enough that words written out to the room are never cut before the model
 *     reads them.
 * And a thread's card, read by the door, holds what the web card draws whole: its first post while he has
 * not read it, and a reply's part kept whole beside its bounded head.
 * Made-up garden data only.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-card-room-guard'))

import { WALNUT_HOME } from '../../../src/constants.js'
import '../../../src/core/config-manager.js'
import { cardFaceText, cardNotWholeRefusal, clearWholeVerdicts, DOOR_ROOM, FACE_MAX, notWholeRefusal, POSTS_LABEL, threadFace, TOO_LONG_LINE, type WholeDoor } from '../../../src/core/org/card-whole.js'
import { FULL_ASK_RULES } from '../../../src/core/org/card-full.js'
import { askFaceIn } from '../../../src/core/org/card-face.js'
import { owedNote } from '../../../src/core/org/card-owed.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { emptyThreads, openThread, type OrgThread } from '../../../src/core/org/threads-model.js'
import { THREAD_ANSWER_MAX, THREAD_REPLY_MAX } from '../../../src/core/org/thread-answer-max.js'
import { replyKeyOf } from '../../../src/core/org/thread-reply-view.js'
import { ASK_MORE_MAX } from '../../../src/core/user-status.js'
import { LETTER_BODY_MAX_BYTES } from '../../../src/core/human-inbox/types.js'

const REPO = path.resolve(__dirname, '../../..')
const AT = '2026-12-17T10:00:00.000Z'
const TASK = 'orchard-task'
const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
const FLAGS = { full: true, layered: false, auto: false }

/**
 * Each door's room, from the cap of the field its refusal names. A new door fails here until its field's
 * cap is named, so no door asks for words its field cannot hold.
 */
const ROOM_SOURCE: Record<WholeDoor, { cap: number; why: string }> = {
  thread: { cap: THREAD_REPLY_MAX, why: 'the summary (reply), cut by the store at THREAD_REPLY_MAX' },
  report: { cap: ASK_MORE_MAX, why: 'ask_more, refused past ASK_MORE_MAX (report-set.ts)' },
  letter: { cap: Math.min(LETTER_BODY_MAX_BYTES, THREAD_ANSWER_MAX), why: 'the body, up to 200 KB; the card read takes THREAD_ANSWER_MAX of it whole' },
  choice: { cap: THREAD_ANSWER_MAX, why: 'a Board choice\'s title and options have no cap of their own; the card read takes THREAD_ANSWER_MAX of them whole' },
}

/** The doors that read a card, from the source: every door literal handed to cardNotWholeRefusal. */
function doorsCalled(): string[] {
  const out = new Set<string>()
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(path.join(REPO, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`
      if (e.isDirectory()) walk(rel)
      else if (rel.endsWith('.ts')) for (const m of fs.readFileSync(path.join(REPO, rel), 'utf8').matchAll(/(?<!function )cardNotWholeRefusal\([^;]*?,\s*'(\w+)'/g)) out.add(m[1]!)
    }
  }
  walk('src')
  return [...out].sort()
}

/** A draft he is asked to approve, about 3,000 characters, made of garden words. */
const DRAFT = Array.from({ length: 30 }, (_, i) => `Row ${i + 1}: the pear trees on the east bed get mulch, a stake and two waterings a week until the frost.`).join('\n')

function needsThread(over: { reply?: string } = {}): OrgThread {
  return openThread(emptyThreads(TASK), {
    title: 'Approve the reply to the seed co-op', text: DRAFT, from: 'task', state: 'needs',
    ask: 'Send this reply to the seed co-op?', reply: over.reply ?? 'The full reply is in the first post below, 3,000 characters.',
    user_kind: 'outward', user_kind_why: 'a reply sent to the seed co-op in his name',
    options: [{ label: 'Send it' }, { label: 'Hold it' }],
  } as never, `task:${TASK}`, AT).thread
}

beforeEach(async () => {
  setExperimentConfigReader(async () => ({ experimental: { threads_card_full: true, threads_card_whole: true } }))
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
})
afterEach(() => { setAuditReadOverride('whole', null); clearWholeVerdicts(); inForce(false) })
afterAll(async () => { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }) })

describe('every door asks only for what its card can hold', () => {
  it('each door that reads a card has its room, equal to the cap of the field its refusal names', () => {
    expect(DRAFT.length).toBeGreaterThan(THREAD_REPLY_MAX)
    expect(doorsCalled(), 'a door reads cards with no room named here: name the cap of the field its refusal names').toEqual(Object.keys(ROOM_SOURCE).sort())
    expect(Object.keys(DOOR_ROOM).sort()).toEqual(Object.keys(ROOM_SOURCE).sort())
    for (const door of Object.keys(ROOM_SOURCE) as WholeDoor[]) expect(DOOR_ROOM[door], `${door}: ${ROOM_SOURCE[door].why}`).toBe(ROOM_SOURCE[door].cap)
  })

  it('under the stricter rules each refusal says its room and what a text longer than it does', () => {
    inForce(true)
    for (const door of Object.keys(ROOM_SOURCE) as WholeDoor[]) {
      const r = notWholeRefusal(door, 'the reply he is asked to approve, only its path', 1, true)
      expect(r, door).toContain(`holds at most ${DOOR_ROOM[door].toLocaleString('en-US')} characters.`)
      expect(r, door).toContain(TOO_LONG_LINE)
    }
    // On a thread this write opens, the first post holds what the summary cannot, while the card draws it.
    expect(notWholeRefusal('thread', 'the reply', 1, true, { opening: true })).toContain(`thread_create text, at most ${THREAD_ANSWER_MAX.toLocaleString('en-US')} characters`)
    // A card already up: its first post is not the writer's to change (thread_update has no text), so it is never offered.
    expect(notWholeRefusal('thread', 'the reply', 1, true)).not.toContain('thread_create text')
    expect(notWholeRefusal('thread', 'the reply', 1, true, { posts: true })).not.toContain('thread_create text')
    expect(owedNote('thread', { face: { title: 'Seed order', posts: [DRAFT] }, rewrite: 'Rewrite this same card with thread_update.' }, 'the reply', true)).not.toContain('thread_create')
    // The first post is said to be on the card only where it is: drawn there, or one this write opens while the switch draws it.
    expect(notWholeRefusal('thread', 'the reply', 1, true)).toContain('the opener, your chat and other cards are not on it')
    expect(notWholeRefusal('thread', 'the reply', 1, true, { posts: true })).toContain('and your first post until he reads it')
    // A thread being opened whose read saw no post (the plain rules read none): the first post is not said to be on it.
    expect(notWholeRefusal('thread', 'the reply', 1, false, { opening: true })).toContain('the opener, your chat and other cards are not on it')
    inForce(false)
    expect(notWholeRefusal('thread', 'the reply', 1, true, { opening: true })).not.toContain('thread_create text')
    expect(notWholeRefusal('thread', 'the reply', 1, true, { opening: true })).toContain('the opener, your chat and other cards are not on it')
  })

  it('the stricter rules read the first post as on the card, and a too-long text by its path and length', () => {
    expect(FULL_ASK_RULES).toContain(POSTS_LABEL.replace(/:$/, ''))
    // Only past the smallest room: a short text never goes by its path alone.
    expect(FULL_ASK_RULES).toContain(`too long to show on it, giving its length in characters, over ${THREAD_REPLY_MAX.toLocaleString('en-US')}, and its absolute path or link, is on the card; a shorter one is this gap.`)
    expect(TOO_LONG_LINE).toContain(`longer than ${THREAD_REPLY_MAX.toLocaleString('en-US')} characters`)
  })

  it('the card read keeps a whole reply part and a whole first post, each at its cap, and every other part', () => {
    const post = 'p'.repeat(THREAD_ANSWER_MAX)
    const summary = 's'.repeat(THREAD_ANSWER_MAX)
    const text = cardFaceText({ title: 'Seed order', summary, buttons: [{ label: 'Send it' }], partOf: 'Orchard', hisRows: Array.from({ length: 5 }, () => 'r'.repeat(400)), earlier: 'e'.repeat(400), posts: [post] })
    expect(text.length).toBeLessThanOrEqual(FACE_MAX)
    for (const part of [post, summary, '[Send it]', 'Orchard', 'r'.repeat(400), 'e'.repeat(400)]) expect(text).toContain(part)
    // The posts come last: a cut takes their tail, never a part that places what the card leans on.
    expect(text.indexOf(POSTS_LABEL)).toBeGreaterThan(text.indexOf('His messages'))
  })
})

describe('a thread\'s card as the door reads it holds what the web card draws whole', () => {
  it('its first post, which the card draws whole while he has not read it, beside a summary that points at it', () => {
    inForce(true)
    const text = cardFaceText(askFaceIn([], needsThread(), FLAGS))
    expect(text).toContain(POSTS_LABEL)
    expect(text).toContain(DRAFT)
    // Off, the card draws no post: the face is as before.
    inForce(false)
    expect(cardFaceText(askFaceIn([], needsThread(), FLAGS))).not.toContain(DRAFT)
  })

  it('a first post that is the summary itself is not read twice', () => {
    inForce(true)
    const t = needsThread({ reply: DRAFT.slice(0, THREAD_REPLY_MAX - 10) })
    const same = { ...t, opener: { ...t.opener!, text: t.reply! } }
    expect(askFaceIn([], same, FLAGS).posts ?? []).toEqual([])
  })

  it('a reply\'s part kept whole beside its bounded head is read whole while the card draws it, never the head alone', () => {
    inForce(true)
    const head = `${DRAFT.slice(0, THREAD_REPLY_MAX - 1)}…`
    const t = { ...needsThread({ reply: head }), replyWhole: DRAFT, replyKey: replyKeyOf(head) }
    expect(threadFace(t).summary).toBe(DRAFT)
    // A whole written beside another reply is not this card's.
    expect(threadFace({ ...t, replyKey: replyKeyOf('another reply') }).summary).toBe(head)
    // Off, the card draws the head: the face reads what he sees.
    inForce(false)
    expect(threadFace(t).summary).toBe(head)
  })

  it('no first post on a card asked in a task or held from one, where the card draws no entry', () => {
    inForce(true)
    const t = needsThread()
    expect(askFaceIn([], { ...t, askedIn: { task: 'other-task', at: AT } } as OrgThread, FLAGS).posts ?? []).toEqual([])
    expect(askFaceIn([], { ...t, heldAsk: { id: 'ask-1', ask: 'Send it?', was: 'needs' } } as unknown as OrgThread, FLAGS).posts ?? []).toEqual([])
  })

  it('the door lets a card through whose long text stands whole in its first post (the model reads it there)', async () => {
    inForce(true)
    // A stand-in model: WHOLE when the draft it is asked to approve is on the card in full, else MISSING.
    setAuditReadOverride('whole', async (input) => (input.includes(DRAFT) ? 'He picks from: "Send it", "Hold it"\nWHOLE' : 'He picks from: not written: the reply\nMISSING: the reply text he approves'))
    const read = await cardNotWholeRefusal(askFaceIn([], needsThread(), FLAGS), 'thread', TASK, `new:${TASK}`)
    expect(read.refusal).toBeNull()
    expect(read.mark?.verdict).toBe('whole')
  })
})
