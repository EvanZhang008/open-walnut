/**
 * Organize on the Threads page (experiment threads_organize; web/src/components/org/ThreadOrganize*.tsx,
 * thread-organize-model.ts, thread-organize-run.ts, useThreadOrganize.ts): the key at the top of a
 * node's Threads, its menu, a press, the merges, the prompt dialog and the Outdated mark. A press
 * changes no card: it sends one message to each agent that keeps the cards, and the agent decides
 * (2026-12-28; before that Organize combined, closed and merged the cards itself).
 * Walked as he uses it, on a lead's Threads on the Org page, with every flag production has on, on
 * invented garden threads. Everything is seeded before the server's first read of the node; every
 * later change goes through the server's own routes.
 *
 *   1. the switch off: no bar, no key, no Outdated mark;
 *   2. the menu: one row per action with whom it would ask (the server's preview), "View prompt" a
 *      stop of its own for Tab and the arrows, the foot's line, Escape gives the focus back to the key;
 *   3. a preview the server could not finish in time (its cut answer is made up at the page's network:
 *      the deadline cuts only a node far larger than this seed): a 0 says "Could not count in time"
 *      and can be pressed, and the confirms never say "Nothing to do" for it;
 *   4. a thread Organize closed itself, before it asked the agents, still says so on its closed card
 *      and its own Reopen brings it back;
 *   5. a merge a session made is on the card it went into and in the menu's "Merges" row, and its Undo
 *      gives the merged thread back as ONE card under its own id, with its summary line, and no
 *      "Merged into" row in Closed;
 *   6. a message that was not delivered to an agent (both answers are made up at the page's network,
 *      nothing reaches the server): the agent is named with a Retry, which asks again under the SAME
 *      run id;
 *   7. the prompt: view, edit, save (the next read of the actions has it), reset; a text too long is
 *      refused in the server's words with the draft kept; an emptied field cannot be saved; an
 *      unsaved draft survives closing the dialog;
 *   8. an Outdated thread (set through the server's route): the mark and its sentence on the card;
 *      taken off with an empty why;
 *   9. the two other hosts of the list, the session's Threads pane and the Threads only view, on a
 *      task with no org role (a lead's Threads are on the Org page): the key opens the menu from the
 *      keyboard, the menu stays in the window, and a press's panel is readable in the narrow pane;
 *  10. 390 px wide and dark, the list scrolled: the menu never leaves the view and nothing of the
 *      panel runs out sideways; stills of the menu, the confirm, the message on its way, the result,
 *      the prompt dialog and the Outdated card (ORGANIZE_STILLS);
 *  11. Run all four, for real: the confirm names the agents and says it cannot be taken back, Cancel
 *      sends nothing, Send puts ONE message in each agent's session with every pressed action in it,
 *      the panel says whom it asked, no card changed and nothing was marked read, the same run id
 *      asked again sends nothing, and a press right after finds nothing left to ask;
 *  12. the sweep on beside it (threads_sweep on the page; on the server, held for this test alone,
 *      the sweep's switch; the cards it counts are posted after that): the list has ONE bar row, the
 *      sweep's count at its left and the Organize key at the row's right end, its keys line holding
 *      that key alone (beside the count from the keys' threshold up, under it below); the count key
 *      puts the focus on a card whose top lands below the row, the row stays at the top while the list
 *      scrolls, the Organize key opens its menu inside the window and Escape hands the focus back;
 *      the same at 390 px wide and dark. Stills of both.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { expectDialogHeadLine, expectDialogInset } from './dialog-title'
import { loadHome, seedColumns } from './draft-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { firstTurnOver, removeTask, send } from './thread-reply-card-helpers'
import { STAMP, call } from './threads-hold-changes'
import { framesDrawn } from './thread-close-motion-helpers'
import { KEYS_BESIDE, firstLineOf, firstLineSays, keysBesideFirstLine } from './thread-clear-all-top-helpers'
import { nodeOpens } from './thread-sweep-helpers'
import { PROD, cardSel, openCard, openLead, preparePage, type View } from './thread-leave-stay-helpers'
import { NONE_SEEN_WORDS, OUTDATED_WORD, PARTIAL_NOTE, UNCOUNTED_WORDS, askToWords, confirmSendWords, countOf, previewWords } from '../../../web/src/components/org/thread-organize-model'
import { SWEEP_ID } from '../../../src/core/org/thread-sweep'
import type { OrganizeActionId, OrganizePreview } from '../../../web/src/api/org-organize'
import { storedThreads } from '../../helpers/numbered-threads.js'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const PROJECT = `Allotment organize ${STAMP}`
const STILLS = process.env.ORGANIZE_STILLS ?? 'test-results/organize-stills'
const V: View = { width: 1280, height: 900, theme: 'light' }
/** The page's flags: production's, with Organize (its own switch only) on. */
const FLAGS = [...PROD, 'threads_compact', 'threads_organize']
/** What the routes and the reads need of the server; the page's own flags are pinned per test. */
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_card_boxes: true, threads_compact: true, threads_organize: true }
const ACTIONS: OrganizeActionId[] = ['compact', 'close', 'merge', 'stale']
const made: string[] = []
const lead = { task: '', sid: '' }
/** A task of the project with no org role that keeps Threads: the session's Threads pane and the Threads only view are its (a lead's are on the Org page). */
const shed = { task: '', sid: '' }
let releaseServer: RestoreServerFlags | undefined

// Ids the server accepts: a prefix and hex digits only.
const tid = (k: string) => `th-0e${k}`.padEnd(15, '0')
const T = {
  frame: tid('a1'), barrel: tid('a2'),
  hedge: tid('b1'), mower: tid('b2'), apples: tid('b3'), receipt: tid('b4'), hinge: tid('b5'),
  pond: tid('c1'), tyre: tid('c2'),
  heaterFrom: tid('d1'), heaterInto: tid('d2'), compostOne: tid('d3'), compostTwo: tid('d4'), tapFrom: tid('d5'), tapInto: tid('d6'),
  gauge: tid('e1'), seeds: tid('e2'), vine: tid('e3'), rhubarb: tid('e4'),
  bench: tid('f1'), trellis: tid('f2'), cloche: tid('f3'), barrow: tid('f4'),
} as const
const TITLE: Record<string, string> = {
  [T.frame]: 'Cold frame', [T.barrel]: 'Rain barrel',
  [T.hedge]: 'Hedge trimming', [T.mower]: 'Lawn mower blade', [T.apples]: 'Apple harvest', [T.receipt]: 'Seed receipt', [T.hinge]: 'Shed door hinge',
  [T.pond]: 'Pond liner', [T.tyre]: 'Wheelbarrow tyre',
  [T.heaterFrom]: 'Greenhouse heater trips again', [T.heaterInto]: 'Greenhouse heater trips at night',
  [T.compostOne]: 'Compost bins turning schedule', [T.compostTwo]: 'Compost bins turning by hand',
  [T.tapFrom]: 'Water butt tap leaking again', [T.tapInto]: 'Water butt tap leaking slowly',
  [T.gauge]: 'Rain gauge readings', [T.seeds]: 'Seed order status', [T.vine]: 'Grape vine pruning', [T.rhubarb]: 'Rhubarb crowns',
  [T.bench]: 'Potting bench', [T.trellis]: 'Bean trellis', [T.cloche]: 'Cloche repair', [T.barrow]: 'Barrow handle',
}
const DAY = 24 * 60
let seededAt = 0
const ago = (min: number) => new Date(seededAt - min * 60_000).toISOString()
let n = 0
/** His message asked `min` minutes ago with the node's answer a minute later; `seen`: he read it. */
const q = (min: number, asked: string, said: string, seen = false) => ({
  id: `tm-0e00${(++n).toString(16).padStart(6, '0')}`, at: ago(min), text: asked, via: 'chat', readsNothing: true,
  answer: { text: said, at: ago(min - 1), part: true }, ...(seen ? { readAt: ago(min - 2) } : {}),
})
const thread = (id: string, messages: unknown[], extra: Record<string, unknown> = {}, idle = 90) => ({ id, title: TITLE[id]!, titled: true, state: 'answered', createdAt: ago(idle + 600), updatedAt: ago(idle), messages, ...extra })

