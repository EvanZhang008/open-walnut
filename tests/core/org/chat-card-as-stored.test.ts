/**
 * A card line written alone, in a message after the words (a tool call between): the history keeps it with the reply before it, so the chat read it
 * as if it stood right below those words and drew them as its card, with an Acknowledge, where the turn's end had put none on the card (2027-01-01).
 * The card in the chat holds the words exactly where the stored card does, whatever the line says, the same for the row the phone reads and for a
 * turn read late from its rows.
 */
import fsp from 'node:fs/promises'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-whose-words'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { joinParsedRows, parseSessionMessages } from '../../../src/core/history-parse.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { setCardStream } from '../../../src/core/org/card-stream-switch.js'
import { setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import * as store from '../../../src/core/org/threads-store.js'
import { rawTextOf } from '../../../src/lib/raw-reply.js'
import { chatCards, writtenForCards } from '../../../src/lib/card-chat-pieces.js'
import { replyCardPlaces } from '../../../src/lib/reply-card-places.js'
import { turnRows } from '../../../src/core/org/turn-lines-durable.js'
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
  await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never); setRequestResponse(true); setCardStream(true)
  writer = `writer-${++n}`; clock = 0; lastEnd = tick()
})
afterAll(async () => {
  await updateConfig({ experimental: {} } as never); setRequestResponse(false); setCardStream(false); _resetThreadsBackendForTesting(undefined); closeThreadsDb()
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


type Ids = { a: string; b: string }
const TAP = 'The tap is open.'
const LATER: Array<[string, (x: Ids) => string[]]> = [
  ['at work', ({ a }) => [line(a, 'state="wip"')]],
  ['snoozed', ({ a }) => [line(a, 'state="snoozed" until="4h"')]],
  ['still owed', ({ a }) => [line(a, 'state="wip" owed="yes"')]],
  ['an emoji', ({ a }) => [line(a, 'state="done" react="\u{1F44D}"')]],
  ['done', ({ a }) => [line(a, 'state="done"')]],
  ['at work, then done in a message of its own', ({ a }) => [line(a, 'state="wip"'), line(a, 'state="done"')]],
  ['one done beside one at work', ({ a, b }) => [`${line(a, 'state="done"')}\n${line(b, 'state="wip"')}`]],
  ['two at work', ({ a, b }) => [`${line(a, 'state="wip"')}\n${line(b, 'state="wip"')}`]],
  ['two done', ({ a, b }) => [`${line(a, 'state="done"')}\n${line(b, 'state="done"')}`]],
  ['two done, each in a message of its own', ({ a, b }) => [line(a, 'state="done"'), line(b, 'state="done"')]],
]
const OWN: Array<[string, (x: Ids) => string[]]> = [
  ['words alone', () => [WORDS]],
  ['another sentence before them', () => [TAP, WORDS]],
  ['words with their own line', ({ b }) => [`${WORDS}\n\n${line(b, 'state="done"')}`]],
  ['words after a tool, the card opened before it', ({ a }) => [`<walnut-card open="${a}"/>\n${TAP}`, WORDS]],
  ['words under a card opened and ended above them', ({ a }) => [`<walnut-card open="${a}"/>\n${TAP}\n${line(a, 'state="done"')}\n\n${WORDS}`]],
  ['words under a card opened a second time', ({ a }) => [`<walnut-card open="${a}"/>\n${TAP}\n${line(a, 'state="done"')}\n\n<walnut-card open="${a}"/>\n${WORDS}`]],
  ['words the card was opened for', ({ a }) => [`<walnut-card open="${a}"/>\n${WORDS}`]],
]

/** The transcript's rows of a turn: a tool call after each of its first `worked` messages. */
function rowsOf(messages: string[], worked: number) {
  const base = { sessionId: 's-1', cwd: '/w', version: '2.1.0' }, at = (k: number) => new Date(START + k * 1000).toISOString()
  const said = (k: number, role: 'user' | 'assistant', content: unknown) => ({ type: role, uuid: `u-${k}`, parentUuid: k ? `u-${k - 1}` : null, timestamp: at(k), ...base, message: { ...(role === 'assistant' ? { id: `msg_${k}` } : {}), role, content } })
  const out: unknown[] = [said(0, 'user', 'How much does the pump move?')]
  messages.forEach((text, i) => {
    const more = i < worked
    out.push(said(out.length, 'assistant', [{ type: 'text', text }, ...(more ? [{ type: 'tool_use', id: `tu_${i}`, name: 'Bash', input: { command: 'ls garden' } }] : [])]))
    if (more) out.push(said(out.length, 'user', [{ type: 'tool_result', tool_use_id: `tu_${i}`, content: 'pond' }]))
  })
  const parse = (ls: unknown[]) => parseSessionMessages(ls.map((l) => JSON.stringify(l) + '\n').join('')), whole = parse(out)
  // A history read in two parts says the same of each row, wherever it was cut.
  const says = (ms: typeof whole) => ms.filter((m) => m.role === 'assistant').map((m) => [rawTextOf(m) ?? m.text, m.laterLinesAt, m.laterOpened])
  for (let cut = 1; cut < out.length; cut++) expect(says(joinParsedRows(parse(out.slice(0, cut)), parse(out.slice(cut)))), `cut at ${cut}`).toEqual(says(whole))
  return whole
}

describe('a card line in a message after the words', () => {
  for (const [own, before] of OWN) it.each(LATER)(`${own}, then %s: the chat's card holds them where the stored one does`, async (_said, later) => {
    for (const db of [true, false]) {
      closeThreadsDb(); _resetThreadsBackendForTesting(db)
      const ids = { a: await asks('How much does the pump move?'), b: await asks('Does sample file 1 load?') }, messages = [...before(ids), ...later(ids)]
      await turn(...messages)
      const threads = (await store.readThreads(writer)).threads, all = rowsOf(messages, before(ids).length), rows = all.filter((m) => m.role === 'assistant')
      const cards = rows.flatMap((m) => chatCards(writtenForCards(rawTextOf(m) ?? m.text, m))?.pieces ?? []).filter((p) => p.kind === 'card')
      const places = rows.flatMap((m) => (replyCardPlaces(rawTextOf(m), m.text, m) ?? []).map((p) => ({ thread: p.thread, text: m.text.slice(p.from, p.to) })))
      for (const id of [ids.a, ids.b]) {
        const stored = JSON.stringify(threads.find((t) => t.id === id)!.messages).includes(WORDS)
        expect({ chat: cards.some((p) => p.kind === 'card' && p.thread === id && p.text.includes(WORDS)), row: places.some((p) => p.thread === id && p.text.includes(WORDS)) }, `${db} ${id === ids.a ? 'A' : 'B'}`).toEqual({ chat: stored, row: stored })
      }
      expect(turnRows(all, { words: before(ids).at(-1)!, untilMs: Date.now() }).texts).toEqual([...before(ids), later(ids).join('\n\n')])
    }
  })
})
