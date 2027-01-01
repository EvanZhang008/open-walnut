/**
 * A line that says done with no words over a message of his that still waits: the agent is told at that turn's end that a react on
 * the line is enough where it asks nothing, and code never guesses whether the message asks anything (src/core/org/reply-card-told.ts noWords). Made-up pond data.
 */
import fsp from 'node:fs/promises'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-request-one-matter'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { drawnRequests } from '../../../src/core/org/request-groups.js'
import { setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import * as store from '../../../src/core/org/threads-store.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type Reply = { id?: string; n?: number; kind: string; text: string; noAnswer?: true; asks?: string; told?: true }
type Kept = OrgThread & { messages: Array<{ id: string; req?: number; asks?: string; sameAs?: string; replies?: Reply[] }> }
let n = 0, node = '', writer = '', id = '', clock = 0, lastEnd = ''
const START = Date.now() - 5 * 3600_000, START_AT = new Date(START).toISOString()
const tick = (): string => new Date(START + ++clock * 60_000).toISOString()

async function switches(on: boolean): Promise<void> {
  await updateConfig({ experimental: on ? LIVE_THREADS_FLAGS : {} } as never)
  setRequestResponse(on)
}
beforeEach(async () => {
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
  _resetThreadsBackendForTesting(true); _forgetNumberMarks(); resetHeldCards()
  await switches(true)
  node = writer = `writer-${++n}`; id = ''; clock = 0; lastEnd = tick()
})
afterAll(async () => {
  await switches(false); _resetThreadsBackendForTesting(undefined); closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

const kept = async (): Promise<Kept> => (await store.readThreads(node)).threads.find((t) => t.id === id)! as Kept
async function he(text: string): Promise<string> {
  const m = await store.fileThreadMessage(node, { text, via: 'chat', at: tick(), ...(id ? { threadId: id } : {}) } as never)
  id ||= m.thread.id
  return m.message.id
}
async function turn(...lines: Array<[string, string]>): Promise<string[]> {
  const reply = lines.map(([words, attrs]) => `<walnut-card open="${id}"/>\n${words}\n<walnut-card thread="${id}" ${attrs} latest="Pond: looked at"/>`).join('\n\n'), endedAt = tick()
  const res = await applyReplyCards({ task: { id: writer, title: 'Pond', threads_on: true } as never, sessionId: `sid-${n}`, reply, replies: [reply], endedAt, turn: { after: lastEnd, upTo: endedAt } as never })
  lastEnd = endedAt
  return [...res.refused, ...res.notes].map((r) => (r as { reason: string }).reason)
}
const requests = async (): Promise<Array<[string | undefined, number[]]>> => {
  const t = await kept(), at = new Map(t.messages.map((m, i) => [m.id, i + 1]))
  return drawnRequests(t as never).map((r) => [r.title, r.ids.flatMap((x) => (at.has(x) ? [at.get(x)!] : []))])
}
const waits = async (): Promise<number[]> => { const t = await kept(), open = status5Of(t as never, Date.now()).unanswered ?? []; return t.messages.flatMap((m, i) => (open.includes(m.id) ? [i + 1] : [])) }
const status = async () => status5Of(await kept() as never, Date.now()).thread
const NEW = (title: string) => `request="new" title="${title}" about="Why it is wanted"`

const TOLD = 'no words, so he still waits there'
const told = (notes: string[]) => notes.filter((x) => x.includes(TOLD))

describe('a line of no words', () => {
  it('that says done over a later question: it waits, and the agent is told how to answer it or react', async () => {
    await he('Why does the pump stop?'); await turn(['The timer.', `state="done" ${NEW('Find why the pump stops')}`])
    const loud = await he('And why is it loud?')
    const notes = told(await turn(['', 'state="done"']))
    expect([await waits(), notes.length]).toEqual([[2], 1])
    expect(notes[0]).toContain('where he only told you something, react="\u{1f44d}" on that line is enough')
    // Each line of no words while he waits there is told so (reply-card-told.ts noWords).
    expect(told(await turn(['', 'state="done"']))).toHaveLength(1)
    expect(await waits()).toEqual([2])
  })

  it('that says done over his short reply: it waits the same, and an emoji of the agent ends it', async () => {
    await he('Why does the pump stop?'); await turn(['The timer.', `state="done" ${NEW('Find why the pump stops')}`])
    await he('ok, thanks')
    expect([told(await turn(['', 'state="done"'])).length, await waits()]).toEqual([1, [2]])
    await he('fine')
    expect(told(await turn(['', 'state="done" react="\ud83d\udc4d"']))).toEqual([])
    expect(await waits()).toEqual([2])
  })

  it('the line it is told to end a later turn with settles each message it names, and nothing else', async () => {
    await he('Why does the pump stop?'); await turn(['The timer.', `state="done" ${NEW('Find why the pump stops')}`])
    const thanks = await he('Thanks'), ok = await he('ok')
    const notes = told(await turn(['', 'state="done"']))
    expect([notes.length, await waits()]).toEqual([1, [2, 3]])
    const line = `<walnut-card thread="${id}" react="\ud83d\udc4d" request="${thanks} ${ok}"/>`
    // A later turn of no words, that line alone: both are settled, and nothing is told.
    const reply = line, endedAt = tick()
    const res = await applyReplyCards({ task: { id: writer, title: 'Pond', threads_on: true } as never, sessionId: `sid-${n}`, reply, replies: [reply], endedAt, turn: { after: lastEnd, upTo: endedAt } as never })
    lastEnd = endedAt
    expect([[...res.refused, ...res.notes].map((r) => (r as { reason: string }).reason).filter((x) => x.includes('your emoji')), await waits()]).toEqual([[], []])
  })

  it('an emoji in a later turn that settles nothing that waits: the agent is told so, with the line that would', async () => {
    await he('Why does the pump stop?'); await turn(['The timer.', `state="done" ${NEW('Find why the pump stops')}`])
    await he('Thanks')
    expect(told(await turn(['', 'state="done"']))).toHaveLength(1)
    const reply = `<walnut-card thread="${id}" react="\ud83d\udc4d"/>`, endedAt = tick()
    const res = await applyReplyCards({ task: { id: writer, title: 'Pond', threads_on: true } as never, sessionId: `sid-${n}`, reply, replies: [reply], endedAt, turn: { after: lastEnd, upTo: endedAt } as never })
    lastEnd = endedAt
    const idle = [...res.refused, ...res.notes].map((r) => (r as { reason: string }).reason).filter((x) => x.includes('your emoji settled none of it'))
    expect([idle.length, await waits()]).toEqual([1, [2]])
    expect(idle[0]).toMatch(/end a turn of no words with <walnut-card thread="[^"]+" react="[^"]+" request="tm-[0-9a-z]+"\/>/)
  })

  it('that says wip or snoozed tells nothing: the work goes on, and the question waits', async () => {
    for (const attrs of ['state="wip" needs="nothing"', 'state="snoozed" until="4h" needs="nothing"']) {
      id = ''
      await he('Why does the pump stop?')
      expect([told(await turn(['', attrs])), await waits()], attrs).toEqual([[], [1]])
    }
  })

  // latest= is never filed as his answer (reply-card-earlier.ts): the first question waits too, and the agent is told with the line for it.
  it('on the first question of a card: its latest line is no answer; it waits, and the agent is told', async () => {
    await he('Why does the pump stop?')
    const notes = told(await turn(['', 'state="done"']))
    expect([notes.length, await waits()]).toEqual([1, [1]])
  })
})
