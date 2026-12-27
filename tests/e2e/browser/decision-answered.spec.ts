/**
 * A decision he answered, however it was asked: the task's own question, a decision letter, a Board choice, bare and with
 * the task's words on it; each once by an option and once in words of his own, at 1568 and 390 px (2026-12-25, a walk of
 * the three doors found each of them saying something else). Real server, his real clicks, invented garden threads.
 *
 *  1. At his press: one box, the option he picked outlined, "Chose <option>" in words at both widths; nothing moves.
 *  2. Loaded again: every option stands with what it said, his pick marked, none marked after words of his own.
 *  3. Loaded again, the server saying how each question ended (`status5.ended`): "Replied", never "Acknowledged". A server
 *     that does not say it yet is stood in for at the page's own read (withEnded): that part checks the page alone.
 *  4. A narrow option row: its label with "Recommended" on one line, what it said under them, the row's full width.
 *  5. A letter another question took the place of says Settled in the Inbox and offers no choice; Unarchive makes it ask again.
 *
 * Stills: $DECISION_STILLS or test-results/decision-answered, <kind>-<step>-<width>.png.
 */
import fs from 'node:fs'
import { expect, test, type Locator } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { PROD } from './thread-leave-stay-helpers'
import { nodeOpens, nodeSays, removeTask, send } from './thread-reply-card-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { fetchWholeThreads } from './threads-whole-answer'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STILLS = process.env.DECISION_STILLS ?? 'test-results/decision-answered'
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response', 'threads_answer_before_ask', 'letters_as_threads', 'brief_off', 'ask_threads']
const SERVER_ON = Object.fromEntries(['threads_kept_by_walnut', 'threads_card_stream', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_box_input', 'threads_card_boxes', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_ack_stays', 'threads_reply_said', 'threads_request_response', 'threads_choice_reads_box', 'threads_answer_before_ask', 'letters_as_threads', 'brief_off', 'ask_threads'].map((k) => [k, true]))
const KIND = { user_kind: 'user_own', user_kind_why: 'The test plays a decision only the user makes' }
const TYPED = 'Ask the neighbour first, she may want it'

type Reply = { id?: string; name?: string; kind?: string; acted?: { how: string } }
type Thread = { id: string; state: string; letter?: { id: string }; choice?: { id: string }; opener?: { replies?: Reply[] }; messages: Array<{ replies?: Reply[] }>; status5?: { ended?: Record<string, string> } }
interface Decision { key: string; title: string; ask: string; why: string; options: Array<{ id: string; label: string; detail: string; recommended?: true }> }
const decision = (key: string, thing: string): Decision => ({
  key, title: `${thing} ${STAMP}`, ask: `Do we take the ${thing} away on Friday?`, why: `The ${thing} stands in the way of the new path, and the truck is here on Friday only.`,
  options: [{ id: 'yes', label: `Take the ${thing} away`, detail: `Costs one trip for the ${thing}, and the bed is free by the weekend`, recommended: true }, { id: 'no', label: `Leave the ${thing}`, detail: `The path goes around the ${thing}` }],
})

/** What a server that says how a question ended adds to a thread: each question on it that no longer waits, answered. Left alone when it says it itself. */
function withEnded(t: Thread): Thread {
  if (!t.status5 || t.status5.ended || t.state === 'needs') return t
  const asks = [t.opener, ...t.messages].flatMap((m) => m?.replies ?? []).filter((r) => r.kind === 'ask' && r.id)
  return asks.length ? { ...t, status5: { ...t.status5, ended: Object.fromEntries(asks.map((r) => [r.id!, 'replied'])) } } : t
}