interface Stored { id: string; title: string; state: string; closed?: { settled?: string; why?: string; by?: string; at?: string }; mergedInto?: { id: string }; compact?: { parts: unknown[]; at?: string; undone?: true }; outdated?: { why: string }; snoozed?: unknown; messages: Array<{ id: string; readAt?: string; mergedFrom?: string }> }
async function threads(request: APIRequestContext, node = lead.task): Promise<Stored[]> {
  return ((await (await request.get(`/api/v1/tasks/${node}/threads`)).json()) as { threads?: Stored[] }).threads ?? []
}
async function stored(request: APIRequestContext, id: string): Promise<Stored> {
  const t = (await threads(request)).find((x) => x.id === id)
  if (!t) throw new Error(`thread ${id} is not listed`)
  return t
}
const readIds = (t: Stored) => t.messages.filter((m) => m.readAt).map((m) => m.id)
const preview = async (request: APIRequestContext) => (await (await request.get(`/api/v1/org/organize/preview?node=${lead.task}`)).json()) as OrganizePreview
/** How many times a session holds the message Organize sends its agent. */
async function requestsHeld(request: APIRequestContext, sid = lead.sid): Promise<number> {
  const history = JSON.stringify(await (await request.get(`/api/sessions/${sid}/history`)).json())
  return history.split('asked for your cards to be tidied').length - 1
}

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)
test.use({ viewport: { width: V.width, height: V.height } })

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Allotment work ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  // The lead's agent, idle between turns: the one a press asks. Its first turn is over before he reads the
  // threads below, so the ones he has read all of are still open (Walnut closes them at the end of its next one).
  lead.sid = await firstTurnOver(request, walnutHome, lead.task)
  await expect.poll(async () => ((await (await request.get(`/api/sessions/${lead.sid}`)).json()).session?.process_status ?? ''), { timeout: 90_000 }).not.toBe('running')
  seededAt = Date.now()
  const seed = [
    // Replies he has not seen, two and three under one thread: what the agent is asked to combine.
    thread(T.frame, [q(260, 'Is the cold frame built?', 'The frame is half built.'), q(250, 'And now?', 'The cold frame is built, 2 panes are still missing.')]),
    thread(T.barrel, [q(248, 'Is the rain barrel full?', 'It is half full.'), q(246, 'After the storm?', 'Full, and the overflow runs to the pond.'), q(244, 'Does the lid fit?', 'The lid fits; one clip is loose.')]),
    // Every reply seen and nothing waiting on anyone: what the agent is asked to close.
    thread(T.hedge, [q(300, 'Is the hedge cut?', 'The hedge is cut.', true)]),
    thread(T.mower, [q(298, 'Is the blade sharp?', 'The blade is sharpened.', true)]),
    thread(T.apples, [q(296, 'When do we pick the apples?', 'We pick them next Saturday.', true)]),
    thread(T.receipt, [q(294, 'Where is the seed receipt?', 'It is in the shed drawer.', true)]),
    // Closed by the Organize key itself, as it did until 2026-12-28.
    thread(T.hinge, [q(292, 'Is the shed door hinge fixed?', 'The hinge is oiled and tight.', true)], { closed: { how: 'acked', at: ago(60), by: 'agent', settled: 'organize', why: 'Every reply seen; nothing waits on anyone' } }),
    // One reply he has not seen: never closed. Seen, but he snoozed it: never closed either.
    thread(T.pond, [q(280, 'Is the liner sound?', 'The liner has one small tear, patched today.')]),
    thread(T.tyre, [q(278, 'Is the wheelbarrow tyre flat?', 'The tyre is pumped up.', true)], { snoozed: { until: new Date(seededAt + 3 * DAY * 60_000).toISOString(), at: ago(100), by: 'human' } }),
    // One subject told twice: the moving card holds a reply he has not seen.
    thread(T.heaterFrom, [q(200, 'Does the greenhouse heater still trip?', 'It tripped once more on Tuesday night.')], { reply: 'The greenhouse heater tripped once more on Tuesday night.', replyAt: ago(199) }),
    thread(T.heaterInto, [q(230, 'Why does the heater trip?', 'The breaker is too small.', true), q(220, 'What do we do?', 'A bigger breaker is ordered.', true)], { reply: 'The greenhouse heater trips at night because the breaker is too small.', replyAt: ago(219) }),
    thread(T.compostOne, [q(190, 'When are the compost bins turned?', 'Every second Monday.', true)]),
    thread(T.compostTwo, [q(180, 'Who turns the compost bins?', 'The Monday crew turns them.', true)]),
    // A pair no test here merges.
    thread(T.tapFrom, [q(170, 'Does the water butt tap still leak?', 'It dripped again after the frost.')], { reply: 'The water butt tap dripped again after the frost.', replyAt: ago(169) }),
    thread(T.tapInto, [q(176, 'Why does the water butt tap leak?', 'The washer is worn.', true), q(174, 'What do we do?', 'A new washer is in the post.', true)], { reply: 'The water butt tap leaks slowly because its washer is worn.', replyAt: ago(173) }),
    // Nothing moved on them for four days, and he has not reacted to their reply: stale.
    thread(T.gauge, [q(5 * DAY, 'What did the rain gauge read?', 'It read 12 mm last week.')], {}, 4 * DAY),
    thread(T.seeds, [q(6 * DAY, 'Are the seeds ordered?', 'The bean seeds are ordered.')], {}, 4 * DAY),
    // One answer he has not seen on each, and nothing more.
    thread(T.vine, [q(140, 'Is the grape vine pruned?', 'The vine is pruned back to two buds.')]),
    thread(T.rhubarb, [q(138, 'Are the rhubarb crowns split?', 'Three crowns are split and replanted.')]),
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, storedThreads({ version: 1, taskId: lead.task, threads: seed }))
  await expect.poll(async () => (await threads(request)).some((t) => t.id === T.frame), { timeout: 30_000 }).toBe(true)
  fs.mkdirSync(STILLS, { recursive: true })
})

test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

/** The lead's Threads on the Org page. */
async function openList(page: Page, v: View = V, flags: readonly string[] = FLAGS, off: readonly string[] = []): Promise<Locator> {
  await preparePage(page, v, flags, off)
  // A card no test here closes or merges: the list is open once it shows.
  await openLead(page, PROJECT, T.pond)
  return page.getByTestId('org-rail')
}
const key = (page: Page) => page.getByTestId('org-rail').getByTestId('thread-organize-key')
const panel = (page: Page) => page.getByTestId('org-rail').getByTestId('thread-organize-panel')
const row = (menu: Locator, id: OrganizeActionId) => menu.locator(`[data-organize-row="${id}"]`)
/** The menu, open and read. */
async function openMenu(page: Page): Promise<Locator> {
  await key(page).click()
  const menu = page.getByTestId('thread-organize-menu')
  await expect(menu).toBeVisible()
  await expect(menu.getByTestId('thread-organize-row')).toHaveCount(ACTIONS.length, { timeout: 30_000 })
  return menu
}
/** No raw thread id is on screen in `el` (a refusal names a thread by its title). */
async function noThreadId(el: Locator): Promise<void> {
  expect((await el.innerText()).match(/\bth-[0-9a-f]{4,}/g) ?? [], 'thread ids in the text').toEqual([])
}
/** The names of the menu's actions, as its rows and the confirms say them. */
const NAMES: Record<OrganizeActionId, string> = { compact: 'Compact replies', close: 'Close threads you have seen', merge: 'Merge threads on one subject', stale: 'Bring stale cards up to date' }
/** The question before one action is sent. */
const askOf = (page: Page, id: OrganizeActionId): Locator => page.getByRole('dialog', { name: `${NAMES[id]}?` })
/** Is the box wholly inside the window? */
async function inWindow(page: Page, el: Locator): Promise<{ ok: boolean; box: string }> {
  const b = (await el.boundingBox())!
  const vp = page.viewportSize()!
  return { ok: b.x >= 0 && b.y >= 0 && b.x + b.width <= vp.width + 0.5 && b.y + b.height <= vp.height + 0.5, box: `${Math.round(b.x)},${Math.round(b.y)} ${Math.round(b.width)}x${Math.round(b.height)} in ${vp.width}x${vp.height}` }
}
/** A still of `target` (the part of it inside the window, at most 1280 wide). */
async function still(page: Page, target: Locator, name: string): Promise<void> {
  await page.mouse.move(0, 0)
  await framesDrawn(page, 6)
  const r = (await target.boundingBox())!
  const vp = page.viewportSize()!
  const x = Math.max(0, r.x), y = Math.max(0, r.y)
  await page.screenshot({ path: `${STILLS}/${name}.png`, clip: { x, y, width: Math.min(1280, r.x + r.width - x, vp.width - x), height: Math.min(r.y + r.height - y, vp.height - y) } })
}
/** The list scrolled by `to` px from its top (0: the bar and the panel under it whole). */
async function scrollList(page: Page, to = 0): Promise<void> {
  await page.locator('[data-testid="org-rail"] [data-thread-list-bar]').evaluate((el, top) => {
    let s = el.parentElement
    while (s && !/auto|scroll/.test(getComputedStyle(s).overflowY)) s = s.parentElement
    if (s) s.scrollTop = top
  }, to)
  await framesDrawn(page, 6)
}
/** Every folded group of the list open, so a card anywhere in it is drawn. */
async function openGroups(page: Page): Promise<void> {
  const rail = page.getByTestId('org-rail')
  for (let i = 0; i < 12; i++) {
    const fold = rail.locator('[data-testid="org-thread-group-head"][aria-expanded="false"]').first()
    if (!(await fold.count())) return
    await fold.click()
    await framesDrawn(page, 4)
  }
}

