/**
 * Every thread card starts with its name and one line under it (experiment
 * threads_conversation_status; web/src/components/org/thread-tldr.ts headTldrOf, questionRepeatsHead).
 * 2026-12-18, the user: a title and the line under it on each card, always. His card was a thread a
 * task below opened, waiting on his decision, its title its ask: the head drew the title and no line,
 * its decision box drew the title again as its question, and its first box read "Needs you" glued to
 * "<task> opened this".
 *
 * On the Threads page (a lead's own card and a thread of its task below) and on a task's own Threads
 * tab beside its chat (its own cards and one of its task below), each card of his shape (title = ask, a long opener, a long summary) and one with
 * its own `latest`:
 * and threads he opened (his first message: with its own latest, with a summary, with neither):
 *  1. its head draws the title and a line that is not empty and not the title (`latest` when it has one);
 *  2. the title's words are drawn once on the card, his own message bubble aside (the decision box asks
 *     nothing the head says);
 *  3. every conversation status word has room after it before the words beside it.
 * The chat card is covered by tests/web/card-headline-guard.test.ts. Invented garden data.
 *
 * HEADLINE_SHOTS names where the stills go (headline/<HEADLINE_LABEL>.png, 1440 wide); each is taken
 * before the checks, so a build without the fix still leaves its "before" picture.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Berry garden ${STAMP}`
const SHOTS = process.env.HEADLINE_SHOTS ?? 'test-results/headline'
const LABEL = process.env.HEADLINE_LABEL ?? 'after'
/** Production's switches with every experiment on, as his Settings hold them. */
const FLAGS = [
  'every_experiment', 'threads_conversation_status', 'threads_ack_stays', 'threads_box_input', 'threads_card_boxes', 'threads_card_full', 'threads_card_whole',
  'threads_decision_one_card', 'threads_fold_by_state', 'threads_layers', 'threads_modes', 'threads_one_card', 'threads_one_matter', 'threads_pop_up',
  'threads_reply_is_card', 'threads_reply_tag', 'threads_ack_every_card',
]
const ON = Object.fromEntries(FLAGS.map((f) => [f, true]))
// own, latest, below: task-opened, waiting on his decision; his*: threads he opened (his first message), with latest, with a summary, with neither.
const T = { own: 'th-00000000e101', latest: 'th-00000000e102', below: 'th-00000000e103', hisLatest: 'th-00000000e104', hisSummary: 'th-00000000e105', hisBare: 'th-00000000e106' }
/** The same threads on the task whose own Threads tab is checked. */
const T2 = { own: 'th-00000000e201', latest: 'th-00000000e202', below: 'th-00000000e203', hisLatest: 'th-00000000e204', hisSummary: 'th-00000000e205', hisBare: 'th-00000000e206' }
/** Threads he opened: titled with his question, his message saying more after it. */
const HIS = {
  latest: { title: `Do the tomato seedlings need more light ${STAMP}?`, more: 'They look leggy on the kitchen sill.', latest: 'Moved them under the grow lamp' },
  summary: { title: `When do the leeks go out ${STAMP}?`, more: 'The tray is full.', reply: 'Plant the leeks out in early May, once they are pencil thick. Water them in well.' },
  bare: { title: `Is the hose by the shed still split ${STAMP}?`, more: 'It sprayed the path on Sunday.' },
}
const ASK = `Should we net the strawberry bed before the blackbirds find it ${STAMP}?`
const OPENER = 'The strawberries on the south bed are turning red, and the blackbirds came twice this week to look at them. '.repeat(3)
  + 'Last June they took about half the crop in four days, so a net needs to go on before the first ripe ones.'
const SUMMARY = 'Two nets fit the bed: a fine 2 cm mesh at 18 euros that also keeps the thrushes off, and a coarse 5 cm one at 9 euros. '
  + 'The fine one is easier to lift for picking and lasts about five seasons. '.repeat(2) + 'I recommend the fine one.'
