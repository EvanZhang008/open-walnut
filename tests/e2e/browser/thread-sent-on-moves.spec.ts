/**
 * A card he sent on himself goes where it goes now, also from under his pointer (2026-12-24: after a Send from the
 * card at the list's top it stayed under "Needs you" with the word "Working"). His Send goes over the chat's socket,
 * so the list knows it from his words on the thread (web/src/components/org/sent-on.ts), whichever page sent them.
 *
 * Real server, invented garden threads, the switches as production has them (grey stays on): his Send from the card's
 * own field, from a message's Reply and from another tab, and his Acknowledge. With a grey stay the card keeps its
 * place until "Clear all greyed", then stands under Working (acknowledged: is gone from Needs you).
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { awayAndBack } from './away-and-back'
import { choiceOptions } from '../../helpers/choice-card'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, shotTo, writeLeadThreads } from './thread-reply-card-helpers'
import { PROD } from './thread-leave-stay-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_node_closes_finished', 'threads_ack_clear', 'threads_organize']
// `threads_answer_before_ask`: as production has it, his own words on a decision end it and read the words it was asked with.
// Since 2026-12-24 (b7c4eda9e1, a card's word and group go by what he did with each message) a card whose decision his
// words did not end stays under Needs you, so the walk needs it.
const SERVER_ON = Object.fromEntries(['threads_answer_before_ask', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_box_input', 'threads_card_boxes', 'threads_conversation_status', 'threads_requests', 'threads_pop_up', 'threads_ack_stays', 'threads_done_group', 'threads_node_closes_finished', 'threads_one_card', 'threads_layers'].map((k) => [k, true]))
const shot = shotTo(process.env.SENT_STILLS ?? 'test-results/sent-on')
/** Longer than a write of this page's own is remembered (own-thread-writes.ts OWN_MOVE_MS, read off Date.now, which the page's clock moves). */
const PAST_OWN_WRITE = 8_500

const WIDTHS = [{ width: 1440, height: 1000, tag: 'a' }, { width: 390, height: 844, tag: 'b' }] as const
type Walk = (typeof WIDTHS)[number]
const CARDS = { foot: 'Which day we plant the tulips', reply: 'Pear tree pruning', tab: 'Rain barrel tap', ack: 'Compost turning', rest: 'Greenhouse shade cloth' } as const
type Card = keyof typeof CARDS
const KEYS = Object.keys(CARDS) as Card[]
const threadId = (w: Walk, c: Card) => `th-0000000e${w.tag}${KEYS.indexOf(c)}00`

const made: string[] = []
const lead = { task: '', sid: '' }
let releaseServer: RestoreServerFlags | undefined
const seededAt = Date.now()
const at = (minAgo: number) => new Date(seededAt - minAgo * 60_000).toISOString()

function cardOf(w: Walk, c: Card) {
  const min = 60 - KEYS.indexOf(c) * 5
  const id = `tm-0000000e${w.tag}${KEYS.indexOf(c)}01`
  const answer = Array.from({ length: 5 }, (_, i) => `Step ${i + 1}: rake the soil flat, set the string line, and water it in the evening.`).join('\n\n')
  return {
    id: threadId(w, c), title: CARDS[c], titled: true, createdAt: at(120), updatedAt: at(min - 1), by: `task:${lead.task}`, state: 'answered', latest: 'The answer is in',
    messages: [{ id, at: at(min), text: `What do we do for: ${CARDS[c].toLowerCase()}?`, via: 'chat', req: 1, round: 'A', answer: { text: answer, at: at(min - 1), part: true }, replies: [{ name: 'A1', id: id.replace('tm-', 'rp-'), at: at(min - 1), filedAt: at(min - 1), kind: 'answer', text: answer, from: 'answer' }] }],
    ...(c === 'foot' ? { state: 'needs', needsAt: at(min - 1), askId: `ask-0000000e${w.tag}`, ask: 'Which day do we do it?', options: choiceOptions('Saturday morning', 'Sunday morning').map(({ detail: _d, ...o }, i) => ({ id: `day-${i + 1}`, ...o })) } : {}),
  }
}

test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  const project = `Orchard sends ${STAMP.slice(-6)}`
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Seed orders ${STAMP}`, project, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
  made.push(lead.task)
  writeLeadThreads(walnutHome, lead.task, WIDTHS.flatMap((w) => KEYS.map((c) => cardOf(w, c))))
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: lead.task })
  await expect.poll(async () => (lead.sid = (await (await request.get(`/api/tasks/${lead.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  await send(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: true })
})
test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of [...made].reverse()) await removeTask(request, id)
})

async function openList(page: Page, w: Walk): Promise<Locator> {
  // The page's own clock, which `clears` moves on: it runs as time does until then.
  await page.clock.install()
  await page.setViewportSize({ width: w.width, height: w.height })
  await isolateUiPrefs(page)
  await pinPageFlags(page, PAGE_ON)
  await seedColumns(page, [lead.sid])
  await loadHome(page)
  const view = page.locator(`.main-page-session-column .session-panel[data-session-id="${lead.sid}"]`).getByTestId('threads-only-view')
  await expect(view.locator('[data-testid="org-thread"]').first()).toBeVisible({ timeout: 30_000 })
  return view
}
const group = (view: Locator, key: string) => view.locator(`[data-testid="org-thread-group"][data-group="${key}"]`)
const cardIn = (root: Locator, w: Walk, c: Card) => root.locator(`[data-testid="org-thread"][data-thread-id="${threadId(w, c)}"]:not([data-copy])`)

