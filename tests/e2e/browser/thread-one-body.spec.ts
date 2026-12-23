/**
 * A thread opened by thread_create draws one box for what the write said (src/core/org/thread-one-body.ts;
 * 2026-12-23, the user, on a decision card: "why this one is 2 message bit confused"): a decision with a
 * text and a reply, a result with both, a text alone (a thread for his chat: its Description alone); at a
 * desktop's and a phone's width. An option answers the decision, an Acknowledge reads the result, and both leave nothing
 * unread. Made-up garden data. ONE_BODY_SHOTS=<dir> keeps the stills.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { boxesOf, cardSel, openCard, openLead, PROD, preparePage } from './thread-leave-stay-helpers'
import { getOp } from '../../../src/ops/index.js'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `One body ${STAMP}`
const SHOTS = process.env.ONE_BODY_SHOTS ?? ''
const FLAGS = [...PROD, 'threads_requests', 'threads_conversation_status', 'threads_choice_reads_box', 'threads_explicit_open']
const POST = 'The frost is over and the seedlings are 20 cm tall, so the tomatoes can go out this week.'
const PICK = 'Which bed do the tomatoes go in? The north bed gets full sun, the south bed is nearer the tap. Once you pick, I plant them there.'
const DONE = 'Eleven of the twelve beans came up, and the last pot was dry.'
const ids = { lead: '', decide: '', result: '', text: '', chat: '' }
const made: string[] = []
let release: RestoreServerFlags | undefined

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

const stored = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/v1/tasks/${ids.lead}/threads`)).json()) as { threads: Array<{ id: string; state: string; closed?: unknown; ackedAt?: string; entriesRead?: { opener?: string }; opener?: { text: string }; reply?: string; description?: string }> }).threads.find((t) => t.id === id)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { fixtureRoot, walnutHome } = await discoverBrowserFixture(TEST_PORT)
  // No model reads the made-up cards here.
  release = await holdServerFlags(request, walnutHome, { ...Object.fromEntries(FLAGS.map((f) => [f, true])), threads_card_check: false, threads_card_whole: false, threads_card_full: false, threads_layers_auto: false })
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Dig the beds ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  ids.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: ids.lead })
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${ids.lead}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  // The op itself, its calls sent as the lead's session sends them.
  const create = async (args: Record<string, unknown>): Promise<string> => {
    const call = async (method: string, path: string, data?: unknown) => {
      const res = await request.fetch(`/api/v1${path}`, { method, ...(data === undefined ? {} : { data }), headers: { 'x-walnut-caller-sid': sid } })
      expect(res.ok(), `${method} ${path}: ${await res.text()}`).toBe(true)
      return res.json()
    }
    const out = await getOp('thread_create')!.handler({ task: ids.lead, ...args } as never, call as never) as { thread?: { id: string } }
    expect(out.thread?.id, JSON.stringify(out)).toBeTruthy()
    return out.thread!.id
  }
  ids.decide = await create({
    title: 'Tomato bed', from: 'mail', ref: 'Seed supplier', text: POST, reply: PICK, user_kind: 'user_own', user_kind_why: 'It is his own garden.',
    options: [{ label: 'North bed', recommended: true, description: 'I plant them in full sun today.' }, { label: 'South bed', description: 'I plant them near the tap today.' }],
  })
  ids.result = await create({ title: 'Beans', from: 'node', state: 'answered', text: 'You asked to hear how the beans do. I counted the pots this morning.', reply: DONE })
  ids.text = await create({ title: 'Pear tree', from: 'node', state: 'answered', text: 'The pear tree is pruned.' })
  ids.chat = await create({ title: 'Rain barrel', from: 'chat', tldr: 'The barrel leaks at the tap', description: 'He asked why the barrel is half empty after a night of rain.' })
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true })
})

test.afterAll(async ({ request }) => {
  await release?.(request)
  for (const id of [...made].reverse()) await removeTask(request, id)
})

async function still(page: Page, id: string, name: string): Promise<void> {
  if (!SHOTS) return
  // A phone's card is under the page's own bars: the page as he sees it.
  if (page.viewportSize()!.width < 500) await page.screenshot({ path: `${SHOTS}/${name}.png` })
  else await page.locator(cardSel(id)).screenshot({ path: `${SHOTS}/${name}.png` })
}

test('each way of opening says it once, wide and narrow', async ({ page, request }) => {
  expect(await stored(request, ids.decide)).toMatchObject({ opener: { text: PICK }, reply: PICK, description: POST })
  // Working is out of his Threads until its reply's line gives a state: shown here as the reply would.
  await send(request, 'patch', `/api/v1/tasks/${ids.lead}/threads/${ids.chat}`, { state: 'answered' })
  await preparePage(page, { width: 1440, height: 900, theme: 'light' }, FLAGS)
  await openLead(page, PROJECT, ids.decide)
  for (const width of [1440, 390]) {
    if (width === 390) await page.setViewportSize({ width, height: 844 })
    for (const k of ['decide', 'result', 'text'] as const) {
      const card = await openCard(page, ids[k])
      await expect(boxesOf(card), `${k} at ${width}`).toHaveCount(1)
      await still(page, ids[k], `${k}-${width}`)
    }
    // Its first post is its description: the Description row holds those words, and no box says them again.
    const chat = page.locator(cardSel(ids.chat))
    await chat.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await expect(boxesOf(chat), `chat at ${width}`).toHaveCount(0)
    const row = chat.getByRole('button', { name: 'Description', exact: true })
    if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click()
    await expect(chat).toContainText('half empty after a night of rain')
    await still(page, ids.chat, `chat-${width}`)
    const words = await page.locator(cardSel(ids.decide)).innerText()
    expect(words.split('gets full sun').length - 1, 'its words once').toBe(1)
  }
})

test('an option answers the decision and an Acknowledge reads the result', async ({ page, request }) => {
  await preparePage(page, { width: 1440, height: 900, theme: 'light' }, FLAGS)
  await openLead(page, PROJECT, ids.decide)
  const result = await openCard(page, ids.result)
  await result.getByRole('button', { name: 'Acknowledge', exact: true }).first().click()
  await expect.poll(async () => { const t = await stored(request, ids.result); return !t || !!t.closed || !!t.ackedAt || !!t.entriesRead?.opener }, { timeout: 30_000 }).toBe(true)
  await still(page, ids.result, 'after-acknowledge-1440')
  const decide = await openCard(page, ids.decide)
  await decide.getByRole('button', { name: /North bed/ }).first().click()
  await expect(page.locator(cardSel(ids.decide))).toContainText('Chose North bed')
  await expect.poll(async () => (await stored(request, ids.decide))?.state ?? 'gone', { timeout: 30_000 }).not.toBe('needs')
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/after-choice-1440.png`, clip: { x: 160, y: 0, width: 1280, height: 900 } })
})
