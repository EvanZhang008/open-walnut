/**
 * The fixture of the look specs of the Threads list (thread-organize-look.spec.ts,
 * thread-cards-tree-look.spec.ts): one lead with enough made-up threads that its list and its Tree
 * scroll, a task below whose threads come up, and what the Organize menu needs for a row that can
 * run and a row with nothing to do. Stills go to LOOK_SHOTS (off when unset), named by LOOK_PHASE.
 */
import fs from 'node:fs'
import { expect, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { LIGHT_RUN } from './light-run'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { PROD, RAIL, openLead, preparePage, type View } from './thread-leave-stay-helpers'
import { storedThreads } from '../../helpers/numbered-threads.js'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
export const SHOTS = process.env.LOOK_SHOTS ?? ''
export const PHASE = process.env.LOOK_PHASE ?? 'after'
export const FLAGS = [...PROD, 'threads_compact', 'threads_organize', 'threads_cards_tree', 'threads_sweep', 'threads_ack_clear']
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_card_boxes: true, threads_compact: true, threads_organize: true, threads_pop_up: true }

const tid = (k: string) => `th-0f${k}`.padEnd(15, '0')
/** A named parent (a name, no card of its own) with one sub-thread. */
export const PARENT = { id: 'tp-0f00000000aa', name: 'Move the shed', child: tid('f1') }
export const T = { frame: tid('a1'), barrel: tid('a2'), hedge: tid('b1'), pond: tid('c1'), posts: tid('d1'), netting: tid('d2'), beds: Array.from({ length: 40 }, (_, i) => tid(`e${i.toString(16).padStart(2, '0')}`)) }

export interface Look { project: string; lead: string; child: string; childTitle: string; made: string[]; release?: RestoreServerFlags }

/** What `seedLook` hands a spec that adds threads of its own: one message of his with its answer, and a thread of such messages. */
export interface SeedParts {
  q: (min: number, asked: string, said: string, seen?: boolean) => unknown
  thread: (id: string, title: string, messages: unknown[], idle?: number) => Record<string, unknown>
}

/** The lead of a new project with its threads (and `more`: a spec's own, after them), and a task below with two of its own. */
export async function seedLook(request: APIRequestContext, name: string, stamp: string, more: (parts: SeedParts) => unknown[] = () => []): Promise<Look> {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const look: Look = { project: `${name} ${stamp}`, lead: '', child: '', childTitle: `Fruit cage ${stamp}`, made: [] }
  look.release = await holdServerFlags(request, walnutHome, SERVER_ON)
  look.made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Dig the beds ${stamp}`, project: look.project, source: 'local' })).task.id)
  look.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: look.project })).task.id
  look.made.push(look.lead)
  const now = Date.now()
  const ago = (min: number) => new Date(now - min * 60_000).toISOString()
  let n = 0
  const q = (min: number, asked: string, said: string, seen = false) => ({
    id: `tm-0f00${(++n).toString(16).padStart(6, '0')}`, at: ago(min), text: asked, via: 'chat', readsNothing: true,
    answer: { text: said, at: ago(min - 1), part: true }, ...(seen ? { readAt: ago(min - 2) } : {}),
  })
  const thread = (id: string, title: string, messages: unknown[], idle = 90) => ({ id, title, titled: true, state: 'answered', createdAt: ago(idle + 600), updatedAt: ago(idle), messages })
  const seed = [
    // Two replies he has not seen under one thread: Compact has something to do.
    thread(T.frame, 'Cold frame', [q(260, 'Is the cold frame built?', 'The frame is half built.'), q(250, 'And now?', 'The cold frame is built, 2 panes are still missing.')]),
    thread(T.barrel, 'Rain barrel', [q(248, 'Is the rain barrel full?', 'It is half full.'), q(246, 'After the storm?', 'Full, and the overflow runs to the pond.')]),
    thread(T.hedge, 'Hedge trimming', [q(300, 'Is the hedge cut?', 'The hedge is cut.', true)]),
    thread(T.pond, 'Pond liner', [q(280, 'Is the liner sound?', 'The liner has one small tear, patched today.')]),
    { ...thread(PARENT.child, 'Which base for the shed', [q(270, 'Which base?', 'Slabs on sand.')]), branchOf: { id: PARENT.id, name: PARENT.name, by: 'agent', at: ago(2 * 24 * 60), via: 'walnut' } },
    ...T.beds.map((id, i) => thread(id, `Bed ${i + 1}: confirm the planting date`, [q(200 - i, `When is bed ${i + 1} planted?`, `Bed ${i + 1} is planted next week.`)], 100 + i)),
    ...more({ q, thread }),
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${look.lead}.json`, storedThreads({ version: 1, taskId: look.lead, threads: seed }))
  look.child = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: look.childTitle, project: look.project, source: 'local', parent_task_id: look.lead })).task.id
  look.made.push(look.child)
  await send(request, 'patch', `/api/tasks/${look.child}`, { threads_on: true })
  const below = [
    { ...thread(T.posts, 'Which posts for the fruit cage', [q(100, 'Which posts?', 'Oak or larch, your pick.')], 50), state: 'needs' },
    { ...thread(T.netting, 'Which netting for the fruit cage', [q(95, 'Which netting?', 'The 19 mm one.')], 45), state: 'needs' },
  ]
  fs.writeFileSync(`${walnutHome}/org/threads/${look.child}.json`, storedThreads({ version: 1, taskId: look.child, threads: below }))
  await expect.poll(async () => (((await (await request.get(`/api/v1/tasks/${look.lead}/threads`)).json()) as { threads?: Array<{ id: string }> }).threads ?? []).some((t) => t.id === T.frame), { timeout: 30_000 }).toBe(true)
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true })
  return look
}

