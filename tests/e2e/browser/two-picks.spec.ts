/**
 * What a card says he chose is one truth: at his press and once the page is drawn anew. Two options ticked and sent are a choice
 * of both, each marked; the label of one typed whole is that choice; a label over a line of his is his words. The task's own
 * question and a decision of the thread, in List and By conversation. The page's own presses, a real server, invented garden words.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { LIGHT_RUN } from './light-run'
import { pinPageFlags } from './page-flags'
import { saidCards, toView } from './said-once-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { PROD } from './thread-leave-stay-helpers'
import { chatForThread, nodeSays, removeTask, send, startNode } from './thread-reply-card-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const OUT = process.env.TWO_PICKS_STILLS ?? 'test-results/two-picks'
const FLAGS = [...PROD, 'ask_threads', 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response', 'threads_answer_before_ask', 'threads_ack_clear', 'threads_ack_every_card', 'threads_kept_by_walnut', 'threads_reply_said']
const SIZES = [[1568, 995], [390, 844]] as const
const KIND = { user_kind: 'spending', user_kind_why: 'the trees use up more of the garden supplies' }
const TREES = ['The oak', 'The pine', 'The larch']
type Reply = { kind: string; ask?: string; acted?: { how?: string; pick?: { label: string } } }
type Row = { id: string; closed?: unknown; heldAsk?: unknown; state: string; opener?: { replies?: Reply[] }; messages: Array<{ replies?: Reply[] }> }

/** `own`: a decision of the thread, else the question of the task's report. `stored`: what the question keeps. */
const CASES = {
  ticked: { own: false, ask: 'Which trees go by the gate', words: '', stored: ['choice', 'The oak, The pine'], word: 'Chose The oak, The pine', marked: ['The oak', 'The pine'] },
  typed: { own: true, ask: 'Which tree goes by the pond', words: 'The oak', stored: ['choice', 'The oak'], word: 'Chose The oak', marked: ['The oak'] },
  // Words he typed beside his ticks go with them, and stand where he typed them from his send on.
  noted: { own: false, ask: 'Which trees go by the wall', words: 'Only if the soil is deep', stored: ['choice', 'The oak, The pine'], word: 'Chose The oak, The pine', marked: ['The oak', 'The pine'] },
  // A sentence he writes at the foot of the Request after his pick is no other answer to the question.
  after: { own: true, ask: 'Which tree goes by the path', words: 'The oak', then: 'Leave room for a bench beside it.', stored: ['choice', 'The oak'], word: 'Chose The oak', marked: ['The oak'] },
  // A yes or no has no options on the card's row, only in the question's own form.
  yes: { own: false, kind: 'yes_no', ask: 'Does the hedge go by the road', words: 'yes', stored: ['choice', 'Yes'], word: 'Chose Yes', marked: ['Yes'] },
  over: { own: true, ask: 'Which tree goes by the shed', words: 'The oak\nis too dark there', stored: ['reply', ''], word: 'Replied', marked: [] },
} as const

const made: string[] = []
let release: RestoreServerFlags | undefined
test.beforeAll(async ({ request }) => {
  if (PORT === 3456) throw new Error('never production')
  const { walnutHome } = await discoverBrowserFixture(PORT)
  release = await holdServerFlags(request, walnutHome, { ...LIVE_THREADS_FLAGS, ...Object.fromEntries(FLAGS.map((k) => [k, true])) })
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of made.reverse()) await removeTask(request, id) })

async function start(page: Page, request: APIRequestContext, w: number, h: number, how: keyof typeof CASES, from: string) {
  const x = CASES[how], ask = `${x.ask}, ${w} ${from}?`
  const task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Plant the trees ${w} ${how} ${from}`, project: `Trees ${STAMP}`, source: 'local' })).task.id
  made.push(task)
  const sid = await startNode(request, task)
  await send(request, 'patch', `/api/tasks/${task}`, { threads_on: true, threads_only: true })
  await page.setViewportSize({ width: w, height: h })
  await isolateUiPrefs(page); await pinPageFlags(page, FLAGS, []); await seedColumns(page, [sid]); await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`), pane = panel.getByTestId('threads-only-view')
  const { fixtureRoot } = await discoverBrowserFixture(PORT), his = chatForThread(fixtureRoot, `Is the soil ready for ${how}?`), composer = panel.locator('.chat-input-textarea').last()
  await composer.fill(his.message); await composer.press('Enter')
  const id = await his.take(request, task, `Soil ${how} ${STAMP}`)
  const rows = async (): Promise<Row[]> => ((await (await request.get(`/api/v1/tasks/${task}/threads`)).json()) as { threads: Row[] }).threads.filter((t) => !t.closed)
  const why = 'The oak gives shade, and the pine keeps the wind off.'
  if (x.own) await nodeSays(request, task, id, { state: 'needs', ask, reply: `${ask} ${why}`, options: TREES, ...KIND })
  else {
    await nodeSays(request, task, id, { state: 'answered', reply: 'The soil is ready.' })
    await expect(async () => {
      const res = await request.put(`/api/v1/tasks/${task}/report`, { data: { state: 'needs', ask, ask_more: why, ...('kind' in x ? { ask_kind: x.kind } : { ask_kind: 'multi', ask_options: TREES }), ...KIND }, headers: { 'x-walnut-caller-sid': sid } })
      expect(res.ok(), await res.text()).toBe(true)
    }).toPass({ timeout: 90_000 })
  }
  await expect.poll(async () => (await rows()).some((t) => t.id === id && (x.own ? t.state === 'needs' : !!t.heldAsk)), { timeout: 60_000, message: 'the card asks it' }).toBe(true)
  const stored = async () => { const t = (await rows()).find((r) => r.id === id)!; return [t.opener, ...t.messages].flatMap((m) => m?.replies ?? []).filter((r) => r.kind === 'ask').map((r) => [r.acted?.how ?? 'waits', r.acted?.pick?.label ?? '']) }
  return { id, pane, stored }
}