for (const [size, [width, height]] of ([[1568, 1080], [390, 844]] as const).entries()) test.describe(`${width} px`, () => {
  const made: string[] = [], lead = { task: '', sid: '' }
  let release: RestoreServerFlags | undefined, home = ''

  test.beforeAll(async ({ request }) => {
    test.setTimeout(480_000)
    if (PORT === 3456) throw new Error('never production')
    const { walnutHome, fixtureRoot } = await discoverBrowserFixture(PORT)
    home = `${fixtureRoot}/projects/walnut`
    release = await holdServerFlags(request, walnutHome, SERVER_ON)
    const project = `Yard ${STAMP}${size}`
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: project, project, source: 'local' })).task.id)
    lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(lead.task)
    await send(request, 'post', '/api/sessions/quick-start', { cwd: home, message: 'snapshot-clean-turn:Started.', taskId: lead.task })
    await expect.poll(async () => (lead.sid = (await (await request.get(`/api/tasks/${lead.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
    await send(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: true })
  })
  test.afterAll(async ({ request }) => {
    await release?.(request)
    for (const id of [...made].reverse()) await removeTask(request, id)
  })

  test('his answer stays his answer', async ({ page, request }) => {
    test.setTimeout(900_000)
    const threads = async () => (await (await request.get(`/api/v1/tasks/${lead.task}/threads`)).json()).threads as Thread[]
    const threadOf = async (f: (t: Thread) => boolean): Promise<string> => {
      let id = ''
      await expect.poll(async () => (id = (await threads()).find(f)?.id ?? ''), { timeout: 40_000 }).not.toBe('')
      return id
    }
    const mail = async (d: Decision): Promise<string> => {
      const res = await request.post('/api/v1/human-inbox', { headers: { 'x-walnut-caller-sid': lead.sid }, data: { subject: d.title, type: 'action_required', ...KIND, markdown: `**${d.ask}** ${d.why}`, actions: d.options.map(({ detail, ...o }) => ({ ...o, description: detail })) } })
      expect(res.ok(), await res.text()).toBe(true)
      const id = ((await res.json()) as { id: string }).id
      return threadOf((t) => t.letter?.id === id)
    }
    const cards: Array<{ d: Decision; own: boolean; picks: boolean; thread: string }> = []
    for (const [key, thing, picks] of [['task-option', 'old bench', true], ['task-words', 'stone trough', false]] as const) {
      const d = decision(key, thing)
      cards.push({ d, own: true, picks, thread: await nodeOpens(request, lead.task, { title: d.title, text: `**${d.ask}** ${d.why}`, reply: `**${d.ask}** ${d.why}`, state: 'needs', ask: d.ask, ...KIND, options: d.options }) })
    }
    for (const [key, thing, picks] of [['letter-option', 'broken fence', true], ['letter-words', 'rusty swing', false]] as const) {
      const d = decision(key, thing)
      cards.push({ d, own: false, picks, thread: await mail(d) })
    }
    const board = ([['board-option', 'dead pear tree', true], ['board-words', 'clay oven', false], ['board-told-option', 'iron arch', true], ['board-told-words', 'wooden shed', false]] as const).map(([key, thing, picks]) => ({ d: decision(key, thing), picks }))
    await send(request, 'put', `/api/v1/tasks/${lead.task}/board`, { html: `<html><body><h1>Yard</h1>${board.map(({ d }) => `<p>${d.why}</p><walnut-choice id="${d.key}" title="${d.ask}" options="${d.options.map((o) => `${o.id}:${o.label}`).join(',')}" recommended="yes" task="${lead.task}"></walnut-choice>`).join('')}</body></html>` })
    for (const { d, picks } of board) {
      const thread = await threadOf((t) => t.choice?.id === d.key)
      if (d.key.startsWith('board-told')) await nodeSays(request, lead.task, thread, { state: 'needs', decision: 'same', ...KIND, ask: d.ask, reply: `**${d.ask}** ${d.why}` })
      cards.push({ d, own: false, picks, thread })
    }

    fs.mkdirSync(STILLS, { recursive: true })
    await page.setViewportSize({ width, height })
    await isolateUiPrefs(page)
    await pinPageFlags(page, PAGE_ON, [])
    await seedColumns(page, [lead.sid])
    // A server that does not say how a question ended yet: the page reads it from here, once the cards are drawn anew.
    let standIn = false, stoodIn = false
    await page.route(/\/api\/v1\/tasks\/[^/]+\/threads(\?|$)/, async (route) => {
      if (!standIn || route.request().method() !== 'GET') return route.fallback()
      const res = await fetchWholeThreads(route), body = await res.json().catch(() => null)
      if (!body?.threads) return route.fulfill({ response: res })
      const rows = (body.threads as Thread[]).map(withEnded)
      stoodIn ||= rows.some((t, i) => t !== body.threads[i])
      return route.fulfill({ response: res, json: { ...body, threads: rows } })
    })
    await loadHome(page)
    page.setDefaultTimeout(10_000)
    const view = page.locator(`.main-page-session-column .session-panel[data-session-id="${lead.sid}"]`).getByTestId('threads-only-view')
    const up = async () => {
      await expect(view.getByTestId('org-threads-view-time').first()).toBeVisible({ timeout: 60_000 })
      await view.getByTestId('org-threads-view-time').first().click()
      await view.getByTestId('org-threads-time-thread').first().click()
      // Once he answered them all, Time says "Nothing for you now" over one line of them, which he opens.
      const rest = view.getByTestId('org-threads-hidden')
      await expect(view.getByTestId('org-thread').or(rest).first()).toBeVisible({ timeout: 60_000 })
      if (await rest.count() && await rest.getAttribute('aria-expanded') !== 'true') await rest.click()
    }
    await up()
    const cardOf = (id: string) => view.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`).first()
    const optionsOf = (card: Locator) => card.getByTestId('org-answer-option').filter({ visible: true })
    const still = async (card: Locator, name: string) => { await card.evaluate((e) => e.scrollIntoView({ block: 'start' })); await page.screenshot({ path: `${STILLS}/${name}-${width}.png` }) }

    for (const c of cards) await test.step(`${c.d.key}: at his press`, async () => {
      const card = cardOf(c.thread), keys = optionsOf(card), box = card.locator('.org-thread-box.is-decision')
      await expect(keys, 'its choices, while it waits').toHaveCount(2)
      await expect(box).toHaveCount(1)
      if (c.d.options[0]!.detail && !c.d.key.startsWith('board')) await rowReads(keys.first(), width)
      await still(card, `${c.d.key}-1-waits`)
      const boxesWere = await card.getByTestId('org-thread-entry').filter({ visible: true }).count(), tall = async () => ({ card: (await card.boundingBox())!.height, box: (await box.boundingBox())!.height })
      const was = await tall()
      if (c.picks) await keys.filter({ hasText: c.d.options[1]!.label }).click()
      else {
        const field = card.locator('textarea').filter({ visible: true }).last()
        await field.click()
        await page.keyboard.type(TYPED)
        await page.keyboard.press('Enter')
      }
      await expect(card).toHaveAttribute('data-ack-stay', /.*/)
      await expect.poll(async () => (await threads()).find((t) => t.id === c.thread)?.state, { timeout: 20_000 }).not.toBe('needs')
      await expect(keys).toHaveCount(2)
      await expect(card.locator('[data-chosen]'), 'the option he picked is outlined at once').toHaveText(c.picks ? [c.d.options[1]!.label] : [])
      if (c.picks) await saysChosen(box, c.d.options[1]!.label)
      await expect(card.getByTestId('org-thread-entry').filter({ visible: true }), 'no second box beside it').toHaveCount(boxesWere)
      await still(card, `${c.d.key}-2-answered`)
      if (c.picks) {
        const now = await tall()
        expect(Math.abs(now.box - was.box), `the box is as tall: ${JSON.stringify({ was, now })}`).toBeLessThanOrEqual(1)
      }
    })

    const open = async (card: Locator) => {
      await card.scrollIntoViewIfNeeded()
      // A card he is through with is one line in the list; its boxes then, one line each.
      const show = card.getByRole('button', { name: 'Show', exact: true })
      if (await show.isVisible()) await show.click()
      await expect(show).toHaveCount(0)
      const all = card.getByRole('button', { name: 'Expand all' })
      if (await all.isVisible()) await all.click()
      const shut = card.locator('[aria-expanded="false"]').filter({ visible: true }).filter({ hasText: /Acknowledged|Request|You answered|Replied|message/ })
      // One opens the next: a run of them, then each of its messages.
      await expect(async () => {
        if (!(await shut.count())) return
        await shut.first().click()
        expect(await shut.count(), 'nothing left folded').toBe(0)
      }).toPass({ intervals: [150], timeout: 15_000 })
    }
    await test.step('loaded again: the choices, with his pick', async () => {
      await page.reload()
      await up()
      for (const c of cards) {
        const card = cardOf(c.thread)
        await expect(card).toBeVisible()
        await open(card)
        // Words of his own to the task's own question: only the server knows they answered it (status5.ended).
        if (c.own && !c.picks && !(await threads()).find((t) => t.id === c.thread)?.status5?.ended) continue
        await expect.soft(optionsOf(card), c.d.key).toHaveCount(2)
        await expect.soft(card.locator('[data-chosen]').filter({ visible: true }), c.d.key).toHaveText(c.picks ? [c.d.options[1]!.label] : [])
      }
    })
    await test.step('loaded again: Replied, never Acknowledged', async () => {
      standIn = true
      await page.reload()
      await up()
      for (const c of cards) {
        const card = cardOf(c.thread)
        await expect(card).toBeVisible()
        await still(card, `${c.d.key}-3-loaded-again`)
        await open(card)
        await expect.soft(optionsOf(card), c.d.key).toHaveCount(2)
        await expect.soft(card.locator('[data-chosen]').filter({ visible: true })).toHaveText(c.picks ? [c.d.options[1]!.label] : [])
        const box = card.getByTestId('org-thread-entry').filter({ has: page.getByTestId('org-answer-option') })
        await expect.soft(box, 'the question is one box').toHaveCount(1)
        // Open, the option is marked in the question, so its head says Replied alone. His own words wait for a reply: each of the two says how it stands beside its own time.
        if (c.picks) await expect.soft(box.getByTestId('org-conversation-status').filter({ visible: true }), c.d.key).toHaveText('Replied')
        else await expect.soft(box.locator('.org-request-says').filter({ visible: true }), c.d.key).toHaveText(['Replied', 'No reply yet'])
        if (!c.d.key.startsWith('board')) await expect.soft(optionsOf(card).first(), 'what it said').toHaveAttribute('data-detail', c.d.options[0]!.detail)
        if (c.d.key !== 'board-option' && c.d.key !== 'board-words') await expect.soft(box, 'with the words it was asked in').toContainText(c.d.why)
        await still(card, `${c.d.key}-4-opened`)
        // His pick's words never push the row out of the card.
        const over = await box.evaluate((e) => e.scrollWidth - e.clientWidth)
        expect(over, `${c.d.key}: nothing past the box's edge`).toBeLessThanOrEqual(1)
      }
      test.info().annotations.push({ type: 'status5.ended', description: stoodIn ? 'stood in for: this server does not say it' : 'as the server serves it' })
    })

    if (width > 600) await test.step('a letter another question took the place of', async () => {
      const d = decision('old-letter', 'copper kettle'), thread = await mail(d), asked = (await threads()).find((t) => t.id === thread)?.letter?.id ?? '', next = decision('next', 'copper kettle and lamp')
      await nodeSays(request, lead.task, thread, { state: 'working' })
      await nodeSays(request, lead.task, thread, { state: 'needs', decision: 'new', ...KIND, ask: next.ask, reply: `**${next.ask}** ${next.why}`, options: next.options })
      // Settled as that question took its place, or by the task's own word: the reader's rule is the same.
      const letterId = (await threads()).find((t) => t.id === thread)?.letter?.id ?? asked
      const settled = async () => { const l = await (await request.get(`/api/v1/human-inbox/${letterId}`)).json() as { settled?: unknown; letter?: { settled?: unknown } }; return !!(l.letter ?? l).settled }
      if (!(await settled())) expect((await request.post(`/api/v1/human-inbox/${letterId}/settle`, { headers: { 'x-walnut-caller-sid': lead.sid }, data: { reason: 'Another question took its place' } })).ok()).toBe(true)
      await expect.poll(settled).toBe(true)
      await page.getByRole('button', { name: /^Notifications/ }).first().click()
      const panel = page.locator('.notification-panel')
      await panel.locator('.nfc-rail-btn').filter({ hasText: 'Inbox' }).click()
      const row = panel.locator('.hib-row').filter({ hasText: d.title }).first()
      await panel.getByRole('button', { name: /^Archived/ }).first().click()
      await row.locator('.hib-subject').click()
      const reader = page.locator('.hib-reader').first()
      await expect(reader.getByTestId('letter-settled')).toBeVisible()
      await page.screenshot({ path: `${STILLS}/old-letter-settled-${width}.png` })
      await expect(reader.locator('.hib-action-btn'), 'nothing left to press').toHaveCount(0)
      await reader.getByRole('button', { name: 'Unarchive' }).click()
      await expect(reader.locator('.hib-action-btn'), 'back in the inbox it asks again').toHaveCount(2)
    })
  })
})

