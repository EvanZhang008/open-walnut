/**
 * A card asks when the carrots go in, then the colour of the barn door; a card that asks the month in other words is merged into it. The
 * user answers all three one after the other: straight on, with a load of the page after the first or after each, and with new words of the task between them. Each press names the question it was made under by
 * that question's id, is kept there, and no later press takes it off. In the list, at 1568 and 390 px. Three questions asked under one message of
 * the user with one explanation, word for word, are three: each stands with its options and his answer after a load of the page, in the list, by
 * conversation and in the Card view. One question the task wrote again three times, as a thread of an older store keeps it, is one: its newest
 * wording alone stands, once answered and while it waits; an older one he has not read is behind one quiet line of it till he answers. Made-up data only; the Claude CLI alone is mocked.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { LIGHT_RUN, bringNew } from './card-look-run'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { dailyPageFlags, pinPageFlags } from './page-flags'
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
        if (i < 2) { await bringNew(page); await expect(c).toContainText(`Noted number ${i + 1}.`, { timeout: 20_000 }) }
      }
    }
    await page.reload()
    await expect(page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view')).toBeVisible({ timeout: 30_000 })
    await page.screenshot({ path: `${SHOTS}/${w}-${between.replaceAll(' ', '-')}-3-after-a-reload.png` })
    expect(await kept()).toEqual(want)
  })
}

/** Opens every fold of `root`. */
const unfold = async (root: Locator) => {
  const shut = root.locator('button[aria-expanded="false"][data-testid$="-line"], [data-folded] button[aria-expanded="false"], [data-testid="org-request-read"] button[aria-expanded="false"], button[data-testid="org-request-read"][aria-expanded="false"], [data-testid="org-thread-show"]').filter({ visible: true })
  for (let i = 0; i < 12 && (await shut.count()); i++) await shut.first().click()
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
  /** Each question `root` draws, every fold of it opened: the options and the chosen one between its words and the next question's. Its explanation is under it, on the lighter card right over it. */
  const drawn = async (root: Locator) => {
    await unfold(root)
    return root.evaluateAll((all, [asks, why, over]) => {
      let whys = 0
      const out: Array<{ ask: string; why: number; options: string[]; chosen: string[]; says: string[] }> = [], seen = (e: Element) => e.getClientRects().length > 0
      for (const r of all) {
        const walk = document.createTreeWalker(r, NodeFilter.SHOW_TEXT)
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          const text = (n.nodeValue ?? '').trim(), el = n.parentElement!, ask = asks.find((a) => text.includes(a)), option = el.closest<HTMLElement>('[data-testid="org-answer-option"]')
          if (!text || !seen(el)) continue
          if (over && text.includes(why)) { whys += 1; continue }
          if (ask && !option) { out.push({ ask, why: whys, options: [], chosen: [], says: [] }); whys = 0 }
          const on = out.at(-1)
          if (!on) continue
          if (text.includes(why)) on.why += 1
          if (option && !on.options.includes(option.innerText)) { on.options.push(option.innerText); if (option.dataset.chosen === 'true') on.chosen.push(option.innerText) }
          if (/^Replied/.test(text)) on.says.push(el.innerText)
        }
      }
      return out
    }, [FARM.map(([q]) => q.ask), WHY, LIGHT_RUN] as const)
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
    const want = FARM.map(([q, x]) => ({ ask: q.ask, why: 1, options: q.picks.map((l) => expect.stringContaining(l)), chosen: [expect.stringContaining(x)], says: LIGHT_RUN ? [] : [expect.stringContaining(x)] })) // the check on his option says it there
    await expect.poll(() => drawn(root), { timeout: 30_000, message: `${view}: each question, its options and his answer` }).toEqual(want).finally(() => page.screenshot({ path: `${SHOTS}/farm-${w}-${view}.png` }))
  }
})

