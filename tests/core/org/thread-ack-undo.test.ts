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
// The phone's buzz for a card that comes into Needs you: an Undo that puts one back must not buzz again.
const buzzed = vi.hoisted(() => ({ ids: [] as string[] }))
vi.mock('../../../src/core/push/thread-push.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  onThreadsEnteredNeeds: async (_task: string, threads: ReadonlyArray<{ id: string }>) => { buzzed.ids.push(...threads.map((t) => t.id)); return [] },
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { emptyThreads, fileMessage, normalizeThreads, setAnswers, updateThread, type OrgThread } from '../../../src/core/org/threads-model.js'
import { ackKnown, ackPlace } from '../../../src/core/org/thread-ack.js'
import { ACK_UNDO_MAX, ACK_UNDO_MS, recordPress, undoPress } from '../../../src/core/org/thread-ack-undo.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setThreadsPopUp } from '../../../src/core/org/thread-popup-rules.js'
import { threadCounts } from '../../../src/core/org/thread-groups.js'
import { cardView } from '../../../src/core/org/thread-view.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'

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
/** The same read under the name the cases use after a reload (a reader is served each record's time and boxes). */
const readFull = read
const boxes = (t: OrgThread) => (cardView(t, new Set(), { reply: true }).entries ?? []).map((e) => e.ackId ?? e.kind)
const pressAt = (t: OrgThread) => t.ackUndo!.at(-1)!.at
/** The thread as a person reads it: everything but the records of his presses. */
const face = (t: OrgThread) => { const { ackUndo: _r, ...rest } = t; return rest }
/**
 * His press as the server filed it in full (a reader gets only its time and boxes): `pressed`, the
 * store's answer, recorded against the thread as it was. For the pure cases of undoPress.
 */
const filed = (before: OrgThread, pressed: OrgThread, named: string[] = []) => recordPress(before, face(pressed) as OrgThread, pressAt(pressed), named)

/** The switches in force: greyed cards stay (the only time a press is recorded), and the others named. */
const switches = (more: Record<string, boolean> = {}) => updateConfig({ experimental: { threads_ack_stays: true, ...more } })
const NODE_BY = `task:${NODE}` as const
/** Refused as gone: no record left in reach, or nothing left to take back. */
const GONE = /Too late to undo/

const newHome = async (flags: Record<string, boolean> = {}) => {
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await switches(flags)
}
beforeEach(async () => {
  await newHome()
  inForce(true)
  buzzed.ids.length = 0
})
afterEach(() => { inForce(false); setThreadsPopUp(false); setThreadsRequests(false) })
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

  it('names the boxes of its press: other boxes name no press, refused, and nothing changes', async () => {
    await seed([card()])
    const pressed = await store.patchThread(NODE, ID, { ack_answers: [{ id: M1, at: at(11) }], ack_skip_stale: true }, 'human')
    await expect(store.patchThread(NODE, ID, { unack: { at: pressAt(pressed), boxes: [M2] } }, 'human')).rejects.toThrow(GONE)
    expect(boxes(await read())).toEqual([M2])
  })
})

