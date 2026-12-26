/**
 * The first word he puts in a thread card's foot field moves nothing below it (2026-12-23, the live page:
 * the card below ran down about 20 px at the first word he dictated, as the quiet line under the field,
 * "Reply to the newest message", came in). The line's room is always under the field, hidden while there
 * is nothing to say (thread-card-field.tsx), so the first word only fills it in.
 * A list of three cards, his caret in the middle card's foot field. Read every frame from before the first
 * key until 2 s after six words on one line: the next card's top stays within a pixel. Then he types on
 * until the field wraps to a second line: the card he types in does not move; the card below may go down
 * by what the field grew (his own words make their room), printed. At 1440 x 900 and 390 x 844, in the
 * List and in the Time view "By thread".
 * NOTE_SHOTS=<dir> NOTE_TAG=<before|after>: pictures of the card's foot and the next card's head, empty
 * and with six words, in the List. Never production.
 */
import fs from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { STAMP, call, nodeThread, type Node } from './threads-hold-changes'
import { keepSocket, settled } from './threads-hold-page'
import { discoverBrowserFixture } from './codex-test-audit'
import { isolateUiPrefs } from './todo-panel-helpers'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const SHOTS = process.env.NOTE_SHOTS ?? ''
const TAG = process.env.NOTE_TAG ?? 'after'
const PROJECT = `Orchard note ${STAMP}`
const FLAGS = ['threads_card_boxes', 'threads_reply_is_card', 'threads_card_full', 'threads_close_motion', 'threads_fold_by_state', 'threads_close_settled', 'threads_done_group', 'threads_card_stream',
  'threads_layers', 'threads_one_matter', 'threads_modes', 'task_threads', 'threads_pop_up', 'letters_as_threads', 'top_thread', 'reply_thread_line', 'ack_means_known', 'threads_one_card', 'brief_off',
  'org_leaders', 'quiet_rail', 'topics', 'threads_feed_stable']
// The Threads switches on in the build he runs, beside the list's own.
const BUILD_FLAGS = ['threads_reply_tag','threads_done_has_result','threads_card_whole','ask_threads','threads_card_check','threads_line_words_current','threads_layers_auto','threads_hand_quoted','threads_ask_is_needs','threads_ack_stays','threads_box_input','threads_holding_ack','threads_reply_said','threads_followup_joins','threads_apart_own_card','threads_branch_keeps_parent','threads_settle_seen_own','threads_ack_every_card','threads_compact','threads_organize','threads_compact_ask','threads_explicit_open','threads_sweep','threads_cards_tree','threads_keys_below','threads_time_view','thread_id_links','threads_ref_cards','threads','reply_turn_threads','threads_kept_by_walnut','threads_answer_before_ask','threads_working_by_task','threads_leave_at_once','threads_ack_clear','threads_choice_reads_box','threads_requests','threads_request_readable','threads_one_matter_open','threads_search','threads_conversation_status','threads_chat_cards','threads_chat_first']
const SERVER_FLAGS = ['threads_layers', 'task_threads', 'letters_as_threads', 'reply_thread_line', 'org_leaders', 'threads_modes', 'threads_one_matter', 'threads_feed_stable',
  // Each card's status comes from the server, as it does for him: it says which card starts open.
  'threads_conversation_status']

const BOX = '[data-testid="threads-only-view"]'
const CARD = `${BOX} [data-testid="org-thread"]:not([data-copy])`
const SIX = 'Net the east rows before frost'
const LIMIT_PX = 1
let releaseServer: RestoreServerFlags | null = null
const made: string[] = []
let lead: Node = { task: '', sid: '' }

test.setTimeout(10 * 60_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(600_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { fixtureRoot, walnutHome } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, Object.fromEntries(SERVER_FLAGS.map((f) => [f, true])))
  made.push((await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Mulch the beds ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  const leadId = (await call<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(leadId)
  await call(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: leadId })
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${leadId}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  lead = { task: leadId, sid }
  for (let i = 0; i < 3; i++) await nodeThread(request, lead, 'answered')
  await call(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: true })
})

test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of [...made].reverse()) {
    const t = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
    if (t?.session_id) await request.post(`/api/v1/sessions/${t.session_id}/terminate`, { data: { force: true } })
    await request.delete(`/api/tasks/${id}?force=true`)
  }
})

