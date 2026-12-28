/**
 * One number names a message of his to an agent: its Request's (2026-12-26: thread_get showed each message's place on the
 * card as "#12", an agent named it so, and its answer went under his newest question). A line and a call take that number or
 * the message's own id; a place on the card is read as the message it is, and the agent is told. The card here holds
 * Requests #4, #5 and #6 at the places 1, 2 and 3. Made-up garden data.
 */
import fsp from 'node:fs/promises'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-one-number'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { requestCallOf, withRequestCalls } from '../../../src/core/org/request-call.js'
import { _forgetThreadHoldersForTesting } from '../../../src/core/org/thread-holder-find.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import * as store from '../../../src/core/org/threads-store.js'
import { threadRead } from '../../../src/ops/org-answer-shapes.js'

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const PUMP = 'The pump runs since noon.', FILTER = 'The filter was cleaned this morning.'
const ASKED = ['Is the pond pump running?', 'And is the filter clean?', 'Which seal does it take?']
let n = 0

afterAll(async () => { _resetThreadsBackendForTesting(undefined); closeThreadsDb(); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

beforeEach(async () => {
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
  _resetThreadsBackendForTesting(false); _forgetNumberMarks(); _forgetThreadHoldersForTesting(); resetHeldCards()
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs()
})

type His = { id: string; n?: number; req?: number; asks?: string; asksAgain?: string[]; followsTo?: string; replies?: Array<{ text: string; name: string; replaces?: string }> }
type Kept = Omit<OrgThread, 'messages'> & { messages: His[] }
type Card = { writer: string; holder: string; id: string }
const kept = async (c: Card): Promise<Kept> => (await store.readThreads(c.holder)).threads.find((t) => t.id === c.id)! as never
const under = (t: Kept, words: string) => t.messages.flatMap((m) => (m.replies ?? []).filter((r) => r.text === words).map(() => m.req))

/** `free`: the numbers before this card's are on no card now. */
async function card(own: boolean, free = false): Promise<Card> {
  const writer = `writer-${++n}`, holder = own ? writer : `holder-${n}`
  const chat = async (text: string, at: string, into?: string) => {
    const { thread } = await store.fileThreadMessage(holder, { text, via: 'chat', at })
    if (into) await store.mergeThread(holder, thread.id, into, `task:${holder}`, { record: false })
    return into ?? thread.id
  }
  // Another card of the same task took the numbers #1 to #3.
  const elsewhere = await chat('Shall the hedge be cut?', ago(90))
  await chat('How low?', ago(89), elsewhere)
  await chat('And when?', ago(88), elsewhere)
  const id = await chat(ASKED[0]!, ago(60))
  for (const [i, text] of ASKED.slice(1).entries()) await chat(text, ago(50 - i * 10), id)
  if (free) await store.writeThreadsFor(holder, (cur) => ({ out: undefined, file: { ...cur, threads: cur.threads.filter((t) => t.id === id) } }))
  return { writer, holder, id }
}

/** A turn of the writer ends with these words on the card, each above its line; what it is told. */
async function end(c: Card, lines: Array<[words: string, attrs: string]>, at = ago(1)): Promise<string> {
  const said = lines.map(([words, attrs]) => `<walnut-card open="${c.id}"/>\n${words}\n<walnut-card thread="${c.id}" ${attrs} latest="Pond pump: looked at"/>`).join('\n\n')
  const res = await applyReplyCards({ task: { id: c.writer, title: 'Pond', threads_on: true } as never, sessionId: `sid-${c.writer}`, reply: said, replies: [said], endedAt: at, turn: { after: ago(6), upTo: at } as never })
  return [...res.refused, ...res.notes].map((r) => (r as { reason: string }).reason).join('\n')
}

describe.each([['the writer\'s own card', true], ['a card another task holds', false]] as const)('%s', (_whose, own) => {
  it('numbers and places differ there', async () => {
    expect((await kept(await card(own))).messages.map((m) => [m.req, m.n])).toEqual([[4, 1], [5, 2], [6, 3]])
  })

  it.each([
    ['its number', () => '#5'], ['its id', (m: His[]) => m[1]!.id], ['its number beside an id', (m: His[]) => `#5 ${m[0]!.id}`],
  ] as const)('continues names a message by %s', async (_how, name) => {
    const c = await card(own), told = await end(c, [[PUMP, `state="done" continues="${name((await kept(c)).messages)}"`]])
    expect(under(await kept(c), PUMP), told).toEqual([5])
    expect(told).not.toContain('was not applied')
  })

  it('a place on the card is the message it is, and the agent is told once which Request it meant', async () => {
    const c = await card(own), told = await end(c, [[PUMP, 'state="done" continues="#2"']])
    expect(under(await kept(c), PUMP), told).toEqual([5])
    expect(told.split('its line\'s continues="#2" was read as #5')).toHaveLength(2)
    expect(told).not.toContain('was not applied')
  })

  it('a number that is both a place and a Request\'s is the Request\'s', async () => {
    const c = await card(own)
    await store.writeThreadsFor(c.holder, (cur) => ({ out: undefined, file: { ...cur, threads: cur.threads.map((t) => (t.id !== c.id ? t : { ...t, nextN: 6, messages: t.messages.map((m, i) => (i === 2 ? { ...m, n: 5 } : m)) as never })) } }))
    expect((await kept(c)).messages.map((m) => [m.req, m.n])).toEqual([[4, 1], [5, 2], [6, 5]])
    const told = await end(c, [[PUMP, 'state="done" continues="#5"']])
    expect(under(await kept(c), PUMP), told).toEqual([5])
    expect(told).not.toContain('was read as')
  })

  it('an id that is no message of his there is told, and the words are kept', async () => {
    const c = await card(own), told = await end(c, [[PUMP, 'state="done" continues="tm-000000000000"']])
    expect(under(await kept(c), PUMP), told).toEqual([6])
    expect(told).toContain('continues="tm-000000000000" was not applied')
  })

  it('two answers of one reply, each named by an id', async () => {
    const c = await card(own), [a, b] = (await kept(c)).messages
    const told = await end(c, [[PUMP, `state="done" continues="${a!.id}"`], [FILTER, `state="done" continues="${b!.id}"`]]), t = await kept(c)
    expect([under(t, PUMP), under(t, FILTER)], told).toEqual([[4], [5]])
  })

  it.each([['its id', (m: His[]) => m[0]!.id, false], ['its place, a number no card holds', () => '#1', true]] as const)('replaces names the answer to correct by %s', async (_how, name, free) => {
    const c = await card(own, free)
    await end(c, [['The pump stands still.', 'state="done" continues="#4"']], ago(4))
    const told = await end(c, [[PUMP, `state="done" replaces="${name((await kept(c)).messages)}"`]]), t = await kept(c)
    expect(under(t, PUMP), told).toEqual([4])
    const [was, now] = ['The pump stands still.', PUMP].map((words) => t.messages[0]!.replies!.find((r) => r.text === words)!)
    expect(now!.replaces, told).toBe(was!.name)
  })

  it('replaces with a place here that is a Request on another card corrects nothing here: the words are a reply of their own, and the agent is told which card holds it', async () => {
    const c = await card(own), hedge = (await store.readThreads(c.holder)).threads.find((t) => t.id !== c.id)!.id
    await end(c, [['The pump stands still.', 'state="done" continues="#4"']], ago(4))
    const told = await end(c, [[PUMP, 'state="done" replaces="#1"']]), t = await kept(c)
    expect(under(t, PUMP), told).toEqual([6])
    expect(t.messages.flatMap((m) => m.replies ?? []).filter((r) => r.replaces)).toEqual([])
    expect(told).toContain(`replaces="#1" was not applied`)
    expect(told).toContain(`#1 is on ${hedge}`)
    // An answer that goes on from such a number stands where it was read, and that card is named too.
    const next = await end(c, [[FILTER, 'state="done" continues="#2"']], ago(0))
    expect(under(await kept(c), FILTER), next).toEqual([5])
    expect(next).toContain(`#2 itself is on ${hedge}`)
  })

  it.each([['its id', (m: His[]) => m[0]!.id], ['its place', () => '#1']] as const)('same, follows and request take a message by %s', async (_how, name) => {
    for (const what of ['same', 'follows'] as const) {
      const c = await card(own), first = (await kept(c)).messages[0]!
      const told = await end(c, [[PUMP, `state="done" ${what}="${name((await kept(c)).messages)}"`]]), last = (await kept(c)).messages.at(-1)!
      expect(what === 'same' ? last.asksAgain : [last.followsTo], `${what}: ${told}`).toEqual([first.id])
    }
    const c = await card(own), told = await end(c, [[PUMP, `state="done" request="${name((await kept(c)).messages)}" title="Pond pump running"`]])
    expect((await kept(c)).messages.map((m) => m.asks ?? ''), told).toContain('Pond pump running')
  })
})

describe('the numbers an agent reads', () => {
  it('thread_get gives the Request\'s number and the message\'s id, and no place on the card', async () => {
    const c = await card(true)
    await end(c, [[PUMP, 'state="done" continues="#5"']])
    const read = threadRead(await kept(c) as never) as { messages_shown: Array<Record<string, unknown> & { replies?: Array<Record<string, unknown>> }> }
    expect(read.messages_shown.map((m) => [m.request, String(m.id).startsWith('tm-'), 'n' in m])).toEqual([['#4', true, false], ['#5', true, false], ['#6', true, false]])
    expect(read.messages_shown.flatMap((m) => m.replies ?? []).map((r) => [r.req, 'n' in r])).toEqual([[5, false]])
    expect(JSON.stringify(read)).not.toMatch(/#[123]"/)
  })

  it('a call that titles a Request takes the id, and is refused with the call that works where a place was given', async () => {
    const t = await kept(await card(true)) as never as OrgThread, id = t.messages[1]!.id
    const titled = withRequestCalls(t, requestCallOf({ in: id, title: 'Filter clean' })!) as unknown as Kept
    expect(titled.messages.map((m) => m.asks ?? '')).toContain('Filter clean')
    expect(() => withRequestCalls(t, requestCallOf({ in: '#2', title: 'Filter clean' })!)).toThrow(/the place there of his message in #5.*"in":"#5"/)
  })
})