test('the switch off: no bar, no key', async ({ page }) => {
  await openList(page, V, PROD, ['threads_organize'])
  await expect(page.locator('[data-thread-list-bar]')).toHaveCount(0)
  await expect(page.getByTestId('thread-organize-key')).toHaveCount(0)
  await expect(page.getByTestId('thread-organize-panel')).toHaveCount(0)
  await expect(page.getByTestId('org-thread-outdated')).toHaveCount(0)
})

test('the menu: a row per action with whom it would ask, View prompt its own stop, Escape back to the key', async ({ page, request }) => {
  await openList(page)
  // The bar is the first row of the list, and the key is in it.
  await expect(page.locator('[data-testid="org-threads"] > [data-thread-list-bar]')).toHaveCount(1)
  await expect(key(page)).toHaveText(/^Organize/)
  await expect(key(page)).toHaveAttribute('aria-haspopup', 'menu')
  const said = await preview(request)
  const menu = await openMenu(page)
  await expect(key(page)).toHaveAttribute('aria-expanded', 'true')
  // The registry's order, each row two controls with their own names, and the server's counts in words.
  expect(await menu.getByTestId('thread-organize-row').evaluateAll((all) => all.map((r) => r.getAttribute('data-organize-row')))).toEqual(ACTIONS)
  for (const id of ACTIONS) {
    const words = previewWords(id, said)
    expect(words, `the seed gives ${id} something to do`).not.toBeNull()
    await expect(row(menu, id).getByRole('menuitem')).toHaveCount(2)
    await expect(row(menu, id).getByTestId('thread-organize-count')).toHaveText(words!)
    await expect(row(menu, id).getByTestId('thread-organize-run')).toBeEnabled()
    await expect(row(menu, id).getByTestId('thread-organize-view-prompt')).toHaveText('View prompt')
  }
  // One agent keeps every card here; two of them hold several answers he has not seen, two one such answer beside the card's own reply.
  await expect(row(menu, 'compact').getByTestId('thread-organize-count')).toHaveText('1 agent · 4 cards')
  for (const id of ACTIONS) expect(said[id].agents, id).toBe(1)
  await expect(menu.getByRole('menuitem', { name: 'View prompt: Compact replies' })).toHaveCount(1)
  await expect(menu.getByTestId('thread-organize-run-all')).toContainText('Run all four…')
  await expect(menu.getByTestId('thread-organize-foot')).toHaveText(NONE_SEEN_WORDS)
  expect((await inWindow(page, menu)).ok).toBe(true)
  await still(page, menu, 'menu-1280-light')
  // The keys start on the first row, Clear all; the next is the first action; Tab goes to its View prompt, a stop of its own.
  const focused = () => page.evaluate(() => { const a = document.activeElement; return `${a?.getAttribute('data-testid') ?? ''}:${a?.getAttribute('data-action') ?? ''}` })
  await expect.poll(focused).toBe('thread-organize-clear-all:')
  await page.keyboard.press('Tab')
  expect(await focused()).toBe('thread-organize-run:compact')
  await page.keyboard.press('Tab')
  expect(await focused()).toBe('thread-organize-view-prompt:compact')
  await page.keyboard.press('Tab')
  expect(await focused()).toBe('thread-organize-run:close')
  // The arrows reach both controls too: Right to the row's View prompt, Left back, Down to the next control.
  await page.keyboard.press('ArrowRight')
  expect(await focused()).toBe('thread-organize-view-prompt:close')
  await page.keyboard.press('ArrowLeft')
  expect(await focused()).toBe('thread-organize-run:close')
  await page.keyboard.press('ArrowDown')
  expect(await focused()).toBe('thread-organize-view-prompt:close')
  await page.keyboard.press('ArrowDown')
  expect(await focused()).toBe('thread-organize-run:merge')
  // Escape closes it and the key has the focus again; nothing ran.
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(key(page)).toBeFocused()
  await expect(key(page)).toHaveAttribute('aria-expanded', 'false')
  await expect(panel(page)).toHaveCount(0)
  expect(await preview(request)).toEqual(said)
})

test('a preview the server could not finish in time: a 0 says so and can be pressed, and no confirm says "nothing"', async ({ page, request }) => {
  await openList(page)
  // The server's deadline cuts a preview only on a node far larger than this seed, so its cut answer
  // is made up here, at the page's network: the close count finished, every other action answered 0
  // for all of its counts, and `partial`. The shape is the route's own (src/core/org/organize/ask.ts).
  const whole = await preview(request)
  const isPreview = (url: URL) => url.pathname === '/api/v1/org/organize/preview'
  const none = { agents: 0, cards: 0, unreached: 0 }
  await page.route(isPreview, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ compact: none, close: whole.close, merge: none, stale: none, all: whole.close, who: { close: whole.who?.close, all: whole.who?.close }, partial: true }) }))
  const menu = await openMenu(page)
  for (const id of ['compact', 'merge', 'stale'] as const) {
    await expect(row(menu, id).getByTestId('thread-organize-count')).toHaveText(UNCOUNTED_WORDS)
    await expect(row(menu, id)).toHaveAttribute('data-uncounted', 'true')
    // Not dimmed: the row can be pressed.
    await expect(row(menu, id).getByTestId('thread-organize-run')).not.toHaveAttribute('aria-disabled', 'true')
  }
  await expect(row(menu, 'close').getByTestId('thread-organize-count')).toHaveText(previewWords('close', whole)!)
  for (const r of await menu.getByTestId('thread-organize-row').all()) await expect(r).not.toContainText('Nothing to do')
  await expect(menu.getByTestId('thread-organize-partial')).toHaveText(PARTIAL_NOTE)
  await expect(menu.getByTestId('thread-organize-run-all')).not.toHaveAttribute('aria-disabled', 'true')
  expect((await inWindow(page, menu)).ok).toBe(true)
  await still(page, menu, 'menu-partial-1280-light')
  // "Run all four…": the confirm says the counts were not finished and keeps all four actions.
  await menu.getByTestId('thread-organize-run-all').click()
  const dialog = page.getByRole('dialog', { name: 'Run all four?' })
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('.org-organize-confirm-steps > li')).toHaveCount(4)
  for (const id of ['compact', 'merge', 'stale'] as const) await expect(dialog.locator(`.org-organize-confirm-steps > li[data-action="${id}"]`)).toContainText(UNCOUNTED_WORDS)
  await expect(dialog).not.toContainText('Nothing to do')
  await expect(dialog.getByTestId('thread-organize-confirm-partial')).toHaveText(PARTIAL_NOTE)
  await expect(dialog.getByTestId('thread-organize-confirm-send')).toHaveText(confirmSendWords('all', { ...whole, all: whole.close }))
  await still(page, dialog.locator('.app-modal'), 'confirm-partial-1280-light')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(panel(page)).toHaveCount(0)
  // A cut row is pressed: its question names no made-up number.
  await row(await openMenu(page), 'stale').getByTestId('thread-organize-run').click()
  const ask = askOf(page, 'stale')
  await expect(ask).toBeVisible()
  await expect(ask).toContainText('how many could not be counted in time')
  await expect(ask).not.toContainText('about 0 agents')
  await ask.getByRole('button', { name: 'Cancel' }).click()
  await expect(ask).toHaveCount(0)
  // Nothing ran and nothing was sent.
  await expect(panel(page)).toHaveCount(0)
  expect(await requestsHeld(request)).toBe(0)
  await page.unroute(isPreview)
  expect(await preview(request)).toEqual(whole)
})

