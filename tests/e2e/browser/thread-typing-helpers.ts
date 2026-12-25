/**
 * What the specs of "the field he types in stays still" share (thread-typing-holds-still.spec.ts, a card landing above;
 * thread-typing-own-card.spec.ts, an answer to the card he types in): the switches of the build he runs, a lead whose
 * Threads only view holds sixteen answered cards, a task with a Threads pane of its own, and every frame of the field.
 */
import { expect, type APIRequestContext, type Page } from '@playwright/test'
import { STAMP, call, nodeThread, type Node } from './threads-hold-changes'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'

const LIST_FLAGS = ['threads_card_boxes', 'threads_reply_is_card', 'threads_card_full', 'threads_close_motion', 'threads_fold_by_state', 'threads_close_settled', 'threads_done_group', 'threads_card_stream',
  'threads_layers', 'threads_one_matter', 'threads_modes', 'task_threads', 'threads_pop_up', 'letters_as_threads', 'top_thread', 'reply_thread_line', 'ack_means_known', 'threads_one_card', 'brief_off',
  'org_leaders', 'quiet_rail', 'topics', 'threads_feed_stable']
// The Threads switches on in the build he runs, beside the list's own.
const BUILD_FLAGS = ['threads_reply_tag','threads_done_has_result','threads_card_whole','ask_threads','threads_card_check','threads_line_words_current','threads_layers_auto','threads_hand_quoted','threads_ask_is_needs','threads_ack_stays','threads_box_input','threads_holding_ack','threads_reply_said','threads_followup_joins','threads_apart_own_card','threads_branch_keeps_parent','threads_settle_seen_own','threads_ack_every_card','threads_compact','threads_organize','threads_compact_ask','threads_explicit_open','threads_sweep','threads_cards_tree','threads_keys_below','threads_time_view','thread_id_links','threads_ref_cards','threads','reply_turn_threads','threads_kept_by_walnut','threads_answer_before_ask','threads_working_by_task','threads_leave_at_once','threads_ack_clear','threads_choice_reads_box','threads_requests','threads_request_readable','threads_one_matter_open','threads_search','threads_conversation_status','threads_chat_cards','threads_chat_first']
/** Every Threads switch as he has them. */
export const TYPING_FLAGS = [...LIST_FLAGS, ...BUILD_FLAGS]
const SERVER_FLAGS = ['threads_layers', 'task_threads', 'letters_as_threads', 'reply_thread_line', 'org_leaders', 'threads_modes', 'threads_one_matter', 'threads_feed_stable']

export interface Frame { t: number; top: number; scrollTop: number; scrollHeight: number }
/** Every frame from now on: the top of card `id`, the box's scroll and height. */
export const startFrames = (page: Page, box: string, card: string) => page.evaluate(({ box, card }) => {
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
export const stopFrames = (page: Page) => page.evaluate(() => {
  const w = window as Window & { holdFrames?: Frame[]; holdStop?: boolean }
  w.holdStop = true
  return w.holdFrames ?? []
  interface Frame { t: number; top: number; scrollTop: number; scrollHeight: number }
})

/** The lead and the tasks a spec made, on a test server only. */
export interface TypingYard { lead: Node; cwd: string; project: string; made: string[]; release: RestoreServerFlags }

export async function typingYard(request: APIRequestContext, port: number, project: string): Promise<TypingYard> {
  if (port === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { fixtureRoot, walnutHome } = await discoverBrowserFixture(port)
  const release = await holdServerFlags(request, walnutHome, Object.fromEntries(SERVER_FLAGS.map((f) => [f, true])))
  const yard: TypingYard = { lead: { task: '', sid: '' }, cwd: `${fixtureRoot}/projects/walnut`, project, made: [], release }
  yard.made.push((await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Prune the plums ${STAMP}`, project, source: 'local' })).task.id)
  const task = (await call<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
  yard.made.push(task)
  yard.lead = { task, sid: await started(request, yard, task) }
  for (let i = 0; i < 16; i++) await nodeThread(request, yard.lead, 'answered')
  await call(request, 'patch', `/api/tasks/${task}`, { threads_only: true })
  return yard
}

export async function clearYard(request: APIRequestContext, yard: TypingYard): Promise<void> {
  await yard.release(request)
  for (const id of [...yard.made].reverse()) {
    const t = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
    if (t?.session_id) await request.post(`/api/v1/sessions/${t.session_id}/terminate`, { data: { force: true } })
    await request.delete(`/api/tasks/${id}?force=true`)
  }
}

/** A session of its own started on `task`: its id. */
async function started(request: APIRequestContext, yard: TypingYard, task: string): Promise<string> {
  await call(request, 'post', '/api/sessions/quick-start', { cwd: yard.cwd, message: 'snapshot-clean-turn:Started.', taskId: task })
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  return sid
}

/** A task of its own with `cards` answered cards, its Threads pane opened beside its chat. */
export async function paneOf(page: Page, request: APIRequestContext, yard: TypingYard, cards = 16): Promise<{ node: Node; box: string }> {
  const { task } = await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Beds ${STAMP}`, project: yard.project, source: 'local' })
  yard.made.push(task.id)
  await call(request, 'patch', `/api/tasks/${task.id}`, { threads_on: true })
  const sid = await started(request, yard, task.id)
  const node = { task: task.id, sid }
  for (let i = 0; i < cards; i++) await nodeThread(request, node, 'answered')
  await seedColumns(page, [sid])
  await loadHome(page)
  const panel = `.main-page-session-column .session-panel[data-session-id="${sid}"]`
  const chip = page.locator(panel).getByTestId('session-threads-chip')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  return { node, box: `${panel} .session-threads-body` }
}