/** What says his answer on the card. On the lighter one a decision of the thread has no word for it: the option he chose is marked, or his own words stand under it. */
const said = (x: (typeof CASES)[keyof typeof CASES]): string => (!LIGHT_RUN || !x.own ? x.word : x.marked.length ? x.marked[0]! : x.words.split('\n')[1]!)

for (const [w, h] of SIZES) for (const from of ['list', 'conversation'] as const) for (const how of Object.keys(CASES) as Array<keyof typeof CASES>) {
  test(`${how} in ${from}: the card says and marks the same at his press and drawn anew: ${w}`, async ({ page, request }) => {
    test.setTimeout(300_000)
    const x = CASES[how], c = await start(page, request, w, h, how, from)
    await toView(c.pane, from)
    const card = saidCards(c.pane, c.id, from).filter({ hasText: x.ask }).first(), box = card.locator('[data-decision-box]').last()
    await expect(box).toContainText('keeps the wind off', { timeout: 60_000 })
    await box.scrollIntoViewIfNeeded()
    if (!x.own && !('kind' in x)) {
      if (x.words) await box.locator('textarea').first().fill(x.words)
      for (const t of x.marked) await box.getByTestId('org-answer-check').filter({ hasText: t }).click()
      await page.screenshot({ path: `${OUT}/${w}-${from}-${how}-ticked.png` })
      await box.getByTestId('org-answer-send-picked').click()
    } else { const field = box.locator('textarea').first(); await field.fill(x.words); await field.press('Enter') }
    const then = 'then' in x ? x.then : how === 'noted' ? x.words : ''
    if ('then' in x) {
      await expect(card, 'his choice first').toContainText(said(x), { timeout: 30_000 })
      await expect(card.locator('[data-chosen="true"]'), 'and marked').toHaveCount(x.marked.length)
      const foot = card.locator('textarea:not([aria-disabled="true"]):not([disabled])').filter({ visible: true })
      if (!await foot.count()) await card.getByText('Reply', { exact: true }).filter({ visible: true }).last().click()
      await foot.last().fill(x.then); await foot.last().press('Enter')
      await expect(card.getByText(x.then).filter({ visible: true }).first()).toBeVisible({ timeout: 30_000 })
    }
    const look = async (when: string) => {
      // At his press the view he answered in alone: another one is drawn anew from what is stored.
      for (const view of when === 'pressed' ? [from] : (['list', 'conversation'] as const)) {
        if (when === 'anew') await toView(c.pane, view)
        const cards = saidCards(c.pane, c.id, view).filter({ visible: true }), at = cards.filter({ hasText: x.ask }).first()
        // Drawn anew what he answered is folded, step by step: its group, the card, the Request, and the one line of what is handled in it.
        const shut = [
          c.pane.getByRole('button', { name: /^WIP( ?\d+)?$|WIP and Done$|^Done/, expanded: false }), cards.getByText(/^Show$/),
          cards.getByTestId('org-request-read'), cards.getByTestId('org-thread-handled'), cards.getByTestId('thread-time-line'), cards.getByTestId('thread-time-handled-key'), cards.getByText('Expand all'), cards.locator('button[aria-expanded="false"]:not([aria-haspopup])').filter({ hasText: x.ask }),
          // In the list the title is his to rename; here it opens the card.
          ...(view === 'conversation' ? [cards.getByRole('button', { name: new RegExp(`^Soil ${how}`), expanded: false })] : []),
        ]
        const option = at.getByTestId('org-answer-option').first()
        if (when === 'anew') await expect(async () => {
          if (await option.isVisible()) return
          for (const key of shut) { const k = key.first(); if (await k.isVisible() && await k.getAttribute('aria-expanded') !== 'true') { await k.click(); break } }
          await expect(option).toBeVisible({ timeout: 2_000 })
        }).toPass({ timeout: 60_000 })
        await expect(at, `${view}, ${when}`).toContainText(said(x), { timeout: 30_000 })
        await at.scrollIntoViewIfNeeded()
        for (const theme of ['light', 'dark'] as const) {
          await page.emulateMedia({ colorScheme: theme })
          await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
          // The colours fade from one theme to the other: shot in between, a light page has black rows.
          await page.waitForTimeout(700)
          await page.screenshot({ path: `${OUT}/${w}-${from}-${how}-${when}-${view}-${theme}.png`, animations: 'disabled' })
        }
        const text = (await at.innerText()).replace(/\s+/g, ' ')
        if (then) expect(text, `${view}, ${when}: his own words`).toContain(then)
        if (x.stored[0] === 'reply') expect(text, `${view}, ${when}`).not.toContain('Chose')
        // At his press the ticks stay as he set them; drawn anew, each option he chose is marked.
        const marked = at.locator('[data-chosen="true"], .org-answer-check.is-on')
        await expect(marked, `${view}, ${when}: marked`).toHaveCount(x.marked.length)
        for (const [i, m] of x.marked.entries()) await expect(marked.nth(i)).toContainText(m)
      }
    }
    await look('pressed')
    await expect.poll(c.stored, { timeout: 60_000 }).toEqual([[...x.stored]])
    await page.reload()
    await expect(c.pane.getByTestId('org-threads-view-list')).toBeVisible({ timeout: 60_000 })
    await look('anew')
  })
}