test('a thread Organize closed itself before it asked the agents says so on its closed card, and comes back by its own Reopen', async ({ page, request }) => {
  await openList(page)
  expect((await stored(request, T.hinge)).closed?.settled).toBe('organize')
  await openGroups(page)
  const card = page.locator(cardSel(T.hinge))
  await expect(card).toHaveCount(1, { timeout: 30_000 })
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
  await expect(card.getByTestId('org-thread-closed')).toContainText('Closed by Organize: Every reply seen; nothing waits on anyone')
  await card.getByTestId('org-thread-reopen').click()
  await expect.poll(async () => (await stored(request, T.hinge)).closed ?? null, { timeout: 30_000 }).toBeNull()
})

test('Merges: a merge a session made has one Undo, which gives the thread back whole', async ({ page, request }) => {
  // The session that keeps the cards merges one of them.
  const [sourceId, keptId] = [T.compostOne, T.compostTwo]
  const keptBefore = (await stored(request, keptId)).messages.length
  // The card that moves has a one-line summary under its title: the Undo must give it back.
  const SOURCE_LINE = 'Turned every second Monday by the crew'
  await call(request, 'patch', `/api/v1/tasks/${lead.task}/threads/${sourceId}`, { latest: SOURCE_LINE })
  await call(request, 'patch', `/api/v1/tasks/${lead.task}/threads/${sourceId}`, { merge_into: keptId, left_open: 'none' }, lead.sid)
  await expect.poll(async () => (await stored(request, sourceId)).mergedInto?.id ?? '', { timeout: 30_000 }).toBe(keptId)
  expect((await stored(request, keptId)).messages.length).toBeGreaterThan(keptBefore)

  // No press, no panel. The menu's "Merges" row lists it, with Undo.
  await openList(page)
  await expect(panel(page)).toHaveCount(0)
  const menu = await openMenu(page)
  const mergesRow = menu.getByTestId('thread-organize-merges-row')
  await expect(mergesRow).toBeVisible()
  await expect(mergesRow.getByTestId('thread-organize-count')).toContainText('1 merged')
  await still(page, menu, 'menu-merges-row-1280-light')
  await mergesRow.click()
  await expect(menu).toHaveCount(0)
  await expect(panel(page).getByTestId('thread-organize-head')).toHaveText('Merges')
  // Nothing ran to get here.
  expect(await panel(page).getAttribute('data-ask')).toBeNull()
  const again = panel(page).locator(`[data-testid="thread-organize-pair"][data-from="${sourceId}"][data-into="${keptId}"]`)
  await expect(again.getByTestId('thread-organize-pair-merged')).toHaveText('Merged', { timeout: 30_000 })
  await expect(again).toContainText(TITLE[sourceId]!)
  await expect(again).toContainText(TITLE[keptId]!)
  await noThreadId(panel(page))
  await scrollList(page)
  await still(page, panel(page), 'merged-after-reload-1280-light')
  await again.getByTestId('thread-organize-merge-undo').click()
  await expect(again).toHaveCount(0, { timeout: 30_000 })
  await expect.poll(async () => (await stored(request, keptId)).messages.length, { timeout: 30_000 }).toBe(keptBefore)
  // The thread that came back is the merged one itself, under its own id: no second thread of its
  // title, and no record saying it was merged (2026-12-23 QA: a new id with no summary line, and the
  // "Merged into" record left in Closed, two cards of one title).
  const titled = (await threads(request)).filter((t) => t.title === TITLE[sourceId])
  expect(titled.map((t) => [t.id, !!t.closed, !!t.mergedInto])).toEqual([[sourceId, false, false]])
  expect((await threads(request)).some((t) => t.mergedInto?.id === keptId)).toBe(false)
  await panel(page).getByTestId('thread-organize-panel-close').click()
  await expect(panel(page)).toHaveCount(0)
  await expect(key(page)).toBeFocused()
  // In the list, every group open (Closed too): ONE card of that title, with its summary line, and no "Merged into" row.
  await openGroups(page)
  const cards = page.locator('[data-testid="org-thread"]:not([data-copy])').filter({ has: page.getByTestId('org-thread-title').filter({ hasText: TITLE[sourceId]! }) })
  await expect(cards).toHaveCount(1, { timeout: 30_000 })
  await expect(cards).toHaveAttribute('data-thread-id', sourceId)
  // Its line under the title (a folded row draws it beside the title).
  await expect(cards).toContainText(SOURCE_LINE)
  await expect(page.getByTestId('org-thread-merged-into')).toHaveCount(0)
  await cards.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await still(page, cards, 'merge-undone-card-1280-light')
})

test('a message not delivered to an agent: the agent is named with a Retry, which asks again under the same run id', async ({ page, request }) => {
  await openList(page)
  expect(await requestsHeld(request)).toBe(0)
  // Both answers are made up here, at the page's network, and nothing reaches the server: first the
  // message could not be handed to the lead's agent, then it could. How the server answers a real
  // failure and its retry is its own test (tests/core/org/organize-stale-once.test.ts).
  const leadName = `Allotment lead ${STAMP}`
  const at = new Date().toISOString()
  const failedOnce = { agents: 1, cards: 2, unreached: [], sent: [], failed: [{ task: lead.task, title: leadName, error: 'The session did not take the message.' }], at }
  const thenSent = { agents: 1, cards: 2, unreached: [], sent: [{ task: lead.task, title: leadName, session: lead.sid, cards: 2 }], failed: [], at }
  const bodies: Array<{ action: string; run: string; node: string }> = []
  await page.route('**/api/v1/org/organize/run', async (route) => {
    bodies.push(route.request().postDataJSON() as { action: string; run: string; node: string })
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ action: 'stale', result: bodies.length === 1 ? failedOnce : thenSent }) })
  })
  const said = await preview(request)
  await row(await openMenu(page), 'stale').getByTestId('thread-organize-run').click()
  // The question names the agent it goes to, as the server's preview named it, and says it cannot be taken back.
  const ask = askOf(page, 'stale')
  await expect(ask).toBeVisible()
  await expect(ask.getByTestId('thread-organize-confirm-send')).toHaveText(confirmSendWords('stale', said))
  await expect(ask).toContainText('cannot be taken back')
  const to = askToWords(said.who?.stale)
  expect(to).toMatch(new RegExp(`^Goes to: .*${PROJECT}.* \\(\\d+ cards?\\)\\.$`))
  await expect(ask.getByTestId('thread-organize-confirm-to')).toHaveText(to!)
  await expect(ask.getByTestId('thread-organize-confirm-not-asked')).toHaveCount(0)
  await still(page, ask.locator('.app-modal'), 'confirm-stale-named-1280-light')
  await ask.getByRole('button', { name: 'Send' }).click()
  await expect(panel(page)).toHaveAttribute('data-phase', 'done', { timeout: 60_000 })
  const said1 = panel(page).getByTestId('thread-organize-head')
  await expect(said1).toContainText('The message was not delivered')
  const undelivered = panel(page).getByTestId('thread-organize-undelivered')
  await expect(undelivered).toContainText(`Not delivered to: ${leadName}`)
  const retry = undelivered.getByTestId('thread-organize-resend')
  await expect(retry).toHaveText('Retry')
  await expect(undelivered).toContainText('nobody is asked twice')
  await scrollList(page)
  await still(page, panel(page), 'not-delivered-retry-1280-light')
  await retry.click()
  await expect.poll(() => bodies.length, { timeout: 60_000 }).toBe(2)
  // The answer of the retry is the whole: the agent is asked, and nobody is listed as not delivered.
  await expect(said1).toContainText('Asked 1 agent about 2 cards', { timeout: 60_000 })
  await expect(undelivered).toHaveCount(0)
  // The same press again: one run id for both calls, the same action on the same node.
  expect(bodies.map((b) => [b.action, b.node])).toEqual([['stale', lead.task], ['stale', lead.task]])
  expect(bodies[1]!.run).toBe(bodies[0]!.run)
  expect(await panel(page).getAttribute('data-run')).toBe(bodies[0]!.run)
  // Nothing of this reached the server: its agent holds no message.
  expect(await requestsHeld(request)).toBe(0)
  await panel(page).getByTestId('thread-organize-panel-close').click()
  await expect(panel(page)).toHaveCount(0)
})