describe('his Undo of a node entry (the opening post, the update) on a card that already holds a read mark', () => {
  /** A card the node opened, with its opening post and an update, both waiting to be read. */
  const opened = (extra: object = {}) => ({
    id: ID, title: 'Compost bay', titled: true, createdAt: at(0), updatedAt: at(6), state: 'answered', by: NODE_BY,
    opener: { text: 'The compost bay needs turning before the frost.', at: at(0), from: 'node', by: NODE_BY },
    reply: 'Turned on Tuesday; the lid is back on.', replyAt: at(6),
    // A question of his that reads nothing before it, still unread: no press here is the card's last.
    messages: [{ id: M1, at: at(1), text: 'Is the fork in the shed?', via: 'chat', readsNothing: true, answer: { text: 'On its hook.', at: at(2), part: true } }], ...extra,
  })

  // 2026-12-09, measured on real cards: the update had been read days before; his Acknowledge of the
  // opening post then its Undo left the post read (the box vanished). A read rebuilds the marks in one
  // key order (normalizeThread), the press had written them in another, and the Undo compared the two
  // as text, so it took the mark for someone else's write and kept it.
  it('the opening post is unread again, the earlier mark stays, and a reload keeps both', async () => {
    await seed([opened({ entriesRead: { description: at(6) } })])
    const before = await read()
    expect(boxes(before)).toEqual(['opener', M1])
    const pressed = await store.patchThread(NODE, ID, { ack_answers: [{ id: 'opener', at: at(0) }], ack_skip_stale: true }, 'human')
    expect(pressed.entriesRead).toEqual({ opener: at(0), description: at(6) })
    closeThreadsDb()
    const back = await store.patchThread(NODE, ID, { unack: { at: pressAt(await readFull()), boxes: ['opener'] } }, 'human')
    expect(back.entriesRead).toEqual({ description: at(6) })
    expect(boxes(back)).toEqual(['opener', M1])
    expect(face(back)).toEqual(face(before))
    closeThreadsDb()
    expect((await read()).entriesRead).toEqual({ description: at(6) })
  })

  it('the update is unread again when the opening post was read first', async () => {
    await seed([opened({ entriesRead: { opener: at(0) } })])
    const before = await read()
    expect(boxes(before)).toEqual([M1, 'description'])
    const pressed = await store.patchThread(NODE, ID, { ack_answers: [{ id: 'description', at: at(6) }], ack_skip_stale: true }, 'human')
    closeThreadsDb()
    const back = await store.patchThread(NODE, ID, { unack: { at: pressAt(pressed), boxes: ['description'] } }, 'human')
    expect(back.entriesRead).toEqual({ opener: at(0) })
    expect(face(back)).toEqual(face(before))
  })

  // The class: a field a press left is still "as the press left it" however a reader ordered its keys.
  it('every field of a press goes back whatever order a reader wrote its keys in', () => {
    const flip = (v: unknown): unknown => Array.isArray(v) ? v.map(flip)
      : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v as object).reverse().map(([k, x]) => [k, flip(x)])) : v
    const before = normalizeThreads({ version: 1, taskId: NODE, threads: [opened({
      entriesRead: { description: at(6) }, watched: { at: at(2), by: 'human' }, snoozed: { until: at(600), at: at(3) },
    })] }, NODE).threads[0]!
    const after = { ...before, entriesRead: { ...before.entriesRead, opener: at(0) }, watched: { by: 'human', at: at(20) }, closed: { by: 'human', at: at(20), how: 'acked' } } as unknown as OrgThread
    const rec = recordPress(before, after, at(20), ['opener'])
    const { ackUndo, ...faceOf } = rec
    const reread = { ...(flip(faceOf) as object), ackUndo } as unknown as OrgThread
    const r = undoPress(reread, { at: at(20), boxes: ['opener'] }, Date.parse(at(21)))
    expect(r.undone).toBe(true)
    expect(r.thread.entriesRead).toEqual(before.entriesRead)
    expect(r.thread.watched).toEqual(before.watched)
    expect(r.thread.closed).toBeUndefined()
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

  // Every order of the presses, every order of their Undos: each Undo makes its own box unread, whichever
  // came last, the others stay read, and all of them taken back is the card as it was.
  const orders = <T>(l: readonly T[]): T[][] => (l.length < 2 ? [[...l]] : l.flatMap((x, i) => orders([...l.slice(0, i), ...l.slice(i + 1)]).map((r) => [x, ...r])))
  const KINDS = {
    'three answers': () => card(3),
    'the opening post, the update and an answer': () => ({ ...card(0), by: NODE_BY, updatedAt: at(6), opener: { text: 'The vents need a look before the frost.', at: at(0), from: 'node', by: NODE_BY }, reply: 'Oiled on Tuesday.', replyAt: at(6),
      messages: [{ ...ask(M1, 1, 'Is the oil in the shed?', 'On its shelf.'), readsNothing: true, answer: { text: 'On its shelf.', at: at(2), part: true } }] }),
  }
  for (const flags of [{}, { ack_means_known: true, threads_requests: true }] as Array<Record<string, boolean>>) {
    for (const [name, made] of Object.entries(KINDS)) {
      it(`${name}, one press each, taken back in any order (${Object.keys(flags).join(', ') || 'no switch'})`, async () => {
        await switches(flags)
        await seed([made()])
        const seen = (cardView(await read(), new Set(), { reply: true }).entries ?? []).map((e) => ({ id: e.ackId ?? e.kind, at: e.at }))
        expect(seen, 'its boxes').toHaveLength(3)
        for (const presses of orders(seen)) for (const undos of orders(seen)) {
          const say = `pressed ${presses.map((b) => b.id)}, undone ${undos.map((b) => b.id)}`
          await newHome(flags)
          await seed([made()])
          const before = await read()
          const times = new Map<string, string>()
          for (const b of presses) times.set(b.id, pressAt(await store.patchThread(NODE, ID, { ack_answers: [b], ack_skip_stale: true }, 'human')))
          const ended = await read()
          expect(!!ended.closed || !!ended.ackedAt, `${say}: read whole`).toBe(true)
          const open: string[] = []
          for (const b of undos) {
            const back = await store.patchThread(NODE, ID, { unack: { at: times.get(b.id)!, boxes: [b.id] } }, 'human')
            open.push(b.id)
            expect(boxes(back).sort(), say).toEqual([...open].sort())
            expect([back.closed, back.ackedAt], say).toEqual([undefined, undefined])
          }
          const { updatedAt: _u, ...now } = face(await read()), { updatedAt: _v, ...then } = face(before)
          expect(now, say).toEqual(then)
        }
      })
    }
  }

  // Several answers to one question of his (threads_request_response): each press names its reply (`#1 A1`), the last one its
  // boxes too, as its card's one key does. The newest is the thread's summary as well, as an agent's write leaves it.
  it('the answers of one question, one press each, taken back in any order', async () => {
    const flags = { ack_means_known: true, threads_requests: true, threads_request_response: true }
    const said = ['On its shelf.', 'It is used up, new oil is ordered.', 'The new oil is on the shelf.']
    const made = () => ({ ...card(0), updatedAt: at(13), reply: said[2], replyAt: at(13), by: NODE_BY,
      messages: [{ ...ask(M1, 1, 'Is the oil in the shed?', said[0]!), req: 1, round: 'A', readsNothing: true, answer: { text: said[0], at: at(11) },
        replies: said.map((text, i) => ({ id: `rp-a7000${i}`, name: `A${i + 1}`, at: at(11 + i), filedAt: at(11 + i), kind: 'answer', text, from: i === 2 ? 'summary' : 'answer', placed: true })) }] })
    setThreadsRequests(true)
    const names = said.map((_, i) => ({ id: `#1 A${i + 1}`, at: at(11 + i) }))
    const acted = (t: OrgThread) => (t.messages[0] as unknown as { replies: Array<{ acted?: unknown }> }).replies.map((r) => !!r.acted)
    for (const presses of orders([0, 1, 2])) for (const undos of orders([0, 1, 2])) for (const withBoxes of [false, true]) {
      const say = `pressed ${presses}, undone ${undos}${withBoxes ? ', the last with its boxes' : ''}`
      await newHome(flags)
      await seed([made()])
      const pressed = new Map<number, { at: string; boxes: string[] }>()
      for (const [n, i] of presses.entries()) {
        const seen = withBoxes && n === 2 ? [names[i]!, { id: M1, at: at(13) }, { id: 'description', at: at(13) }] : [names[i]!]
        const t = await store.patchThread(NODE, ID, { ack_answers: seen, ack_skip_stale: true }, 'human')
        pressed.set(i, { at: pressAt(t), boxes: t.ackUndo!.at(-1)!.boxes as string[] })
      }
      expect(acted(await read()), `${say}: all read`).toEqual([true, true, true])
      const left = [true, true, true]
      for (const i of undos) {
        const back = await store.patchThread(NODE, ID, { unack: pressed.get(i)! }, 'human')
        left[i] = false
        expect(acted(back), say).toEqual(left)
        expect([back.closed, back.ackedAt], say).toEqual([undefined, undefined])
      }
    }
  })

  it('an update the node wrote since his last press stays unread when the first press is taken back', async () => {
    await switches({ ack_means_known: true })
    await seed([KINDS['the opening post, the update and an answer']()])
    const seen = (cardView(await read(), new Set(), { reply: true }).entries ?? []).map((e) => ({ id: e.ackId ?? e.kind, at: e.at })).sort((a, b) => Number(a.id === 'description') - Number(b.id === 'description'))
    const times: string[] = []
    for (const b of seen) times.push(pressAt(await store.patchThread(NODE, ID, { ack_answers: [b], ack_skip_stale: true }, 'human')))
    await store.patchThread(NODE, ID, { reply: 'The hinge broke; a new one is ordered.' }, NODE_BY)
    const back = await store.patchThread(NODE, ID, { unack: { at: times[0]!, boxes: [seen[0]!.id] } }, 'human')
    expect(boxes(back).sort()).toEqual(['description', seen[0]!.id].sort())
  })

  it('an old press on a box answered and read again since: the card stays closed', async () => {
    const m = (t: OrgThread, id: string, patch: object) => ({ ...t, messages: t.messages.map((x) => (x.id === id ? { ...x, ...patch } : x)) }) as OrgThread
    const t0 = normalizeThreads({ version: 1, taskId: NODE, threads: [card()] } as never, NODE).threads[0]!
    const first = recordPress(t0, m(t0, M1, { readAt: at(20) }), at(20), [M1])
    const again = m(m(first, M1, { readAt: undefined }), M1, { answer: { text: 'One is shut now.', at: at(21) } })
    const second = recordPress(again, m(again, M1, { readAt: at(22) }), at(22), [M1])
    const ended = recordPress(second, { ...m(second, M2, { readAt: at(23) }), closed: { how: 'acked', at: at(23), by: 'user' } } as OrgThread, at(23), [M2])
    expect(undoPress(ended, { at: at(20), boxes: [M1] }, Date.parse(at(24))).thread.closed).toBeDefined()
  })

  it('a close the node was told of still goes back', async () => {
    await seed([card(1)])
    const before = await read()
    const pressed = filed(before, await store.patchThread(NODE, ID, { close: 'acked' }, 'human'))
    const told = { ...pressed, closed: { ...pressed.closed!, told: true } }
    const r = undoPress(told, { at: pressAt(pressed) })
    expect(r.undone && r.reopened && r.told).toBe(true)
    expect(r.thread.closed).toBeUndefined()
  })
})