const BEANS: Q = { ask: 'When do we sow the beans?', picks: ['In May', 'In June', 'In July', 'Not this year'] }
const WARM = 'The beans can go in once the nights stay warm.'
/** The four wordings of the one question, each in the place of the one before. */
const WORDINGS = [WARM, WARM, `${WARM} The bed by the wall is ready.`, 'The soil is at twelve degrees, so the beans can go in any week now.']
/** A thread with them under one message of his: answered by `said`, or waiting. Today's store writes an unread wording anew in place, so this shape is put on disk as older writes left it. */
function rewritten(n: number, said?: string): object {
  const at = (min: number) => new Date(Date.now() - 3_600_000 + min * 60_000).toISOString(), askId = `ask-beans${n}`, no = (i: number) => `${n}`.padStart(11, '0') + i
  const replies = WORDINGS.map((text, i) => ({
    id: `rp-${no(i)}`, name: `A${i + 3}`, at: at(5 + i * 5), filedAt: at(5 + i * 5), kind: 'ask', from: 'ask', text, ask: BEANS.ask, askId, options: BEANS.picks, ...(i ? { replaces: `A${i + 2}` } : {}),
    ...(i < 3 ? { acted: { at: at(10 + i * 5), how: 'legacy' } } : said ? { acted: { at: at(30), how: BEANS.picks.includes(said) ? 'choice' : 'reply', ...(BEANS.picks.includes(said) ? { pick: { label: said } } : { ended: true }) } } : {}),
  }))
  return {
    id: `th-${no(0)}`, title: `The beans ${n}`, titled: true, by: 'human', createdAt: at(0), updatedAt: at(said ? 30 : 20), tno: n, state: said ? 'answered' : 'needs', reply: WORDINGS[3], replyAt: at(20),
    ...(said ? {} : { ask: BEANS.ask, askId, needsAt: at(20), options: BEANS.picks.map((label) => ({ label })), userKind: { kind: 'user_own', why: KIND.user_kind_why } }),
    messages: [{ id: `tm-${no(0)}`, at: at(1), text: 'What about the beans?', via: 'chat', req: 1, replies }, ...(said ? [{ id: `tm-${no(1)}`, at: at(30), text: said, via: 'follow-up', req: 1, answers: { ask_id: askId } }] : [])],
  }
}
for (const w of [1568, 390] as const) test(`${w}: one question the task wrote again three times: its newest wording alone stands, with its options and his answer`, async ({ page, request }) => {
  const node = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Beans ${w} ${STAMP}`, source: 'local' })).task.id
  made.push(node)
  const sid = await startNode(request, node), { walnutHome } = await discoverBrowserFixture(PORT)
  const cards: Array<[number, string | undefined]> = [[w * 10 + 1, 'In June'], [w * 10 + 2, 'After the frost'], [w * 10 + 3, undefined]]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${node}.json`, JSON.stringify({ version: 1, taskId: node, threads: cards.map(([n, said]) => rewritten(n, said)) }))
  await send(request, 'patch', `/api/tasks/${node}`, { threads_on: true, threads_only: true })
  const idOf = (n: number) => (rewritten(n) as { id: string }).id
  const kept = async (n: number) => ((await (await request.get(`/api/v1/tasks/${node}/threads/${idOf(n)}`)).json()).thread.messages as Array<{ replies?: Array<{ text: string; acted?: { how: string; pick?: { label: string } } }> }>).flatMap((m) => m.replies ?? [])
  for (const [n, said] of cards) expect((await kept(n)).map((r) => [r.text, r.acted?.how]), 'the store keeps the four wordings').toEqual(WORDINGS.map((text, i) => [text, i < 3 ? 'legacy' : said && (BEANS.picks.includes(said) ? 'choice' : 'reply')]))
  await page.setViewportSize({ width: w, height: 1400 })
  await isolateUiPrefs(page); await seedColumns(page, [sid]); await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view')
  /** How often card `n` says the older words and the newest, his answer's option marked; every fold open. */
  const says = async (n: number, view: 'list' | 'conversation') => {
    const root = saidCards(pane, idOf(n), view), group = pane.getByRole('button', { name: /^(WIP|Done)|WIP and Done$/, expanded: false }).filter({ visible: true })
    if (!(await root.filter({ visible: true }).count()) && (await group.count())) await group.first().click()
    await expect(root.first()).toBeVisible({ timeout: 5_000 })
    await unfold(root)
    const text = (await root.allInnerTexts()).join('\n'), chosen = await root.locator('[data-testid="org-answer-option"][data-chosen="true"]').filter({ visible: true }).allInnerTexts()
    return { older: text.split(WARM).length - 1, newest: text.split(WORDINGS[3]!).length - 1, options: BEANS.picks.every((p) => text.includes(p)), chosen: chosen.length }
  }
  const look = async (view: 'list' | 'conversation', when: string, picked: readonly number[]) => {
    for (const [n] of cards) await expect.poll(() => says(n, view), { timeout: 20_000, message: `${view}, ${when}, card ${n % 10}` }).toEqual({ older: 0, newest: 1, options: true, chosen: picked.includes(n % 10) ? 1 : 0 }).finally(() => page.screenshot({ path: `${SHOTS}/beans-${w}-${view}-${when}-${n % 10}.png` }))
  }
  for (const view of ['list', 'conversation'] as const) { await toView(pane, view); await look(view, 'loaded', [1]) }
  await toView(pane, 'list')
  await saidCards(pane, idOf(cards[2]![0]), 'list').getByTestId('org-answer-option').filter({ visible: true, hasText: 'In July' }).click()
  await expect.poll(async () => (await kept(cards[2]![0])).map((r) => r.acted?.pick?.label), { timeout: 20_000 }).toEqual([undefined, undefined, undefined, 'In July'])
  await look('list', 'pressed', [1, 3])
  await page.reload()
  for (const view of ['list', 'conversation'] as const) { await toView(pane, view); await look(view, 'after-a-load', [1, 3]) }
})

