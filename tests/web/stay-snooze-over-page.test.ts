/**
 * The page of a card he snoozed and left in view: the moment its time is over the card is live in its place, with no wait for
 * the page's next minute, and nothing on it says Snoozed any more. Invented garden data.
 */
import { expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { api, at, atRest, cardOf, fire, flags, byTestId, mountPane } from './helpers/threads-pane-rig'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags'
import { status5Of } from '../../src/core/org/thread-status5'

const ID = 'th-0a1b2c3d4f21'
const row = (over: object = {}) => {
  const t = { id: ID, title: 'Tulip bed', titled: true, state: 'answered', createdAt: at(50), updatedAt: at(20), tasks: [], reqs: [{ id: 'rq-0a1b2c3d4f21', n: 1, title: 'Tulip bed', at: at(50) }], ackSplit: at(60),
    messages: [{ id: 'tm-0a1b2c3d4f21', at: at(50), text: 'Please plant the tulips.', via: 'chat', by: 'human', asks: 'Tulip bed', in: 'rq-0a1b2c3d4f21', req: 1, round: 'A',
      replies: [{ name: 'A1', id: 'rp-0a1b2c3d4f21', at: at(20), filedAt: at(20), kind: 'answer', text: 'The bed is planted.', from: 'summary', placed: true, in: 'rq-0a1b2c3d4f21' }] }], ...over }
  return { ...t, status5: status5Of(t as never, Date.now()) } as unknown as OrgThread
}

it.each([['the card', false], ['the lighter card', true]] as const)('%s', async (_look, light) => {
  Object.assign(flags, { threads: true, ...LIVE_THREADS_FLAGS, threads_light_card: light })
  api.list = [row()]
  await mountPane()
  const until = new Date(Date.now() + 25_000).toISOString(), set = new Date().toISOString()
  const serve = () => { api.list = [row({ snoozed: { until, at: set, by: 'human' } })] }
  let key = byTestId(cardOf(ID), 'org-thread-snooze') as Element | null
  if (!key) { await fire(cardOf(ID).querySelector('[aria-haspopup="menu"]')!, 'click'); await atRest(); key = [...document.querySelectorAll('[role="menuitem"]')].find((x) => /^Snooze/.test(x.textContent!))! }
  serve()
  await fire(key, 'click')
  await atRest()
  await fire(document.querySelector('[data-testid="org-thread-snooze-menu"] button')!, 'click')
  await atRest()
  const undo = () => [...cardOf(ID).querySelectorAll('button')].filter((b) => b.textContent === 'Undo').length, word = () => byTestId(cardOf(ID), 'org-thread-state-word')
  expect(cardOf(ID).textContent, 'while it is put aside').toContain('Snoozed')
  expect(undo()).toBe(1)
  // The page reads the list again a moment after that time, and the server judges each card as it reads: all within one minute of the wall clock.
  while (Date.now() < Date.parse(until) + 2_000) { await atRest(200, 1); serve() }
  await atRest()
  expect(cardOf(ID).textContent, 'once its time is over').not.toContain('Snoozed')
  expect(undo(), 'its grey is over').toBe(0)
  expect([...cardOf(ID).querySelectorAll('button')].some((b) => /^Acknowledge/.test(b.textContent!)), 'its key').toBe(true)
  if (light) expect(word()!.hasAttribute('hidden'), 'the word of the head has its place again').toBe(false)
  else expect(word()?.textContent ?? cardOf(ID).textContent).toContain('Needs you')
})
