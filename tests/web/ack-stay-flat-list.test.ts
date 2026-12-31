/**
 * A card he acknowledged stands grey for its minute, with its Undo, in the flat Threads list as in the grouped one: from his press,
 * once the server's answer is drawn, and once the list it is read from holds the card no more. He answered its decision in words, the
 * agent replied, and that reply was the last thing for him. The page is drawn over rows the store itself made (the flat list reads what
 * is for him by his acts, which the store files at his press): a row made by hand, or the decision of the press alone, showed nothing
 * of it. Invented garden data.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
vi.mock('../../src/constants.js', () => createMockConstants('walnut-flat-list-stay'))
import { act } from '../../web/node_modules/react/index.js'
import { NODE, api, atRest, cardOf, emit, fire, flags, mountPane } from './helpers/threads-pane-rig'
import { WALNUT_HOME } from '../../src/constants.js'
import { THREADS_BY_RUN } from '../../src/core/experimental.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { setChoiceReadsRead, setEachMessageRead, setReadsNothingRead } from '../../src/core/org/reads-nothing.js'
import { setAnswerReplacedRead } from '../../src/core/org/thread-answer-replaced.js'
import { setAnswerBeforeAsk } from '../../src/core/org/answer-before-ask-switch.js'
import { status5Of } from '../../src/core/org/thread-status5.js'
import { _resetThreadsBackendForTesting } from '../../src/core/org/threads-backend.js'
import { fileThreadMessage, patchThread, readThreads } from '../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../src/core/sessions/prompt-inputs.js'
import { storedNext, storedThreads } from '../helpers/numbered-threads.js'

const BELOW = 'my0garden04-below', ID = 'th-0d0000000041', WORDS = 'Go with the pine bark'
const OPTIONS = [{ id: 'bark', label: 'Pine bark', recommended: true }, { id: 'leaf', label: 'Leaf compost' }]
const PARTS = Object.fromEntries(['threads', 'threads_ack_stays', 'threads_card_boxes', 'threads_reply_tag', 'threads_choice_reads_box', 'threads_one_card', 'threads_reply_is_card', 'threads_leave_at_once', 'threads_one_matter'].map((k) => [k, true]))
/** With the mark, only the parts named are on: the flat list. Without it the whole set is, its groups with it; there his typed words end the question they answer. */
const LISTS = { flat: { ...PARTS, [THREADS_BY_RUN]: true }, grouped: { ...PARTS, threads_answer_before_ask: true } } as const
const file = path.join(WALNUT_HOME, 'org', 'threads', `${BELOW}.json`)
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
/** The store waits on the real clock and disk; the page runs on the rig's own. */
const store = async <T>(work: () => Promise<T>): Promise<T> => { vi.useRealTimers(); try { return await work() } finally { vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'], now: Date.now() }) } }
const row = () => store(async () => { const t = (await readThreads(BELOW)).threads[0]!; return JSON.parse(JSON.stringify({ ...t, owner: { task_id: BELOW, title: 'Mulch the beds' }, ...(flags[THREADS_BY_RUN] ? {} : { status5: status5Of(t as never, Date.now()) }) })) })
const read = async () => { await emit('org-threads:changed', { taskId: NODE }); await atRest(300) }
afterEach(async () => { _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }) })