test('the prompt: view, edit, save, reset, a refusal in words, and a draft that survives closing', async ({ page, request }) => {
  await openList(page)
  const actions = async () => ((await (await request.get('/api/v1/org/organize/actions')).json()) as { actions: Array<{ id: string; prompt: string; default: string; overridden: boolean; never: string[] }> }).actions
  const compact = (await actions()).find((a) => a.id === 'compact')!
  expect(compact.overridden).toBe(false)
  const open = async () => {
    const menu = await openMenu(page)
    await menu.getByRole('menuitem', { name: 'View prompt: Compact replies' }).click()
    await expect(menu).toHaveCount(0)
    const dialog = page.getByTestId('thread-organize-prompt')
    await expect(dialog).toBeVisible()
    return dialog
  }
  const dialog = await open()
  // The action's name, the prompt in force, whose it is, and what the server never lets it do.
  await expect(dialog.getByTestId('thread-organize-prompt-name')).toHaveText('Compact replies')
  // Its title can take a second line (a long action name, a narrow window): the close key stays
  // level with the first, on one line and on two.
  const head = dialog.locator('.wn-dialog-head')
  const name = dialog.getByTestId('thread-organize-prompt-name')
  const nameLines = () => name.evaluate((el) => Math.round((el.getBoundingClientRect().height - parseFloat(getComputedStyle(el).paddingTop)) / parseFloat(getComputedStyle(el).lineHeight)))
  await expectDialogHeadLine(head, 'the Organize prompt')
  await expectDialogInset(dialog, 'the Organize prompt')
  expect(await nameLines()).toBe(1)
  await dialog.evaluate((el) => { el.style.width = '150px'; el.style.minWidth = '0' })
  await expect.poll(nameLines, { message: 'in a dialog 150 px wide the action\'s name takes two lines' }).toBe(2)
  await expectDialogHeadLine(head, 'the Organize prompt, its name on two lines')
  await dialog.evaluate((el) => { el.style.width = ''; el.style.minWidth = '' })
  await expect.poll(nameLines).toBe(1)
  await expect(dialog.getByTestId('thread-organize-prompt-text')).toHaveText(compact.default)
  await expect(dialog.getByTestId('thread-organize-prompt-owner')).toHaveAttribute('data-own', 'false')
  await expect(dialog.getByTestId('thread-organize-prompt-owner')).toContainText('default')
  await expect(dialog.getByTestId('thread-organize-never').locator('li')).toHaveText(compact.never)
  await expect(dialog.getByTestId('thread-organize-never')).toContainText('Changing the prompt does not change these')
  await expect(dialog.getByTestId('thread-organize-prompt-reset')).toHaveCount(0)
  expect((await inWindow(page, dialog)).ok).toBe(true)
  await still(page, dialog, 'prompt-view-1280-light')
  // Edit: a field with the prompt. A text too long is refused in the server's words, his words kept.
  await dialog.getByTestId('thread-organize-prompt-edit').click()
  const field = dialog.getByTestId('thread-organize-prompt-field')
  await expect(field).toHaveValue(compact.default)
  const long = 'Keep every number. '.repeat(260)
  await field.fill(long)
  await dialog.getByTestId('thread-organize-prompt-save').click()
  await expect(dialog.getByTestId('thread-organize-prompt-failed')).toContainText('at most 4000 fit', { timeout: 30_000 })
  await expect(field).toHaveValue(long)
  expect((await actions()).find((a) => a.id === 'compact')!.overridden).toBe(false)
  // An emptied field is no version of his: Save is off, one line says so, and nothing reaches the server.
  await field.fill('')
  await expect(dialog.getByTestId('thread-organize-prompt-empty')).toHaveText(/^Empty: nothing to save\./)
  await expect(dialog.getByTestId('thread-organize-prompt-save')).toBeDisabled()
  await expect(dialog.getByTestId('thread-organize-prompt-failed')).toHaveCount(0)
  // His own words, not saved yet: Escape closes the dialog, and it opens on them again.
  const mine = `${compact.default}\nName the bed each reply is about.`
  await field.fill(mine)
  await still(page, dialog, 'prompt-edit-1280-light')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(key(page)).toBeFocused()
  const again = await open()
  await expect(again.getByTestId('thread-organize-prompt-field')).toHaveValue(mine)
  // Save: his own version is in force, and the next read of the actions has it.
  await again.getByTestId('thread-organize-prompt-save').click()
  await expect(again.getByTestId('thread-organize-prompt-text')).toHaveText(mine, { timeout: 30_000 })
  await expect(again.getByTestId('thread-organize-prompt-owner')).toHaveAttribute('data-own', 'true')
  await expect(again.getByTestId('thread-organize-prompt-owner')).toContainText('your own version')
  const saved = (await actions()).find((a) => a.id === 'compact')!
  expect(saved.overridden).toBe(true)
  expect(saved.prompt).toBe(mine)
  // The dialog opened again reads his version, with Reset to default, which asks once.
  await again.getByTestId('thread-organize-prompt-close').click()
  const third = await open()
  await expect(third.getByTestId('thread-organize-prompt-text')).toHaveText(mine)
  // His own version, emptied: it cannot be saved away without the question; the line points at Reset to default.
  await third.getByTestId('thread-organize-prompt-edit').click()
  await third.getByTestId('thread-organize-prompt-field').fill('  ')
  await expect(third.getByTestId('thread-organize-prompt-empty')).toHaveText('Empty: use Reset to default.')
  await expect(third.getByTestId('thread-organize-prompt-save')).toBeDisabled()
  await expect(third.getByTestId('thread-organize-prompt-reset')).toBeVisible()
  await still(page, third, 'prompt-empty-1280-light')
  expect((await actions()).find((a) => a.id === 'compact')!.prompt).toBe(mine)
  await third.getByTestId('thread-organize-prompt-cancel').click()
  await expect(third.getByTestId('thread-organize-prompt-text')).toHaveText(mine)
  await third.getByTestId('thread-organize-prompt-reset').click()
  const ask = page.getByRole('dialog', { name: /^Reset "Compact replies"/ })
  await expect(ask).toBeVisible()
  await ask.getByRole('button', { name: 'Reset to default' }).click()
  await expect(third.getByTestId('thread-organize-prompt-text')).toHaveText(compact.default, { timeout: 30_000 })
  await expect(third.getByTestId('thread-organize-prompt-reset')).toHaveCount(0)
  expect((await actions()).find((a) => a.id === 'compact')!.overridden).toBe(false)
  await page.keyboard.press('Escape')
  await expect(third).toHaveCount(0)
})

test('an Outdated thread: the mark and its sentence on the card, taken off with an empty why', async ({ page, request }) => {
  const why = 'The bean seeds arrived on Monday; nothing is on order any more.'
  await call(request, 'post', '/api/v1/org/organize/outdated', { node: lead.task, thread: T.seeds, why }, lead.sid)
  expect((await stored(request, T.seeds)).outdated?.why).toBe(why)
  await openList(page)
  await openGroups(page)
  const card = await openCard(page, T.seeds)
  const mark = card.getByTestId('org-thread-outdated')
  await expect(mark).toBeVisible()
  await expect(mark).toHaveText(`${OUTDATED_WORD} ${why}`)
  // The card stays an open card with its keys: nothing closed by itself.
  expect((await stored(request, T.seeds)).closed).toBeUndefined()
  expect(readIds(await stored(request, T.seeds))).toEqual([])
  await expect(card.locator('button:visible').filter({ hasText: /^Acknowledge/ }).first()).toBeVisible()
  await still(page, card, 'outdated-1280-light')
  // Another card has no mark; and the flag goes with an empty why.
  await expect(page.locator(cardSel(T.gauge)).getByTestId('org-thread-outdated')).toHaveCount(0)
  await call(request, 'post', '/api/v1/org/organize/outdated', { node: lead.task, thread: T.seeds, why: '' }, lead.sid)
  await expect(mark).toHaveCount(0, { timeout: 30_000 })
  // Left flagged for the stills of the narrow window.
  await call(request, 'post', '/api/v1/org/organize/outdated', { node: lead.task, thread: T.seeds, why }, lead.sid)
})