describe('an Undo that must change nothing is refused as too late', () => {
  it('a second Undo of the same press', async () => {
    await seed([card()])
    const pressed = await store.patchThread(NODE, ID, { ack_answers: [{ id: M1, at: at(11) }], ack_skip_stale: true }, 'human')
    const once = await store.patchThread(NODE, ID, { unack: { at: pressAt(pressed), boxes: [M1] } }, 'human')
    await expect(store.patchThread(NODE, ID, { unack: { at: pressAt(pressed), boxes: [M1] } }, 'human')).rejects.toMatchObject({ code: 'undo_gone', status: 409 })
    expect(await read()).toEqual(once)
  })

  it('a press the server never filed', async () => {
    await seed([card()])
    const before = await read()
    await expect(store.patchThread(NODE, ID, { unack: { at: at(30), boxes: [M1] } }, 'human')).rejects.toThrow(GONE)
    expect(await read()).toEqual(before)
  })

  it('a press everything of which changed since', async () => {
    // His press moved it to pending; the node has written it answered again since.
    const recent = new Date(Date.now() - 60_000).toISOString()
    await seed([{ ...card(), ackUndo: [{ at: recent, boxes: [], fields: { state: { was: 'needs', now: 'pending' } } }] }])
    const before = await read()
    await expect(store.patchThread(NODE, ID, { unack: { at: recent } }, 'human')).rejects.toThrow(GONE)
    // The card as it was; only that record goes, so no reader is offered its Undo again.
    expect(face(await read())).toEqual(face(before))
    expect((await read()).ackUndo).toBeUndefined()
  })

  it('it rides with nothing else, and its target has the recorded shape', async () => {
    await seed([card()])
    const pressed = await store.patchThread(NODE, ID, { ack_answers: [{ id: M1, at: at(11) }], ack_skip_stale: true }, 'human')
    await expect(store.patchThread(NODE, ID, { unack: { at: pressAt(pressed) }, title: 'Vents' }, 'human')).rejects.toThrow(/alone/)
    await expect(store.patchThread(NODE, ID, { unack: { at: 'soon' } as never }, 'human')).rejects.toThrow(/unack must be/)
  })
})

