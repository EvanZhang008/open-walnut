/**
 * A card's parent line reads "Parent: <title>" and the title is always a button (2026-12-08, the user,
 * paraphrased: the parent line named a parent that could not be clicked, and "Part of" read wrong),
 * through the built page, with invented garden data. The page draws with production's switches (pinned
 * on the page only); the shared fixture server holds only threads_layers, the one switch its readers
 * need, inside the test that needs it (a spec beside it never sees it for longer):
 *
 *  1. on a lead's Threads in the Org rail: a parent thread (an open one, and one he acknowledged, in a
 *     folded group) takes him to its card, in view and marked; a named parent takes him to the other
 *     cards under it, one per click; with none it is disabled and says so;
 *  2. the same on Home's Threads pane beside a task's chat (a task's own threads: the same button in
 *     both kinds, each click on a marked card in the pane).
 * On both surfaces a title that can be pressed is drawn in the theme's link colour and a disabled one in
 * the standard's off key colour with the default cursor (2026-12-09: inside a chat the pane's chat palette greyed
 * the link, so an enabled and a disabled title looked alike).
 * PARENTLINE_OUT=<dir>: two stills of the rail at 1280 wide, the line before its click and the parent's
 * marked card after it.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { withCssColor, type Rgba } from './css-color'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { PROD, cardSel, openLead, preparePage } from './thread-leave-stay-helpers'
import { NO_OTHER_UNDER_PARENT, PARENT_LABEL } from '../../../src/core/org/thread-card-words'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Allotment parents ${STAMP}`
const OUT = process.env.PARENTLINE_OUT ?? 'test-results/parentline'
/** What the server reads for a parent line (thread-layers.ts): 1 switch, one production has on. */
const SERVER_LAYERS = ['threads_layers']
const T = { open: 'th-00000000f810', openKid: 'th-00000000f811', shut: 'th-00000000f812', shutKid: 'th-00000000f813', n1: 'th-00000000f821', n2: 'th-00000000f822', n3: 'th-00000000f823', lone: 'th-00000000f824' }
const NAMED = 'tp-00000000f820'
const LONE_NAME = 'tp-00000000f825'
const made: string[] = []
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString()
const said = (id: string, name?: string) => ({ branchOf: { id, ...(name ? { name } : {}), by: 'node', at: minutesAgo(60 * 48), via: 'said' } })
/** A thread of his that the node answered `ago` minutes ago, with the stored fields of a card. */
const kid = (id: string, title: string, state: string, ago: number, extra: object = {}) => ({
  id, title: `${title} ${STAMP}`, titled: true, state, createdAt: minutesAgo(60 * 60), updatedAt: minutesAgo(ago), reply: `${title}: where it stands now.`, replyAt: minutesAgo(ago), ...extra,
  messages: [{ id: id.replace('th-', 'tm-'), at: minutesAgo(ago + 1), text: `${title}?`, via: 'chat', readsNothing: true, answer: { text: `${title}: the answer is in.`, at: minutesAgo(ago), part: true } }],
})
let leadId = ''
let walnutHomeDir = ''

/** Holds `flags` on the fixture server for the test that calls it; the returned write puts them back (call it in a finally). */
async function hold(request: APIRequestContext, flags: readonly string[]): Promise<RestoreServerFlags> {
  expect(flags.length, 'a spec holds at most 8 switches on the shared server').toBeLessThanOrEqual(8)
  for (const f of flags) expect(PROD, `${f} is a switch production has on`).toContain(f)
  expect(flags, 'never every_experiment').not.toContain('every_experiment')
  return holdServerFlags(request, walnutHomeDir, Object.fromEntries(flags.map((f) => [f, true])))
}

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)

