/**
 * The close motion (experiment threads_close_motion) on the surfaces beyond the flat Threads list,
 * measured frame by frame in the page (web/src/components/org/leave-handover.ts, leave-glide.ts):
 *  1. The only card above the chat, the chat's top in flow: the top keeps its room until the card
 *     has faded, then the chat's box takes the room in by the glide, and its words never move: a chat
 *     too short to scroll keeps the room above its first row (SessionActionStrip.tsx keepRoom).
 *  2. The same with the top floating on glass over the chat (chat_glass_edges).
 *  3. A task row's card in the lead's Tasks (the row is the card): it fades with its section, whose
 *     head goes with it, then the sections below glide up. (On Home by state a row whose card goes
 *     moves to another section, its asks with it: that is the row's move, never a close of the card.)
 *  4. Threads only, grouped by state: a card leaving a group with others in it, then the last card
 *     of a group leaving, its head fading with it in the same box and the group below gliding up:
 *     React takes the group away a commit after the card, the motion puts it back around the card's
 *     copy, its keeper of a part of a pixel before it, and the group below stays still until it glides.
 *  5. Threads only under the see-through header (chat_glass_edges): the card nearest the top leaves;
 *     its copy is drawn under the header at every frame, never over it.
 * Each (the striped grey box and its 3 s hold retired on 2026-12-07): no grey layer, the copy fading in
 * its place from the press, gone by closeEnd, what is below
 * it moving only once the box is faint and at most about 20 px a frame, judged only on frames dense
 * enough to show it in the steps that move (denseSample, movingWindows: a sparse sample is taken again
 * on a fresh card; no dense try fails as "could not measure"), on the built page (agent-text.config.ts).
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { setReport } from './agent-text-entry-helpers'
import { showTasks } from './org-view-helpers'
import { startProofVideo } from './proof-video'
import { FADE_MS } from '../../../web/src/components/org/close-motion'
import { clickAt, endWithoutConclusion, judgeUnder } from './event-start'
import { pinPageFlags } from './page-flags'
import { restoreOneCard, setOneCard, type OneCardWas } from './one-card-helpers'
import { OUT, STAMP, afterRest, call, closeEnd, denseSample, expectFadesInPlace, fadeWaitedMs, framesDrawn, untilRecorded, frameControl, framesJudged, goneAt, goneBounds, longestFrame, maxMove, movingWindows, expectGlide, peakSpeed, since, stopFrames, threadsOf, unseenBounds, untilGone, watchFrames, type Rec } from './thread-close-motion-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const ON = ['threads_one_card', 'threads_leave_at_once', 'threads_close_motion']
const ids = { task: '', sid: '' }
/** The project's lead: its Threads are grouped by state (a leader's, the Brief off). */
const lead = { task: '', sid: '' }
const made: string[] = []
const measured: Record<string, unknown> = {}
let oneCardWas: OneCardWas | null = null
const api = threadsOf(ids)
const leadApi = threadsOf(lead)
const PICK = `Paint it green ${STAMP}`
const PROJECT = `Close surfaces ${STAMP}`

// Each test makes its own cards, so one that fails never skips the rest.
test.describe.configure({ mode: 'default' })
test.setTimeout(240_000)
test.use({ viewport: { width: 1280, height: 900 } })

/** The task's session asks him on a thread of its own, with two choices: a card under its row and in Needs you. */
async function asks(request: APIRequestContext, title: string, on = ids): Promise<string> {
  const { thread } = await call<{ thread: { id: string } }>(request, 'post', `${threadsOf(on).url()}/open`, {
    title: `${title} ${STAMP}`, text: `Which colour for the ${title}? Green matches the fence, grey hides the dirt. ${STAMP}`,
    reply: `Which colour for the ${title}? Green matches the fence, grey hides the dirt. ${STAMP}`, state: 'needs', from: 'node',
    user_kind: 'user_own', user_kind_why: 'It is his own shed.',
    // Each choice says what its tap starts, as a real card does.
    options: [
      { id: 'green', label: PICK, detail: 'I order the green paint and book the painter.', recommended: true },
      { id: 'grey', label: `Paint it grey ${STAMP}`, detail: 'I order the grey paint and book the painter.' },
    ],
  }, on.sid)
  return thread.id
}
/** The task's status names its thread: what the row's card and the chat's top draw. */
async function statusNames(request: APIRequestContext, thread: string): Promise<void> {
  await expect.poll(async () => {
    const s = ((await (await request.get(`/api/tasks/${ids.task}`)).json()).task?.user_status ?? {}) as { source?: string; threads?: { id?: string } }
    return `${s.source}|${s.threads?.id}`
  }, { timeout: 60_000 }).toBe(`thread|${thread}`)
}