/** The card `c` in the middle of his view, under Needs you. */
async function bring(view: Locator, w: Walk, c: Card): Promise<Locator> {
  const it = cardIn(group(view, 'needs'), w, c)
  await expect(it).toHaveCount(1, { timeout: 15_000 })
  const show = it.getByTestId('org-thread-show')
  if (await show.count()) await show.first().click()
  await it.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  return it
}
const cardField = (it: Locator) => it.locator('.org-thread-follow.is-card-field textarea, .ask-card > .ask-card-answer textarea, [data-testid$="popped-input"], [data-testid$="follow-input"]').filter({ visible: true }).last()
async function typeAndSend(field: Locator, words: string): Promise<void> {
  await field.click()
  await field.pressSequentially(words, { delay: 5 })
  await field.press('Enter')
}
/** It greyed where it stands, and after "Clear all greyed", his pointer still on it, it is no more under Needs you. */
async function clears(page: Page, view: Locator, w: Walk, c: Card, it: Locator): Promise<void> {
  const label = it.getByTestId('thread-ack-stay-label').first()
  await expect(label, 'greyed in its place').toBeVisible({ timeout: 15_000 })
  await page.clock.runFor(PAST_OWN_WRITE)
  await expect(cardIn(group(view, 'needs'), w, c), 'in its place while it is greyed').toHaveCount(1)
  await shot(view, `${c}-greyed-${w.width}`)
  const clear = it.getByTestId('thread-ack-stay-clear').first()
  await clear.scrollIntoViewIfNeeded()
  await clear.click()
  await expect(cardIn(group(view, 'needs'), w, c), 'no card he sent on under Needs you').toHaveCount(0, { timeout: 15_000 })
  await shot(view, `${c}-cleared-${w.width}`)
}
async function underWorking(view: Locator, w: Walk, c: Card): Promise<void> {
  const head = group(view, 'working').getByTestId('org-thread-group-head')
  await expect(head).toBeVisible({ timeout: 15_000 })
  if ((await head.getAttribute('aria-expanded')) === 'false') await head.click()
  await expect(cardIn(group(view, 'working'), w, c)).toHaveCount(1, { timeout: 15_000 })
}

for (const w of WIDTHS) {
  test(`at ${w.width} px a card he sent on leaves Needs you: his Send in its field, from a message's Reply, from another tab, his Acknowledge`, async ({ page, context }) => {
    const view = await openList(page, w)

    await test.step('his Send in the card\'s own field', async () => {
      const it = await bring(view, w, 'foot')
      await typeAndSend(cardField(it), 'Saturday, after the rain')
      await clears(page, view, w, 'foot', it)
      await underWorking(view, w, 'foot')
    })
    await test.step('his Send from a message\'s Reply', async () => {
      const it = await bring(view, w, 'reply')
      await it.getByTestId('org-thread-box-reply').first().click()
      await typeAndSend(it.getByTestId('org-thread-box-reply-field').locator('textarea').last(), 'And the lower branches?')
      await clears(page, view, w, 'reply', it)
      await underWorking(view, w, 'reply')
    })
    await test.step('his Send from another tab, his pointer resting on the card here', async () => {
      const it = await bring(view, w, 'tab')
      const tab = await context.newPage()
      const there = await openList(tab, w)
      const same = await bring(there, w, 'tab')
      if (w.width > 640) await it.getByText('Step 3:').first().hover()
      await typeAndSend(cardField(same), 'Use the old tap')
      // The page here has read it: the card shows his words, or has left already.
      await expect.poll(async () => (await it.count()) === 0 || (await it.getByText('Use the old tap').count()) > 0, { timeout: 20_000 }).toBe(true)
      // He reads this page beside the other one: the card stands where he sees it, whatever he presses in the list, till he
      // leaves the page (turn-groups.ts). It is in its own group as he comes back.
      await cardIn(view, w, 'rest').evaluate((el) => {
        for (const type of ['pointerdown', 'pointerup']) el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, isPrimary: true }))
      })
      await expect(cardIn(group(view, 'needs'), w, 'tab'), 'where he sees it while he is on the page').toHaveCount(1)
      await expect.poll(async () => {
        await awayAndBack(page)
        return cardIn(group(view, 'needs'), w, 'tab').count()
      }, { timeout: 40_000, intervals: [1_000], message: 'gone from Needs you as he comes back to the page he sent nothing from' }).toBe(0)
      await tab.close()
      await underWorking(view, w, 'tab')
    })
    await test.step('his Acknowledge', async () => {
      const it = await bring(view, w, 'ack')
      await it.locator('[data-testid="org-thread-ack-all"], [data-testid="org-thread-entry-ack"], [data-testid="org-thread-ack"]').filter({ visible: true }).first().click()
      await clears(page, view, w, 'ack', it)
    })
    await expect(cardIn(group(view, 'needs'), w, 'rest'), 'a card he did nothing to stays').toHaveCount(1)
  })
}