interface Frame { t: number; own: number; next: number; field: number; foot: number; line: string }
/** Every frame from now on: the top of the card he types in, the next card's top, his field's and its foot's height, and what the note's slot shows. */
const startFrames = (page: Page) => page.evaluate((cards) => {
  const w = window as Window & { noteFrames?: Frame[]; noteStop?: boolean }
  w.noteFrames = []
  w.noteStop = false
  const tick = () => {
    if (w.noteStop) return
    const own = document.querySelector<HTMLElement>(`${cards}[data-note-own]`)
    const next = document.querySelector<HTMLElement>(`${cards}[data-note-next]`)
    const foot = own?.querySelector<HTMLElement>('.org-thread-follow.is-card-field')
    const note = foot?.querySelector<HTMLElement>('[data-testid="org-thread-field-target"]')
    w.noteFrames!.push({
      t: performance.now(), own: own?.getBoundingClientRect().top ?? NaN, next: next?.getBoundingClientRect().top ?? NaN,
      field: foot?.querySelector('textarea')?.getBoundingClientRect().height ?? NaN, foot: foot?.getBoundingClientRect().height ?? NaN,
      line: !note ? 'none' : note.hasAttribute('aria-hidden') ? 'room' : 'line',
    })
    requestAnimationFrame(tick)
  }
  tick()
  interface Frame { t: number; own: number; next: number; field: number; foot: number; line: string }
}, CARD)
const stopFrames = (page: Page) => page.evaluate(() => {
  const w = window as Window & { noteFrames?: Frame[]; noteStop?: boolean }
  w.noteStop = true
  return w.noteFrames ?? []
  interface Frame { t: number; own: number; next: number; field: number; foot: number; line: string }
})
const spread = (xs: number[]) => Math.max(...xs) - Math.min(...xs)

/** The card's foot and the head of the next card, as he sees them. */
async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  const clip = await page.evaluate((cards) => {
    const own = document.querySelector<HTMLElement>(`${cards}[data-note-own]`)!.getBoundingClientRect()
    const foot = document.querySelector<HTMLElement>(`${cards}[data-note-own] .org-thread-follow.is-card-field`)!.getBoundingClientRect()
    const next = document.querySelector<HTMLElement>(`${cards}[data-note-next]`)!.getBoundingClientRect()
    const y = Math.max(0, foot.top - 110)
    return { x: Math.max(0, own.left - 8), y, width: Math.min(own.width + 16, 1280), height: Math.min(next.top + 70, window.innerHeight) - y }
  }, CARD)
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: `${SHOTS}/${name}.png`, clip })
}

