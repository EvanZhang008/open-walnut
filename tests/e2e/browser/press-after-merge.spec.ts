/**
 * A card asks when the carrots go in, then the colour of the barn door; a card that asks the month in other words is merged into it. The
 * user answers all three one after the other: straight on, with a load of the page after the first or after each, and with new words of the task between them. Each press names the question it was made under by
 * that question's id, is kept there, and no later press takes it off. In the list, at 1568 and 390 px. Three questions asked under one message of
 * the user with one explanation, word for word, are three: each stands with its options and his answer after a load of the page, in the list, by
 * conversation and in the Card view. Made-up data only; the Claude CLI alone is mocked.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'
import { chatForThread, nodeSays, removeTask, send, startNode } from './thread-reply-card-helpers'
import { saidCards, toView } from './said-once-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const SHOTS = process.env.PRESS_SHOTS ?? 'test-results/press-after-merge'
/** What comes between his presses. A page loaded after the first holds no press of his: the second is then what the card stands as, while he makes the third. */
const BETWEEN = ['straight on', 'a load after the first', 'a load after each', 'words of the task'] as const
const RUNS = ([1568, 390] as const).flatMap((w) => BETWEEN.map((between) => ({ w, between, key: `${w} ${between}` })))
interface Q { ask: string; picks: string[] }
const MONTH: Q = { ask: 'When do we sow the carrots?', picks: ['In March', 'In April'] }
const AGAIN: Q = { ask: 'In which month do the carrots go in?', picks: ['In March', 'In May'] }
const DOOR: Q = { ask: 'What colour is the barn door?', picks: ['Red door', 'Blue door'] }
const KIND = { user_kind: 'user_own', user_kind_why: 'It is a matter of taste, and both hold' }
const PRESSES: Array<[Q, string]> = [[DOOR, 'Blue door'], [AGAIN, 'In May'], [MONTH, 'In April']]
const made: string[] = [], nodes = new Map<string, { node: string; sid: string }>()
let release: RestoreServerFlags | undefined

test.describe.configure({ mode: 'default', timeout: 240_000 })
test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  fs.mkdirSync(SHOTS, { recursive: true })
  const { walnutHome } = await discoverBrowserFixture(PORT)
  release = await holdServerFlags(request, walnutHome, LIVE_THREADS_FLAGS)
  for (const { key } of RUNS) {
    const at = `Carrots ${key} ${STAMP}`
    const node = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: at, source: 'local' })).task.id
    made.push(node)
    nodes.set(key, { node, sid: await startNode(request, node) })
    await send(request, 'patch', `/api/tasks/${node}`, { threads_on: true, threads_only: true })
  }
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of [...made].reverse()) await removeTask(request, id) })

