/**
 * A step made on older cards changes none of them where the card, a Request of it, what he has not read, what waits for him, who waits for
 * an answer or its close would stand otherwise (src/core/org/thread-step-check.ts standsOtherwise): that card stays as it is, to the letter,
 * and is counted, the others of its task are written. On both stores. A temp home; invented words.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-stands-otherwise'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { storedThreads } from '../../../src/core/org/threads-store.js'
import { normalizeThreads } from '../../../src/core/org/threads-model.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { setThreadsOn } from '../../../src/core/org/keeps-threads.js'
import { runOneShape } from '../../../src/core/org/thread-one-shape-run.js'
import { _shapesForTesting, makeShapes } from '../../../src/core/org/thread-shapes.js'
import { standsOtherwise } from '../../../src/core/org/thread-step-check.js'
import { named } from '../../../src/core/org/which-message-name.js'

type Raw = Record<string, any>
const N = 'bed-a', BY = `task:${N}`, T0 = Date.now() - 6 * 3_600_000, at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const th = (n: number) => `th-00000000000${n}`, tm = (n: number) => `tm-00000000000${n}`, rp = (n: number) => `rp-00000000000${n}`
const reply = (n: number, more: Raw = {}): Raw => ({ name: 'A1', id: rp(n), n: 10 + n, at: at(20 + n), filedAt: at(20 + n), kind: 'answer', from: 'answer', placed: true, text: `Row ${n} is dug.`, ...more })
const his = (n: number, replies: Raw[] = [], more: Raw = {}): Raw => ({ id: tm(n), at: at(n), text: `Is row ${n} dug?`, asks: `Row ${n}`, via: 'chat', n, req: n, round: 'A', in: tm(n), ...(replies.length ? { replies: replies.map((r) => ({ ...r, in: tm(n) })) } : {}), ...more })
const ACK = { acted: { at: at(90), how: 'ack', by: 'human' } }
const card = (n: number, messages: Raw[], more: Raw = {}): Raw => ({ id: th(n), tno: n, title: `Bed ${n}`, titled: true, state: 'answered', by: BY, createdAt: at(0), updatedAt: at(100), nextN: 90, messages, reqs: messages.map((m, i) => ({ id: m.id, n: i + 1, title: m.asks, said: 'done', sawTo: m.id })), ...more })
/** As the store reads it: its words naming the messages they are. */
const read = (t: Raw) => named(normalizeThreads({ version: 1, taskId: N, threads: [structuredClone(t)] } as never, N).threads[0]!)
const ASK = { kind: 'ask', from: 'ask', text: 'Row 3 next?', ask: 'Row 3 next?', askId: 'ask-row', options: ['Yes', 'No'] }
const WAITS = { state: 'needs', ask: 'Row 3 next?', askId: 'ask-row', needsAt: at(22), options: [{ label: 'Yes' }, { label: 'No' }] }