/**
 * Organize in a list drawn somewhere else than the Org page (`root`: that list's own box): the key
 * opens the menu from the keyboard, the menu stays in the window, Escape gives the focus back; then
 * Compact replies is pressed from the keyboard and its panel is readable in the pane: inside it,
 * nothing running out sideways. The answer is made up at the page's network, so no agent is asked.
 */
async function walkHost(page: Page, root: Locator, name: string): Promise<void> {
  const bar = root.locator('[data-testid="org-threads"] > [data-thread-list-bar]')
  await expect(bar).toHaveCount(1, { timeout: 30_000 })
  const k = root.getByTestId('thread-organize-key')
  await expect(k).toBeVisible()
  await k.focus()
  // sweep-keys: the focused Organize key's own Enter, no swept card takes it.
  await page.keyboard.press('Enter')
  const menu = page.getByTestId('thread-organize-menu')
  await expect(menu).toBeVisible()
  await expect(menu.getByTestId('thread-organize-row')).toHaveCount(ACTIONS.length, { timeout: 30_000 })
  const fit = await inWindow(page, menu)
  expect(fit.ok, `${name}: the menu is inside the window: ${fit.box}`).toBe(true)
  expect(await menu.evaluate((el) => el.scrollWidth - el.clientWidth), `${name}: nothing of the menu runs out sideways`).toBeLessThanOrEqual(1)
  // The keys are in the menu: on its first row, and the arrows walk it.
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? '')).toBe('thread-organize-clear-all')
  await page.keyboard.press('ArrowDown')
  expect(await page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? '')).toBe('thread-organize-run')
  await page.keyboard.press('ArrowDown')
  expect(await page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? '')).toBe('thread-organize-view-prompt')
  await still(page, menu, `menu-${name}`)
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(k).toBeFocused()
  // Compact replies, from the keyboard: Enter on the key, Down past Clear all, Enter on the first action.
  await page.keyboard.press('Enter')
  await expect(menu.getByTestId('thread-organize-row')).toHaveCount(ACTIONS.length, { timeout: 30_000 })
  await expect.poll(() => page.evaluate(() => `${document.activeElement?.getAttribute('data-testid') ?? ''}:${document.activeElement?.getAttribute('data-action') ?? ''}`)).toBe('thread-organize-clear-all:')
  await page.keyboard.press('ArrowDown')
  await expect.poll(() => page.evaluate(() => `${document.activeElement?.getAttribute('data-testid') ?? ''}:${document.activeElement?.getAttribute('data-action') ?? ''}`)).toBe('thread-organize-run:compact')
  await page.route('**/api/v1/org/organize/run', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ action: 'compact', result: { agents: 1, cards: 2, unreached: [], sent: [{ task: shed.task, title: `Allotment work ${STAMP}`, session: shed.sid, cards: 2 }], failed: [], at: new Date().toISOString() } }) }))
  await page.keyboard.press('Enter')
  await expect(menu).toHaveCount(0)
  await askOf(page, 'compact').getByRole('button', { name: 'Send' }).click()
  const p = root.getByTestId('thread-organize-panel')
  await expect(p).toHaveAttribute('data-phase', 'done', { timeout: 120_000 })
  await expect(p.getByTestId('thread-organize-head')).toContainText('Asked 1 agent about 2 cards')
  // Readable in the pane: the panel inside the list's box, nothing past its right edge.
  const box = (await root.boundingBox())!
  const pb = (await p.boundingBox())!
  expect(pb.x, `${name}: the panel starts inside the pane`).toBeGreaterThanOrEqual(box.x - 0.5)
  expect(pb.x + pb.width, `${name}: the panel ends inside the pane`).toBeLessThanOrEqual(box.x + box.width + 0.5)
  const past = await p.evaluate((el) => { const c = el.getBoundingClientRect(); return Array.from(el.querySelectorAll('*')).filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.right > c.right + 1 }).map((e) => `${e.tagName.toLowerCase()}.${e.getAttribute('class') ?? ''}`).slice(0, 6) })
  expect(past, `${name}: nothing of the panel runs out sideways`).toEqual([])
  await p.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await still(page, p, `panel-${name}`)
  // Closed, the focus returns to the key of this list.
  await p.getByTestId('thread-organize-panel-close').click()
  await expect(p).toHaveCount(0)
  await expect(k).toBeFocused()
}

/** The plain task's Threads and its agent, made once: two cards with replies he has not seen. */
async function seedShed(request: APIRequestContext): Promise<void> {
  if (shed.sid) return
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  shed.task = made[0]!
  await send(request, 'patch', `/api/tasks/${shed.task}`, { threads_on: true })
  const seed = [
    thread(T.bench, [q(160, 'Is the potting bench level?', 'One leg is still short.'), q(150, 'And now?', 'The bench is level; the shelf is not on yet.')]),
    thread(T.trellis, [q(148, 'Is the bean trellis up?', 'Two posts are in.'), q(146, 'After the weekend?', 'All posts are in.'), q(144, 'Is the netting on?', 'The netting is on; one corner is loose.')]),
    thread(T.cloche, [q(142, 'Is the cloche mended?', 'One pane is taped.')]),
    thread(T.barrow, [q(141, 'Is the barrow handle fixed?', 'The handle is glued and clamped.')]),
  ]
  fs.writeFileSync(`${walnutHome}/org/threads/${shed.task}.json`, storedThreads({ version: 1, taskId: shed.task, threads: seed }))
  await expect.poll(async () => (await threads(request, shed.task)).some((t) => t.id === T.bench), { timeout: 30_000 }).toBe(true)
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: shed.task })
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${shed.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  await expect.poll(async () => ((await (await request.get(`/api/sessions/${sid}`)).json()).session?.process_status ?? ''), { timeout: 90_000 }).not.toBe('running')
  shed.sid = sid
}

test('the session\'s Threads pane: the key, its menu inside the window, a readable panel', async ({ page, request }) => {
  await seedShed(request)
  await preparePage(page, V, FLAGS)
  await seedColumns(page, [shed.sid])
  await loadHome(page)
  const column = page.locator(`.main-page-session-column .session-panel[data-session-id="${shed.sid}"]`)
  const chip = column.getByTestId('session-threads-chip')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  const pane = column.locator('.session-threads-body')
  await expect(pane.locator(`[data-testid="org-thread"][data-thread-id="${T.bench}"]:not([data-copy])`)).toBeVisible({ timeout: 30_000 })
  await walkHost(page, pane, 'session-pane-1280-light')
})

test('the Threads only view: the key, its menu inside the window, a readable panel', async ({ page, request }) => {
  await seedShed(request)
  await send(request, 'patch', `/api/tasks/${shed.task}`, { threads_only: true })
  try {
    await preparePage(page, V, FLAGS)
    await seedColumns(page, [shed.sid])
    await loadHome(page)
    const view = page.locator(`.main-page-session-column .session-panel[data-session-id="${shed.sid}"]`).getByTestId('threads-only-view')
    await expect(view).toBeVisible({ timeout: 30_000 })
    await expect(view.locator(`[data-testid="org-thread"][data-thread-id="${T.bench}"]:not([data-copy])`)).toBeVisible({ timeout: 30_000 })
    await walkHost(page, view, 'threads-only-1280-light')
  } finally {
    await send(request, 'patch', `/api/tasks/${shed.task}`, { threads_only: false })
  }
})

