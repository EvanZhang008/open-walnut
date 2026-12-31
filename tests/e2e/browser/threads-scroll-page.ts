/**
 * A task's Threads view under a heavy load, for the specs that scroll it, type in it and
 * leave it open: 42 threads that wait on him, each with long answers (paragraphs, lists, code, a table),
 * 60 closed ones, beside four long working chats and about 1,200 tasks (click-draws-page.ts), every
 * feature switch of the page pinned by name.
 *
 * `record` reads one step of it from Chrome's own trace: each task of the page's main thread by the CPU
 * time it took (a shared machine's wait for a core is not in it) and by the wall, the frames it made,
 * what drew (render-count.ts), and the functions that took the time.
 * `reconnect` closes the page's socket under it, as a server restart does; `play` hands it a server's event.
 * All text is invented garden data.
 */
import fs from 'node:fs'
import { expect, type APIRequestContext, type CDPSession, type Locator, type Page } from '@playwright/test'
import { countsNow, openHeavyHome, rest } from './click-draws-page'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, startNode } from './thread-reply-card-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)

/** The page's feature switches, on and off, pinned by name so a changed default cannot alter the test. */
const ON = `
  ack_means_known action_needed_everywhere agent_window_hides_while_sharing antigravity_engine apps_home apps_stay_open ask_threads
  asks_once_across_org asks_same_by_meaning asks_standing_tell brief_off browser_opens_itself camera_capture change_status chat_glass_edges
  chat_hidden_parts chat_reader_anchor chat_reading_split chat_render_window_bound chat_save_for_later chat_send_keeps_place compaction_hold_note
  companion_owns_asks drawing_app drawing_narration every_experiment focus_workspace follower_on_every_host held_notes_visible hidden_page_rests
  host_call_entry host_runs_sessions host_service_sets host_update_handover in_process_daemon isolated_workspace_by_default
  leader_hears_outside_direction leader_status_follows_workers letters_as_threads local_chinese_voice locked_notes mac_battery_alert
  mac_charger_blink machine_descriptions macos_one_service mail_calendars mail_preview_skips_warning mcp_tools_by_role move_carries_engine_data
  move_resumes_transcript needs_his_kinds_only net_survives_restart notes_unified org_avatars org_leaders org_rules_panel passkey_given_hands_back
  payments_always_ask person_line_backgrounds_tool phone_plugin_apps phone_session_page_copy pin_family_moves plugin_ai_configure project_first_start
  pure_leader quick_bar quiet_rail real_use_watch replica_takeover reply_language_gate reply_thread_line reply_turn_threads restart_handover
  router_tidies_noise_mail router_wechat_source safari_extension service_launcher session_context_layers sessions_attach_read_on
  stable_chat_scrollers stopped_target_goes_up stt_compare sync_masks_credentials task_list_cards_hidden task_threads thread_id_links threads
  threads_ack_clear threads_ack_every_card threads_ack_stays threads_agent_files threads_answer_before_ask threads_apart_own_card threads_benchmark
  threads_box_input threads_branch_keeps_parent threads_card_boxes threads_card_stream threads_cards_tree threads_chat_cards threads_chat_first
  threads_choice_reads_box threads_close_motion threads_close_settled threads_compact threads_complete_task_closes threads_conversation_status
  threads_done_group threads_explicit_open threads_feed_stable threads_fold_by_state threads_followup_joins threads_hand_quoted threads_holding_ack
  threads_kept_by_walnut threads_keys_below threads_layers threads_layers_auto threads_leave_at_once threads_line_words_current threads_modes
  threads_node_closes_finished threads_one_card threads_one_matter threads_one_matter_open threads_organize threads_pop_up threads_ref_cards
  threads_reply_is_card threads_reply_said threads_reply_tag threads_request_response threads_requests threads_search threads_settle_seen_own
  threads_sqlite threads_sweep threads_time_view threads_working_by_task top_thread topics trigger_ack_streak_note usage_task_breakdown
  voice_answer_beside voice_answer_dip voice_conversation voice_stop_word voice_talk_over wait_for_capable_host walnut_connect watch_guard
  work_survives_restart workspace_fresh_base
`.trim().split(/\s+/)
const OFF = `
  door_daemon_calls inbox_needs_threads plugin_backend_on_host restore_drill router_chat_sources service_without_copy switchable_leader
  threads_ask_is_needs threads_audit threads_auto_merge threads_below threads_card_check threads_card_full threads_card_reasons threads_card_whole
  threads_compact_ask threads_decision_one_card threads_done_has_result threads_dup_record threads_each_question threads_join_later
  threads_light_card threads_list_hidden threads_matter_home threads_merge_lossless threads_one_id threads_phone_light threads_related
  threads_reminder threads_reminder_quiet threads_request_readable threads_request_view threads_seen_check threads_work_ended_tell voice_wait_repeats
`.trim().split(/\s+/)
export const DAILY_FLAGS: Record<string, boolean> = { ...Object.fromEntries(ON.map((f) => [f, true])), ...Object.fromEntries(OFF.map((f) => [f, false])) }
/** Those the server itself acts on: what it files and serves of a thread. */
const SERVER_FLAGS = Object.fromEntries(Object.entries(DAILY_FLAGS).filter(([f]) => /^(threads|ask_threads|task_threads|thread_id_links|ack_means_known|reply_turn_threads)/.test(f) && f !== 'threads_sqlite'))