for (const { w, between, key: run } of RUNS) {
  test(`${w}, ${between}: three answers, each kept on its own question`, async ({ page, request }) => {
    const { node, sid } = nodes.get(run)!
    const agent = async (method: 'post' | 'patch', path: string, data: object) => { const res = await request[method](`/api/v1/tasks/${node}/threads/${path}`, { headers: { 'x-walnut-caller-sid': sid }, data }); expect(res.ok(), await res.text()).toBe(true); return (await res.json()).thread as { id: string } }
    const card = async (title: string, ...qs: Q[]) => {
      const { id } = await agent('post', 'open', { title, text: `${title} came up.`, from: 'node', state: 'working', separate_reason: `${title} is a matter of its own.` })
      for (const q of qs) await agent('patch', id, { state: 'needs', ask: q.ask, reply: `About it: ${q.ask}`, options: q.picks.map((label) => ({ label })), ...KIND })
      return id
    }
    const older = await card('The carrots', MONTH, DOOR), newer = await card('The beds', AGAIN)
    await agent('patch', newer, { merge_into: older, decision: 'same', left_open: 'none' })
    /** Each question the card holds: what was chosen on it, or that it waits. */
    const kept = async (): Promise<Record<string, string>> => {
      const t = (await (await request.get(`/api/v1/tasks/${node}/threads/${older}`)).json()).thread
      return Object.fromEntries([t.opener, ...t.messages].filter(Boolean).flatMap((m: any) => m.replies ?? []).filter((r: any) => r.kind === 'ask').map((r: any) => [r.ask, r.acted?.pick?.label ?? (r.acted ? r.acted.how : 'waits')]))
    }
    const want: Record<string, string> = Object.fromEntries(PRESSES.map(([q]) => [q.ask, 'waits']))
    expect(await kept()).toEqual(want)
    const stored = (await (await request.get(`/api/v1/tasks/${node}/threads/${older}`)).json()).thread
    const ids: Record<string, string> = Object.fromEntries([stored.opener, ...stored.messages].filter(Boolean).flatMap((m: any) => m.replies ?? []).filter((r: any) => r.kind === 'ask').map((r: any) => [r.ask, r.askId]))
    const sent: string[] = []
    page.on('websocket', (ws) => ws.on('framesent', (f) => { const s = String(f.payload); if (s.includes('"method":"session:send"')) sent.push(s) }))
    await page.setViewportSize({ width: w, height: 1400 })
    await isolateUiPrefs(page); await seedColumns(page, [sid])
    await loadHome(page)
    const open = async (p: Page) => {
      const c = p.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view').locator(`[data-testid="org-thread"][data-thread-id="${older}"]:not([data-copy])`)
      await expect(c).toHaveCount(1, { timeout: 30_000 })
      const show = c.getByTestId('org-thread-show')
      if (await show.count()) await show.first().click()
      return c
    }
    /** The answers the task gave so far: each press starts a turn, and what its end writes on the card must leave the presses alone. */
    const turns = async () => ((await (await request.get(`/api/v1/sessions/${sid}/history?tail=80`)).json()) as { messages?: Array<{ role?: string }> }).messages?.filter((m) => m.role === 'assistant').length ?? 0
    for (const [i, [q, x]] of PRESSES.entries()) {
      const before = await turns()
      const c = await open(page), key = c.getByTestId('org-answer-option').filter({ visible: true, hasText: x })
      await expect(key, `${x} is offered`).toHaveCount(1, { timeout: 30_000 })
      await page.screenshot({ path: `${SHOTS}/${w}-${between.replaceAll(' ', '-')}-${i}-before.png` })
      await key.click()
      want[q.ask] = x
      await expect.poll(() => sent.length, { timeout: 20_000 }).toBe(i + 1)
      expect(JSON.parse(sent[i]!).payload, `what the key "${x}" sends`).toMatchObject({ message: x, threadAsk: ids[q.ask], threadPick: x })
      await expect.poll(kept, { timeout: 20_000, message: `after "${x}"` }).toEqual(want)
      if (between === 'straight on' || (between === 'a load after the first' && i)) continue
      await expect.poll(turns, { timeout: 30_000 }).toBeGreaterThan(before)
      expect(await kept(), `after the turn that "${x}" started`).toEqual(want)
      if (between !== 'words of the task') await page.reload()
      else {
        await agent('patch', older, { reply: `Noted number ${i + 1}.` })
        if (i < 2) await expect(c).toContainText(`Noted number ${i + 1}.`, { timeout: 20_000 })
      }
    }
    await page.reload()
    await expect(page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view')).toBeVisible({ timeout: 30_000 })
    await page.screenshot({ path: `${SHOTS}/${w}-${between.replaceAll(' ', '-')}-3-after-a-reload.png` })
    expect(await kept()).toEqual(want)
  })
}

const FARM: Array<[Q, string]> = [
  [{ ask: 'What colour is the farm gate?', picks: ['Green gate', 'White gate'] }, 'White gate'],
  [{ ask: 'When do we sow the beans?', picks: ['In May', 'In June'] }, 'In June'],
  [{ ask: 'Which cart do we take?', picks: ['Hand cart', 'Horse cart'] }, 'Horse cart'],
]
const WHY = 'About the farm: each would do there.'
for (const w of [1568, 390] as const) test(`${w}: three questions with one explanation under one message, all answered: after a load each stands with its options and its own answer`, async ({ page, request }) => {
  const node = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Farm ${w} ${STAMP}`, source: 'local' })).task.id
  made.push(node)
  const sid = await startNode(request, node)
  await send(request, 'patch', `/api/tasks/${node}`, { threads_on: true, threads_only: true })
  await page.setViewportSize({ width: w, height: 1400 })
  await isolateUiPrefs(page); await seedColumns(page, [sid]); await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`), pane = panel.getByTestId('threads-only-view')
  const his = chatForThread((await discoverBrowserFixture(PORT)).fixtureRoot, 'What about the farm?'), composer = panel.locator('.chat-input-textarea').last()
  await composer.fill(his.message); await composer.press('Enter')
  const id = await his.take(request, node, `The farm ${w} ${STAMP}`)
  for (const [q] of FARM) await nodeSays(request, node, id, { state: 'needs', ask: q.ask, reply: WHY, options: q.picks.map((label) => ({ label })), ...KIND })
  /** What each question keeps, all of them under the one message. */
  const kept = async () => ((await (await request.get(`/api/v1/tasks/${node}/threads/${id}`)).json()).thread.messages as Array<{ replies?: Array<{ kind: string; ask?: string; text: string; acted?: { pick?: { label: string } } }> }>).map((m) => (m.replies ?? []).filter((r) => r.kind === 'ask').map((r) => [r.ask, r.text, r.acted?.pick?.label ?? 'waits'])).filter((x) => x.length)
  expect(await kept()).toEqual([FARM.map(([q]) => [q.ask, WHY, 'waits'])])
  await page.reload()
  const card = saidCards(pane, id, 'list')
  await expect(card).toHaveCount(1, { timeout: 30_000 })
  /** Each question `root` draws, every fold of it opened: the options and the chosen one between its words and the next question's. */
  const drawn = async (root: Locator) => {
    const shut = root.locator('button[aria-expanded="false"][data-testid$="-line"], [data-folded] button[aria-expanded="false"], [data-testid="org-request-read"] button[aria-expanded="false"], button[data-testid="org-request-read"][aria-expanded="false"], [data-testid="org-thread-show"]').filter({ visible: true })
    for (let i = 0; i < 12 && (await shut.count()); i++) await shut.first().click()
    return root.evaluateAll((all, [asks, why]) => {
      const out: Array<{ ask: string; why: number; options: string[]; chosen: string[]; says: string[] }> = [], seen = (e: Element) => e.getClientRects().length > 0
      for (const r of all) {
        const walk = document.createTreeWalker(r, NodeFilter.SHOW_TEXT)
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          const text = (n.nodeValue ?? '').trim(), el = n.parentElement!, ask = asks.find((a) => text.includes(a)), option = el.closest<HTMLElement>('[data-testid="org-answer-option"]')
          if (!text || !seen(el)) continue
          if (ask && !option) out.push({ ask, why: 0, options: [], chosen: [], says: [] })
          const on = out.at(-1)
          if (!on) continue
          if (text.includes(why)) on.why += 1
          if (option && !on.options.includes(option.innerText)) { on.options.push(option.innerText); if (option.dataset.chosen === 'true') on.chosen.push(option.innerText) }
          if (/^Replied/.test(text)) on.says.push(el.innerText)
        }
      }
      return out
    }, [FARM.map(([q]) => q.ask), WHY] as const)
  }
  // The middle one first: an earlier question and a later one wait with the very same explanation.
  const done = new Set<number>()
  for (const i of [1, 0, 2]) {
    const x = FARM[i]![1], key = card.getByTestId('org-answer-option').filter({ visible: true, hasText: x })
    await expect(key, `${x} is offered`).toHaveCount(1, { timeout: 30_000 })
    await key.click()
    await expect.poll(async () => (await kept())[0]!.map((r) => r[2]), { timeout: 20_000 }).toEqual(FARM.map(([, y], n) => (n === i || done.has(n) ? y : 'waits')))
    done.add(i)
    await expect.poll(async () => (await drawn(card)).map(({ ask, options, chosen }) => ({ ask, options, chosen })), { timeout: 20_000, message: `after "${x}": each question with its own options, and his pick on those he answered` })
      .toEqual(FARM.map(([q, y], n) => ({ ask: q.ask, options: q.picks.map((l) => expect.stringContaining(l)), chosen: done.has(n) ? [expect.stringContaining(y)] : [] })))
    await page.screenshot({ path: `${SHOTS}/farm-${w}-${i}-pressed.png` })
  }
  await nodeSays(request, node, id, { state: 'answered', reply: 'All three are in the farm book.' })
  await page.reload()
  for (const view of ['list', 'conversation', 'card'] as const) {
    if (view === 'card') await pane.getByTestId('org-threads-view-card').click(); else await toView(pane, view)
    const root = view === 'card' ? page.getByTestId('one-card').filter({ visible: true }) : saidCards(pane, id, view)
    await expect(root.first()).toBeVisible({ timeout: 30_000 })
    const want = FARM.map(([q, x]) => ({ ask: q.ask, why: 1, options: q.picks.map((l) => expect.stringContaining(l)), chosen: [expect.stringContaining(x)], says: [expect.stringContaining(x)] }))
    await expect.poll(() => drawn(root), { timeout: 30_000, message: `${view}: each question, its options and his answer` }).toEqual(want).finally(() => page.screenshot({ path: `${SHOTS}/farm-${w}-${view}.png` }))
  }
})