export async function cleanLook(request: APIRequestContext, look: Look | undefined): Promise<void> {
  if (!look) return
  await look.release?.(request)
  for (const id of look.made) await removeTask(request, id)
}

/** The lead's Threads on the Org page at `v`; a phone's width is opened wide (the side bar leads to the node), then narrowed. `off`: flags pinned off, whatever FLAGS turns on. */
export async function openLook(page: Page, look: Look, v: View, phone = false, off: readonly string[] = []): Promise<Locator> {
  await preparePage(page, phone ? { width: 1256, height: 775, theme: v.theme } : v, FLAGS, off)
  const rail = await openLead(page, look.project, T.pond)
  await expect(rail.getByTestId('thread-organize-key')).toBeVisible({ timeout: 30_000 })
  if (phone) {
    await page.setViewportSize({ width: v.width, height: v.height })
    await expect.poll(() => page.evaluate((rail) => !!document.querySelector(rail)?.closest('.app-shell-navigation, .is-phone-layer') && window.matchMedia('(max-width: 768px), (pointer: coarse) and (max-height: 500px)').matches, RAIL), { timeout: 10_000, message: 'drawn in a phone layout' }).toBe(true)
  }
  await framesDrawn(page, 8)
  return rail
}

/** The list's own scroller. */
export const scroller = (page: Page) => page.locator(`${RAIL} .org-rail-body`)
/** The list scrolled to `top` (or its end) with the wheel, as he scrolls it: the list's keepers take a wheel as his. */
export const setScroll = async (page: Page, top: number, list = scroller(page)): Promise<void> => {
  const box = (await list.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 24)
  for (let i = 0; i < 6; i++) {
    const at = await list.evaluate((el) => ({ top: el.scrollTop, max: el.scrollHeight - el.clientHeight }))
    const to = Math.min(top, at.max)
    if (Math.abs(at.top - to) < 1) break
    await page.mouse.wheel(0, to - at.top)
    await framesDrawn(page, 6)
  }
}
export const treeKey = (page: Page) => page.locator(`${RAIL} [data-testid="thread-list-bar-keys"] [data-testid="org-threads-view-tree"]`)
export const listKey = (page: Page) => page.locator(`${RAIL} [data-testid="thread-list-bar-keys"] [data-testid="org-threads-view-list"]`)
export const tree = (page: Page) => page.locator(`${RAIL} [data-testid="org-threads-tree"]`)
export const rowOf = (page: Page, id: string) => tree(page).locator(`li[data-thread-id="${id}"]`)
/** Opens every group the Tree draws folded (the List's own folds), by its head: every thread of the list then has a row. */
export async function openTreeGroups(page: Page): Promise<void> {
  const folded = tree(page).locator('[data-testid="org-thread-group"][data-open="false"] [data-testid="org-thread-group-head"]')
  for (let i = 0; i < 12 && (await folded.count()) > 0; i++) {
    const before = await folded.count()
    await folded.first().click()
    await expect(folded).toHaveCount(before - 1)
  }
}
/** The bottom edge of what covers the list's top: the bar row kept there. */
export const barBottom = (page: Page) => page.locator(`${RAIL} [data-thread-list-bar]`).evaluate((el) => el.getBoundingClientRect().bottom)