export const WAITING = 42
const CLOSED = 60
const PLANTS = ['runner bean', 'broad bean', 'pea', 'leek', 'chard', 'kale', 'beetroot']
const hex = (n: number, width: number) => n.toString(16).padStart(width, '0')
const threadId = (k: number) => `th-e${hex(k, 3)}`.padEnd(15, '0')
const messageId = (k: number, i: number) => `tm-e${hex(k, 3)}${i}`.padEnd(15, '0')
const ago = (now: number, min: number) => new Date(now - min * 60_000).toISOString()

/** An answer as long as a real one: paragraphs, a list, a code block and a table. */
export function longAnswer(k: number, i: number): string {
  const plant = PLANTS[(k + i) % PLANTS.length]!
  const para = (n: number) => `Part ${n} on the ${plant} row: the north bed gets **morning light only**, so the plan moves the tall rows to the south bed and keeps the lettuce here, where the shade helps it through the hot weeks. The soil came back a little acid (`+'`pH 6.1`'+`), so a light dressing of lime goes on before the next planting.`
  const table = ['| Bed | Light | Soil | Next |', '|---|---|---|---|', ...Array.from({ length: 6 }, (_, r) => `| Bed ${r + 1} | ${r % 2 ? 'morning' : 'full'} | pH ${(5.8 + r / 10).toFixed(1)} | ${r % 2 ? 'lime, then plant' : 'plant now'} |`)]
  return [`## The ${plant} row, week ${k % 9}`, '', para(1), '', '- Move the tall rows to the south bed', '- Lime the north bed first', `- Keep the herbs where they are (\`beds/${k}-${i}.md\`)`, '', ...table, '', para(2), '', '```ts', `const bed${k} = { side: 'north', light: 'morning', plants: ['${plant}'] }`, `water(bed${k}, { litres: ${10 + i}, at: 'dusk' })`, '```', '', para(3)].join('\n')
}

/** The threads: `WAITING` that wait on him (every sixth a decision with choices), `CLOSED` he is done with. */
export function scrollThreads(): Array<Record<string, unknown>> {
  const now = Date.now()
  return Array.from({ length: WAITING + CLOSED }, (_, n) => {
    const k = n + 1
    const plant = PLANTS[k % PLANTS.length]!
    const closed = n >= WAITING
    const decides = !closed && n % 6 === 5
    const at = closed ? 600 + n * 10 : 10 + n * 7
    const answers = 1 + (n % 3)
    const messages = Array.from({ length: answers }, (_, i) => ({
      id: messageId(k, i + 1), at: ago(now, at + 60 - i * 5), text: `How does the ${plant} row look this week, and what should happen with bed ${i + 1} next?`, via: 'chat', readsNothing: true,
      ...(closed ? { readAt: ago(now, at - 2) } : {}),
      answer: { text: longAnswer(k, i), at: ago(now, at + 55 - i * 5), part: true },
    }))
    const ask = `The new canes for the ${plant} row came in two lengths. Which one goes on bed ${k}?`
    return {
      id: threadId(k), title: `${decides ? 'Which canes for' : 'This week on'} the ${plant} row ${k}`, titled: true, state: decides ? 'needs' : 'answered', createdAt: ago(now, at + 90), updatedAt: ago(now, at),
      ...(decides ? { reply: ask, replyAt: ago(now, at), options: [{ label: 'The long canes', description: 'They reach the top wire.' }, { label: 'The short canes', description: 'They stand up to the wind.' }] } : {}),
      ...(closed ? { closed: { how: 'acked', at: ago(now, at - 2), by: 'user' } } : {}),
      // A few are with a task of the heavy page, one of their own each.
      ...(!closed && n % 10 === 2 ? { tasks: [`draws-${1000 + n}`] } : {}),
      messages,
    }
  })
}

export interface ScrollPage {
  task: string
  sid: string
  /** The Threads list, and the box that scrolls it. */
  list: Locator
  scroller: Locator
  ids: string[]
  /** The task's own agent writes on one of its threads, through the server: the page hears it as from any agent. */
  agentWrites: (k: number, words: string) => Promise<void>
  close: () => Promise<void>
}

