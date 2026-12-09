/**
 * His Undo of one Acknowledge (src/core/org/thread-ack-undo.ts, threads-store.ts undoAckPress): each
 * of his three presses (one box, n replies, the card) is taken back exactly, the press that closed
 * the thread included; a second Undo, an Undo of a press never filed and an Undo after the node wrote
 * are each safe. The store runs on a temp home. Invented garden data.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import fsp from 'node:fs/promises'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ack-undo'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { emptyThreads, fileMessage, normalizeThreads, setAnswers, updateThread, type OrgThread } from '../../../src/core/org/threads-model.js'
import { ackKnown } from '../../../src/core/org/thread-ack.js'
import { ACK_UNDO_MS, recordPress, undoPress } from '../../../src/core/org/thread-ack-undo.js'
import { cardView } from '../../../src/core/org/thread-view.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'

const NODE = 'node-ack-undo'
const T0 = Date.now() - 60 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const ID = 'th-000000a70001'
const M1 = 'tm-a70001'
const M2 = 'tm-a70002'
const M3 = 'tm-a70003'
/** His question at `min`, answered after all three were asked (so no question of his reads an earlier answer). */
const ask = (id: string, min: number, text: string, answer: string) => ({ id, at: at(min), text, via: 'chat', answer: { text: answer, at: at(min + 10), part: true } })
/** An answered card with `n` boxes, each a question of his with its answer. */
const card = (n = 2) => ({
  id: ID, title: 'Greenhouse vents', titled: true, createdAt: at(0), updatedAt: at(16), state: 'answered',
  messages: [ask(M1, 1, 'Are the vents open?', 'Both are open.'), ask(M2, 2, 'Is the heater off?', 'It is off.'), ask(M3, 3, 'Did the seedlings get water?', 'Yes, this morning.')].slice(0, n),
})
const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
async function seed(threads: object[]): Promise<void> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads }))
}
const read = async (): Promise<OrgThread> => (await store.readThreads(NODE)).threads.find((t) => t.id === ID)!
const boxes = (t: OrgThread) => (cardView(t, new Set(), { reply: true }).entries ?? []).map((e) => e.ackId ?? e.kind)
const pressAt = (t: OrgThread) => t.ackUndo!.at(-1)!.at
/** The thread as a person reads it: everything but the records of his presses. */
const face = (t: OrgThread) => { const { ackUndo: _r, ...rest } = t; return rest }

beforeEach(async () => {
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  inForce(true)
})
afterEach(() => inForce(false))
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('his Undo of one box', () => {
  it('the box is unread again, the card as before, and a reload keeps it', async () => {
    await seed([card()])
    const before = await read()
    const pressed = await store.patchThread(NODE, ID, { ack_answers: [{ id: M1, at: at(11) }], ack_skip_stale: true }, 'human')
    expect(boxes(pressed)).toEqual([M2])
    const back = await store.patchThread(NODE, ID, { unack: { at: pressAt(pressed), boxes: [M1] } }, 'human')
    expect(boxes(back)).toEqual([M1, M2])
    expect(face(back)).toEqual(face(before))
    closeThreadsDb()
    expect(boxes(await read())).toEqual([M1, M2])
    expect((await read()).ackUndo).toBeUndefined()
  })

  it('a box read by an earlier press stays read', async () => {
    await seed([card(3)])
    await store.patchThread(NODE, ID, { ack_answers: [{ id: M1, at: at(11) }], ack_skip_stale: true }, 'human')
    const second = await store.patchThread(NODE, ID, { ack_answers: [{ id: M2, at: at(12) }], ack_skip_stale: true }, 'human')
    const back = await store.patchThread(NODE, ID, { unack: { at: pressAt(second), boxes: [M2] } }, 'human')
    expect(boxes(back)).toEqual([M2, M3])
  })

  it('names the boxes of its press: other boxes name no press, and nothing changes', async () => {
    await seed([card()])
    const pressed = await store.patchThread(NODE, ID, { ack_answers: [{ id: M1, at: at(11) }], ack_skip_stale: true }, 'human')
    const same = await store.patchThread(NODE, ID, { unack: { at: pressAt(pressed), boxes: [M2] } }, 'human')
    expect(boxes(same)).toEqual([M2])
  })
})

