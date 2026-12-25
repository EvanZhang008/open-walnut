/**
 * What the threads route serves of a decision he answered, read again from the store as a page loaded again reads it
 * (2026-12-25: every one read "Acknowledged"): `status5.ended` says Replied by its message's id and for the first post,
 * the message keeps the choices it asked with, details too, and his pick when he made one. The three kinds of card that
 * ask him: one the node opened, a decision letter, a Board choice. Invented garden data. Real: server and store.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-decision-answered-served'))

import { startServer, stopServer } from '../../src/web/server.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { setAnswerBeforeAsk } from '../../src/core/org/answer-before-ask-switch.js'
import { choiceOutcome, choiceThreadId, openChoiceThread } from '../../src/core/org/choice-thread-model.js'
import { settleHeldInWords } from '../../src/core/org/held-his-words.js'
import type { HeldOutcome } from '../../src/core/org/held-thread-model.js'
import { writeHeldThread } from '../../src/core/org/held-threads.js'
import { letterThreadId, openLetterThread } from '../../src/core/org/letter-thread-model.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import * as store from '../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

type Reply = { id: string; kind: string; acted?: { how: string; pick?: { label: string } }; choices?: Array<{ label: string; detail?: string }> }
type Row = { id: string; opener: { id: string; replies: Reply[] }; status5: { boxes: Record<string, string>; ended?: Record<string, string> } }
const WHY = 'The bed is dug and both seeds are on the bench. I recommend the peas, since the soil is still cold; after your pick I sow it.'
const HIS = 'Ask the neighbour first, she may want them'
const now = () => new Date().toISOString()
let base = ''
let node = ''

beforeAll(async () => {
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never)
  node = (await ensureProjectLead('Garden')).id
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  await refreshPromptInputs()
  setAnswerBeforeAsk(true)
}, 60_000)
afterAll(async () => { await stopServer() })

const own = async (k: string) => (await store.openNodeThread(node, { from: 'node', title: `Seeds ${k}`, state: 'needs', text: `${WHY} Bed ${k}.`, ask: `Which seeds go in bed ${k}?`, user_kind: 'user_own', user_kind_why: 'He asked to choose the seeds himself', options: [{ label: 'Peas', detail: 'I sow the peas' }, { label: 'Beans', detail: 'I sow the beans' }] } as never, `task:${node}`)).id
const letter = async (k: string) => {
  const id = letterThreadId(`lt-${k}`)
  await writeHeldThread(node, id, (c) => openLetterThread(c, { letter: { id: `lt-${k}`, task: node, subject: `Which seeds, letter ${k}?`, detail: `${WHY} Letter ${k}.`, options: [{ id: 'a', label: 'Peas', description: 'I sow the peas' }, { id: 'b', label: 'Beans', description: 'I sow the beans' }], createdAt: Date.now() }, by: `task:${node}`, at: now() } as never))
  return id
}
const choice = async (k: string) => {
  const id = choiceThreadId('garden', k)
  await writeHeldThread(node, id, (c) => openChoiceThread(c, { choice: { board: 'garden', id: k, title: `Which seeds, choice ${k}?`, options: [{ value: 'a', label: 'Peas' }, { value: 'b', label: 'Beans' }] }, by: `task:${node}`, at: now() } as never))
  return id
}
const end = (id: string, kind: 'letter' | 'choice', outcome: HeldOutcome, words: boolean) => writeHeldThread(node, id, (cur) => {
  const r = settleHeldInWords(cur, id, kind, outcome, words ? { text: HIS, at: now(), key: `his-${id}` } : undefined, now())
  return r && { file: r.file, changed: 'settled' as const }
})

const CARDS: Record<string, { open: (k: string) => Promise<string>; pick: (id: string) => Promise<unknown>; words: (id: string) => Promise<unknown>; details: Array<string | undefined> }> = {
  'the node\'s own card': {
    open: own, details: ['I sow the peas', 'I sow the beans'],
    pick: (id) => store.fileThreadMessage(node, { text: 'Peas', via: 'follow-up', threadId: id, at: now() } as never),
    words: (id) => store.fileThreadMessage(node, { text: HIS, via: 'follow-up', threadId: id, at: now() } as never),
  },
  'a decision letter': {
    open: letter, details: ['I sow the peas', 'I sow the beans'],
    pick: (id) => end(id, 'letter', { kind: 'his', words: 'You answered: Peas', pick: { id: 'a', label: 'Peas' } }, false),
    words: (id) => end(id, 'letter', { kind: 'his', words: `You wrote back: \u201c${HIS}\u201d` }, true),
  },
  // A Board's options are a value and a label: they have no details to keep.
  'a Board choice': {
    open: choice, details: [undefined, undefined],
    pick: (id) => end(id, 'choice', choiceOutcome({ option: 'a', label: 'Peas' }), false),
    words: (id) => end(id, 'choice', choiceOutcome({ option: '', text: HIS }), true),
  },
}

it.each(Object.keys(CARDS).flatMap((c) => [[c, 'pick'], [c, 'words']] as const))('%s, answered by %s: served as Replied with its choices', async (name, how) => {
  const c = CARDS[name]!
  const id = await c.open(`${how}${Object.keys(CARDS).indexOf(name)}`)
  await c[how](id)
  const list = (await (await fetch(`${base}/api/v1/tasks/${node}/threads?closed=1`)).json()) as { threads: Row[] }
  const one = (await (await fetch(`${base}/api/v1/tasks/${node}/threads/${id}`)).json()) as { thread: Row }
  for (const t of [list.threads.find((x) => x.id === id) ?? one.thread, one.thread]) {
    const asked = t.opener.replies.filter((r) => r.kind === 'ask')
    expect(asked).toHaveLength(1)
    expect(asked[0]!.choices?.map((x) => [x.label, x.detail])).toEqual([['Peas', c.details[0]], ['Beans', c.details[1]]])
    expect([asked[0]!.acted?.how, asked[0]!.acted?.pick?.label]).toEqual(how === 'pick' ? ['choice', 'Peas'] : ['reply', undefined])
    expect(t.status5.ended).toMatchObject({ opener: 'replied', [asked[0]!.id]: 'replied', [t.opener.id]: 'replied' })
  }
})