for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) for (const view of ['list', 'time'] as const) {
  test(`${size.width} x ${size.height}, ${view === 'list' ? 'the List' : 'Time, By thread'}: his first word in a card's foot field moves the next card by less than a pixel; a second line moves only what is below him`, async ({ page }) => {
    await page.setViewportSize(size)
    await isolateUiPrefs(page)
    await pinPageFlags(page, [...FLAGS, ...BUILD_FLAGS, 'threads_time_view'], [])
    await page.addInitScript(() => { try { localStorage.setItem('walnut.motion', 'full') } catch { /* storage blocked */ } })
    await keepSocket(page)
    await seedColumns(page, [lead.sid])
    await loadHome(page)
    await expect(page.locator(BOX)).toBeVisible({ timeout: 30_000 })
    await expect(page.locator(CARD)).toHaveCount(3, { timeout: 30_000 })
    if (view === 'time') {
      await page.locator(`${BOX} [data-testid="org-threads-view-time"]`).click()
      await page.locator(`${BOX} [data-testid="org-threads-time-thread"]`).click()
      await expect(page.locator(`${BOX} [data-testid="org-threads-time-thread"]`)).toHaveAttribute('aria-checked', 'true')
      await expect(page.locator(CARD)).toHaveCount(3, { timeout: 30_000 })
    }
    await settled(page, BOX)
    // The middle card is his, the one after it the card read; the list scrolled so his foot field and that card's head are both in view.
    const placed = await page.evaluate(({ box, cards }) => {
      const list = document.querySelector<HTMLElement>(box)!
      const all = [...document.querySelectorAll<HTMLElement>(cards)]
      all[1]!.dataset.noteOwn = '1'
      all[2]!.dataset.noteNext = '1'
      const v = list.getBoundingClientRect()
      list.scrollTop += Math.round(all[2]!.getBoundingClientRect().top - (Math.min(v.bottom, window.innerHeight) - 160))
      return { fields: all[1]!.querySelectorAll('.org-thread-follow.is-card-field textarea').length }
    }, { box: BOX, cards: CARD })
    expect(placed.fields, 'the middle card has its one foot field').toBe(1)
    await settled(page, BOX)
    const field = page.locator(`${CARD}[data-note-own] .org-thread-follow.is-card-field textarea`)
    const tag = `${size.width} ${view}`
    if (view === 'list') await shot(page, `note-room-${TAG}-empty-${size.width}`)
    await field.click()
    await expect(field).toBeFocused()
    await settled(page, BOX)
    const at = await page.evaluate((cards) => {
      const v = Math.min(document.querySelector('[data-testid="threads-only-view"]')!.getBoundingClientRect().bottom, window.innerHeight)
      const next = document.querySelector(`${cards}[data-note-next]`)!.getBoundingClientRect().top
      const foot = document.querySelector(`${cards}[data-note-own] .org-thread-follow.is-card-field`)!.getBoundingClientRect()
      return { nextIn: next < v - 20, foot: foot.height }
    }, CARD)
    expect(at.nextIn, 'the next card\'s head is in view').toBe(true)

    // Six words on one line, every frame from before the first key until the page has been at rest for a second.
    await startFrames(page)
    await page.waitForTimeout(200)
    await page.keyboard.type(SIX, { delay: 45 })
    // The recording ends once the page is at rest: his six words in the field, the line drawn, and a second of frames in which nothing moved.
    await expect.poll(() => page.evaluate(({ cards, six }) => {
      const frames = (window as Window & { noteFrames?: Array<{ t: number; own: number; next: number; line: string }> }).noteFrames ?? []
      const last = frames.at(-1)
      if (!last || last.line !== 'line' || frames[0]!.t > last.t - 1_000) return false
      if (document.querySelector<HTMLTextAreaElement>(`${cards}[data-note-own] .org-thread-follow.is-card-field textarea`)?.value !== six) return false
      return frames.filter((f) => f.t >= last.t - 1_000).every((f) => f.own === last.own && f.next === last.next)
    }, { cards: CARD, six: SIX }), { message: 'his words are in, the line is drawn, and nothing moved for a second', timeout: 20_000 }).toBe(true)
    const one = await stopFrames(page)
    await expect(field).toHaveValue(SIX)
    const lineAt = one.find((f) => f.line === 'line')
    const next0 = one[0]!.next
    const nextMoved = Math.max(...one.map((f) => Math.abs(f.next - next0)))
    console.log(`${tag}: FIRST WORD the next card moved ${nextMoved.toFixed(1)} px over ${one.length} frames (the slot ${one[0]!.line} before, ${one.at(-1)!.line} after); the foot ${one[0]!.foot.toFixed(1)} px empty, ${one.at(-1)!.foot.toFixed(1)} px with six words; his card moved ${spread(one.map((f) => f.own)).toFixed(1)} px`)
    if (view === 'list') await shot(page, `note-room-${TAG}-typed-${size.width}`)
    expect(lineAt, 'the line saying where his words go came in').toBeTruthy()
    expect(spread(one.map((f) => f.field)), 'six words stay on one line: the field did not grow').toBeLessThan(LIMIT_PX)
    expect(nextMoved, `${tag}: the next card moved ${nextMoved.toFixed(1)} px at his first word`).toBeLessThan(LIMIT_PX)
    expect(spread(one.map((f) => f.own)), `${tag}: the card he types in moved`).toBeLessThan(LIMIT_PX)

    // He types on until the field wraps: his card stays; what is below goes down by what the field grew.
    await startFrames(page)
    await page.waitForTimeout(200)
    const h0 = (await field.boundingBox())!.height
    for (let i = 0; i < 60 && (await field.boundingBox())!.height < h0 + 4; i++) await page.keyboard.type(' and the west rows', { delay: 20 })
    await page.waitForTimeout(1_000)
    const two = await stopFrames(page)
    const grew = two.at(-1)!.field - two[0]!.field
    console.log(`${tag}: SECOND LINE the field grew ${grew.toFixed(1)} px, the next card went ${(two.at(-1)!.next - two[0]!.next).toFixed(1)} px, his card moved ${spread(two.map((f) => f.own)).toFixed(1)} px over ${two.length} frames`)
    expect(grew, 'the field wrapped to a second line').toBeGreaterThan(4)
    expect(spread(two.map((f) => f.own)), `${tag}: the card he types in moved as his field grew`).toBeLessThan(LIMIT_PX)
    await expect(field).toBeFocused()
  })
}