const LATEST = 'Waiting on your pick of the strawberry net'
const made: string[] = []
const ids = { lead: '', below: '', task: '', taskBelow: '', sid: '' }
let releaseServer: RestoreServerFlags | undefined

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, ON)
  // A project has a lead only once it holds work (org-store.ts resolve): one task in it first.
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Weed the paths ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  ids.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  ids.below = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Strawberry crew ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: ids.lead })).task.id
  made.push(ids.below)
  // The task whose own Threads tab is checked beside its chat: a plain task and a task below it, as task-threads-groups.spec.ts has them.
  ids.task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Berry beds ${STAMP}`, project: `Berry beds ${STAMP}`, source: 'local' })).task.id
  made.push(ids.task)
  ids.taskBelow = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Blueberry crew ${STAMP}`, project: `Berry beds ${STAMP}`, source: 'local', parent_task_id: ids.task })).task.id
  made.push(ids.taskBelow)
  for (const id of [ids.lead, ids.below, ids.task, ids.taskBelow]) await send(request, 'patch', `/api/tasks/${id}`, { threads_on: true })
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  // His shape: a thread the task opened, waiting on his decision, its title its ask, a long opener and a long summary.
  const shape = (id: string, title: string, min: number, extra: Record<string, unknown> = {}) => ({
    id, title, titled: true, state: 'needs', ask: title, createdAt: at(min + 10), updatedAt: at(min), needsAt: at(min), reply: SUMMARY, replyAt: at(min),
    opener: { text: OPENER, at: at(min + 10), from: 'node', by: 'agent' }, messages: [], user_kind: 'user_own', user_kind_why: 'It spends his own money.', ...extra,
  })
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  for (const [own, below, x] of [[ids.lead, ids.below, T], [ids.task, ids.taskBelow, T2]] as const) {
    const his = (id: string, h: { title: string; more: string; reply?: string; latest?: string }, min: number) => ({
      id, title: h.title, titled: true, state: h.reply || h.latest ? 'answered' : 'working', createdAt: at(min + 10), updatedAt: at(min),
      ...(h.reply ? { reply: h.reply, replyAt: at(min) } : {}), ...(h.latest ? { latest: h.latest, latest_at: at(min) } : {}),
      messages: [{ id: `tm-${id.slice(3)}1`, at: at(min + 10), text: `${h.title} ${h.more}`, via: 'chat', ...(h.reply ? { answer: { at: at(min), text: h.reply, part: true } } : {}) }],
    })
    writeLeadThreads(walnutHome, own, [
      shape(x.own, ASK, 20),
      shape(x.latest, `Net the raspberry canes too ${STAMP}?`, 25, { latest: LATEST, latest_at: at(25) }),
      his(x.hisLatest, HIS.latest, 30), his(x.hisSummary, HIS.summary, 35), his(x.hisBare, HIS.bare, 40),
    ])
    writeLeadThreads(walnutHome, below, [shape(x.below, `Net the blueberries before the thrushes come ${STAMP}?`, 15)])
  }
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: ids.task })
  await expect.poll(async () => (ids.sid = (await (await request.get(`/api/tasks/${ids.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
})

test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of [...made].reverse()) await removeTask(request, id)
})

const cardIn = (root: Locator, id: string) => root.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)

/** Every group folded by default, and the folded "in progress" line, opened with a click, as he opens them. */
async function unfold(root: Locator): Promise<void> {
  await expect(root.locator('section[data-testid="org-thread-group"]').first()).toBeVisible({ timeout: 30_000 })
  for (let i = 0; i < 12; i++) {
    const shut = root.locator('section[data-testid="org-thread-group"][data-open="false"] [data-testid="org-thread-group-head"]')
    if (!(await shut.count())) break
    await shut.first().click()
  }
  const hidden = root.getByTestId('org-threads-hidden')
  if ((await hidden.count()) && (await hidden.first().getAttribute('aria-expanded')) !== 'true') await hidden.first().click()
}

/** A card folded by its word opens with a click on its line, as he opens it. */
async function opened(card: Locator): Promise<void> {
  await expect(card).toBeVisible({ timeout: 30_000 })
  const show = card.getByRole('button', { name: 'Show', exact: true })
  if (await show.count()) await show.first().click()
  else if (await card.getByTestId('org-thread-folded-words').count()) await card.getByTestId('org-thread-folded-words').click()
  await expect(card.getByTestId('org-thread-head').or(card.getByTestId('org-thread-popped')).first()).toBeVisible({ timeout: 15_000 })
}

async function still(page: Page, card: Locator, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await card.scrollIntoViewIfNeeded()
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  await card.screenshot({ path: `${SHOTS}/${name}.png`, animations: 'disabled' })
}

/** The checks of one card: its head's title and line, its title's words once, room after each status word. */
async function headlineOf(card: Locator, title: string, line?: string): Promise<void> {
  await expect(card.getByTestId('org-thread-title').first()).toHaveText(title)
  const tldr = card.getByTestId('org-thread-tldr')
  await expect(tldr, 'the head draws one line under its title').toHaveCount(1)
  const words = (await tldr.innerText()).trim()
  expect(words.length).toBeGreaterThan(0)
  expect(words.toLowerCase()).not.toBe(title.toLowerCase())
  if (line) expect(words).toBe(line)
  // His own message keeps its words in his bubble (the conversation): the title is counted on the rest of the card.
  const text = await card.evaluate((el) => { const c = el.cloneNode(true) as HTMLElement; c.querySelectorAll('.session-msg-user').forEach((n) => n.remove()); document.body.append(c); const t = c.innerText; c.remove(); return t })
  expect(text.split(title).length - 1, `the title is drawn once on the card:\n${text}`).toBe(1)
  // Every status word has room after it before the words that follow it in its row (a bare text node too).
  const gaps = await card.locator('[data-testid="org-conversation-status"]').evaluateAll((els) => els.map((el) => {
    const next = el.nextSibling
    if (!next || !(next.textContent ?? '').trim()) return null
    const range = document.createRange()
    range.selectNodeContents(next)
    const after = range.getClientRects()[0]
    return after ? Math.round(after.left - el.getBoundingClientRect().right) : null
  }))
  for (const gap of gaps) if (gap !== null) expect(gap, 'room after a status word').toBeGreaterThanOrEqual(4)
}

async function checkAll(root: Locator, x: typeof T): Promise<void> {
  await headlineOf(cardIn(root, x.own), ASK)
  await headlineOf(cardIn(root, x.latest), `Net the raspberry canes too ${STAMP}?`, LATEST)
  await headlineOf(cardIn(root, x.below), `Net the blueberries before the thrushes come ${STAMP}?`)
  await headlineOf(cardIn(root, x.hisLatest), HIS.latest.title, HIS.latest.latest)
  await headlineOf(cardIn(root, x.hisSummary), HIS.summary.title)
  await headlineOf(cardIn(root, x.hisBare), HIS.bare.title, HIS.bare.more)
}

test('the Threads page: every card its title and a line under it, the title once, room after each status word', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await isolateUiPrefs(page)
  await pinPageFlags(page, ON, ['top_thread', 'threads_request_view'])
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="project:${PROJECT.trim().toLowerCase()}"]`).click()
  const detail = page.getByTestId('org-detail')
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  await unfold(detail)
  for (const id of Object.values(T)) await opened(cardIn(detail, id))
  await still(page, cardIn(detail, T.below), LABEL)
  await still(page, cardIn(detail, T.own), `${LABEL}-own`)
  await checkAll(detail, T)
  expect(errors).toEqual([])
})

test('a task\'s own Threads tab beside its chat: the same', async ({ page, request }) => {
  await send(request, 'patch', `/api/tasks/${ids.task}`, { threads_only: false })
  await page.setViewportSize({ width: 1440, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, ON, ['top_thread', 'threads_request_view'])
  await seedColumns(page, [ids.sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.sid}"]`)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  const chip = panel.getByTestId('session-threads-chip')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  const pane = panel.getByTestId('session-threads-pane')
  await expect(pane.getByTestId('org-threads')).toBeVisible({ timeout: 30_000 })
  await unfold(pane)
  for (const id of Object.values(T2)) await opened(cardIn(pane, id))
  await still(page, cardIn(pane, T2.below), `${LABEL}-pane`)
  await checkAll(pane, T2)
})