// 2027-01-01: asked again before he had read it at all, the older wording was on no view while the newest waited, and no line said there was one.
const UNREAD = 'The bed by the gate gets the sun first, so it can go a week before the others.'
/** One question put twice, with nothing done to the first wording: under one message of his, or each under one of two he had sent before. */
const askedTwice = (n: number, apart: boolean) => {
  const at = (min: number) => new Date(Date.now() - 3_600_000 + min * 60_000).toISOString(), askId = `ask-twice${n}`, no = (i: number) => `${n}`.padStart(11, '0') + i, options = BEANS.picks.slice(0, 2)
  const replies = [UNREAD, WORDINGS[3]!].map((text, i) => ({ id: `rp-${no(i)}`, name: `A${i + 1}`, at: at(5 + i * 5), filedAt: at(5 + i * 5), kind: 'ask', from: 'ask', text, ask: BEANS.ask, askId, options, ...(i && !apart ? { replaces: 'A1' } : {}) }))
  const his = (i: number, text: string, under: object[]) => ({ id: `tm-${no(i)}`, at: at(1 + i), text, via: 'chat', req: i + 1, replies: under })
  return {
    id: `th-${no(0)}`, title: `The bean beds ${n}`, titled: true, by: 'human', createdAt: at(0), updatedAt: at(10), tno: n, state: 'needs', reply: WORDINGS[3], replyAt: at(10), ask: BEANS.ask, askId, needsAt: at(10), options: options.map((label) => ({ label })), userKind: { kind: 'user_own', why: KIND.user_kind_why },
    messages: apart ? [his(0, 'What about the beans?', [replies[0]!]), his(1, 'And the peas?', [replies[1]!])] : [his(0, 'What about the beans?', replies)],
  }
}
for (const w of [1568, 390] as const) for (const light of [false, true]) test(`${w}${light ? ', lighter card' : ''}: an older wording he has not read is behind one quiet line in each view, and goes with his answer`, async ({ page, request }) => {
  const node = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Bean beds ${w} ${light} ${STAMP}`, source: 'local' })).task.id
  made.push(node)
  const sid = await startNode(request, node), { walnutHome } = await discoverBrowserFixture(PORT), cards = [0, 1, 2].map((i) => askedTwice(w * 100 + (light ? 50 : 0) + i, i === 1)), [pressed, apart, read] = cards.map((c) => c.id) as [string, string, string]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${node}.json`, JSON.stringify({ version: 1, taskId: node, threads: cards }))
  await send(request, 'patch', `/api/tasks/${node}`, { threads_on: true, threads_only: true })
  await page.setViewportSize({ width: w, height: 1400 })
  await isolateUiPrefs(page); await pinPageFlags(page, { ...dailyPageFlags(), threads_light_card: light }); await seedColumns(page, [sid]); await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view')
  const lineOf = (root: Locator) => root.getByTestId('org-thread-versions-toggle').filter({ visible: true })
  /** What `root` says: each wording, the one line with its dot, and the options he can press. */
  const says = async (root: Locator) => {
    const text = (await root.filter({ visible: true }).allInnerTexts()).join('\n'), times = (x: string) => text.split(x).length - 1
    return { older: times(UNREAD), newest: times(WORDINGS[3]!), lines: await lineOf(root).count(), dots: await root.getByTestId('org-thread-versions-unread').filter({ visible: true }).count(), options: await root.getByTestId('org-answer-option').filter({ visible: true }).count(), acks: await root.getByRole('button', { name: 'Acknowledge', exact: true }).filter({ visible: true }).count() }
  }
  const WAITS = { older: 0, newest: 1, lines: 1, dots: 1, options: 2, acks: 1 }
  const still = (root: Locator, name: string) => root.filter({ visible: true }).first().screenshot({ path: `${SHOTS}/older-${w}-${light ? 'light' : 'page'}-${name}.png` })
  const look = async (root: Locator, name: string) => {
    await expect.poll(() => says(root), { timeout: 20_000, message: `${name}: the newest wording, its options once, and the one line` }).toEqual(WAITS).finally(() => still(root, name).catch(() => {}))
    await lineOf(root).click()
    await expect.poll(async () => (await says(root)).older, { message: `${name}: opened, the older words whole` }).toBe(1)
    await still(root, `${name}-opened`)
  }
  for (const view of ['list', 'thread', 'conversation'] as const) {
    if (light && w === 390 && view !== 'list') {
      await pane.getByTestId('org-threads-view-time').click()
      await pane.getByTestId('thread-time-way').first().click(); await page.getByTestId('thread-time-way-menu').getByText(view === 'thread' ? 'By thread' : 'By conversation').click()
    } else await toView(pane, view)
    await look(saidCards(pane, pressed, view), view)
    await look(saidCards(pane, apart, view), `${view}-apart`)
  }
  await pane.getByTestId('org-threads-view-card').click()
  const one = page.getByTestId('org-threads-card-thread').filter({ visible: true })
  if (await one.count()) await one.click()
  await look(page.getByTestId('one-card'), 'card')

  await pane.getByTestId('org-threads-view-list').click()
  for (const id of [pressed, apart]) await saidCards(pane, id, 'list').getByTestId('org-answer-option').filter({ visible: true, hasText: 'In June' }).click()
  await saidCards(pane, read, 'list').getByRole('button', { name: 'Acknowledge', exact: true }).filter({ visible: true }).click()
  const waits = async () => Promise.all(cards.map(async ({ id }) => Object.values(((await (await request.get(`/api/v1/tasks/${node}/threads/${id}`)).json()).thread.status5.messages as Record<string, string>)).filter((x) => x === 'decide' || x === 'read').length))
  await expect.poll(waits, { timeout: 20_000, message: 'nothing of it waits on him' }).toEqual([0, 0, 0])
  await page.reload()
  await expect(pane).toBeVisible({ timeout: 30_000 })
  for (const id of [pressed, apart, read]) {
    const root = saidCards(pane, id, 'list'), group = pane.locator('[data-testid="org-thread-group"][data-open="false"] [data-testid="org-thread-group-head"]').filter({ visible: true })
    await expect(async () => {
      if (!(await root.filter({ visible: true }).count())) await group.first().click({ timeout: 2_000 })
      await expect(root.first()).toBeVisible({ timeout: 2_000 })
    }).toPass({ timeout: 30_000 })
    await unfold(root)
    // Asked under two messages of his, each keeps the asking that answered it, with his pick.
    await expect.poll(async () => { const { older, newest, dots, acks } = await says(root); return { older, newest, dots, acks } }, { message: 'after a load: the newest wording once, and nothing to read' }).toEqual({ older: id === apart ? 1 : 0, newest: 1, dots: 0, acks: 0 }).finally(() => still(root, `after-${[pressed, apart, read].indexOf(id)}`).catch(() => {}))
  }
})