test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Plot work ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  leadId = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(leadId)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  walnutHomeDir = walnutHome
  const threads = [
    // A parent thread (open), one he acknowledged (a folded group), a named parent of three, and a named parent of one.
    kid(T.open, 'Release the spring catalogue', 'working', 100),
    kid(T.openKid, 'Check the print costs', 'answered', 90, said(T.open)),
    kid(T.shut, 'Plan the spring tour', 'answered', 110, { closed: { how: 'acked', at: minutesAgo(100), by: 'human' } }),
    kid(T.shutKid, 'Which route for the second day', 'answered', 95, said(T.shut)),
    kid(T.n1, 'Book the van', 'answered', 80, said(NAMED, 'Office move')),
    kid(T.n2, 'Measure the desks', 'answered', 85, said(NAMED, 'Office move')),
    kid(T.n3, 'Order the boxes', 'answered', 70, said(NAMED, 'Office move')),
    kid(T.lone, 'Water the seedlings', 'answered', 75, said(LONE_NAME, 'Garden plans')),
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${leadId}.json`, JSON.stringify({ version: 1, taskId: leadId, threads }))
  await expect.poll(async () => ((await (await request.get(`/api/v1/tasks/${leadId}/threads`)).json()) as { threads?: Array<{ id: string }> }).threads?.some((t) => t.id === T.openKid) ?? false, { timeout: 30_000 }).toBe(true)
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

const lineOf = (page: Page, id: string) => page.locator(`${cardSel(id)} [data-testid="org-thread-parent-line"]`)
const button = (page: Page, id: string) => lineOf(page, id).getByTestId('org-thread-parent-link')
/**
 * The ids of the cards marked now, read in one pass: a mark lasts FOCUS_MARK_MS (thread-focus.ts), so a check
 * made of several steps can outlast it on a loaded host. Polls until some card is marked.
 */
async function markedIds(scope: Page | Locator): Promise<string[]> {
  let ids: string[] = []
  await expect.poll(async () => (ids = await scope.locator('[data-testid="org-thread"][data-focused="true"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-thread-id') ?? ''))).length, { timeout: 15_000 }).toBeGreaterThan(0)
  return ids
}

/** The look of an enabled and a disabled parent title, and the theme's link and off key colours as the page root resolves them. */
type TitleLook = { enabled: Rgba; disabled: Rgba; disabledCursor: string; link: Rgba; off: Rgba }
const looks: Record<string, TitleLook> = {}

async function titleLook(page: Page, enabled: Locator, disabled: Locator): Promise<TitleLook> {
  const colourOf = withCssColor((toRgba) => (el: Element) => toRgba(getComputedStyle(el).color))
  const tokens = await page.evaluate(withCssColor((toRgba) => () => {
    // A probe on the page's body, outside every chat, reads the theme's own tokens.
    const read = (token: string) => {
      const probe = document.createElement('span')
      probe.style.color = `var(${token})`
      document.body.appendChild(probe)
      const rgba = toRgba(getComputedStyle(probe).color)
      probe.remove()
      return rgba
    }
    return { link: read('--accent-text'), off: read('--btn-off-text') }
  }))
  return {
    enabled: await enabled.evaluate(colourOf),
    disabled: await disabled.evaluate(colourOf),
    disabledCursor: await disabled.evaluate((el) => getComputedStyle(el).cursor),
    ...tokens,
  }
}

/** An enabled title reads as a link, a disabled one as every key that is off (buttons.css): the two never look alike. */
function expectTitleLook(look: TitleLook, where: string): void {
  expect(look.enabled, `${where}: an enabled parent title is the theme's link colour`).toEqual(look.link)
  expect(look.disabled, `${where}: a disabled parent title is the off key colour`).toEqual(look.off)
  expect(look.disabled, `${where}: a disabled parent title does not look like an enabled one`).not.toEqual(look.enabled)
  expect(look.disabledCursor, `${where}: a disabled parent title keeps the default cursor`).toBe('default')
}

async function openAllGroups(page: Page): Promise<void> {
  for (const head of await page.locator('[data-testid="org-thread-group"][data-open="false"] [data-testid="org-thread-group-head"]').all()) await head.click().catch(() => undefined)
}

/** The window as he sees it (1280 wide), into the stills folder. */
async function still(page: Page, name: string): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true })
  await page.mouse.move(0, 0)
  await page.screenshot({ path: `${OUT}/${name}.png`, animations: 'disabled' })
}

test('the parent line is a button in both parent kinds, and each click lands on a marked card in view', async ({ context, request }) => {
  const release = await hold(request, SERVER_LAYERS)
  try {
    await parentWalk(context)
  } finally {
    await release(request)
  }
})

