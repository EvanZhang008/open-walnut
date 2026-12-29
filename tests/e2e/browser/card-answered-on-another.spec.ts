/**
 * Two cards ask one decision and he picks on one of them. The other is over with it: the server says Done, everything on it is
 * acknowledged, and it draws no Acknowledge, while he looks and drawn anew. Such a card has no done time of its own, which is
 * all the card's key asked for (2026-12-27; the phone had the same, OrgThreadsView.swift doneAndRead). In the List and By thread, wide and at a
 * phone's width. Made-up threads only. Stills: LOOK_SHOTS.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { T, cleanLook, seedLook, shot, type Look } from './thread-look-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at, openRest } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = [...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view']
const HERE = 'th-0fa000000001', THERE = 'th-0fa000000002'
// One decision by its id: the same words under another id are another decision, and wait on.
const ASK = 'ask-0fa1', Q = 'Wire or willow for the low fence?', CHOICES = ['Wire', 'Willow'], CAME = 'The bean posts came today.'
let look: Look | undefined, release: RestoreServerFlags | undefined

function threads(now: number): object[] {
  const ago = (min: number) => new Date(now - min * 60_000).toISOString()
  const card = (id: string, n: number, title: string, min: number, why: string, more: object, left: object = {}, then: object[] = []) => ({
    id, title, titled: true, createdAt: ago(min), messages: [], watched: { by: 'human', at: ago(250) }, description: `${title}, settled before the frost.`, reply: why, replyAt: ago(min), updatedAt: ago(min),
    opener: { from: 'node', text: why, at: ago(min), req: n, round: 'A', id: `rp-0fa0000000${n}0`, replies: [{ id: `rp-0fa0000000${n}1`, name: 'A1', kind: 'ask', from: 'ask', text: why, ask: Q, askId: ASK, options: CHOICES, at: ago(min), filedAt: ago(min), ...left }, ...then] }, ...more,
  })
  return [
    card(HERE, 1, 'The low fence', 8, 'Wire is quick to set, and willow is kinder to the eye.', { state: 'needs', ask: Q, askId: ASK, needsAt: ago(8), options: CHOICES.map((label, i) => ({ id: `o${i + 1}`, label })) }),
    // Asked first, then plain words he has read: its question stands open on a card whose result is in.
    card(THERE, 2, 'The bean rows', 30, 'The beans climb on either, and the posts are in.', { state: 'answered', reply: CAME, replyAt: ago(20), updatedAt: ago(20) }, { undecided: true, keptOpen: ago(20) },
      [{ id: 'rp-0fa000000022', name: 'A2', kind: 'answer', from: 'summary', text: CAME, at: ago(20), filedAt: ago(20), acted: { how: 'ack', at: ago(10) } }]),
  ]
}

interface Kept { id: string; doneAt?: string; status5?: { thread: string; messages: Record<string, string> } }
const served = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/v1/tasks/${look!.lead}/threads?rows=whole&limit=200`)).json()) as { threads: Kept[] }).threads.find((t) => t.id === id)!
const cardOf = (page: Page, id: string) => at(page, 'org-thread').and(page.locator(`[data-thread-id="${id}"]:not([data-copy])`))

test.afterEach(async ({ request }) => { await release?.(request); release = undefined; await cleanLook(request, look); look = undefined })

for (const width of [1568, 390] as const) for (const view of ['list', 'thread'] as const) test(`${width}, ${view}: a card whose question he answered on another card has no Acknowledge`, async ({ page, request }) => {
  test.setTimeout(180_000)
  look = await seedLook(request, 'One decision, two cards', `${STAMP}${width}${view}`, (() => threads(Date.now())) as never)
  release = await holdServerFlags(request, (await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))).walnutHome, { ...TIME_SERVER_ON, ...LIVE_THREADS_FLAGS, threads_ack_clear: true, threads_reply_is_card: true })
  await preparePage(page, { width: 1568, height: 1100, theme: 'light' }, FLAGS)
  const enter = async () => {
    await openLead(page, look!.project, T.beds[38]!)
    if (width < 500) await page.setViewportSize({ width, height: 844 })
    if (view === 'thread') { await at(page, 'org-threads-view-time').click(); await at(page, 'org-threads-time-thread').click() }
    await framesDrawn(page, 8)
  }
  await enter()
  const here = cardOf(page, HERE), there = cardOf(page, THERE)
  await expect(there.getByTestId('org-answer-option').first()).toBeVisible()
  await there.scrollIntoViewIfNeeded()
  await framesDrawn(page, 8)
  await shot(page, there, `${view}-${width}-1-asks`)

  await here.getByRole('button', { name: /Wire/ }).or(here.getByTestId('org-answer-option').filter({ hasText: 'Wire' })).first().click()
  const choose = here.getByRole('button', { name: /^Choose/ }).filter({ visible: true })
  if (await choose.count()) await choose.first().click()
  await expect.poll(async () => (await served(request, THERE)).status5?.thread).toBe('done')
  const kept = await served(request, THERE)
  expect(kept.doneAt, 'it has no done time of its own').toBeUndefined()
  expect(Object.values(kept.status5!.messages).filter((s) => s !== 'acknowledged')).toEqual([])

  const noKey = async (name: string) => {
    // It goes from Needs you to Done, whose group (in By thread, the line at the end) starts shut and holds it as one line.
    const line = page.locator(`.org-thread-folded[data-thread-id="${THERE}"]`), done = at(page, 'org-thread-group').and(page.locator('[data-group="finished"]')).getByTestId('org-thread-group-head')
    await expect(async () => {
      if (!(await there.count())) {
        if (!(await line.count())) { if (view === 'thread') await openRest(page); else if (await done.getAttribute('aria-expanded', { timeout: 1000 }) === 'false') await done.click({ timeout: 2000 }) }
        await line.getByTestId('org-thread-show').click({ timeout: 2000 })
      }
      await there.scrollIntoViewIfNeeded({ timeout: 2000 })
      await framesDrawn(page, 8)
      await expect(there.getByTestId('org-thread-head')).toBeInViewport({ timeout: 1000 })
    }).toPass({ timeout: 60_000 })
    await shot(page, there, `${view}-${width}-${name}`)
    await expect(there.getByTestId('org-thread-state').first()).toContainText('Done')
    // Its key, with or without a count: never the line "Acknowledged" that what he is through with is folded in, which is a button too.
    await expect(there.getByRole('button', { name: /^Acknowledge(?!d)/ }).filter({ visible: true })).toHaveCount(0)
  }
  await noKey('2-after-his-pick')
  // The page keeps the view he chose, and the way in reads the List.
  if (view === 'thread') await at(page, 'org-threads-view-list').click()
  await page.reload()
  await page.setViewportSize({ width: 1568, height: 1100 })
  await enter()
  await noKey('3-drawn-anew')
})