test('390 px wide and dark, the list scrolled: the menu stays in view; stills of every surface', async ({ page }) => {
  // Opened wide (the sidebar leads to the node), then narrowed, the list full screen.
  const rail = await openList(page, { ...V, theme: 'dark' })
  await openGroups(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await framesDrawn(page, 10)
  await page.getByTestId('org-rail-fullscreen').click()
  await expect(rail).toHaveAttribute('data-fullscreen', '1')
  await framesDrawn(page, 10)
  // The key sits at the right edge of the narrow window, and stays at the top while the list scrolls.
  const k = (await key(page).boundingBox())!
  expect(k.x + k.width).toBeLessThanOrEqual(390)
  expect(k.x + k.width).toBeGreaterThan(390 - 40)
  await page.locator(cardSel(T.pond)).evaluate((el) => {
    let s = el.parentElement
    while (s && !/auto|scroll/.test(getComputedStyle(s).overflowY)) s = s.parentElement
    if (s) s.scrollTop = 240
  })
  await framesDrawn(page, 10)
  const scrolled = (await key(page).boundingBox())!
  expect(Math.abs(scrolled.y - k.y), 'the bar stays at the top of the scroller').toBeLessThanOrEqual(20)
  const menu = await openMenu(page)
  const fit = await inWindow(page, menu)
  expect(fit.ok, `the menu is inside the window: ${fit.box}`).toBe(true)
  // Nothing in it runs out sideways, and the two controls of a row do not overlap. The row's action
  // is the whole row (its fill runs to the menu's edge) and "View prompt" is a key standing on the
  // row's end, in the room the action keeps clear for it (thread-organize.css): so what must not
  // overlap is the action's own words (its box inside its padding) and the key's finger (44 px wide
  // about its middle on a phone), and a press on each lands on that one.
  const rows = await menu.locator('[data-testid="thread-organize-row"]').evaluateAll((all) => all.map((r) => {
    const [act, key] = Array.from(r.querySelectorAll<HTMLElement>('[role="menuitem"]'))
    if (!act || !key) return { apart: false, right: 0, wide: r.scrollWidth - r.clientWidth }
    const a = act.getBoundingClientRect(), b = key.getBoundingClientRect()
    const finger = b.left + b.width / 2 - Math.max(b.width, 44) / 2
    const lands = (el: Element, x: number, y: number) => { const on = document.elementFromPoint(x, y); return !!on && (on === el || el.contains(on)) }
    const words = a.right - parseFloat(getComputedStyle(act).paddingRight)
    return { apart: words <= finger + 0.5 && lands(key, b.left + b.width / 2, b.top + b.height / 2) && lands(act, a.left + 16, a.top + a.height / 2) && lands(act, words - 2, a.top + a.height / 2), right: b.right, wide: r.scrollWidth - r.clientWidth }
  }))
  expect(rows.length).toBe(ACTIONS.length)
  for (const r of rows) { expect(r.apart).toBe(true); expect(r.right).toBeLessThanOrEqual(390); expect(r.wide).toBeLessThanOrEqual(1) }
  expect(await menu.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await still(page, menu, 'menu-390-dark')
  // The prompt dialog at this width, read and in its field.
  await menu.getByRole('menuitem', { name: 'View prompt: Close threads you have seen' }).click()
  const dialog = page.getByTestId('thread-organize-prompt')
  await expect(dialog).toBeVisible()
  const d = await inWindow(page, dialog)
  expect(d.ok, `the dialog is inside the window: ${d.box}`).toBe(true)
  await still(page, dialog, 'prompt-view-390-dark')
  await dialog.getByTestId('thread-organize-prompt-edit').click()
  await expect(dialog.getByTestId('thread-organize-prompt-field')).toBeVisible()
  await still(page, dialog, 'prompt-edit-390-dark')
  await dialog.getByTestId('thread-organize-prompt-cancel').click()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  // A press of all four at this width, tall enough to show the panel whole: the confirm, the message on
  // its way, the result. Its answer is made up here: the test below sends the real one.
  await page.setViewportSize({ width: 390, height: 1600 })
  await framesDrawn(page, 10)
  /** Nothing of the panel runs out of the window sideways. */
  const fits = async (where: string) => {
    const p = (await panel(page).boundingBox())!
    expect(p.x, `${where}: the panel starts inside the window`).toBeGreaterThanOrEqual(0)
    expect(p.x + p.width, `${where}: the panel ends inside the window`).toBeLessThanOrEqual(390 + 0.5)
    const past = await panel(page).evaluate((el) => { const c = el.getBoundingClientRect(); return Array.from(el.querySelectorAll('*')).filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.right > c.right + 1 }).map((e) => `${e.tagName.toLowerCase()}.${e.getAttribute('class') ?? ''}`).slice(0, 6) })
    expect(past, `${where}: nothing runs out sideways`).toEqual([])
  }
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  const asked = { task: lead.task, title: `Allotment lead ${STAMP}` }
  await page.route('**/api/v1/org/organize/run', async (route) => {
    await held
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ action: 'all', result: { agents: 2, cards: 9, unreached: [{ task: shed.task, title: `Allotment work ${STAMP}`, why: 'stopped' }], sent: [{ ...asked, session: lead.sid, cards: 9 }], failed: [{ ...asked, title: 'South bed watering plan', error: 'The session did not take the message.' }], at: new Date().toISOString() } }) }).catch(() => {})
  })
  await (await openMenu(page)).getByTestId('thread-organize-run-all').click()
  const confirm = page.getByRole('dialog', { name: 'Run all four?' })
  await expect(confirm).toBeVisible()
  const c = await inWindow(page, confirm.locator('.app-modal'))
  expect(c.ok, `the confirm is inside the window: ${c.box}`).toBe(true)
  await still(page, confirm.locator('.app-modal'), 'confirm-390-dark')
  await confirm.getByRole('button', { name: 'Send' }).click()
  await expect(panel(page)).toHaveAttribute('data-phase', 'running')
  await expect(panel(page).getByTestId('thread-organize-head')).toContainText('Asking the agents')
  await fits('on its way')
  await still(page, panel(page), 'progress-390-dark')
  release()
  await expect(panel(page)).toHaveAttribute('data-phase', 'done', { timeout: 60_000 })
  await fits('done')
  await scrollList(page)
  await still(page, panel(page), 'result-390-dark')
  // The Outdated card.
  const card = await openCard(page, T.seeds)
  await expect(card.getByTestId('org-thread-outdated')).toBeVisible()
  // Its still is of what the window shows: the card's line brought into it (the window is tall here, and the card below it).
  // The cards the undo reopened may still come in, and the list then holds its place against a scroll no hand made: scrolled till it stands.
  await expect.poll(async () => {
    await card.getByTestId('org-thread-outdated').evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await framesDrawn(page, 12)
    return (await inWindow(page, card.getByTestId('org-thread-outdated'))).ok
  }, { timeout: 15_000 }).toBe(true)
  await still(page, card, 'outdated-390-dark')
})