describe('who may undo his press: whoever calls for him, never refused by role', () => {
  for (const by of ['agent', NODE_BY, 'task:some-worker'] as const) {
    it(`${by} takes back his press, as his own click would`, async () => {
      await seed([card()])
      const pressed = await store.patchThread(NODE, ID, { ack_answers: [{ id: M1, at: at(11) }], ack_skip_stale: true }, 'human')
      expect(boxes(await store.patchThread(NODE, ID, { unack: { at: pressAt(pressed) } }, by))).toEqual([M1, M2])
    })
  }
})

describe('the node wrote since his press', () => {
  it('its new words and its state stay; only his read goes back', async () => {
    await seed([card()])
    const before = await read()
    const pressed = filed(before, await store.patchThread(NODE, ID, { ack_answers: [{ id: M1, at: at(11) }], ack_skip_stale: true }, 'human'), [M1])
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
    const before = await read()
    const pressed = filed(before, await store.patchThread(NODE, ID, { ack_answers: [{ id: M1, at: at(11) }], ack_skip_stale: true }, 'human'), [M1])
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
    const r = undoPress(since, { at: at(3) }, Date.parse(at(6)))
    expect(r.told).toBe(true)
    expect(face(r.thread)).toEqual(face(before))
  })
})

describe('an older press never touches what a newer one set', () => {
  it('two presses that each sent it to Acknowledged, the first undone: the second stands, the node is told nothing', () => {
    let f = fileMessage(emptyThreads('lead-1'), { text: 'Mend the fence', via: 'chat', at: at(0) }).file
    const id = f.threads[0]!.id
    f = setAnswers(f, new Map([[f.threads[0]!.messages[0]!.id, { text: 'Handed to the fence task.', at: at(1) }]])).file
    f = updateThread(f, id, { state: 'working', reply: 'The fence task is on it.' }, 'task:lead-1', at(2)).file
    const first = recordPress(f.threads[0]!, ackKnown(f, id, at(3)).thread, at(3), [])
    // News since: the node wrote, he acknowledged again, the node placed that second Acknowledge.
    const news = updateThread({ ...f, threads: [first] }, id, { state: 'answered', reply: 'Two posts are set.' }, 'task:lead-1', at(4)).file
    const second = recordPress(news.threads[0]!, ackKnown(news, id, at(5)).thread, at(5), [])
    const placed = ackPlace(second, 'waiting', 'node', 'Waits on the last post.', at(6))
    const r = undoPress(placed, { at: at(3) }, Date.parse(at(7)))
    expect(r.thread.ackedAt).toBe(at(5))
    expect(r.thread.ackPlaced).toEqual(placed.ackPlaced)
    expect(r.told).toBe(false)
  })
})