afterAll(async () => { _shapesForTesting(null); closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

const OTHER = { ...ASK, text: 'Row 4 next?', ask: 'Row 4 next?', askId: 'ask-other' }, PICK = { acted: { at: at(90), how: 'choice', by: 'human', pick: { label: 'Yes' } } }
/** One Request with two questions put to him; the card asks the one he has not chosen on. */
const TWO = (a: Raw, b: Raw): Raw => { const w = a.acted ? b : a; return card(1, [his(1, [reply(1, a), reply(2, { ...b, name: 'A2' })])], { ...WAITS, ask: w.ask, askId: w.askId }) }

describe('what stands otherwise', () => {
  const on = (t: Raw, f: (t: Raw) => Raw) => standsOtherwise(read(t), read(f(structuredClone(t))), Date.now())
  const first = (t: Raw, more: Raw): Raw => { Object.assign(t.messages[0].replies[0], more); return t }
  it.each<[string, Raw, (t: Raw) => Raw, string[]]>([
    ['the same card', card(1, [his(1, [reply(1)])]), (t) => t, []],
    ['its words and its title', card(1, [his(1, [reply(1)])]), (t) => ({ ...first(t, { text: 'Row 1 is dug, to the wall.' }), title: 'The first bed' }), []],
    ['a message he had not read is read', card(1, [his(1, [reply(1)])]), (t) => first(t, ACK), ['card', 'request', 'message', 'unread']],
    ['one of two is read: the card says the same, its number does not', card(1, [his(1, [reply(1)]), his(2, [reply(2)])]), (t) => first(t, ACK), ['request', 'message', 'unread']],
    ['one is read and another is not any more: the numbers of the card are the same', card(1, [his(1, [reply(1)]), his(2, [reply(2, ACK)])]), (t) => { first(t, ACK); delete t.messages[1].replies[0].acted; return t }, ['request', 'message']],
    ['the same in one Request', card(1, [his(1, [reply(1), reply(2, { ...ACK, name: 'A2' })])]), (t) => { first(t, ACK); delete t.messages[0].replies[1].acted; return t }, ['message']],
    ['what waits for his choice is over', card(1, [his(1, [reply(1, ASK)])], WAITS), (t) => ({ ...first(t, { acted: { at: at(90), how: 'choice', by: 'human' } }), state: 'answered' }), ['card', 'request', 'decisions']],
    ['a message of his is answered', card(1, [his(1, [reply(1, ACK)]), his(2)]), (t) => { t.messages[1].replies = [reply(2, { ...ACK, in: tm(2) })]; return t }, ['card', 'request', 'waits']],
    // Opened again, he would see another message of his wait for an answer than before.
    ['a message of his is answered on a closed card', { ...card(1, [his(1, [reply(1, ACK)]), his(2)]), closed: { how: 'acked', at: at(95), by: 'human' } }, (t) => { t.messages[1].replies = [reply(2, { ...ACK, in: tm(2) })]; return t }, ['waits']],
    ['the other one of two questions waits', TWO(ASK, { ...OTHER, ...PICK }), () => TWO({ ...ASK, ...PICK }, OTHER), ['decisions']],
    ['the question that waits has other choices', card(1, [his(1, [reply(1, ASK)])], WAITS), (t) => ({ ...first(t, { options: ['Yes', 'Later'] }), options: [{ label: 'Yes' }, { label: 'Later' }] }), ['decisions']],
    ['the question that waits gets its id', card(1, [his(1, [reply(1, { ...ASK, askId: undefined })])], { ...WAITS, askId: undefined }), (t) => ({ ...first(t, { askId: 'ask-row' }), askId: 'ask-row' }), []],
    ['the card is closed', card(1, [his(1, [reply(1, ACK)])]), (t) => ({ ...t, closed: { how: 'acked', at: at(95), by: 'human' } }), ['closed']],
    ['a Request is at work again', card(1, [his(1, [reply(1, ACK)])]), (t) => { t.reqs[0].said = 'wip'; return t }, ['request']],
  ])('%s', (_what, t, f, want) => { expect(on(t, f).what).toEqual(want) })

  it('words on the card in no Request come into one: that Request says so now, and the card and its numbers are the same', () => {
    const t = card(1, [his(1, [reply(1, ACK)])], { reply: 'The bed is ready.', replyAt: at(50), reply_by: BY })
    const filed = (x: Raw) => { x.messages[0].replies.push(reply(2, { name: 'A2', at: at(50), filedAt: at(50), kind: 'update', from: 'summary', text: 'The bed is ready.', in: tm(1) })); return x }
    expect(on(t, filed)).toEqual({ what: [], into: ['done to read'] })
    // Not where it came as one more: then he has more to read than before.
    expect(on({ ...t, reply: 'Row 1 is dug.', replyAt: at(21) }, filed).what).toEqual(['card', 'unread'])
  })
})

describe.each([['the JSON files', false], ['the Threads database', true]] as const)('on %s', (_name, onDb) => {
  const stored = async (): Promise<Raw[]> => JSON.parse(JSON.stringify((await storedThreads(N)).stored)).threads
  const lone = (n: number): Raw => card(n, [his(1, [reply(1, ACK)])], { ...WAITS, reply: 'The spade is clean.', replyAt: at(50), reply_by: BY })
  // A note of an older message at the end of a newer one: nothing about the card changes when it is cut.
  const noted = (n: number): Raw => card(n, [his(1, [reply(1, ACK), reply(2, { ...ACK, name: 'A2', text: 'Row 2 is dug.\n\n**Earlier on this card:** Row 1 is dug.' })])])
  beforeEach(async () => {
    closeThreadsDb(); _shapesForTesting(null); setThreadsOn(true)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs(); _resetThreadsBackendForTesting(onDb)
    await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads: [lone(1), noted(2)] }))
    expect(await useThreadsDb()).toBe(onDb)
  })

  it('leaves that card to the letter and names it with what would be otherwise, in the dry run and in the write', async () => {
    const was = await stored(), dry = await runOneShape({ dryRun: true, step: 'asks_filed' }), wrote = await runOneShape({ dryRunAt: dry.at, step: 'asks_filed' })
    for (const r of [dry, wrote]) expect([r.status_otherwise, r.nodes.to_write, r.nodes.refused, r.not_adding_up.count]).toEqual([{ count: 1, first: [{ node: N, thread: th(1), step: 'asks_filed', what: 'unread' }], more: 0, what: { unread: 1 } }, 0, 0, 0])
    expect([wrote.after, await stored()]).toEqual([dry.before, was])
  })

  it('a start makes the steps on the others, counts that card in what it keeps, and never tries it again', async () => {
    const was = await stored()
    _shapesForTesting(['asks_filed', 'earlier_notes'])
    expect(await makeShapes()).toEqual([{ step: 'asks_filed', written: 0, refused: 0, left: 0 }, { step: 'earlier_notes', written: 1, refused: 0, left: 0 }])
    const [one, two] = await stored(), kept = JSON.parse(await fsp.readFile(path.join(WALNUT_HOME, 'org', 'threads-shapes.json'), 'utf8')).made
    expect(one).toEqual(was[0])
    expect(two!.messages[0].replies.map((r: Raw) => r.text)).toEqual(['Row 1 is dug.', 'Row 2 is dug.'])
    expect([kept.asks_filed.runs[0].kept_status, kept.earlier_notes.runs[0].kept_status]).toEqual([1, undefined])
    expect(await makeShapes()).toEqual([])
  })
})