test('Run all four: one message to each agent with every action in it, whom it asked, no card changed, and it goes out once', async ({ page, request }) => {
  await openList(page)
  const said = await preview(request)
  // Two agents keep the cards of this view: the lead's own, and the one of the task below it.
  expect(said.all.agents).toBe(2)
  // By id: the cards he has read move to Closed at the end of the agent's turn, by the rule of any turn.
  const shape = async () => (await threads(request)).sort((x, y) => x.id.localeCompare(y.id)).map((t) => [t.id, t.closed?.settled === 'organize', !!t.mergedInto, !!t.compact, readIds(t)])
  const before = await shape()
  expect(await requestsHeld(request)).toBe(0)
  await (await openMenu(page)).getByTestId('thread-organize-run-all').click()
  const dialog = page.getByRole('dialog', { name: 'Run all four?' })
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('.org-organize-confirm-steps > li')).toHaveCount(4)
  for (const id of ACTIONS) await expect(dialog.locator(`.org-organize-confirm-steps > li[data-action="${id}"]`)).toContainText(previewWords(id, said)!)
  await expect(dialog.getByTestId('thread-organize-confirm-send')).toHaveText(confirmSendWords('all', said))
  await expect(dialog.getByTestId('thread-organize-confirm-to')).toHaveText(askToWords(said.who?.all)!)
  await still(page, dialog.locator('.app-modal'), 'confirm-1280-light')
  // Cancel sends nothing.
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(panel(page)).toHaveCount(0)
  expect(await requestsHeld(request)).toBe(0)
  await (await openMenu(page)).getByTestId('thread-organize-run-all').click()
  await dialog.getByRole('button', { name: 'Send' }).click()
  await expect(panel(page)).toHaveAttribute('data-phase', 'done', { timeout: 120_000 })
  await expect(panel(page).getByTestId('thread-organize-head')).toContainText(`Asked 2 agents about ${countOf(said.all.cards, 'card', 'cards')}`)
  await expect(panel(page)).toContainText('Each decides on its own cards. Until it does, they stay as they are.')
  await noThreadId(panel(page))
  await scrollList(page)
  const fit = await inWindow(page, panel(page))
  expect(fit.ok, `the result is inside the 900 px window: ${fit.box}`).toBe(true)
  await still(page, panel(page), 'result-1280-light')
  // One message in each agent's session, and no card was combined, merged, closed by the press or marked read.
  for (const sid of [lead.sid, shed.sid]) await expect.poll(() => requestsHeld(request, sid), { timeout: 60_000 }).toBe(1)
  expect(await shape()).toEqual(before)
  // The same run id asked again sends nothing.
  const run = await panel(page).getAttribute('data-run')
  const again = await call<{ result: { already?: boolean } }>(request, 'post', '/api/v1/org/organize/run', { node: lead.task, action: 'all', run })
  expect(again.result.already).toBe(true)
  // The menu opened again: every card was asked within the hour, so there is nobody left to ask.
  const menu = await openMenu(page)
  for (const id of ACTIONS) await expect(row(menu, id).getByTestId('thread-organize-run'), id).toHaveAttribute('aria-disabled', 'true')
  await expect(menu.getByTestId('thread-organize-run-all')).toHaveAttribute('aria-disabled', 'true')
  await page.keyboard.press('Escape')
  await framesDrawn(page, 30)
  for (const sid of [lead.sid, shed.sid]) expect(await requestsHeld(request, sid)).toBe(1)
})

test('the sweep on beside it: one bar row, the count at its left, the Organize key at its right, and each works', async ({ page, request }) => {
  // What the server itself reads for this row, held for this test alone: the moment the sweep came on
  // (threads_sweep), so the cards posted after it count as not seen.
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const release = await holdServerFlags(request, walnutHome, { [SWEEP_ID]: true })
  try {
    await oneRowWalk(page, request)
  } finally {
    await release(request)
  }
})

async function oneRowWalk(page: Page, request: APIRequestContext): Promise<void> {
  const ALL = [...FLAGS, SWEEP_ID]
  // News on cards of this test's own, as the node files it, after the sweep came on: what the count counts.
  // Opened as the node's own session does (nodeOpens): the same write with no session is his own request, read from the start, and no news.
  const post = async (title: string, text: string) => { await nodeOpens(request, lead.task, { title: `${title} ${STAMP}`, text, reply: `${text} All of it, as asked.` }) }
  await post('Bean poles', 'The bean poles are up along the south bed.')
  await post('Pea sticks', 'The pea sticks are cut and bundled.')
  await post('Onion sets', 'The onion sets are planted in two rows.')
  await post('Leek seedlings', 'The leek seedlings are pricked out.')

  /** The list's one bar row: the count at its left, the Organize key at its right, the keys line holding that key alone. */
  const oneRow = async (rail: Locator, width: number): Promise<{ bar: Locator; count: Locator }> => {
    const bar = rail.locator('[data-testid="org-threads"] > [data-thread-list-bar]')
    await expect(bar).toHaveCount(1)
    await expect(rail.getByTestId('thread-list-bar')).toHaveCount(1)
    const count = bar.getByTestId('thread-sweep-key')
    await expect(count).toHaveText(/^\d+ need you$/, { timeout: 30_000 })
    await expect(bar.getByTestId('thread-organize-key')).toBeVisible()
    expect(await bar.getByTestId('thread-list-bar-keys').evaluate((el) => Array.from(el.children).map((c) => c.getAttribute('data-testid')))).toEqual(['thread-organize-key'])
    await expect(bar.getByTestId('thread-list-clear'), 'the row holds no Clear all').toHaveCount(0)
    await framesDrawn(page, 6)
    const b = (await bar.boundingBox())!
    const c = (await count.boundingBox())!
    const k = (await key(page).boundingBox())!
    // The keys beside the row's first line, the count's, from the keys' threshold up (firstLineOf), on the line under it
    // in a narrower row (thread-list-bar.css).
    const inner = await bar.evaluate((el) => { const cs = getComputedStyle(el); return el.getBoundingClientRect().width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) })
    const first = await firstLineOf(page, '[data-testid="org-threads"]')
    if (inner >= KEYS_BESIDE) {
      expect(keysBesideFirstLine(first), `a row ${inner} px wide has a first line the keys are read against`).toBe(true)
      expect(first.apart, firstLineSays(first)).toBeLessThanOrEqual(3)
    }
    else expect(k.y, `a row ${inner} px wide: the Organize key is on the line under the count's`).toBeGreaterThanOrEqual(c.y + c.height - 1)
    expect(c.x - b.x, 'the count is at the row\'s left').toBeLessThanOrEqual(12)
    if (inner >= KEYS_BESIDE) expect(c.x + c.width, 'the count ends before the Organize key').toBeLessThan(k.x)
    expect(b.x + b.width - (k.x + k.width), 'the Organize key is at the row\'s right end').toBeLessThanOrEqual(12)
    expect(k.x + k.width, 'the Organize key is inside the row').toBeLessThanOrEqual(b.x + b.width + 0.5)
    expect(b.x + b.width, 'the row ends inside the window').toBeLessThanOrEqual(width + 0.5)
    return { bar, count }
  }
  /** The card whose frame the sweep gave the focus. */
  const swept = () => page.evaluate(() => { const a = document.activeElement; return a instanceof HTMLElement && a.hasAttribute('data-sweep-at') && a.matches('[data-testid="org-thread"]') ? a.dataset.threadId ?? null : null })
  /** The count key takes him to a card, and that card's top is in view below the row. */
  const jumpLands = async (rail: Locator, bar: Locator, count: Locator): Promise<void> => {
    await count.click()
    await expect.poll(swept, { timeout: 15_000 }).not.toBeNull()
    const id = (await swept())!
    await expect.poll(async () => {
      const b = (await bar.boundingBox())!
      const c = (await page.locator(cardSel(id)).boundingBox())!
      const r = (await rail.boundingBox())!
      return c.y >= b.y + b.height - 1 && c.y < r.y + r.height
    }, { timeout: 15_000 }).toBe(true)
  }
  /** The Organize key opens its menu inside the window; Escape closes it and the key has the focus again. */
  const menuOpens = async (): Promise<void> => {
    const menu = await openMenu(page)
    const fit = await inWindow(page, menu)
    expect(fit.ok, `the menu is inside the window: ${fit.box}`).toBe(true)
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    await expect(key(page)).toBeFocused()
  }

  // 1280 wide, light.
  const rail = await openList(page, V, ALL)
  await openGroups(page)
  const wide = await oneRow(rail, V.width)
  await scrollList(page, 0)
  const top = (await wide.bar.boundingBox())!.y
  await jumpLands(rail, wide.bar, wide.count)
  // Scrolled, the row is where it was: every key stays in reach.
  await scrollList(page, 240)
  expect(Math.abs((await wide.bar.boundingBox())!.y - top), 'the row stays at the top of the scroller').toBeLessThanOrEqual(20)
  await menuOpens()
  await jumpLands(rail, wide.bar, wide.count)
  await still(page, rail, 'both-bars-1280-light')

  // 390 wide, dark: opened wide (the sidebar leads to the node), then narrowed, the list full screen.
  const narrow = await openList(page, { ...V, theme: 'dark' }, ALL)
  await openGroups(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await framesDrawn(page, 10)
  await page.getByTestId('org-rail-fullscreen').click()
  await expect(narrow).toHaveAttribute('data-fullscreen', '1')
  await framesDrawn(page, 10)
  const small = await oneRow(narrow, 390)
  await scrollList(page, 0)
  const smallTop = (await small.bar.boundingBox())!.y
  await scrollList(page, 240)
  expect(Math.abs((await small.bar.boundingBox())!.y - smallTop), 'the row stays at the top of the scroller').toBeLessThanOrEqual(20)
  await menuOpens()
  await jumpLands(narrow, small.bar, small.count)
  await still(page, narrow, 'both-bars-390-dark')
}