describe('his Acknowledge the node then placed closed (the real close path)', () => {
  it('Undo opens it again in every reader: no close, no placement, no Acknowledged, back in its group', async () => {
    await switches({ ack_means_known: true })
    await seed([card(1)])
    const before = await read()
    const pressed = await store.patchThread(NODE, ID, { close: 'acked' }, 'human')
    expect(pressed.ackedAt).toBeDefined()
    expect(pressed.closed).toBeUndefined()
    // The node reads his Acknowledge at its turn end and places it closed.
    const placed = await store.patchThread(NODE, ID, { place: 'closed', place_why: 'Both vents are open, nothing left.' }, NODE_BY)
    expect(placed.closed).toBeDefined()
    expect(placed.ackPlaced?.to).toBe('closed')
    expect(threadCounts([placed]).shown).toBe(0)
    const back = await store.patchThread(NODE, ID, { unack: { at: pressAt(pressed) } }, 'human')
    closeThreadsDb()
    const stored = await read()
    for (const t of [back, stored]) {
      expect(t.closed).toBeUndefined()
      expect(t.ackPlaced).toBeUndefined()
      expect(t.ackedAt).toBeUndefined()
      expect(t.ackDone).toBeUndefined()
      expect(t.state).toBe(before.state)
    }
    expect(threadCounts([stored])).toEqual(threadCounts([before]))
    expect(threadCounts([stored]).shown).toBe(1)
  })
})

describe('the record is taken after every wrapper of the write', () => {
  const NEEDS = {
    id: ID, title: 'Greenhouse vents', titled: true, createdAt: at(0), updatedAt: at(16), state: 'needs', by: NODE_BY,
    ask: 'Open the vents tonight?', reply: 'Frost is forecast after midnight.', latest: 'Checking the forecast again at dusk.', latest_at: at(15),
    options: [{ id: 'open', label: 'Open both' }, { id: 'shut', label: 'Keep them shut' }], askId: 'ak-0a0b0c0d0e',
    messages: [ask(M1, 1, 'Should the vents stay open?', 'It depends on the frost.')],
  }

  it('an Undo that puts a needs card back keeps its decision id, its latest line and its choices, and buzzes nothing', async () => {
    await switches({ ack_means_known: true })
    setThreadsPopUp(true)
    await seed([NEEDS])
    const before = await read()
    expect(before.askId).toBe('ak-0a0b0c0d0e')
    const pressed = await store.patchThread(NODE, ID, { close: 'acked' }, 'human')
    expect(pressed.state).toBe('pending')
    // The latest line is the thread's TL;DR: a state move keeps it (the latest-follows-state rule is gone, 2026-12-19).
    expect(pressed.latest).toBe('Checking the forecast again at dusk.')
    const back = await store.patchThread(NODE, ID, { unack: { at: pressAt(pressed) } }, 'human')
    // The summary's time the press's write stamped (it had none: stampLegacyReplyAt) is the write's own cleaning, kept.
    expect(back.replyAt).toBe(pressed.replyAt)
    expect(face(back)).toEqual({ ...face(before), replyAt: pressed.replyAt })
    // The buzz rides the write after it lands: give it its turn.
    await new Promise((r) => setTimeout(r, 200))
    expect(buzzed.ids).toEqual([])
  })
})

