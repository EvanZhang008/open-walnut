/**
 * A card asks when the carrots go in, then the colour of the barn door; a card that asks the month in other words is merged into it. The
 * user answers all three one after the other: straight on, with a load of the page after the first or after each, and with new words of the task between them. Each press names the question it was made under by
 * that question's id, is kept there, and no later press takes it off. In the list, at 1568 and 390 px. Made-up data only; the Claude CLI alone is mocked.
 */
import fs from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'
import { removeTask, send, startNode } from './thread-reply-card-helpers'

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