async function parentWalk(context: BrowserContext): Promise<void> {
  const page = await context.newPage()
  await preparePage(page, { width: 1280, height: 1000, theme: 'light' }, PROD)
  await openLead(page, PROJECT, T.openKid)
  await openAllGroups(page)
  // A parent thread, open: its card is brought into view and marked.
  await expect(lineOf(page, T.openKid)).toHaveText(new RegExp(`^${PARENT_LABEL}: Release the spring catalogue`))
  await expect(button(page, T.openKid)).toBeEnabled()
  // The still shows the line about to be clicked: in view, not merely somewhere on the page.
  await lineOf(page, T.openKid).scrollIntoViewIfNeeded()
  await expect(lineOf(page, T.openKid)).toBeInViewport()
  await still(page, 'parent-line-before-click')
  await button(page, T.openKid).click()
  expect(await markedIds(page)).toEqual([T.open])
  await expect(page.locator(cardSel(T.open))).toBeInViewport()
  await still(page, 'parent-line-after-click')
  // A parent he acknowledged, in a folded group: the group opens, its card is in view and marked.
  await button(page, T.shutKid).click()
  expect(await markedIds(page), 'one card marked: the parent').toEqual([T.shut])
  await expect(page.locator(cardSel(T.shut))).toBeInViewport()
  // A named parent: the first OTHER card under it, then the next one, round again.
  const seq: string[] = []
  for (let i = 0; i < 3; i++) {
    await expect(button(page, T.n1)).toBeEnabled()
    await button(page, T.n1).click()
    const ids = await markedIds(page)
    expect(ids, 'one card marked').toHaveLength(1)
    const id = ids[0]
    expect([T.n2, T.n3]).toContain(id)
    await expect(page.locator(cardSel(id!))).toBeInViewport()
    seq.push(id!)
  }
  expect(seq[0]).not.toBe(seq[1])
  expect(seq[2]).toBe(seq[0])
  // A named parent with no other card here: the title is disabled and says so.
  await expect(button(page, T.lone)).toBeDisabled()
  await expect(button(page, T.lone)).toHaveAttribute('title', NO_OTHER_UNDER_PARENT)
  looks.org = await titleLook(page, button(page, T.n1), button(page, T.lone))
  expectTitleLook(looks.org, 'the Org list')
  await page.close()
}

test('Home\'s Threads pane beside a task\'s chat: the parent line is a button in both kinds, each click on a marked card in the pane', async ({ page, request }) => {
  const release = await hold(request, SERVER_LAYERS)
  try {
    await paneWalk(page, request)
  } finally {
    await release(request)
  }
})

async function paneWalk(page: Page, request: APIRequestContext): Promise<void> {
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Water the far bed ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  made.push(task)
  await send(request, 'patch', `/api/tasks/${task}`, { threads_on: true })
  const P = { parent: 'th-00000000f831', kid: 'th-00000000f832', n1: 'th-00000000f833', n2: 'th-00000000f834', lone: 'th-00000000f835' }
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${task}.json`, JSON.stringify({ version: 1, taskId: task, threads: [
    kid(P.parent, 'Plan the hose runs', 'working', 100),
    kid(P.kid, 'Which tap for the far bed', 'answered', 90, said(P.parent)),
    kid(P.n1, 'Buy the spray heads', 'answered', 80, said('tp-00000000f830', 'Hose fittings')),
    kid(P.n2, 'Buy the clamps', 'answered', 85, said('tp-00000000f830', 'Hose fittings')),
    kid(P.lone, 'Check the timer', 'answered', 75, said('tp-00000000f836', 'Timer settings')),
  ] }))
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: task })
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  await page.setViewportSize({ width: 1280, height: 1000 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, PROD)
  await seedColumns(page, [sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
  const chip = panel.getByTestId('session-threads-chip')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  const pane = panel.getByTestId('session-threads-pane')
  await expect(pane).toBeVisible()
  const cardIn = (id: string) => pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
  const paneButton = (id: string) => cardIn(id).getByTestId('org-thread-parent-link')
  await expect(cardIn(P.kid)).toBeVisible({ timeout: 30_000 })
  // Every card of the pane under a parent carries a button, none plain text.
  for (const id of [P.kid, P.n1, P.n2, P.lone]) {
    await expect(cardIn(id).getByTestId('org-thread-parent-line')).toContainText(`${PARENT_LABEL}:`)
    await expect(paneButton(id)).toBeVisible()
  }
  await paneButton(P.kid).click()
  expect(await markedIds(pane)).toEqual([P.parent])
  await paneButton(P.n1).click()
  expect(await markedIds(pane), 'one card marked: the other card under the named parent').toEqual([P.n2])
  await expect(paneButton(P.lone)).toBeDisabled()
  await expect(paneButton(P.lone)).toHaveAttribute('title', NO_OTHER_UNDER_PARENT)
  const look = await titleLook(page, paneButton(P.kid), paneButton(P.lone))
  expectTitleLook(look, 'the task\'s Threads pane')
  // The same title reads the same on both surfaces (when the Org walk ran first in this file).
  if (looks.org) {
    expect(look.enabled, 'an enabled title: the same colour in the pane as on the Org list').toEqual(looks.org.enabled)
    expect(look.disabled, 'a disabled title: the same colour in the pane as on the Org list').toEqual(looks.org.disabled)
  }
  if (process.env.PARENTLINE_OUT) {
    await cardIn(P.kid).scrollIntoViewIfNeeded()
    await still(page, 'pane-title-enabled')
    await cardIn(P.lone).scrollIntoViewIfNeeded()
    await still(page, 'pane-title-disabled')
  }
}
