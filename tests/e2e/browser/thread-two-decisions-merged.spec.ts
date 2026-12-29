/**
 * Two cards that each ask him a decision become one: the card draws both, each with its question and its choices, for a decision he
 * has not made leaves him by his own answer alone. He answers the older: it greys where it stands, the newer waits on, nothing
 * moves, and the page drawn anew says what he chose (2026-12-27, a tester: only the newer was drawn, and the older came up after he
 * had answered that one and loaded the page again). Two pairs: cards of his own requests, the older one answered beside since it
 * asked; and cards the agent opened, both waiting. Real server, real keys, invented garden words.
 */
import { expect, test, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, startNode, writeLeadThreads } from './thread-reply-card-helpers'
import { PROD } from './thread-leave-stay-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response', 'threads_answer_before_ask', 'threads_ack_clear', 'threads_organize', 'threads_ack_every_card', 'threads_sweep']
const SERVER_ON = Object.fromEntries(['threads_kept_by_walnut', 'threads_card_stream', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_box_input', 'threads_card_boxes', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_ack_stays', 'threads_reply_said', 'threads_request_response', 'threads_choice_reads_box', 'threads_answer_before_ask'].map((k) => [k, true]))
const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const SIZES = [[1568, 995], [390, 844]] as const
const PAIRS = ['his', 'node'] as const
type Pair = typeof PAIRS[number]
const OLDER = { q: (p: Pair) => (p === 'his' ? 'Larch or oak for the raised bed?' : 'Gravel or bark for the path?'), options: (p: Pair) => (p === 'his' ? ['Larch', 'Oak'] : ['Gravel', 'Bark']), more: 'The second one lasts longer and costs a little more.' }
const NEWER = { q: (p: Pair) => (p === 'his' ? 'Shall the pump run through the night?' : 'Which net goes over the ferns?'), options: (p: Pair) => (p === 'his' ? ['Let it run', 'Stop it at ten'] : ['The green net', 'The black net']), more: 'Nothing else waits on this, so either is fine today.' }
const idOf = (s: number, p: Pair, newer: boolean) => `th-0000c5${s}${PAIRS.indexOf(p)}${newer ? 1 : 0}0`

/** One card of a pair as the store keeps it. */
const cardOf = (id: string, pair: Pair, newer: boolean) => {
  const { q, options, more } = newer ? NEWER : OLDER, kept = pair === 'his' && !newer, t = newer ? 15 : 25, ask = q(pair), askId = `ask-${id.slice(3)}`
  const choices = options(pair).map((label, i) => ({ id: `o${i + 1}`, label }))
  const r = { name: 'A1', id: `rp-${id.slice(3)}1`, at: at(t), filedAt: at(t), placed: true, kind: 'ask', from: 'ask', text: more, ask, askId, options: options(pair), choices, ...(kept ? { undecided: true, keptOpen: at(t - 4) } : {}) }
  const answer = { name: 'A2', id: `rp-${id.slice(3)}2`, at: at(t - 4), filedAt: at(t - 4), placed: true, kind: 'answer', from: 'answer', text: 'The soil came this morning.', acted: { at: at(t - 5), how: 'ack' } }
  return {
    id, title: `${newer ? 'Second' : 'First'} ${pair} card ${id.slice(-4)} ${STAMP}`, titled: true, createdAt: at(t + 5), updatedAt: at(kept ? t - 4 : t), askId, needsAt: at(t), latest: 'The garden this week',
    ...(kept ? { state: 'answered', reply: answer.text, replyAt: answer.at } : { state: 'needs', ask, reply: more, replyAt: at(t), options: choices, user_kind: 'user_own', user_kind_why: 'Only the user knows what he likes there' }),
    ...(pair === 'his' ? { messages: [{ id: `tm-${id.slice(3)}1`, at: at(t + 5), text: newer ? 'how is the pump doing' : 'how far is the raised bed', via: 'chat', req: newer ? 2 : 1, round: 'A', readsNothing: true, replies: kept ? [r, answer] : [r] }] }
      : { opener: { text: more, at: at(t), from: 'node', id: `rp-${id.slice(3)}0`, req: newer ? 4 : 3, round: 'A', replies: [r] }, messages: [] }),
  }
}
const leads = new Map<number, string>(), tasks = new Map<number, string>(), made: string[] = []
let release: RestoreServerFlags | undefined
test.describe.configure({ mode: 'parallel' })
test.beforeAll(async ({ request }) => {
  if (PORT === 3456) throw new Error('never production')
  const { walnutHome } = await discoverBrowserFixture(PORT)
  release = await holdServerFlags(request, walnutHome, SERVER_ON)
  for (const [s] of SIZES.entries()) {
    const project = `Beds ${s} ${STAMP}`
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Lay out the beds', project, source: 'local' })).task.id)
    const task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(task)
    writeLeadThreads(walnutHome, task, PAIRS.flatMap((p) => [cardOf(idOf(s, p, false), p, false), cardOf(idOf(s, p, true), p, true)]))
    tasks.set(s, task)
    leads.set(s, await startNode(request, task))
    await send(request, 'patch', `/api/tasks/${task}`, { threads_only: true })
  }
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of [...made].reverse()) await removeTask(request, id) })