/** What he chose is said in words he can read, inside its row, over neither of the keys beside it. */
async function saysChosen(box: Locator, label: string): Promise<void> {
  const said = box.locator('.thread-ack-stay-said')
  await expect(said).toContainText(`Chose ${label}`.slice(0, 20))
  const at = await said.evaluate((e) => {
    const r = e.getBoundingClientRect(), row = e.closest('.org-thread-entry-meta')!.getBoundingClientRect()
    const under = [...e.closest('.org-thread-entry-meta')!.querySelectorAll('button')].filter((b) => !b.contains(e)).map((b) => b.getBoundingClientRect()).filter((b) => b.width > 1 && b.left < r.right - 1 && b.right > r.left + 1 && b.top < r.bottom - 1 && b.bottom > r.top + 1)
    return { wide: r.width, inRow: r.left >= row.left - 1 && r.right <= row.right + 1, under: under.length }
  })
  expect(at, JSON.stringify(at)).toMatchObject({ inRow: true, under: 0 })
  expect(at.wide, 'the words are drawn, not the check mark alone').toBeGreaterThan(60)
}

/** An option's row: in a narrow one what it said stands under its label and mark, the row's full width. */
async function rowReads(key: Locator, width: number): Promise<void> {
  const r = await key.evaluate((e) => {
    const px = (v: string) => parseFloat(v) || 0, own = getComputedStyle(e)
    return { room: e.clientWidth - px(own.paddingLeft) - px(own.paddingRight), detail: px(getComputedStyle(e, '::before').width), row: e.clientWidth }
  })
  if (width < 600) expect(r.detail, JSON.stringify(r)).toBeGreaterThanOrEqual(r.room - 1)
  else expect(r.detail, JSON.stringify(r)).toBeLessThan(r.room * 0.95)
}