async function seed(list: keyof typeof LISTS) {
  await store(async () => {
    _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(path.dirname(file), { recursive: true })
    await updateConfig({ experimental: { ...LISTS[list], [THREADS_BY_RUN]: undefined, threads_sqlite: false } } as never); await refreshPromptInputs(); setAnswerBeforeAsk(list === 'grouped')
    await fsp.writeFile(file, storedThreads({ version: 1, taskId: BELOW, threads: [{
      id: ID, title: 'Mulch', titled: true, state: 'needs', createdAt: ago(120), updatedAt: ago(10), ask: 'Which mulch?', reply: 'The bed is dry.', replyAt: ago(10), replyIs: 'reply', needsAt: ago(10), options: OPTIONS,
      messages: [{ id: 'tm-0d0000000041', at: ago(30), text: 'Feed first?', via: 'follow-up', answer: { text: 'Yes, a handful.', at: ago(26), part: true } }] }] }))
  })
  Object.assign(flags, LISTS[list])
  // The store's own read of the config set these; the page reads them by its own switches.
  setReadsNothingRead(() => true); setChoiceReadsRead(() => true); setAnswerReplacedRead(() => true); setEachMessageRead(() => list === 'grouped')
}
/** He types his answer in the decision's own field and sends it (React here was loaded with no page, and hears no input event). */
async function answers() {
  const field = cardOf(ID).querySelector('[data-testid="org-thread-follow-input"]') as HTMLTextAreaElement
  field.value = WORDS
  const props = (field as unknown as Record<string, { onChange: (e: unknown) => void }>)[Object.keys(field).find((k) => k.startsWith('__reactProps'))!]!
  await act(async () => { props.onChange({ target: field, currentTarget: field, nativeEvent: {}, preventDefault() {}, stopPropagation() {} }) })
  await atRest()
  await fire(cardOf(ID).querySelector('[data-testid="org-thread-follow-send"]')!, 'click'); await atRest()
  expect(cardOf(ID).hasAttribute('data-ack-stay'), 'his answer greyed the card').toBe(true)
}

describe.each(['flat', 'grouped'] as const)('the %s list', (list) => {
  it.each([['typed on this page', true], ['typed elsewhere', false]] as const)('his Acknowledge of the reply to his answer, %s: the card stands grey with its Undo until its minute is over', async (_where, here) => {
    await seed(list)
    api.list = [await row()]
    await mountPane()
    if (here) await answers()
    await store(() => fileThreadMessage(BELOW, { text: WORDS, at: new Date().toISOString(), via: 'follow-up', threadId: ID, delivery: { via: NODE, state: 'sent', at: new Date().toISOString() } } as never))
    // His words on their way: the list holds the card no more, and a card held here is read on its own.
    api.list = []; api.one = await row(); await read()
    if (here) expect(cardOf(ID)?.hasAttribute('data-ack-stay'), 'held while his words wait').toBe(true)
    await store(async () => {
      const was = await fsp.readFile(file, 'utf8'), doc = JSON.parse(was), t = doc.threads[0], his = t.messages.at(-1), now = new Date().toISOString()
      Object.assign(his, { delivery: { ...his.delivery, state: 'delivered', at: now, seen: now }, answer: { text: 'The pine bark is down.', at: now, part: true } })
      await fsp.writeFile(file, storedNext(was, { ...doc, threads: [{ ...t, state: 'answered', updatedAt: now }] }))
    })
    // The card read on its own brings the reply a moment before the list holds the card again.
    api.one = await row(); await read()
    api.list = [await row()]; await read()
    expect(cardOf(ID)?.hasAttribute('data-ack-stay'), 'the reply is his to read').toBe(false)

    const key = [...cardOf(ID).querySelectorAll('[data-testid="org-thread-entry-ack"]')].at(-1)!, his = (await store(() => readThreads(BELOW))).threads[0]!.messages.at(-1)!
    await store(() => patchThread(BELOW, ID, { ack_answers: [{ id: his.id, at: his.answer!.at }] } as never, 'human'))
    api.list = [await row()]
    const stands = (when: string) => { expect(cardOf(ID), when).toBeTruthy(); expect(cardOf(ID).hasAttribute('data-ack-stay'), `${when}: grey`).toBe(true); expect(cardOf(ID).querySelector('[data-testid="thread-ack-stay-undo"]'), `${when}: its Undo`).toBeTruthy() }
    await fire(key, 'click'); await atRest(40, 2)
    expect(api.patches.length, 'his press was written').toBe(1)
    stands('the server took his press')
    await read(); stands('the list is read again')
    // That read is from before his press. Until the card is read again nothing on the page may be judged by it.
    api.list = []; api.one = null; api.oneOut = new Promise(() => {})
    await read(); stands('the list holds it no more')
  }, 60_000)
})