/** One line of what a test measured, kept beside the stills. */
export function note(what: string, data: Record<string, unknown>): void {
  const line = JSON.stringify({ what, ...data })
  console.log(`[look ${PHASE}] ${line}`)
  if (SHOTS) fs.appendFileSync(`${SHOTS}/measure-${PHASE}.jsonl`, `${line}\n`)
}
/** The colour a design variable paints, as the browser says a colour. */
export const paintOf = (page: Page, name: string) => page.evaluate((name) => {
  const probe = document.createElement('span')
  probe.style.color = `var(${name})`
  document.body.append(probe)
  const c = getComputedStyle(probe).color
  probe.remove()
  return c
}, name)

/**
 * He looks at each answer in `el` he has not had on his screen: "Acknowledge all" is there for what he has seen (had-on-screen.ts). The middle of a short
 * list is behind the names pinned at its top, so he scrolls on a little till the words stand clear.
 */
export async function looksAtEach(el: Locator): Promise<void> {
  const unseen = el.locator('[data-not-on-screen]'), OFF = [0, 80, 40, -80]
  let look = 0
  await expect(async () => {
    const n = await unseen.count()
    if (!n) return
    await unseen.first().evaluate((x, off) => {
      x.scrollIntoView({ block: 'center' })
      let list = x.parentElement
      while (list && !/auto|scroll/.test(getComputedStyle(list).overflowY)) list = list.parentElement
      if (list) list.scrollTop -= off
    }, OFF[look++ % OFF.length]!)
    await expect(unseen).not.toHaveCount(n, { timeout: 1_500 })
    expect(await unseen.count()).toBe(0)
  }).toPass({ timeout: 30_000 })
}
/** A still of `target` (the part of it in the window, at most 1280 wide, `pad` px around it). */
export async function shot(page: Page, target: Locator, name: string, pad = 8): Promise<void> {
  if (!SHOTS) return
  await framesDrawn(page, 6)
  const r = (await target.boundingBox())!
  const vp = page.viewportSize()!
  const x = Math.max(0, r.x - pad), y = Math.max(0, r.y - pad)
  if (y >= vp.height || r.y + r.height + pad <= y) return // no part of it is in the window
  await page.screenshot({ path: `${SHOTS}/${PHASE}-${name}.png`, clip: { x, y, width: Math.min(1280, r.x + r.width + pad - x, vp.width - x), height: Math.min(r.y + r.height + pad - y, vp.height - y) } })
}

/** The result of Request (or card) `box` is still to come: its Request says so once, WIP, or that it needs him while something in it does. No sentence of his has a word on whether it is answered. On the lighter card a title says it only while nothing of its Request is there to read. */
export async function stillWaits(box: Locator, when?: string): Promise<void> {
  const says = box.locator('.org-request-state').filter({ visible: true }).filter({ hasText: /WIP|Needs you/ })
  await expect((LIGHT_RUN ? says.or(box.getByRole('button', { name: 'Acknowledge', exact: true }).filter({ visible: true })) : says).first(), when).toBeVisible()
  await expect(box.getByText(/no reply yet/i), when).toHaveCount(0)
}
/** Nothing in `box` waits for the agent any more. */
export const noLongerWaits = (box: Locator, when?: string): Promise<void> => expect(box.locator('.org-request-state').filter({ visible: true, hasText: 'WIP' }), when).toHaveCount(0)