describe('the records', () => {
  it('a press is recorded only while greyed cards stay, and only for an Acknowledge alone', async () => {
    await seed([card(3)])
    const mixed = await store.patchThread(NODE, ID, { ack_answers: [{ id: M1, at: at(11) }], title: 'Vents and heater' }, 'human')
    expect(mixed.ackUndo).toBeUndefined()
    await updateConfig({ experimental: { threads_ack_stays: false } })
    const off = await store.patchThread(NODE, ID, { ack_answers: [{ id: M2, at: at(12) }], ack_skip_stale: true }, 'human')
    expect(off.ackUndo).toBeUndefined()
  })

  it('a reader gets only each record\'s time and boxes', async () => {
    await seed([card()])
    const pressed = await store.patchThread(NODE, ID, { ack_answers: [{ id: M1, at: at(11) }], ack_skip_stale: true }, 'human')
    expect(pressed.ackUndo).toEqual([{ at: pressAt(pressed), boxes: [M1] }])
    expect((await read()).ackUndo).toEqual([{ at: pressAt(pressed), boxes: [M1] }])
  })

  it('a record out of reach is never served, never undone, and dropped at the next write', async () => {
    const old = new Date(Date.now() - ACK_UNDO_MS - 60_000).toISOString()
    await seed([{ ...card(), ackUndo: [{ at: old, boxes: [M1], fields: { state: { was: 'answered', now: 'pending' } } }] }])
    expect((await read()).ackUndo).toBeUndefined()
    await expect(store.patchThread(NODE, ID, { unack: { at: old, boxes: [M1] } }, 'human')).rejects.toThrow(GONE)
    await store.patchThread(NODE, ID, { watch: true }, 'human')
    const raw = JSON.parse(fs.readFileSync(path.join(WALNUT_HOME, 'org', 'threads', `${NODE}.json`), 'utf8')) as { threads: OrgThread[] }
    expect(raw.threads.find((t) => t.id === ID)!.ackUndo).toBeUndefined()
  })

  it('keeps at most the newest presses', () => {
    let t = normalizeThreads({ version: 1, taskId: NODE, threads: [card()] }, NODE).threads[0]!
    const base = Date.now() - 60_000
    for (let i = 0; i <= ACK_UNDO_MAX; i++) t = recordPress(t, { ...t, title: `Vents ${i}` }, new Date(base + i * 1000).toISOString(), [])
    expect(t.ackUndo!.length).toBe(ACK_UNDO_MAX)
    expect(t.ackUndo!.at(-1)!.fields.title?.now).toBe(`Vents ${ACK_UNDO_MAX}`)
  })

  it('an older press out of reach is dropped at the next press', () => {
    const t = normalizeThreads({ version: 1, taskId: NODE, threads: [card()] }, NODE).threads[0]!
    const old = { ...t, ackUndo: [{ at: at(0), boxes: [], fields: { state: { was: 'answered', now: 'pending' } } }] }
    const next = recordPress(old, { ...old, state: 'working' }, new Date(Date.parse(at(0)) + ACK_UNDO_MS + 1).toISOString(), [])
    expect(next.ackUndo!.map((r) => r.fields.state?.now)).toEqual(['working'])
  })

  it('a stored record of another shape is dropped on read', () => {
    const recent = new Date(Date.now() - 60_000).toISOString()
    const t = normalizeThreads({ version: 1, taskId: NODE, threads: [{ ...card(), ackUndo: [{ at: 5 }, { at: recent, boxes: [M1], fields: {} }] }] }, NODE).threads[0]!
    expect(t.ackUndo).toEqual([{ at: recent, boxes: [M1], fields: {} }])
  })
})
