/**
 * A click on a thread card's Send never takes the focus out of that card's field: what he types next,
 * with no click in between, goes into the same field, every character, in every engine.
 *
 * 2026-12-24, measured on invented cards: a clicked Send took the focus (Chromium, Linux WebKit), the
 * send emptied the field and so disabled the key that held the focus, and the focus fell to the page:
 * for 32 to 932 ms in Chromium, for good in WebKit at 1440 wide, where every key typed after was lost.
 *
 * Each walk: a card that reads Done (greyed in place by his Acknowledge, its field still his to write
 * in) and a card he has yet to read, with one and two cards above it, 1440 x 900 and 390 x 844. He
 * types a line, clicks Send, types a word at once and another once the send is on the card. The focus
 * is read at every animation frame for a second after the click, and every time the field loses it.
 *
 * Invented garden threads of a lead, every write to the real test server. Never production. Each walk
 * writes what it measured to SEND_FOCUS_OUT/<label>-<walk>.json.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import fs from 'node:fs'
import { discoverBrowserFixture } from './codex-test-audit'
import { removeTask, send } from './thread-reply-card-helpers'
import { preparePage, resting } from './thread-leave-stay-helpers'
import { loadHome } from './draft-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { EXPERIMENTAL_FEATURES } from '../../../src/core/experimental'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const OUT = process.env.SEND_FOCUS_OUT ?? 'test-results/send-focus'
const LABEL = process.env.SEND_FOCUS_LABEL ?? 'run'
/** The switches he runs with: every Threads one but the three he keeps off. */
const OFF = ['inbox_needs_threads', 'threads_auto_merge', 'threads_request_view']
const FLAGS = EXPERIMENTAL_FEATURES.map((f) => f.id as string).filter((id) => id.includes('thread') && !OFF.includes(id))
const KINDS = ['done', 'unread'] as const
const WALKS = KINDS.flatMap((kind) => [1, 2].flatMap((above) => [1440, 390].map((width) => ({ kind, above, width, name: `${kind} card, ${above} above, ${width} wide` }))))

const CARDS = '[data-testid="org-thread"]:not([data-copy])'
const FIELD = 'textarea[data-testid="org-thread-follow-input"], [data-testid="org-thread-follow-input"] textarea'
const SEND = '[data-testid="org-thread-follow-send"]'
const ACK = '[data-testid="org-thread-ack"], [data-testid="org-thread-ack-every"], [data-testid="org-thread-entry-ack"]'
const LINE = 'Is the bed ready for sowing'
const AT_ONCE = 'now'
const LATER = ' and then'

const made: string[] = []
let restore: RestoreServerFlags | null = null
const walks = new Map<string, { project: string; lead: string; ids: string[] }>()

test.describe.configure({ mode: 'default' })
test.setTimeout(240_000)

const taskOf = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/tasks/${id}`)).json()) as { task?: { session_id?: string } }).task

test.beforeAll(async ({ request }) => {
  test.setTimeout(900_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  restore = await holdServerFlags(request, walnutHome, Object.fromEntries(FLAGS.map((f) => [f, true])))
  const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.mkdirSync(OUT, { recursive: true })
  const BEDS = ['leek', 'onion', 'carrot']
  let i = 0
  for (const walk of WALKS) {
    i++
    const project = `Orchard ${i} ${STAMP}`
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Orchard work ${i} ${STAMP}`, project, source: 'local' })).task.id)
    const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(lead)
    // The cards of one walk are all of its kind: the target is the last, with `above` cards over it.
    const threads = Array.from({ length: walk.above + 1 }, (_, n) => {
      const tid = `th-${`0e${i.toString(16)}c${n.toString(16)}`.padStart(12, '0')}`
      const minAgo = 10 + n
      return {
        id: tid, title: `Single ${BEDS[n]} bed ${STAMP}`, titled: true, state: 'answered', createdAt: at(300 + n), updatedAt: at(minAgo),
        messages: [{
          id: `tm-${tid.slice(3, 13)}1`.padEnd(15, '0'), at: at(minAgo + 30), text: `How is the ${BEDS[n]} bed?`, via: 'chat', readsNothing: true,
          delivery: { state: 'delivered', at: at(minAgo + 30), via: lead, seen: at(minAgo + 29) },
          answer: { text: `The ${BEDS[n]} bed is weeded and mulched; nothing else is needed there this week.`, at: at(minAgo), part: true },
        }],
      }
    })
    fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify({ version: 1, taskId: lead, threads }))
    await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: lead })
    walks.set(walk.name, { project, lead, ids: threads.map((t) => t.id) })
  }
  for (const w of walks.values()) {
    await expect.poll(async () => (await taskOf(request, w.lead))?.session_id ?? '', { timeout: 120_000 }).not.toBe('')
  }
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
  await restore?.(request)
})