describe('his Undo of "Acknowledge n replies"', () => {
  it('every box that press read is unread again, the rest as it is', async () => {
    await seed([card(3)])
    const pressed = await store.patchThread(NODE, ID, { ack_answers: [{ id: M1, at: at(11) }, { id: M2, at: at(12) }] }, 'human')
    expect(boxes(pressed)).toEqual([M3])
    const back = await store.patchThread(NODE, ID, { unack: { at: pressAt(pressed), boxes: [M1, M2] } }, 'human')
    expect(boxes(back)).toEqual([M1, M2, M3])
  })
})

describe('his Undo of the press that closed the thread', () => {
  it('the card Acknowledge: open again, in its place (its change time as before)', async () => {
    await seed([card(1)])
    const before = await read()
    const pressed = await store.patchThread(NODE, ID, { close: 'acked' }, 'human')
    expect(pressed.closed?.how).toBe('acked')
    const back = await store.patchThread(NODE, ID, { unack: { at: pressAt(pressed) } }, 'human')
    expect(back.closed).toBeUndefined()
    expect(face(back)).toEqual(face(before))
    closeThreadsDb()
    expect((await read()).closed).toBeUndefined()
  })

  it('its last box: open again, that box unread, the box of an earlier press still read', async () => {
    await seed([card()])
    await store.patchThread(NODE, ID, { ack_answers: [{ id: M1, at: at(11) }], ack_skip_stale: true }, 'human')
    const last = await store.patchThread(NODE, ID, { ack_answers: [{ id: M2, at: at(12) }], ack_skip_stale: true }, 'human')
    expect(last.closed?.how).toBe('acked')
    const back = await store.patchThread(NODE, ID, { unack: { at: pressAt(last), boxes: [M2] } }, 'human')
    expect(back.closed).toBeUndefined()
    expect(boxes(back)).toEqual([M2])
  })

  it('a close the node was told of still goes back', async () => {
    await seed([card(1)])
    const pressed = await store.patchThread(NODE, ID, { close: 'acked' }, 'human')
    const told = { ...pressed, closed: { ...pressed.closed!, told: true } }
    const r = undoPress(told, { at: pressAt(pressed) })
    expect(r.undone && r.reopened && r.told).toBe(true)
    expect(r.thread.closed).toBeUndefined()
  })
})

describe('an Undo that must change nothing', () => {
  it('a second Undo of the same press', async () => {
    await seed([card()])
    const pressed = await store.patchThread(NODE, ID, { ack_answers: [{ id: M1, at: at(11) }], ack_skip_stale: true }, 'human')
    const once = await store.patchThread(NODE, ID, { unack: { at: pressAt(pressed), boxes: [M1] } }, 'human')
    const twice = await store.patchThread(NODE, ID, { unack: { at: pressAt(pressed), boxes: [M1] } }, 'human')
    expect(twice).toEqual(once)
  })

  it('a press the server never filed', async () => {
    await seed([card()])
    const before = await read()
    expect(await store.patchThread(NODE, ID, { unack: { at: at(30), boxes: [M1] } }, 'human')).toEqual(before)
  })

  it('a node may not send it, nor may it ride with another change', async () => {
    await seed([card()])
    const pressed = await store.patchThread(NODE, ID, { ack_answers: [{ id: M1, at: at(11) }], ack_skip_stale: true }, 'human')
    await expect(store.patchThread(NODE, ID, { unack: { at: pressAt(pressed) } }, 'task:node-ack-undo')).rejects.toThrow(/only he/)
    await expect(store.patchThread(NODE, ID, { unack: { at: pressAt(pressed) }, title: 'Vents' }, 'human')).rejects.toThrow(/alone/)
    await expect(store.patchThread(NODE, ID, { unack: { at: 'soon' } as never }, 'human')).rejects.toThrow(/unack must be/)
    // An agent acting for him gets the same op.
    expect(boxes(await store.patchThread(NODE, ID, { unack: { at: pressAt(pressed) } }, 'agent'))).toEqual([M1, M2])
  })
})

