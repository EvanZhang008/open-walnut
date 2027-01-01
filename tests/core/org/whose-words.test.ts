/**
 * Words of a turn whose card cannot be told: they stand on none, and the agent is told at that turn's end (src/core/org/reply-card-earlier.ts).
 * One answer above lines of two cards, an answer written below the line that owes it, and an answer with a tool call before a wordless line.
 */
import fsp from 'node:fs/promises'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-whose-words'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { refusal } from '../../../src/core/org/reply-card-told.js'
import { setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import * as store from '../../../src/core/org/threads-store.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

interface Told { reason: string }
/** Said only where the agent is told at once (reply-card-told.ts noWords). */
const AT_ONCE = 'he still waits there'
interface Seen { replies: string[]; waits: number; status: string }
let n = 0, writer = '', clock = 0, lastEnd = ''
const START = Date.now() - 5 * 3600_000
const tick = (): string => new Date(START + ++clock * 60_000).toISOString()

beforeEach(async () => {
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
  _resetThreadsBackendForTesting(true); _forgetNumberMarks(); resetHeldCards()
  await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never); setRequestResponse(true)
  writer = `writer-${++n}`; clock = 0; lastEnd = tick()
})
afterAll(async () => {
  await updateConfig({ experimental: {} } as never); setRequestResponse(false); _resetThreadsBackendForTesting(undefined); closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

async function asks(text: string, threadId?: string): Promise<string> {
  return (await store.fileThreadMessage(writer, { text, via: 'chat', at: tick(), ...(threadId ? { threadId } : {}) } as never)).thread.id
}
const line = (id: string, attrs: string): string => `<walnut-card thread="${id}" ${attrs} latest="Pond: looked at"/>`
async function turn(...messages: string[]): Promise<Told[]> {
  const endedAt = tick()
  const res = await applyReplyCards({ task: { id: writer, title: 'Pond', threads_on: true } as never, sessionId: `sid-${n}`, reply: messages.at(-1)!, replies: messages, endedAt, turn: { after: lastEnd, upTo: endedAt } as never })
  lastEnd = endedAt
  return [...res.refused, ...res.notes] as Told[]
}
async function seen(id: string): Promise<Seen> {
  const t = (await store.readThreads(writer)).threads.find((x) => x.id === id)! as OrgThread
  const s = status5Of(t as never, Date.now())
  return { replies: t.messages.flatMap((m) => ((m as { replies?: Array<{ text: string; noAnswer?: true }> }).replies ?? []).filter((r) => !r.noAnswer).map((r) => r.text)), waits: (s.unanswered ?? []).length, status: s.status }
}
const WORDS = 'The pump moves 40 litres a minute.'

describe('one answer above lines of two cards', () => {
  it.each(['one message', 'a message of their own']) ('is on neither, and the agent is told at once which words and which cards: %s', async (how) => {
    const one = await asks('Does sample file 1 load?'), two = await asks('How much does the pump move?')
    const lines = `${line(one, 'state="done"')}\n${line(two, 'state="done"')}`
    const told = await turn(...(how === 'one message' ? [`${WORDS}\n\n${lines}`] : [WORDS, lines]))
    for (const id of [one, two]) expect(await seen(id)).toMatchObject({ replies: [], waits: 1 })
    expect(told).toHaveLength(1)
    for (const x of [one, two]) expect(told[0]!.reason).toContain(x)
    if (how === 'one message') expect(told[0]!.reason).toContain('The pump moves 40 litres')
  })
  it('the agent is told at once only where he waits', () => {
    expect(refusal.noWords(['th-aaaaaaaaaaaa', 'th-bbbbbbbbbbbb'], ['tm-aaaaaaaaaaaa'], WORDS)).toMatchObject({ decision: true })
    expect(refusal.noWords(['th-aaaaaaaaaaaa', 'th-bbbbbbbbbbbb'], [], WORDS)).not.toHaveProperty('decision')
  })
  it('a line that says no answer is there takes none of them: they stay on the card of the line right below them', async () => {
    const one = await asks('How much does the pump move?'), two = await asks('Does sample file 1 load?')
    const told = await turn(`${WORDS}\n\n${line(one, 'state="done"')}\n${line(two, 'state="wip"')}`)
    expect(await seen(one)).toMatchObject({ replies: [WORDS], waits: 0 })
    expect(await seen(two)).toMatchObject({ replies: [], waits: 1 })
    expect(told).toEqual([])
  })
  it.each([['still owed', 'state="wip" owed="yes"'], ['with an emoji', 'state="wip" react="\u{1f44d}"'], ['a close on his words', 'state="done" words="How much does the pump move?"']])('a line that says itself no answer is there has no claim on them: %s, they are the other card\'s', async (_name, attrs) => {
    const one = await asks('How much does the pump move?'), two = await asks('How fast is the pump?')
    await turn(`${WORDS}\n\n${line(one, attrs)}\n${line(two, 'state="done"')}`)
    expect((await seen(one)).replies).toEqual([])
    expect(await seen(two)).toMatchObject({ replies: [WORDS], waits: 0 })
  })
  it('two lines at work: on neither, and the agent is told with its next message', async () => {
    const one = await asks('How much does the pump move?'), two = await asks('Does sample file 1 load?')
    const told = await turn(`The tests still run.\n\n${line(one, 'state="wip"')}\n${line(two, 'state="wip"')}`)
    for (const id of [one, two]) expect(await seen(id)).toMatchObject({ replies: [], waits: 1 })
    expect(told.map((x) => x.reason)).toEqual([expect.stringContaining('stands right above the lines of')])
  })
  it('then a decision on another card that brings its own question: the words are the done one\'s, and the decision stands', async () => {
    const one = await asks('How much does the pump move?'), two = await asks('Sort the sample files.')
    const told = await turn(`${WORDS}\n\n${line(one, 'state="done"')}\n${line(two, 'needs="you" ask="Which sample layout?" options="Wide; Narrow" kind="user_own" why="Both layouts fit the sample."')}`)
    expect(await seen(one)).toMatchObject({ replies: [WORDS], waits: 0 })
    expect((await store.readThreads(writer)).threads.find((t) => t.id === two)!.ask).toBe('Which sample layout?')
    expect(JSON.stringify((await store.readThreads(writer)).threads.find((t) => t.id === two))).not.toContain(WORDS)
    expect(told.filter((x) => x.reason.includes('stands right above'))).toEqual([])
  })
  it('two lines of one card below it are no two cards', async () => {
    const one = await asks('How much does the pump move?')
    await turn(`${WORDS}\n\n${line(one, 'state="done"')}\n${line(one, 'state="done"')}`)
    expect(await seen(one)).toMatchObject({ replies: [WORDS], waits: 0 })
  })
})

describe('an answer under its own mark below a line that owes it', () => {
  it('is the owed answer where that line is the only one that owes', async () => {
    const one = await asks('How much does the pump move?')
    const told = await turn(line(one, 'state="wip" owed="yes"'), `<walnut-answer>\n${WORDS}`)
    expect(await seen(one)).toMatchObject({ replies: [WORDS], waits: 0 })
    expect(told).toEqual([])
  })
  it('in the same message too, and beside a line of another card that owes nothing', async () => {
    const one = await asks('How much does the pump move?'), two = await asks('Does sample file 1 load?')
    await turn(`${line(two, 'state="wip"')}\n${line(one, 'state="wip" owed="yes"')}\n\n<walnut-answer>\n${WORDS}`)
    expect(await seen(one)).toMatchObject({ replies: [WORDS], waits: 0 })
    expect(await seen(two)).toMatchObject({ replies: [], waits: 1 })
  })
  it.each([['right above the line', 'I looked at the pump.\n\n'], ['in a message before it', 'I looked at the pump.|']])('it is the owed answer whatever stands %s: words of progress there stay as they are', async (_where, above) => {
    for (const db of [true, false]) {
      closeThreadsDb(); _resetThreadsBackendForTesting(db)
      const one = await asks('How much does the pump move?'), two = await asks('Does sample file 1 load?')
      const told = await turn(...`${above}${line(one, 'state="wip" owed="yes"')}\n\n<walnut-answer>\n\n${WORDS}`.split('|'))
      const now = await seen(one)
      expect(now.replies.at(-1)).toContain(WORDS)
      expect(now.replies.join('\n').split(WORDS)).toHaveLength(2)
      const stored = JSON.stringify((await store.readThreads(writer)).threads.find((t) => t.id === one)!.messages)
      expect(stored.includes('I looked at the pump.')).toBe(!above.includes('|'))
      // As a chat: what was said first stands first.
      const all = (await store.readThreads(writer)).threads.find((t) => t.id === one)!.messages.flatMap((m) => (m as { replies?: Array<{ text: string; at: string }> }).replies ?? []).sort((a, b) => a.at.localeCompare(b.at)).map((r) => r.text)
      expect(all).toEqual(above.includes('|') ? [WORDS] : ['I looked at the pump.', WORDS])
      expect(now.waits).toBe(0)
      expect(await seen(two)).toMatchObject({ replies: [], waits: 1 })
      expect(told).toEqual([])
    }
  })
  it('two lines that owe: it is on neither, and the agent is told at once', async () => {
    const one = await asks('How much does the pump move?'), two = await asks('Does sample file 1 load?')
    const told = await turn(`${line(one, 'state="wip" owed="yes"')}\n${line(two, 'state="wip" owed="yes"')}`, `<walnut-answer>\n${WORDS}`)
    for (const id of [one, two]) expect(await seen(id)).toMatchObject({ replies: [], waits: 1 })
    expect(told).toHaveLength(1)
    expect(told[0]!.reason).toContain(AT_ONCE)
  })
})

describe('an answer, a tool call, then a line with no words that ends nothing', () => {
  it.each(['state="wip"', 'state="snoozed"', 'state="wip" owed="yes"']) ('he still waits there: the agent is told with the next message, %s', async (attrs) => {
    const one = await asks('How much does the pump move?')
    const told = await turn(WORDS, line(one, attrs))
    expect(await seen(one)).toMatchObject({ replies: [], waits: 1 })
    const words = told.filter((x) => x.reason.includes('in the chat only'))
    expect(words).toHaveLength(1)
    expect(words[0]!.reason).toContain(one)
    expect(words[0]!.reason).not.toContain(AT_ONCE)
  })
  it('nothing of his waits there: nothing is told', async () => {
    const one = await asks('How much does the pump move?')
    await turn(`${WORDS}\n\n${line(one, 'state="done"')}`)
    expect(await turn('The tests still run.', line(one, 'state="wip"'))).toEqual([])
  })
})