const shot = async (page: Page, name: string) => { if (process.env.MY_OUT) await page.screenshot({ path: `${process.env.MY_OUT}/${name}.png` }) }

for (const [s, [w, h]] of SIZES.entries()) test(`two decisions on one merged card, each answered where it stands, ${w}`, async ({ page, request }) => {
  test.setTimeout(180_000)
  const sid = leads.get(s)!, task = tasks.get(s)!
  // The card that stays: the one in needs, else the older (thread-merge-way.ts).
  const kept = (p: Pair) => idOf(s, p, p === 'his')
  await page.setViewportSize({ width: w, height: h })
  await isolateUiPrefs(page)
  await pinPageFlags(page, PAGE_ON, [])
  await seedColumns(page, [sid])
  await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view')
  const card = (p: Pair) => pane.locator(`[data-testid="org-thread"][data-thread-id="${kept(p)}"]:not([data-copy])`)
  await expect(pane.getByTestId('org-thread').first()).toBeVisible({ timeout: 60_000 })
  await pane.getByTestId('org-threads-view-list').click()
  /** The choices of a question on its card: the row that holds its first option. */
  const row = (p: Pair, of: typeof OLDER) => card(p).getByTestId('org-thread-options').filter({ hasText: of.options(p)[0]! })
  const key = (p: Pair, of: typeof OLDER, i: number) => row(p, of).getByRole('button', { name: of.options(p)[i]! })
  const asks = async (p: Pair, of: typeof OLDER) => {
    await expect(card(p).getByText(of.q(p), { exact: true }).filter({ visible: true }), `${p}: ${of.q(p)} once`).toHaveCount(1)
    await expect(row(p, of), `${p}: its choices once`).toHaveCount(1)
    for (const i of [0, 1]) await expect(key(p, of, i), `${p}: ${of.options(p)[i]}`).toBeEnabled()
  }

  await test.step('merged while he looks: each question is there, with its choices', async () => {
    for (const p of PAIRS) {
      const from = idOf(s, p, p === 'node')
      await send(request, 'patch', `/api/v1/tasks/${task}/threads/${from}`, { merge_into: kept(p), ...(p === 'node' ? { decision: 'same' } : {}) })
    }
    for (const p of PAIRS) {
      await expect(pane.locator(`[data-testid="org-thread"][data-thread-id="${idOf(s, p, p === 'node')}"]:not(.is-merged)`)).toHaveCount(0, { timeout: 30_000 })
      for (const of of [OLDER, NEWER]) await asks(p, of)
      await expect(card(p).getByTestId('org-thread-state').first()).toHaveText('Needs you')
      await card(p).evaluate((el) => el.scrollIntoView({ block: 'start' }))
      await shot(page, `${w}-${p}-1-merged`)
    }
  })

  const anew = async () => {
    await page.reload()
    await expect(pane.getByTestId('org-threads-view-list')).toBeVisible({ timeout: 60_000 })
    for (const p of PAIRS) await expect(card(p)).toBeVisible({ timeout: 60_000 })
  }
  // Loaded after the merge: the line "merged in by you" under the title is then on the merge's own row at the foot, and is no part of this.
  await test.step('loaded again, both are asked still', async () => {
    await anew()
    for (const p of PAIRS) for (const of of [OLDER, NEWER]) await asks(p, of)
  })

  for (const p of PAIRS) await test.step(`${p}: he answers the older, it greys in place and nothing moves`, async () => {
    await key(p, OLDER, 1).scrollIntoViewIfNeeded()
    await page.mouse.move(5, 5)
    // Every frame from before his press on: where each card, message and option stands against the card.
    await pane.evaluate((root, id) => {
      const el = root.querySelector(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)!, seen = new Map<string, string>(), w = window as unknown as { placesSeen: Map<string, string> }
      const look = () => {
        const top = el.getBoundingClientRect().top
        const places = [el, ...el.querySelectorAll('[data-testid="org-thread-entry"], [data-testid="org-thread-options"] button, [data-decision-box]')].map((e) => { const r = e.getBoundingClientRect(); return `${Math.round((r.top - top) * 2) / 2}+${Math.round(r.height * 2) / 2}` }).join(' ')
        if (!seen.has(places)) seen.set(places, (el as HTMLElement).innerText.replace(/\s+/g, ' '))
        if (w.placesSeen === seen) requestAnimationFrame(look)
      }
      w.placesSeen = seen
      look()
    }, kept(p))
    await key(p, OLDER, 1).click({ timeout: 15_000 })
    await expect(row(p, OLDER).locator('[data-chosen="true"]')).toContainText(OLDER.options(p)[1]!)
    const stored = async () => {
      const t = ((await (await request.get(`/api/v1/tasks/${task}/threads`)).json()) as { threads: Array<{ id: string; opener?: unknown; messages: unknown[] }> }).threads.find((x) => x.id === kept(p))!
      return ([t.opener, ...t.messages] as Array<{ replies?: Array<{ ask?: string; acted?: { pick?: { label: string } } }> } | undefined>).flatMap((m) => m?.replies ?? []).filter((r) => r.ask).map((r) => [r.ask, r.acted?.pick?.label ?? null]).sort()
    }
    await expect.poll(stored, { timeout: 30_000 }).toEqual([[OLDER.q(p), OLDER.options(p)[1]], [NEWER.q(p), null]].sort())
    // The other option is his to pick instead from here on (decision-stays.spec.ts), so what he picked says it is answered.
    await expect(key(p, OLDER, 1), 'his pick stands').toHaveAttribute('data-chosen', 'true')
    await asks(p, NEWER)
    await expect(card(p).getByTestId('org-thread-state').first(), 'the other still waits').toHaveText('Needs you')
    await shot(page, `${w}-${p}-2-answered`)
    const seen = await page.evaluate(() => { const v = window as unknown as { placesSeen?: Map<string, string> }, all = [...v.placesSeen!]; delete v.placesSeen; return all })
    expect(seen, 'one place all along').toHaveLength(1)
  })

  await test.step('the page drawn anew: the newer waits with its choices, the older says what he chose', async () => {
    await anew()
    for (const p of PAIRS) {
      await asks(p, NEWER)
      // A Request he is done with is one line by now: opened, it says all.
      const all = card(p).getByRole('button', { name: 'Expand all' })
      if (await all.isVisible()) await all.click()
      else await card(p).getByText(OLDER.more.slice(0, 20)).filter({ visible: true }).first().click()
      await expect(card(p).getByText(OLDER.q(p), { exact: true }).filter({ visible: true }), `${p}: the older is there`).toHaveCount(1)
      await expect(card(p)).toContainText(`Chose ${OLDER.options(p)[1]}`)
      await card(p).evaluate((el) => el.scrollIntoView({ block: 'start' }))
      await shot(page, `${w}-${p}-3-anew`)
    }
    // And the newer one is answered as ever.
    await key('his', NEWER, 0).click({ timeout: 15_000 })
    await expect(row('his', NEWER).locator('[data-chosen="true"]')).toContainText(NEWER.options('his')[0]!)
  })
})
