/**
 * The card he types in never moves when a new card arrives above his view (experiment
 * threads_feed_stable, with the Threads switches of the build he runs: the card's field pinned at the
 * list's bottom among them). The Threads only view of a lead, scrolled to the middle of a long list, his
 * caret in a visible card's reply field and keys still coming, while the node opens a tall Needs you
 * card (several paragraphs, 500 px or more) that sorts above everything he sees. The card he types in
 * is cut by the list's top edge with its end in view: what landed above pushes its end below the view
 * before the scroll is put back, where the box pins its field up in the card (2026-12-23: read as the
 * field's own move, the card was held 157 px lower for good; scroll-anchor-rows.ts partSeen).
 * Read every frame from before the write until 3 s after it: the field he types in stays within a
 * pixel, his words are all in it, the focus is still in it, and the new card is drawn above the view.
 * HOLD_RUNS=<n>: how many arrivals one run reads (default 5). HOLD_WIDE=1: at 2504 x 1300. Never production.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { NEEDS, NET_ASK, STAMP, call, nodeThread, type Node } from './threads-hold-changes'
import { keepSocket, settled } from './threads-hold-page'
import { TOP_DOT } from './thread-feed-stable-changes'
import { discoverBrowserFixture } from './codex-test-audit'
import { isolateUiPrefs } from './todo-panel-helpers'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const RUNS = Number(process.env.HOLD_RUNS ?? 5)
const WIDE = process.env.HOLD_WIDE === '1'
const PROJECT = `Orchard typing ${STAMP}`
const FLAGS = ['threads_card_boxes', 'threads_reply_is_card', 'threads_card_full', 'threads_close_motion', 'threads_fold_by_state', 'threads_close_settled', 'threads_done_group', 'threads_card_stream',
  'threads_layers', 'threads_one_matter', 'threads_modes', 'task_threads', 'threads_pop_up', 'letters_as_threads', 'top_thread', 'reply_thread_line', 'ack_means_known', 'threads_one_card', 'brief_off',
  'org_leaders', 'quiet_rail', 'topics', 'threads_feed_stable']
// The Threads switches on in the build he runs, beside the list's own.
const BUILD_FLAGS = ['threads_reply_tag','threads_done_has_result','threads_card_whole','ask_threads','threads_card_check','threads_join_later','threads_decision_one_card','threads_line_words_current','threads_layers_auto','threads_hand_quoted','threads_ask_is_needs','threads_ack_stays','threads_box_input','threads_holding_ack','threads_reply_said','threads_followup_joins','threads_apart_own_card','threads_branch_keeps_parent','threads_settle_seen_own','threads_ack_every_card','threads_compact','threads_organize','threads_compact_ask','threads_explicit_open','threads_sweep','threads_cards_tree','threads_keys_below','threads_time_view','thread_id_links','threads_ref_cards','threads','reply_turn_threads','threads_kept_by_walnut','threads_answer_before_ask','threads_working_by_task','threads_leave_at_once','threads_ack_clear','threads_choice_reads_box','threads_requests','threads_request_readable','threads_one_matter_open','threads_search','threads_conversation_status','threads_chat_cards','threads_chat_first']
const SERVER_FLAGS = ['threads_layers', 'task_threads', 'letters_as_threads', 'reply_thread_line', 'org_leaders', 'threads_modes', 'threads_one_matter', 'threads_feed_stable']
const LIMIT_PX = 1
let releaseServer: RestoreServerFlags | null = null
const made: string[] = []
let lead: Node = { task: '', sid: '' }
let n = 0

test.describe.configure({ mode: 'serial' })
test.setTimeout(15 * 60_000)
test.use({ viewport: WIDE ? { width: 2504, height: 1300 } : { width: 1440, height: 900 } })

/** A Needs you card of several paragraphs: 500 px or more tall at any width the list is drawn at. */
async function tallNeeds(request: APIRequestContext, node: Node): Promise<string> {
  const title = `Tall row ${++n} ${STAMP}`
  const body = Array.from({ length: 9 }, (_, i) => `Paragraph ${i + 1} of row ${n}: the frost came early to the lower beds, the netting on the east side tore in the wind, and the seedlings by the wall need thinning before the week is out, bed by bed, row by row.`).join('\n\n')
  const reply = `${NET_ASK}\n\n${body}`
  const { thread } = await call<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${node.task}/threads/open`, { title, text: `${title}: ${NET_ASK}`, from: 'node', reply, ...NEEDS }, node.sid)
  await call(request, 'patch', `/api/v1/tasks/${node.task}/threads/${thread.id}`, { reply, ...NEEDS }, node.sid)
  return thread.id
}

interface Frame { t: number; top: number; scrollTop: number; scrollHeight: number }
/** Every frame from now on: the top of card `id`, the box's scroll and height. */
const startFrames = (page: Page, box: string, card: string) => page.evaluate(({ box, card }) => {
  const w = window as Window & { holdFrames?: Frame[]; holdStop?: boolean }
  w.holdFrames = []
  w.holdStop = false
  const b = document.querySelector<HTMLElement>(box)!
  const tick = () => {
    if (w.holdStop) return
    w.holdFrames!.push({ t: performance.now(), top: (card ? document.querySelector(card) : document.activeElement)?.getBoundingClientRect().top ?? NaN, scrollTop: b.scrollTop, scrollHeight: b.scrollHeight })
    requestAnimationFrame(tick)
  }
  tick()
  interface Frame { t: number; top: number; scrollTop: number; scrollHeight: number }
}, { box, card })
const stopFrames = (page: Page) => page.evaluate(() => {
  const w = window as Window & { holdFrames?: Frame[]; holdStop?: boolean }
  w.holdStop = true
  return w.holdFrames ?? []
  interface Frame { t: number; top: number; scrollTop: number; scrollHeight: number }
})

test.beforeAll(async ({ request }) => {
  test.setTimeout(600_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { fixtureRoot, walnutHome } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, Object.fromEntries(SERVER_FLAGS.map((f) => [f, true])))
  made.push((await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Prune the plums ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  const leadId = (await call<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(leadId)
  await call(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: leadId })
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${leadId}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  lead = { task: leadId, sid }
  for (let i = 0; i < 16; i++) await nodeThread(request, lead, 'answered')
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

test('typing in a card mid-list, cut by the top edge: a tall new card arriving above the view moves the field he types in by less than a pixel', async ({ page, request }) => {
  await pinPageFlags(page, [...FLAGS, ...BUILD_FLAGS], [])
  // Motion as he has it.
  await page.addInitScript(() => { try { localStorage.setItem('walnut.motion', 'full') } catch { /* storage blocked */ } })
  await keepSocket(page)
  await seedColumns(page, [lead.sid])
  await loadHome(page)
  const box = '[data-testid="threads-only-view"]'
  await expect(page.locator(box)).toBeVisible({ timeout: 30_000 })
  await expect(page.locator(`${box} [data-testid="org-thread"]:not([data-copy])`).first()).toBeVisible({ timeout: 30_000 })
  await settled(page, box)
  await page.locator(box).evaluate((el) => { el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 2) })
  await settled(page, box)
  expect(await page.locator(box).evaluate((el) => el.scrollTop)).toBeGreaterThan(100)
  // A reply field whole in view, nearest the middle of the view.
  const marked = await page.evaluate((b) => {
    const v = document.querySelector(b)!.getBoundingClientRect()
    const mid = (v.top + Math.min(v.bottom, window.innerHeight)) / 2
    let best: { el: HTMLElement; d: number } | null = null
    for (const el of document.querySelectorAll<HTMLElement>(`${b} [data-testid="reply-composer"] textarea`)) {
      const f = el.getBoundingClientRect()
      if (f.height < 5 || f.top < v.top + 4 || f.bottom > Math.min(v.bottom, window.innerHeight) - 4) continue
      const d = Math.abs((f.top + f.bottom) / 2 - mid)
      if (!best || d < best.d) best = { el, d }
    }
    if (best) best.el.dataset.holdField = '1'
    return !!best
  }, box)
  expect(marked, 'a reply field in view').toBe(true)
  const field = page.locator(`${box} textarea[data-hold-field="1"]`)
  await field.click()
  let typed = ''
  const worst: number[] = []
  for (let run = 0; run < RUNS; run++) {
    const words = `Net row ${run} before the frost comes and check the east side twice. `
    // His card cut by the list's top edge, its end in view, the pointer resting on his field.
    const cut = await field.evaluate((el, b) => {
      const list = document.querySelector<HTMLElement>(b)!
      const card = el.closest('[data-testid="org-thread"]')!
      list.scrollTop += Math.round(card.getBoundingClientRect().top - list.getBoundingClientRect().top + 30)
      const v = list.getBoundingClientRect(); const c = card.getBoundingClientRect()
      let pinned = false
      for (let p: Element | null = el; p && p !== card; p = p.parentElement) { const st = getComputedStyle(p); if (st.position === 'sticky' && st.bottom !== 'auto') pinned = true }
      return { above: v.top - c.top, endIn: c.bottom < Math.min(v.bottom, window.innerHeight), pinned }
    }, box)
    expect(cut.above, `run ${run}: his card is cut by the top edge`).toBeGreaterThan(5)
    expect(cut.endIn, `run ${run}: his card ends in view`).toBe(true)
    expect(cut.pinned, `run ${run}: his field is one the list pins at its bottom`).toBe(true)
    await field.hover()
    await settled(page, box)
    await startFrames(page, box, '')
    await page.waitForTimeout(200)
    // His keys keep coming while the card is written and arrives.
    const typing = page.keyboard.type(words, { delay: 45 })
    const fresh = await tallNeeds(request, lead)
    await typing
    typed += words
    await expect(page.locator(`${box} [data-testid="org-thread"][data-thread-id="${fresh}"]:not([data-copy])`)).toHaveCount(1, { timeout: 15_000 })
    const dot = await page.locator(`${box} ${TOP_DOT}`).count()
    await page.waitForTimeout(3_000)
    const frames = await stopFrames(page)
    const y0 = frames[0]!.top
    const moved = Math.max(...frames.map((f) => Math.abs(f.top - y0)))
    worst.push(moved)
    const grew = frames.at(-1)!.scrollHeight - frames[0]!.scrollHeight
    const first = frames.find((f) => Math.abs(f.top - y0) >= LIMIT_PX)
    console.log(`run ${run}: top dot ${dot}, worst ${moved.toFixed(1)} px over ${frames.length} frames, the list grew ${grew} px, scroll ${frames[0]!.scrollTop} to ${frames.at(-1)!.scrollTop}, end offset ${(frames.at(-1)!.top - y0).toFixed(1)}${first ? `, first move at +${(first.t - frames[0]!.t).toFixed(0)} ms` : ''}`)
    // The new card stands above the view (drawn, out of sight) or waits: either way not in view.
    const freshIn = await page.evaluate(({ id, b }) => { const v = document.querySelector(b)!.getBoundingClientRect(); return [...document.querySelectorAll(`${b} [data-thread-id="${id}"]`)].some((e) => { const r = e.getBoundingClientRect(); return r.height > 2 && r.bottom > v.top + 1 && r.top < v.bottom - 1 }) }, { id: fresh, b: box })
    expect(freshIn, `run ${run}: the new card is not in view`).toBe(false)
    expect(grew, `run ${run}: the new card is drawn above, 500 px or more`).toBeGreaterThanOrEqual(500)
    await expect(field).toBeFocused()
    await expect(field).toHaveValue(typed)
  }
  console.log(`worst per run: ${worst.map((w) => w.toFixed(1)).join(', ')}`)
  for (const [run, w] of worst.entries()) expect(w, `run ${run}: the card he types in moved ${w.toFixed(1)} px`).toBeLessThan(LIMIT_PX)
})