async function open(page: Page, flags: readonly string[], off: readonly string[] = [], sid = ids.sid): Promise<Locator> {
  await isolateUiPrefs(page)
  await page.addInitScript(() => { try { localStorage.setItem('walnut.motion', 'full') } catch { /* storage blocked */ } })
  await pinPageFlags(page, flags, off)
  await seedColumns(page, [sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  return panel
}

/** Marks what the frames follow (`data-cm`): the panel's first and last message and its threads chip. */
async function markChat(panel: Locator): Promise<void> {
  await panel.evaluate((p) => {
    p.querySelectorAll('[data-cm]').forEach((e) => e.removeAttribute('data-cm'))
    const msgs = p.querySelectorAll('.session-panel-body .session-msg')
    msgs[msgs.length - 1]?.setAttribute('data-cm', 'last')
    if (msgs.length > 1) msgs[0]!.setAttribute('data-cm', 'first')
    p.querySelector('[data-testid="session-threads-chip"]')?.setAttribute('data-cm', 'chip')
  })
}
const chat = () => ({ chip: '[data-cm="chip"]', first: '[data-cm="first"]', last: '[data-cm="last"]', composer: `.main-page-session-column .session-panel[data-session-id="${ids.sid}"] .session-panel-input .chat-input-box` })

/**
 * Inside the hold of the copy that just appeared: whether it is a card's own copy inside a group the
 * motion put back around it (adopt: React removed the group a commit after the card), and where its
 * keeper stands.
 */
async function wrapOf(page: Page): Promise<{ copy: string; inGroup: boolean; part: number; keeper: boolean; keeperBeforeGroup: boolean }> {
  await expect(page.locator('[data-testid="thread-leaving"]')).toHaveCount(1, { timeout: 15_000 })
  await expect.poll(() => page.evaluate(() => {
    const copy = document.querySelector('[data-testid="thread-leaving"]')
    return !!copy?.parentElement?.closest('.org-thread-group[data-leaving]')
  }), { timeout: 5_000 }).toBe(true)
  return page.evaluate(() => {
    const copy = document.querySelector<HTMLElement>('[data-testid="thread-leaving"]')!
    const group = copy.parentElement?.closest<HTMLElement>('.org-thread-group[data-leaving]') ?? null
    const keeper = document.querySelector<HTMLElement>('[data-testid="thread-leaving-keeper"]')
    return { copy: copy.tagName, inGroup: !!group, part: (group?.getBoundingClientRect().height ?? 0) % 1, keeper: !!keeper, keeperBeforeGroup: !!keeper && keeper.nextElementSibling === group }
  })
}

/**
 * The common bar every surface meets: no copy left at the end, `still` never moved, no grey layer and
 * the copy in its place, only growing fainter, until the glide; where frames are judged (framesJudged)
 * gone by closeEnd, `below` still until the copy is faint and never over about 20 px a frame.
 * `reasons`: event-start.ts's, for endWithoutConclusion at the test's end.
 * `staysPut`: nothing he reads moves (`below` is empty), so the close is over for him once the card is out of sight.
 */
function expectClose(r: Rec, below: readonly string[], still: readonly string[], name: string, reasons: string[], staysPut = false): Record<string, unknown> {
  fs.mkdirSync(OUT, { recursive: true })
  fs.writeFileSync(`${OUT}/frames-${name}.json`, JSON.stringify(r))
  expect(r.frames.at(-1)!.ghosts.length, 'no copy left at the end').toBe(0)
  for (const id of still) expect(maxMove(r, id), `${id} never moves`).toBeLessThanOrEqual(1)
  const held = expectFadesInPlace(r)
  if (!framesJudged()) return { framesJudged: false, held, movedPx: Object.fromEntries(still.map((id) => [id, +maxMove(r, id).toFixed(1)])) }
  const early = r.frames.filter((f) => f.ghosts.length && f.ghosts[0]!.opacity > 0.15)
  for (const id of below) {
    const start = r.frames[0]!.cards[id]
    if (typeof start !== 'number') continue
    for (const f of early) expect(Math.abs((f.cards[id] ?? start) - start), `${id} at ${Math.round(since(r, f))} ms, box at ${f.ghosts[0]!.opacity.toFixed(2)}`).toBeLessThanOrEqual(2)
    expectGlide(r, id)
  }
  const gone = goneAt(r)
  // By the fade and the glide for a card of the usual height, later for a taller glide (closeEnd). A frame the page
  // itself held back (its own render work, as long with the motion off) shows the end only when it is
  // drawn: that wait (at most DENSE_FRAME_MS in a sample judged at all) counts on top.
  const far = Math.max(0, ...below.map((id) => maxMove(r, id)))
  const lateMs = Math.max(0, longestFrame(r) - 50)
  if (staysPut) judgeUnder(reasons, `${name}: out of his sight by the end of its fade`, unseenBounds(r), FADE_MS + 120 + fadeWaitedMs(r) + lateMs)
  const bound = closeEnd(r, below) + lateMs
  if (!staysPut) judgeUnder(reasons, `${name}: gone by the end of its plan, for a glide of ${Math.round(far)} px and a frame held ${Math.round(lateMs)} ms`, goneBounds(r), bound)
  return {
    // The longest the page went without a frame from his action on (its own render work: the motion
    // is timed, so a late frame shows it as far as it has come).
    longestFrameMs: Math.round(longestFrame(r)),
    held, goneMs: Math.round(gone), glidePx: Math.round(far),
    peakPxMs: Object.fromEntries(below.map((id) => [id, +peakSpeed(r, id).toFixed(3)])),
    movedPx: Object.fromEntries([...below, ...still].map((id) => [id, +maxMove(r, id).toFixed(1)])),
  }
}

test.beforeAll(async ({ browser, request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('These checks write tasks and threads: run them on a test server, never production')
  oneCardWas = await setOneCard(request, true)
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  // A project with two or more teams gets a lead (org_contact): its Tasks list the project's asks.
  for (const title of [`Compost ${STAMP}`, `Hedges ${STAMP}`]) made.push((await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await call<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { task } = await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Shed ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: lead.task })
  made.push(task.id)
  ids.task = task.id
  await call(request, 'patch', `/api/tasks/${task.id}`, { threads_on: true })
  await call(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: task.id })
  await expect.poll(async () => (ids.sid = (await (await request.get(`/api/tasks/${task.id}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  await call(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: lead.task })
  await expect.poll(async () => (lead.sid = (await (await request.get(`/api/tasks/${lead.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  // Its first turn's own report lands a moment after the turn: then it waits on something outside,
  // so a thread that asks him is what its status names.
  await expect.poll(async () => ((await (await request.get(`/api/tasks/${task.id}`)).json()).task?.status_report?.state ?? '') as string, { timeout: 60_000 }).not.toBe('')
  await setReport(request, task.id, { state: 'waiting', waiting_on: `The paint shop ${STAMP}`, waiting_kind: 'outside' },
    (s) => s.state === 'waiting' && String(s.waitingOn ?? '').includes(STAMP))
  // The control: Acknowledge on the only card above the chat with the motion switch off (it leaves at
  // once), so frames are judged only where the page can show them.
  await frameControl(browser, async (page) => {
    await api.fresh(request, 'Control', 1)
    const panel = await open(page, [...ON.filter((f) => f !== 'threads_close_motion'), 'top_thread'], ['chat_glass_edges', 'threads_close_motion'])
    const chip = panel.getByTestId('session-threads-chip')
    await expect(chip).toBeVisible({ timeout: 30_000 })
    if ((await chip.getAttribute('aria-pressed')) === 'true') await chip.click()
    const top = panel.getByTestId('session-top')
    await expect(top.getByTestId('org-thread')).toHaveCount(1, { timeout: 15_000 })
    await markChat(panel)
    const ack = top.getByTestId('org-thread-ack')
    await ack.hover()
    await watchFrames(page, chat())
    await ack.click()
    await untilRecorded(page, 1_000)
    return stopFrames(page)
  })
})

test.afterAll(async ({ request }) => {
  fs.mkdirSync(OUT, { recursive: true })
  fs.writeFileSync(`${OUT}/measured-surfaces-${test.info().project.name}.json`, JSON.stringify(measured, null, 2))
  await restoreOneCard(request, oneCardWas)
  for (const id of [...made].reverse()) {
    const t = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
    if (t?.session_id) await request.post(`/api/v1/sessions/${t.session_id}/terminate`, { data: { force: true } })
    await request.delete(`/api/tasks/${id}?force=true`)
  }
})

for (const glass of [false, true]) {
  test(`the only card above the chat${glass ? ', on glass' : ''}: it fades in its place, and the words of the chat under it never move`, async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    const label = glass ? 'Glass' : 'Top'
    await api.fresh(request, label, 1)
    const video = await startProofVideo(page)
    const panel = await open(page, [...ON, 'top_thread', ...(glass ? ['chat_glass_edges'] : [])], glass ? [] : ['chat_glass_edges'])
    const chip = panel.getByTestId('session-threads-chip')
    await expect(chip).toBeVisible({ timeout: 30_000 })
    if ((await chip.getAttribute('aria-pressed')) === 'true') await chip.click()
    const top = panel.getByTestId('session-top')
    await video.caption(`The only card above the chat${glass ? ' (on glass)' : ''}: Acknowledge, it fades in place, and the chat stays where it is`)
    const r = await denseSample(`the only card above the chat${glass ? ' on glass' : ''}`, async (n) => {
      if (n) await api.fresh(request, `${label}${n}`, 1)
      await expect(top).toBeVisible({ timeout: 15_000 })
      await expect(top.getByTestId('org-thread')).toHaveCount(1)
      await expect(page.locator('[data-testid="thread-leaving"]')).toHaveCount(0)
      if (glass) await expect(top).toHaveAttribute('data-float', '')
      else await expect(top).not.toHaveAttribute('data-float', '')
      await markChat(panel)
      const ack = top.getByTestId('org-thread-ack')
      await ack.hover()
      await watchFrames(page, chat())
      const sentAt = await clickAt(page, ack)
      await untilGone(page, 10_000)
      await afterRest(page, 27)
      return stopFrames(page, sentAt)
    }, (x) => movingWindows(x, closeEnd(x, ['first', 'last'])))
    await video.hold(800)
    await expect(top).toHaveCount(0)
    expect(r.frames.at(-1)!.ghosts.length).toBe(0)
    const reasons: string[] = []
    const words = ['first', 'last'], frame = ['chip', 'composer']
    // The room the card left is kept at its exact height (SessionActionStrip.tsx keepRoom), so not even part of a pixel of it goes.
    for (const id of words) expect(maxMove(r, id), `${id}: the words stand still`).toBeLessThan(0.1)
    const m = expectClose(r, [], [...words, ...frame], glass ? 'chat-top-glass' : 'chat-top', reasons, true)
    measured[glass ? 'chatTopGlass' : 'chatTop'] = m
    console.log(`close motion, the only card above the chat${glass ? ' on glass' : ''}`, JSON.stringify(m))
    await video.stop(glass ? 'close-motion-chat-top-glass' : 'close-motion-chat-top')
    expect(errors).toEqual([])
    endWithoutConclusion(test, reasons)
  })
}

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`

test('a task row\'s card in the lead\'s Tasks: it fades in place with its section, then the sections below glide up', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await api.closeAll(request)
  await statusNames(request, await asks(request, 'shed door'))
  const video = await startProofVideo(page)
  await open(page, ON)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.getByTestId('org-search').fill(PROJECT)
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(PROJECT)}"]`).click()
  await expect(page.getByTestId('org-detail')).toHaveAttribute('data-key', rowKey(PROJECT))
  await showTasks(page)
  const rail = page.getByTestId('org-rail')
  const card = rail.locator(`[data-testid="thread-ask-card"][data-task-id="${ids.task}"]`)
  await video.caption('The lead\'s Tasks: a choice answers the card, it fades in place with its section, then the list closes up')
  const { r, marked } = await denseSample('a task row\'s card', async (n) => {
    if (n) await statusNames(request, await asks(request, `shed door ${n}`))
    await expect(card).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('[data-testid="thread-leaving"]')).toHaveCount(0)
    // What the frames follow: the section head over it and the first section under it.
    const marked = await card.evaluate((c) => {
      document.querySelectorAll('[data-cm]').forEach((e) => e.removeAttribute('data-cm'))
      const section = c.closest('[data-testid="org-task-section"]')
      section?.querySelector('[data-testid="org-task-section-head"]')?.setAttribute('data-cm', 'head')
      let next = section?.nextElementSibling ?? null
      while (next && !(next as HTMLElement).offsetHeight) next = next.nextElementSibling
      next?.setAttribute('data-cm', 'next')
      return { section: section?.getAttribute('data-tab') ?? null, cards: section?.querySelectorAll('[data-testid="org-thread"]').length ?? 0, next: next?.getAttribute('data-tab') ?? next?.className ?? null }
    })
    console.log('the card\'s section', JSON.stringify(marked))
    const pick = card.getByTestId('org-answer-option').first()
    await pick.hover()
    await watchFrames(page, { next: '[data-cm="next"]', '~head': '[data-cm="head"]', rail: '[data-testid="org-rail"]' })
    const sentAt = await clickAt(page, pick)
    await untilGone(page, 10_000)
    await afterRest(page, 27)
    return { r: await stopFrames(page, sentAt), marked }
  }, (x) => movingWindows(x.r, closeEnd(x.r, ['next'])))
  await video.hold(800)
  await expect(card).toHaveCount(0)
  const reasons: string[] = []
  const m = expectClose(r, marked.next ? ['next'] : [], ['rail'], 'task-row', reasons)
  measured.taskRow = { ...m, section: marked }
  console.log('close motion, a task row\'s card', JSON.stringify(measured.taskRow))
  await video.stop('close-motion-task-row')
  expect(errors).toEqual([])
  endWithoutConclusion(test, reasons)
})

/** The task's page is its Threads, grouped by state (Threads only). */
async function threadsOnly(page: Page, request: APIRequestContext, glass: boolean): Promise<Locator> {
  await call(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: true })
  const panel = await open(page, [...ON, 'threads_modes', 'brief_off', ...(glass ? ['chat_glass_edges'] : [])], glass ? [] : ['chat_glass_edges'], lead.sid)
  const view = panel.getByTestId('threads-only-view')
  await expect(view).toBeVisible({ timeout: 30_000 })
  return view
}
const IN_VIEW = '[data-testid="threads-only-view"]'
const CARD = (id: string) => `[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`
const GROUP = (g: string) => `[data-testid="threads-only-view"] [data-testid="org-thread-group"][data-group="${g}"]`

// 2026-12-02, Linux WebKit: a card answered near the end of the list while another close held the box
// (its rows gliding) moved 74px: WebKit pulled the box as the card went out and back in, and the keeper,
// standing down for that close, put nothing back.
test('Threads only, two closes near the end: the second card holds still while it fades', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const opened = await leadApi.fresh(request, 'Eleven', 3)
  const needs = await asks(request, 'shed door', lead)
  const view = await threadsOnly(page, request, false)
  await expect(view.locator(CARD(needs))).toBeVisible({ timeout: 30_000 })
  for (const id of opened) await expect(view.locator(CARD(id))).toBeVisible()
  const last = (await view.locator('[data-testid="org-thread"]').evaluateAll((els, ids) => els.map((e) => (e as HTMLElement).dataset.threadId!).filter((id) => ids.includes(id)), opened)).at(-1)!
  // Near the end: less room below the view than the answered card's answer box.
  await page.evaluate(() => { const b = document.querySelector<HTMLElement>('[data-testid="threads-only-view"]')!; b.scrollTop = b.scrollHeight - b.clientHeight - 60 })
  await framesDrawn(page, 18)
  // His Acknowledge on the last card, and his answer on the Needs you card while that close holds the box.
  const r = await page.evaluate(({ last, needs }) => new Promise<{ at: number; top: number | null; opacity: number | null; held: boolean }[]>((done) => {
    const b = document.querySelector<HTMLElement>('[data-testid="threads-only-view"]')!
    const q = (sel: string) => document.querySelector<HTMLElement>(sel)!
    const frames: { at: number; top: number | null; opacity: number | null; held: boolean }[] = []
    let second = 0
    // The card itself, followed on its way out (its copy is hidden from every query).
    const card = q(`[data-testid="org-thread"][data-thread-id="${needs}"]`)
    const tick = (ts: number) => {
      const el = card.isConnected ? card : null
      frames.push({ at: second ? ts - second : -1, top: el ? el.getBoundingClientRect().top : null, opacity: el ? Number(getComputedStyle(el).opacity) : null, held: b.hasAttribute('data-scroll-held') })
      if (!second || performance.now() - second < 1_500) requestAnimationFrame(tick); else done(frames)
    }
    q(`[data-thread-id="${last}"] [data-testid="org-thread-ack"]`).click()
    requestAnimationFrame(tick)
    const answer = () => {
      if (!b.hasAttribute('data-scroll-held')) { setTimeout(answer, 10); return }
      second = performance.now()
      q(`[data-thread-id="${needs}"] [data-testid="org-answer-option"]`).click()
    }
    setTimeout(answer, 10)
  }), { last, needs })
  const after = r.filter((f) => f.at >= 0)
  expect(after[0]?.held, 'answered while the first close held the box').toBe(true)
  const top0 = after.find((f) => f.top !== null)!.top!
  for (const f of after.filter((x) => x.top !== null && (x.opacity ?? 1) > 0.15)) expect(Math.abs(f.top! - top0), `the answered card at ${Math.round(f.at)} ms`).toBeLessThanOrEqual(1)
  await expect(view.locator('[data-testid="thread-leaving"]')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('Threads only, by state: a card leaves its group, then the last card of a group leaves and its head goes with it, calmly', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  /** Three answered cards and, newest and so above them, one that asks him: all four under Needs you. */
  const cards = async (n: number) => {
    const opened = await leadApi.fresh(request, `Ten${n || ''}`, 3)
    return { opened, needs: await asks(request, `shed roof${n ? ` ${n}` : ''}`, lead) }
  }
  let made3 = await cards(0)
  const video = await startProofVideo(page)
  const view = await threadsOnly(page, request, false)
  const card = (id: string) => view.locator(CARD(id))
  const cardSel = (id: string) => `${IN_VIEW} ${CARD(id)}`
  /** The answered cards' group, and its cards top to bottom, once all are drawn and none is on its way out. */
  const home = async () => {
    await expect(card(made3.needs)).toBeVisible({ timeout: 30_000 })
    for (const id of made3.opened) await expect(card(id)).toBeVisible()
    await expect(view.locator('[data-testid="thread-leaving"]')).toHaveCount(0)
    const groups = await view.locator('[data-testid="org-thread-group"]').evaluateAll((els) => els.map((g) => ({
      group: (g as HTMLElement).dataset.group!, cards: Array.from(g.querySelectorAll<HTMLElement>('[data-testid="org-thread"]')).map((c) => c.dataset.threadId!),
    })))
    console.log('Threads only groups', JSON.stringify(groups))
    const at = groups.find((g) => made3.opened.every((id) => g.cards.includes(id)))!
    expect(at, 'the three answered cards in one group').toBeTruthy()
    return { group: at.group, read: at.cards.filter((id) => made3.opened.includes(id)) }
  }
  // a. A card leaves a group that keeps others: the cards below it in the group glide up.
  await video.caption('Threads only: Acknowledge on a card of Needs you, the others stay in their group')
  const a = await denseSample('Threads only, a card of a group', async (n) => {
    if (n) made3 = await cards(n)
    const { group, read } = await home()
    const ack = card(read[1]!).getByTestId('org-thread-ack')
    await ack.hover()
    await watchFrames(page, { needs: cardSel(made3.needs), above: cardSel(read[0]!), below: cardSel(read[2]!), readHead: `${GROUP(group)} [data-testid="org-thread-group-head"]` })
    const sentAt = await clickAt(page, ack)
    await untilGone(page, 10_000)
    await afterRest(page, 27)
    return { r: await stopFrames(page, sentAt), group, read }
  }, (x) => movingWindows(x.r, closeEnd(x.r, ['below'])))
  const reasons: string[] = []
  measured.groupedCard = expectClose(a.r, ['below'], ['needs', 'above', 'readHead'], 'grouped-card', reasons)
  console.log('close motion, Threads only, a card of a group', JSON.stringify(measured.groupedCard))
  // b. The last card of a group: its head fades with it in one box, then the groups below glide up.
  // Needs you holds the decision alone; under it Working, folded, with a card in it already (his answer
  // puts the decided one there too, so no head comes in while the frames are read), then Waiting, open.
  await video.caption('The last card of Needs you leaves: its head fades with it, then Working and Waiting glide up')
  await leadApi.closeAll(request)
  const standsIn = async (name: string, state: 'working' | 'pending') => {
    const id = await leadApi.answered(request, name)
    await call(request, 'patch', `${leadApi.url()}/${id}`, { state }, lead.sid)
    return id
  }
  await standsIn('gutter', 'working')
  const waits = await standsIn('downpipe', 'pending')
  const alone = async (title: string) => { made3 = { opened: [], needs: await asks(request, title, lead) } }
  await alone('shed roof last')
  const headIn = (g: string) => `${GROUP(g)} [data-testid="org-thread-group-head"]`
  await expect(page.locator(headIn('working'))).toBeVisible({ timeout: 30_000 })
  await expect(page.locator(headIn('waiting'))).toBeVisible({ timeout: 30_000 })
  if ((await page.locator(headIn('waiting')).getAttribute('aria-expanded')) !== 'true') await page.locator(headIn('waiting')).click()
  await expect(card(waits)).toBeVisible()
  // The two just put there each left a line ("Moved to ...") in Needs you, which would keep the group: he takes them away.
  const lines = page.locator(`${IN_VIEW} [data-testid="org-thread-move-note"]`)
  await expect.poll(async () => {
    await lines.getByTestId('org-thread-move-close').evaluateAll((els) => els.forEach((el) => (el as HTMLElement).click()))
    return lines.count()
  }, { timeout: 15_000 }).toBe(0)
  const rb = await denseSample('Threads only, the last card of a group', async (n) => {
    if (n) await alone(`shed roof again ${n}`)
    await expect(card(made3.needs)).toBeVisible({ timeout: 30_000 })
    await expect(view.locator('[data-testid="thread-leaving"]')).toHaveCount(0)
    await expect(page.locator(`${GROUP('needs')} [data-testid="org-thread"]:not([data-copy])`), 'the decision is alone in its group').toHaveCount(1)
    await expect(page.locator(headIn('working'))).toHaveAttribute('aria-expanded', 'false')
    const pick = card(made3.needs).getByTestId('org-answer-option').first()
    await pick.hover()
    // At rest before the first frame is read: the lines just taken away and the card that just came have settled.
    await framesDrawn(page, 30)
    await watchFrames(page, { first: cardSel(waits), nextHead: headIn('working'), waitingHead: headIn('waiting'), '~needsHead': `${GROUP('needs')} .org-thread-group-head, [data-leaving] .org-thread-group-head` })
    const sentAt = await clickAt(page, pick)
    const how = await wrapOf(page)
    await untilGone(page, 10_000)
    await afterRest(page, 27)
    return Object.assign(await stopFrames(page, sentAt), { how })
  }, (x) => movingWindows(x, closeEnd(x, ['first', 'nextHead', 'waitingHead'])))
  // React takes the group away a commit after the card (its list empty then): the motion put it back
  // around the card's copy (adopt), and it left the flow as one, its keeper (a height with a part of a
  // pixel) before the group, the cards below held where they stood until the glide (expectClose).
  console.log('close motion, the group around the last card', JSON.stringify(rb.how))
  expect(rb.how.copy, 'the card\'s own copy').toBe('LI')
  expect(rb.how.inGroup, 'the group React removed a commit later, put back around it').toBe(true)
  // A group of a height with a part of a pixel has its keeper before it from the hold on (put in the
  // list as it left the flow, that frame would take 250 ms); one of whole pixels needs none.
  if (rb.how.part >= 0.01) expect(rb.how.keeperBeforeGroup, `its keeper before the group (its height's part ${rb.how.part.toFixed(3)} px)`).toBe(true)
  else expect(rb.how.keeper).toBe(false)
  await video.hold(800)
  await expect(page.locator(GROUP('needs'))).toHaveCount(0)
  measured.groupedLast = expectClose(rb, ['first', 'nextHead', 'waitingHead'], [], 'grouped-last', reasons)
  // The head: where it stood until it was faint, and fading on the box's own curve, never alone.
  if (framesJudged()) {
    const head = rb.frames.filter((f) => typeof f.cards['~needsHead'] === 'number' && f.ghosts.length)
    expect(head.length, 'the head drawn while its card fades').toBeGreaterThan(1)
    const top0 = head[0]!.cards['~needsHead']!
    for (const f of head.filter((x) => x.ghosts[0]!.opacity > 0.15)) {
      expect(Math.abs(f.cards['~needsHead']! - top0), `the head at ${Math.round(since(rb, f))} ms`).toBeLessThanOrEqual(1)
      expect(Math.abs((f.opacity?.['~needsHead'] ?? 1) - f.ghosts[0]!.opacity), 'the head fades with its card').toBeLessThanOrEqual(0.12)
    }
    ;(measured.groupedLast as Record<string, unknown>).head = { framesDrawn: head.length, movedBeforeFaintPx: 0, fadesWithCard: true }
  }
  console.log('close motion, Threads only, the last card of a group', JSON.stringify(measured.groupedLast))
  await video.stop('close-motion-grouped')
  await call(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: false })
  expect(errors).toEqual([])
  endWithoutConclusion(test, reasons)
})

test('Threads only under the see-through header: the card nearest the top leaves under the glass, never over it', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  let opened = await leadApi.fresh(request, 'Eleven', 8)
  const video = await startProofVideo(page)
  const view = await threadsOnly(page, request, true)
  const glass = `.session-panel[data-session-id="${lead.sid}"] .session-panel-header`
  const cardSel = (id: string) => `${IN_VIEW} ${CARD(id)}`
  await video.caption('Under the see-through header: Acknowledge on the card at the top, its copy stays under the glass')
  const { r, at } = await denseSample('under the see-through header', async (n) => {
    if (n) opened = await leadApi.fresh(request, `Eleven${n}`, 8)
    for (const id of opened) await expect(view.locator(CARD(id))).toHaveCount(1, { timeout: 30_000 })
    await expect(view.locator('[data-testid="thread-leaving"]')).toHaveCount(0)
    // The cards top to bottom; the list scrolled so the first one's top is behind the glass, its Acknowledge below it.
    const read = await view.locator(`[data-testid="org-thread"]:not([data-copy])`).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.threadId!).filter(Boolean))
    const first = read[0]!
    const at = await page.evaluate(({ sel, glass }) => {
    const c = document.querySelector(sel)!
    let v: HTMLElement | null = c.parentElement
    while (v && !/auto|scroll/.test(getComputedStyle(v).overflowY)) v = v.parentElement
    const g = document.querySelector(glass)!.getBoundingClientRect()
    v!.scrollTop += c.getBoundingClientRect().top - (g.bottom - 40)
      return { cardTop: c.getBoundingClientRect().top, glassBottom: g.bottom, scrollTop: v!.scrollTop, box: v!.className }
    }, { sel: cardSel(first), glass })
    expect(at.cardTop, 'the first card\'s top behind the glass').toBeLessThan(at.glassBottom - 20)
    console.log('under the glass', JSON.stringify(at))
    const ack = view.locator(CARD(first)).getByTestId('org-thread-ack')
    await ack.hover()
    await watchFrames(page, { second: cardSel(read[1]!), header: glass }, { box: '[data-testid="threads-only-view"]', glass })
    const sentAt = await clickAt(page, ack)
    await untilGone(page, 10_000)
    await afterRest(page, 27)
    return { r: await stopFrames(page, sentAt), at }
  }, (x) => movingWindows(x.r, closeEnd(x.r, ['second'])))
  await video.hold(800)
  const reasons: string[] = []
  const m = expectClose(r, ['second'], ['header'], 'under-glass', reasons)
  const checked = r.frames.flatMap((f) => f.ghosts).filter((g) => g.under !== null && g.under !== undefined)
  if (framesJudged()) expect(checked.length, 'frames with the copy under the header').toBeGreaterThan(3)
  expect(checked.every((g) => g.under), 'the copy is drawn under the glass at every frame').toBe(true)
  expect(Math.max(...r.frames.map((f) => Math.abs(f.scrollTop - r.frames[0]!.scrollTop))), 'the scroll').toBeLessThanOrEqual(1)
  measured.underGlass = { ...m, framesUnderGlass: checked.length, overGlass: 0 }
  console.log('close motion, under the glass', JSON.stringify(measured.underGlass))
  await video.stop('close-motion-under-glass')
  await call(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: false })
  expect(errors).toEqual([])
  endWithoutConclusion(test, reasons)
})
