/**
 * Time, By thread: what is put aside is under the one line at the list's end, which names it, and is
 * nowhere above it. It was in no list of that view, so a card he had snoozed could only be found in the List.
 */
import { describe, expect, it } from 'vitest'
import { act } from '../../web/node_modules/react/index.js'
import type { OrgThread } from '../../web/src/api/org-threads'
import { api, at, cardOf, fire, flags, byTestId, mountPane, rig } from './helpers/threads-pane-rig'
import { status5Of } from '../../src/core/org/thread-status5'
import { restWords } from '../../web/src/components/org/time-for-him'

/** A row as the server sends it, its status with it. */
const card = (n: number, title: string, over: Record<string, unknown>): OrgThread => {
  const t = row(n, title, over)
  return { ...t, status5: status5Of(t as never, Date.now()) } as unknown as OrgThread
}
const row = (n: number, title: string, over: Record<string, unknown>) => ({
  id: `th-shed${String(n).padStart(4, '0')}`, title, titled: true, state: 'answered', createdAt: at(300), updatedAt: at(100 - n), tasks: [],
  reply: `${title}: looked at today.`, replyIs: 'reply', replyAt: at(100 - n),
  messages: [{ id: `tm-shed${String(n).padStart(4, '0')}`, at: at(200), text: `How is it going: ${title}?`, via: 'chat', answer: { text: 'It is going well.', at: at(100 - n) } }],
  ...over,
})
const snoozed = (by: string) => ({ snoozed: { until: at(-600), at: at(1), by } })
const UNREAD = card(1, 'Shed roof', {})
const WORKING = card(2, 'Shed door', { state: 'working', reply: undefined, replyAt: undefined, messages: [{ id: 'tm-shed0002', at: at(20), text: 'Hang the door.', via: 'chat' }] })
const ASIDE = card(3, 'Shed paint', snoozed('human'))
const ASIDE_ASKS = card(4, 'Shed window', { state: 'needs', ...snoozed('human') })
const ASIDE_BELOW = card(5, 'Shed gutter', { owner: { task_id: 'task-bed-0004', title: 'Gutter work' }, ...snoozed('human') })
/** Put aside by the node over a question he has not answered: it is not aside to him (thread-view.ts snoozedNow). */
const NODE_WAITS = card(6, 'Shed lock', { state: 'needs', ask: 'Brass or steel?', needsAt: at(94), ...snoozed('agent') })

const line = () => byTestId(rig.host, 'org-threads-hidden')
async function byThread(list: OrgThread[], light: boolean): Promise<void> {
  // Threads on by name: what else the switches say is kept from the first question asked of them.
  flags.threads = true
  flags.threads_time_view = true
  flags.threads_light_card = light
  api.list = list
  await mountPane()
  // The switch by its keys: this DOM has no radio a click picks. Enter on Time itself, not End: Time is not the last view
  // where the Card view is on, and the list was then never drawn. Time starts By thread.
  const time = () => byTestId(rig.host, 'org-threads-view-time')!
  const Enter = Object.assign(new (window as unknown as { Event: typeof Event }).Event('keydown', { bubbles: true, cancelable: true }), { key: 'Enter' })
  await act(async () => { time().dispatchEvent(Enter) })
  await mountPane()
  expect(time().getAttribute('aria-checked'), 'Time is the view on the page').toBe('true')
}
const above = () => [...(byTestId(rig.host, 'org-thread-list')?.querySelectorAll('[data-testid="org-thread"]') ?? [])].map((x) => x.getAttribute('data-thread-id'))

describe('Time, By thread', () => {
  it.each([['the card', false], ['the lighter card', true]] as const)('%s: every snoozed one is under the line at the end, folded, and the line names them', async (_look, light) => {
    await byThread([UNREAD, WORKING, ASIDE, ASIDE_ASKS, ASIDE_BELOW, NODE_WAITS], light)
    expect(above().sort()).toEqual([UNREAD.id, NODE_WAITS.id])
    expect(line()?.textContent).toBe('1 WIP, 3 Snoozed and Done')
    expect(line()?.getAttribute('aria-expanded')).toBe('false')
    expect(byTestId(rig.host, 'org-threads-snoozed'), 'no line of its own').toBeNull()
    for (const t of [ASIDE, ASIDE_ASKS, ASIDE_BELOW]) expect(cardOf(t.id)).toBeNull()
    await fire(line()!, 'click')
    await mountPane()
    for (const t of [WORKING, ASIDE, ASIDE_ASKS, ASIDE_BELOW]) expect(cardOf(t.id), t.title).not.toBeNull()
  })

  it('says the line as before with nothing snoozed, and Snoozed alone with nothing else', () => {
    expect(restWords(4)).toBe('4 WIP and Done')
    expect(restWords(3, 2)).toBe('1 WIP, 2 Snoozed and Done')
    expect(restWords(2, 2)).toBe('2 Snoozed')
  })
})