/** The lead's Threads, every group and card of it open, at the walk's width. */
async function open(page: Page, name: string, width: number): Promise<void> {
  const w = walks.get(name)!
  await preparePage(page, { width: Math.max(width, 800), height: 900, theme: 'light' }, FLAGS, OFF)
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  const key = `project:${w.project.trim().toLowerCase()}`
  await page.locator(`[data-testid="org-channel"][data-key="${key}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', key)
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  const rail = page.getByTestId('org-rail')
  await expect(rail.getByTestId('org-thread-groups')).toBeVisible({ timeout: 30_000 })
  await resting(page, rail)
  if (width < 800) await page.setViewportSize({ width, height: 844 })
  // A quiet group starts folded, and so does each card of it: open both, as he would.
  for (const head of await rail.locator('[data-testid="org-thread-group-head"][aria-expanded="false"]').all()) await head.click()
  for (const id of w.ids) {
    const card = page.locator(`${CARDS}[data-thread-id="${id}"]`).first()
    await expect(card).toBeVisible({ timeout: 30_000 })
    const show = card.getByTestId('org-thread-show')
    if (await show.count()) await show.first().click()
    await expect(card.locator(FIELD).first()).toBeVisible({ timeout: 15_000 })
  }
  await resting(page, rail)
}

/**
 * From his press on the card's Send: where the focus is at every animation frame for a second, and
 * every key the page got with where it went. Read in the page, so no frame is missed between two reads.
 */
async function watchFocus(page: Page, id: string): Promise<void> {
  await page.evaluate(([id, CARDS, FIELD, SEND]) => {
    const card = Array.from(document.querySelectorAll<HTMLElement>(`${CARDS}[data-thread-id="${id}"]`)).find((c) => c.offsetParent !== null)!
    const field = () => Array.from(document.querySelectorAll<HTMLElement>(`${CARDS}[data-thread-id="${id}"]`)).find((c) => c.offsetParent !== null)?.querySelector<HTMLTextAreaElement>(FIELD!) ?? null
    const where = () => {
      const a = document.activeElement as HTMLElement | null
      if (!a || a === document.body) return 'page'
      return a === field() ? 'field' : `${a.tagName.toLowerCase()}[${a.dataset.testid ?? a.className.toString().split(' ')[0] ?? ''}]`
    }
    const w = window as unknown as { __sf: { frames: Array<{ ms: number; at: string }>; keys: Array<{ key: string; at: string; ms: number }>; left: Array<{ ms: number; to: string }>; done: boolean; pressedAt: number } }
    const sf = (w.__sf = { frames: [], keys: [], left: [], done: false, pressedAt: 0 })
    const key = card.querySelector<HTMLElement>(SEND!)!
    const tick = () => {
      const ms = performance.now() - sf.pressedAt
      sf.frames.push({ ms: Math.round(ms), at: where() })
      if (ms < 1000) requestAnimationFrame(tick); else sf.done = true
    }
    // His press: the pointer going down on the key, before any focus moves.
    key.addEventListener('pointerdown', () => { if (sf.pressedAt) return; sf.pressedAt = performance.now(); sf.frames.push({ ms: 0, at: where() }); requestAnimationFrame(tick) }, { capture: true, once: true })
    // The field losing the focus, however briefly: no frame has to fall inside the gap to see it.
    document.addEventListener('focusout', (e) => { if (sf.pressedAt && (e.target as Element | null)?.matches?.('textarea')) sf.left.push({ ms: Math.round(performance.now() - sf.pressedAt), to: (e.relatedTarget as HTMLElement | null)?.dataset?.testid ?? 'nothing' }) }, true)
    document.addEventListener('keydown', (e) => { if (sf.pressedAt && e.key.length === 1) sf.keys.push({ key: e.key, at: where(), ms: Math.round(performance.now() - sf.pressedAt) }) }, true)
  }, [id, CARDS, FIELD, SEND] as const)
}

for (const walk of WALKS) {
  test(`${walk.name}: a clicked Send leaves the focus in the card's field and every key he types on goes there`, async ({ page }, info) => {
    await open(page, walk.name, walk.width)
    const id = walks.get(walk.name)!.ids.at(-1)!
    const card = page.locator(`${CARDS}[data-thread-id="${id}"]`).first()
    const field = card.locator(FIELD).first()
    await card.evaluate((c) => c.scrollIntoView({ block: 'center' }))
    if (walk.kind === 'done') {
      // His Acknowledge greys the card in place, read; its field stays his to write in.
      await card.locator(ACK).first().click()
      await expect(card).toHaveAttribute('data-ack-stay', /.*/, { timeout: 15_000 })
      await expect(field).toBeVisible()
    }
    await field.click()
    await page.keyboard.type(LINE)
    await expect(field).toHaveValue(LINE)
    const key = card.locator(SEND).first()
    await expect(key).toBeEnabled()
    await watchFocus(page, id)
    // A real click, then his next word in the same breath: nothing is waited for between them.
    await key.click()
    await page.keyboard.type(AT_ONCE)
    await expect.poll(() => page.evaluate(() => (window as unknown as { __sf: { done: boolean } }).__sf.done), { message: 'a second of frames was read', timeout: 20_000 }).toBe(true)
    // His line is on its way or on the card: the field holds only what he typed since.
    await expect.poll(() => card.evaluate((c, line) => (c.textContent ?? '').includes(line), LINE), { message: 'his line is drawn on the card', timeout: 20_000 }).toBe(true).catch(() => {})
    await page.keyboard.type(LATER)
    const seen = await page.evaluate(() => (window as unknown as { __sf: { frames: Array<{ ms: number; at: string }>; keys: Array<{ key: string; at: string; ms: number }>; left: Array<{ ms: number; to: string }> } }).__sf)
    const value = await card.locator(FIELD).first().inputValue()
    const off = seen.frames.filter((f) => f.at !== 'field')
    const onPage = seen.frames.filter((f) => f.at === 'page')
    const lostKeys = seen.keys.filter((k) => k.at !== 'field')
    const now = await page.evaluate(() => { const a = document.activeElement as HTMLElement | null; return !a || a === document.body ? 'page' : `${a.tagName.toLowerCase()}[${a.dataset.testid ?? ''}]` })
    fs.writeFileSync(`${OUT}/${LABEL}-${info.project.name}-${walk.name.replace(/[^a-z0-9]+/gi, '-')}.json`, JSON.stringify({
      walk: walk.name, engine: info.project.name, fieldLeft: seen.left, frames: seen.frames.length, framesOnPage: onPage.length, framesOffField: off.length,
      offFieldFrom: off[0]?.ms ?? null, offFieldTo: off.at(-1)?.ms ?? null, offFieldAt: Array.from(new Set(off.map((f) => f.at))),
      keys: seen.keys, lostKeys: lostKeys.length, value, focusAtEnd: now,
    }, null, 1))
    // A loaded host draws few frames in a second: the field's own focus events hold what falls between them.
    expect.soft(seen.frames.length, 'frames were read after his press').toBeGreaterThan(1)
    expect.soft(seen.left, 'the field never loses the focus after his click').toEqual([])
    expect.soft(onPage.length, `the focus is never on the page after his click (it was from ${onPage[0]?.ms} to ${onPage.at(-1)?.ms} ms)`).toBe(0)
    expect.soft(off.length, `the focus is in the card's field at every frame after his click (it was on ${Array.from(new Set(off.map((f) => f.at))).join(', ')} from ${off[0]?.ms} to ${off.at(-1)?.ms} ms)`).toBe(0)
    expect.soft(lostKeys.map((k) => `${k.key}@${k.at}`), 'every key he typed after his click went to the card\'s field').toEqual([])
    expect(value, 'every character he typed after his click is in the card\'s field').toBe(`${AT_ONCE}${LATER}`)
  })
}