/** The heavy page with that task's Threads open over its chat, in the List, every card drawn, at rest. The spec serves the production bundle first. */
export async function openScrollPage(page: Page, request: APIRequestContext): Promise<ScrollPage> {
  if (TEST_PORT === 3456) throw new Error('This page writes a task and its threads: a test server only')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const stamp = Date.now().toString(36)
  const task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Plan the beds ${stamp}`, project: `Beds ${stamp}`, source: 'local' })).task.id
  const file = `${walnutHome}/org/threads/${task}.json`
  let release: RestoreServerFlags | undefined
  const close = async () => {
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await release?.(request)
    await removeTask(request, task)
    fs.rmSync(file, { force: true })
  }
  try {
    await send(request, 'patch', `/api/tasks/${task}`, { threads_on: true })
    const sid = await startNode(request, task)
    const made = scrollThreads()
    fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ version: 1, taskId: task, threads: made }))
    await expect.poll(async () => ((await (await request.get(`/api/v1/tasks/${task}/threads`)).json()) as { threads?: Array<{ id: string }> }).threads?.some((x) => x.id === threadId(1)) ?? false, { timeout: 30_000 }).toBe(true)
    release = await holdServerFlags(request, walnutHome, SERVER_FLAGS)
    // The first write of a file made by hand stores every thread anew (its numbers, its answers as replies), and the page draws every card for it.
    // A file the server wrote is past that, so it is done here, not in the first press a spec measures (press-draws-the-list.test.ts counts that one).
    await send(request, 'patch', `/api/v1/tasks/${task}/threads/${made.at(-1)!.id}`, { title: 'Water the last bed' })
    await trackSocket(page)
    await openHeavyHome(page, DAILY_FLAGS)
    await page.evaluate((id) => window.dispatchEvent(new CustomEvent('main:open-session', { detail: { sessionId: id } })), sid)
    const column = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
    await expect(column).toBeVisible({ timeout: 30_000 })
    const chip = column.getByTestId('session-threads-chip')
    await expect(chip).toHaveCount(1, { timeout: 30_000 })
    // In a column of four the header keeps the chip behind its More: the panel is made whole first.
    if (!(await chip.isVisible())) await column.locator('.session-panel-expand').click()
    await expect(chip).toBeVisible({ timeout: 30_000 })
    await rest(page)
    if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
    const list = column.locator('[data-testid="session-threads-pane"] [data-testid="org-threads"]')
    await expect(list).toBeVisible({ timeout: 30_000 })
    await expect.poll(async () => {
      const a = await list.locator('[data-testid="org-thread"]').count()
      await page.waitForTimeout(1_000)
      return a >= WAITING && (await list.locator('[data-testid="org-thread"]').count()) === a
    }, { timeout: 90_000, message: 'every card is drawn' }).toBe(true)
    await rest(page)
    const ids = await list.locator('[data-testid="org-thread"]').evaluateAll((cs) => cs.map((c) => c.getAttribute('data-thread-id')!))
    const agentWrites = async (k: number, words: string) => {
      const res = await request.patch(`/api/v1/tasks/${task}/threads/${threadId(k)}`, { data: { reply: words, state: 'answered' }, headers: { 'x-walnut-caller-sid': sid } })
      expect(res.ok(), await res.text()).toBe(true)
    }
    return { task, sid, list, scroller: column.locator('.session-threads-body'), ids, agentWrites, close }
  } catch (e) {
    await close()
    throw e
  }
}

/** Keeps the page's real sockets, so `reconnect` can close the one in use. Before the page's other WebSocket wrappers. */
async function trackSocket(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __labSockets: WebSocket[] }
    w.__labSockets = []
    const Native = window.WebSocket
    window.WebSocket = class extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols)
        if (new URL(String(url), location.href).pathname === '/ws') w.__labSockets.push(this)
      }
    }
  })
}

/** The socket goes away under the page and it connects again by itself, as at a server restart. */
export async function reconnect(page: Page): Promise<void> {
  const before = await page.evaluate(() => {
    const s = (window as unknown as { __labSockets: WebSocket[] }).__labSockets
    s.at(-1)?.close(4000, 'lab')
    return s.length
  })
  await page.waitForFunction((n) => {
    const s = (window as unknown as { __labSockets: WebSocket[] }).__labSockets
    return s.length > n && s.at(-1)!.readyState === WebSocket.OPEN
  }, before, { timeout: 30_000 })
}

/** One event handed to the page as the server's, without waiting for what it does. */
export const play = (page: Page, name: string, data: Record<string, unknown>): Promise<void> => page.evaluate(([n, d]) => {
  void (window as unknown as { __play: (name: string, data: unknown) => Promise<unknown> }).__play(n as string, d)
}, [name, data] as const)

export interface StepRead {
  step: string
  /** How long the step took, ms by the wall. */
  ms: number
  /** Main-thread CPU of the step, ms, and the share of the step it is. */
  cpuMs: number
  share: number
  /** Its tasks of 50 ms of CPU or more, and of 200 ms by the wall: how many, their sum and the longest. */
  long: { n: number; ms: number; max: number }
  wall200: { n: number; ms: number; max: number }
  /** Frames the main thread made. */
  frames: number
  /** What the CPU went to, ms: script, style, layout, paint and its preparation. */
  by: Record<string, number>
  draws: Record<string, number>
  /** The functions with the most time of their own, ms, with where they are in the build. */
  top: string[]
}

interface TraceEvent { name: string; ph: string; ts: number; dur?: number; tdur?: number; pid: number; tid: number; args?: { data?: Record<string, unknown> } }
const KINDS: Record<string, string> = { UpdateLayoutTree: 'style', Layout: 'layout', PrePaint: 'prepaint', Paint: 'paint', Layerize: 'paint', Commit: 'paint', HitTest: 'hit test', V8GCFinalizer: 'gc', MajorGC: 'gc', MinorGC: 'gc' }

/** One step read from Chrome's trace and its CPU profile. `out`: where the profile is kept, for a look by hand. */
export async function record(page: Page, cdp: CDPSession, step: string, act: () => Promise<void>, out?: string): Promise<StepRead> {
  await rest(page)
  const events: TraceEvent[] = []
  const take = (e: { value: unknown[] }) => { events.push(...(e.value as TraceEvent[])) }
  cdp.on('Tracing.dataCollected', take)
  await cdp.send('Profiler.enable')
  await cdp.send('Profiler.setSamplingInterval', { interval: 500 })
  await cdp.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'blink.user_timing'], excludedCategories: ['*'] } } as never)
  await cdp.send('Profiler.start')
  const before = await countsNow(page)
  await page.evaluate(() => performance.mark('lab:start'))
  const t0 = Date.now()
  await act()
  const ms = Date.now() - t0
  await page.evaluate(() => performance.mark('lab:end'))
  const after = await countsNow(page)
  const { profile } = await cdp.send('Profiler.stop')
  const done = new Promise<void>((r) => { cdp.once('Tracing.tracingComplete', () => r()) })
  await cdp.send('Tracing.end')
  await done
  cdp.off('Tracing.dataCollected', take)
  if (out) fs.writeFileSync(out, JSON.stringify(profile))
  const start = events.find((e) => e.name === 'lab:start')!, end = events.find((e) => e.name === 'lab:end')!
  const main = events.filter((e) => e.pid === start.pid && e.tid === start.tid && e.ph === 'X' && e.ts >= start.ts && e.ts <= end.ts)
  const tasks = main.filter((e) => e.name === 'RunTask')
  const sum = (l: number[]) => ({ n: l.length, ms: Math.round(l.reduce((a, b) => a + b, 0)), max: Math.round(Math.max(0, ...l)) })
  const cpuMs = tasks.reduce((a, e) => a + (e.tdur ?? 0), 0) / 1000
  const by: Record<string, number> = {}
  for (const e of main) { const k = KINDS[e.name]; if (k) by[k] = (by[k] ?? 0) + (e.tdur ?? 0) / 1000 }
  for (const k of Object.keys(by)) by[k] = Math.round(by[k]!)
  const draws: Record<string, number> = {}
  for (const [k, v] of Object.entries(after)) { const d = v - (before[k] ?? 0); const name = k.split('@')[0]!; if (d > 0 && !(name !== k && name in after)) draws[name] = (draws[name] ?? 0) + d }
  return {
    step, ms, cpuMs: Math.round(cpuMs), share: Math.round((cpuMs / ms) * 100) / 100,
    long: sum(tasks.map((e) => (e.tdur ?? 0) / 1000).filter((x) => x >= 50)), wall200: sum(tasks.map((e) => (e.dur ?? 0) / 1000).filter((x) => x >= 200)),
    frames: main.filter((e) => e.name === 'Commit').length, by, draws, top: topOf(profile as never),
  }
}

interface Profile { nodes: Array<{ id: number; callFrame: { functionName: string; url: string; lineNumber: number }; children?: number[] }>; samples: number[]; timeDeltas: number[] }
/** The functions with the most time of their own. */
export function topOf(p: Profile, n = 14): string[] {
  const at = new Map(p.nodes.map((x) => [x.id, x.callFrame]))
  const self = new Map<string, number>()
  p.samples.forEach((id, i) => {
    const f = at.get(id)!
    const key = `${f.functionName || '(anonymous)'} ${f.url.split('/').pop() ?? ''}:${f.lineNumber + 1}`
    self.set(key, (self.get(key) ?? 0) + (p.timeDeltas[i] ?? 0) / 1000)
  })
  return [...self].filter(([k]) => !/^\((idle|program|root)\)/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, ms]) => `${Math.round(ms)} ${k}`)
}