describe('the node wrote since his press', () => {
  it('its new words and its state stay; only his read goes back', async () => {
    await seed([card()])
    const pressed = await store.patchThread(NODE, ID, { ack_answers: [{ id: M1, at: at(11) }], ack_skip_stale: true }, 'human')
    // The node rewrote the card meanwhile (its own words, a state of its own).
    const since = { ...pressed, state: 'working' as const, reply: 'Closing the north vent at dusk.', updatedAt: at(40), by: 'task:node-ack-undo' as const }
    const r = undoPress(since, { at: pressAt(pressed), boxes: [M1] })
    expect(r.undone).toBe(true)
    expect(r.thread.state).toBe('working')
    expect(r.thread.reply).toBe('Closing the north vent at dusk.')
    expect(r.thread.updatedAt).toBe(at(40))
    expect(r.thread.messages.find((m) => m.id === M1)!.readAt).toBeUndefined()
  })

  it('a newer answer in the box he read stays as the node wrote it', async () => {
    await seed([card()])
    const pressed = await store.patchThread(NODE, ID, { ack_answers: [{ id: M1, at: at(11) }], ack_skip_stale: true }, 'human')
    const since = { ...pressed, messages: pressed.messages.map((m) => (m.id === M1 ? { ...m, answer: { text: 'Only the south one now.', at: at(41), part: true } } : m)) }
    const r = undoPress(since, { at: pressAt(pressed), boxes: [M1] })
    expect(r.thread.messages.find((m) => m.id === M1)!.answer!.text).toBe('Only the south one now.')
  })
})

describe('his Acknowledge that sent it to Acknowledged (ack_means_known)', () => {
  it('goes back to its state, its snooze and its marks; what hung on it since goes too', () => {
    let f = fileMessage(emptyThreads('lead-1'), { text: 'Mend the fence', via: 'chat', at: at(0) }).file
    const id = f.threads[0]!.id
    f = setAnswers(f, new Map([[f.threads[0]!.messages[0]!.id, { text: 'Handed to the fence task.', at: at(1) }]])).file
    f = updateThread(f, id, { state: 'working', reply: 'The fence task is on it.', snooze: at(90) }, 'task:lead-1', at(2)).file
    const before = f.threads[0]!
    const after = recordPress(before, ackKnown(f, id, at(3)).thread, at(3), [])
    expect(after.state).toBe('pending')
    // Walnut marked it done since, and the node placed it.
    const since = { ...after, ackDone: at(4), ackPlaced: { to: 'waiting', why: 'Waits on the posts.', at: at(5), by: 'task:lead-1' } } as unknown as OrgThread
    const r = undoPress(since, { at: at(3) })
    expect(r.told).toBe(true)
    expect(face(r.thread)).toEqual(face(before))
  })
})

describe('the records', () => {
  it('an older press out of reach is dropped at the next press', () => {
    const t = normalizeThreads({ version: 1, taskId: NODE, threads: [card()] }, NODE).threads[0]!
    const old = { ...t, ackUndo: [{ at: at(0), boxes: [], fields: { state: { was: 'answered', now: 'pending' } } }] }
    const next = recordPress(old, { ...old, state: 'working' }, new Date(Date.parse(at(0)) + ACK_UNDO_MS + 1).toISOString(), [])
    expect(next.ackUndo!.map((r) => r.fields.state?.now)).toEqual(['working'])
  })

  it('a stored record of another shape is dropped on read', () => {
    const t = normalizeThreads({ version: 1, taskId: NODE, threads: [{ ...card(), ackUndo: [{ at: 5 }, { at: at(1), boxes: [M1], fields: {} }] }] }, NODE).threads[0]!
    expect(t.ackUndo).toEqual([{ at: at(1), boxes: [M1], fields: {} }])
  })
})
