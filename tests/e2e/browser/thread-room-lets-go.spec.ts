/**
 * Room the scroll keeper adds at an edge of a Threads list goes once nobody reads there
 * (web/src/hooks/useScrollAnchor.ts edgeRoom; web/src/components/org/useThreadsHold.ts readCard).
 * 2026-12-05, a recording on the live code: in Threads only, a reply ended, its card changed state
 * and folded to its line in another group (threads_fold_by_state), and the list kept 318 px of blank
 * room above its rows for good: the keeper held the card after it in its place while the pointer
 * rested where Pending triage's head had been, over the bare list, which no row was under.
 *
 * A mock session's task with Threads on. He asks; the session opens the thread for his chat itself
 * (thread_create, Working from the start: Walnut opens no card) and its reply streams on that card, drawn
 * open at the list's top, and pauses half way (the mock CLI's gate); one answered thread comes in below it, the
 * list shorter than its box. He opens Working by its head, the card comes down into it, and the pointer
 * rests on that head. The stream ends with a waiting word; he leaves the page and comes back, and the card has left Working, whose
 * head goes with it, for the folded list of those waiting. Then no room is left at the top of the box that scrolls the list: the rows start where
 * its own padding puts them (on the code before, 243 px of room stayed: the recording's hole).
 * In Threads only and in the pane beside the chat, at 1280 and 800 wide. The switches the server acts
 * on are held (holdServerFlags); the ones that only choose what the page draws are pinned on each page
 * (pinPageFlags), so no other worker's put-back takes them mid-test (card-stream.spec.ts, 2026-12-06).
 * Invented garden data.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { awayAndBack } from './away-and-back'
import { mainComposer } from './threads-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { pinPageFlags } from './page-flags'
import { discoverBrowserFixture } from './codex-test-audit'
import { gates as gateFiles, helperWithThreads, sayDirective, threadsOnlyView as threadsOnly } from './card-stream-helpers'
import { threadsOf } from './thread-close-motion-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FIRST = `The carrot row ${STAMP} goes in once the soil thaws:`
const SECOND = 'thirty centimetres apart, under a thin layer of soil.'
const made: string[] = []
const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const SERVER_ON = { threads_kept_by_walnut: true, threads_reply_tag: true, threads_one_matter: true, threads_reply_is_card: true, threads_card_stream: true, threads_modes: true }
// threads_ack_clear: with it a card past its turn stands till he leaves the page (turn-groups.ts); without it, till his next press in the list.
const PAGE_FLAGS = { threads_close_motion: false, threads_fold_by_state: true, threads_ack_clear: true }
let releaseServer: RestoreServerFlags | null = null
const gates = gateFiles(STAMP)

test.describe.configure({ mode: 'default' })
test.setTimeout(300_000)

test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  releaseServer = await holdServerFlags(request, (await discoverBrowserFixture(TEST_PORT)).walnutHome, SERVER_ON)
})

test.afterAll(async ({ request }) => {
  gates.clear()
  await releaseServer?.(request)
  for (const id of [...made].reverse()) {
    const t = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
    if (t?.session_id) await request.post(`/api/v1/sessions/${t.session_id}/terminate`, { data: { force: true } })
    await request.delete(`/api/tasks/${id}?force=true`)
  }
})

/** The box that scrolls the list under `scope` (the nearest scrolling ancestor of its .org-threads): its room and where its rows start. */
function measure(page: Page, scope: string) {
  return page.evaluate((scope) => {
    const root = document.querySelector(`${scope} .org-threads`) as HTMLElement | null
    let box: HTMLElement | null = root?.parentElement ?? null
    for (; box; box = box.parentElement) { const y = getComputedStyle(box).overflowY; if (y === 'auto' || y === 'scroll') break }
    if (!root || !box) return null
    const rows = Array.from(box.querySelectorAll('[data-testid="org-thread"], [data-testid="org-thread-group-head"]')).filter((r) => r.getClientRects().length > 0)
    const b = box.getBoundingClientRect()
    const pad = parseFloat(getComputedStyle(box).paddingTop) || 0
    const first = rows.length ? Math.min(...rows.map((r) => r.getBoundingClientRect().top)) : null
    return {
      inline: box.style.paddingTop,
      pad,
      scrollTop: box.scrollTop,
      // From the box's top edge to the first row, less the box's padding: what is blank above the rows.
      blank: first === null ? null : Math.round(first - b.top - pad + box.scrollTop),
      rootTop: Math.round(root.getBoundingClientRect().top - b.top - pad + box.scrollTop),
    }
  }, scope)
}

for (const where of [
  { surface: 'Threads only', width: 1280 },
  { surface: 'the pane beside the chat', width: 1280 },
  { surface: 'Threads only', width: 800 },
  { surface: 'the pane beside the chat', width: 800 },
] as const) {
  test(`${where.surface} at ${where.width} wide: a card that left its group at a reply's end leaves no room above the rows`, async ({ page, request }) => {
    const pageErrors: string[] = []
    page.on('pageerror', (e) => pageErrors.push(e.message))
    await page.setViewportSize({ width: where.width, height: 860 })
    await pinPageFlags(page, PAGE_FLAGS)
    const { panel, pane, sessionId, taskId } = await helperWithThreads(page, made, `Garden rows ${STAMP} ${where.width}`)
    const only = where.surface === 'Threads only'
    const scope = only ? '[data-testid="threads-only-view"]' : '[data-testid="session-threads-pane"]'
    const list = only ? await threadsOnly(page, panel) : pane
    const fresh = (await measure(page, scope))
    expect(fresh?.inline ?? '', 'no room before the reply').toBe('')

    // He asks; the session opens the thread for it, and the reply's words stream on its card, open at
    // the list's top though it is Working (thread-fold.tsx), and pause half way.
    const gate = await gates.make(`${only ? 'only' : 'pane'}-${where.width}`)
    const composer = mainComposer(panel)
    await composer.fill(sayDirective([
      'Here is when to sow.', '',
      '<walnut-card open="{thread}"/>',
      `${FIRST} [[gate]]${SECOND}`,
      '<walnut-card thread="{thread}" state="waiting" title="Carrot sowing" latest="Carrot sowing: waits for the thaw"/>', '',
      'Ask me about the peas next.',
    ], gate))
    await composer.press('Enter')
    const live = list.getByTestId('org-thread-live')
    await expect(live).toContainText(FIRST, { timeout: 60_000 })
    // One answered thread comes in meanwhile, its card below the live one: the list is shorter than
    // its box, so no scroll can hold a row in place, only room.
    await threadsOf({ task: taskId, sid: sessionId }).answered(request, `fence ${where.width}`)
    await expect(list.locator('[data-testid="org-thread"]')).toHaveCount(2, { timeout: 30_000 })
    const before = (await measure(page, scope))!
    expect(before.inline, 'no room while it is written').toBe('')
    // He opens Working by its head (or it is open), and the pointer rests there: the card being written
    // comes down into it, still open, and is the one he reads.
    const working = list.locator('[data-testid="org-thread-group"][data-group="working"]')
    const head = working.getByTestId('org-thread-group-head')
    await expect(head).toBeVisible()
    if ((await working.getAttribute('data-open')) !== 'true') await head.click()
    else await head.hover()
    await expect(working).toHaveAttribute('data-open', 'true')
    await expect(working.getByTestId('org-thread-live')).toContainText(FIRST)
    await page.waitForTimeout(400)

    // Where the pointer rests: Working's head.
    const rest = (await head.boundingBox())!
    // The turn ends: the card is one of those waiting now.
    gates.open(gate)
    await expect(list.getByTestId('org-thread-live')).toHaveCount(0, { timeout: 60_000 })
    await expect(list.getByTestId('org-thread-folded-writing')).toHaveCount(0, { timeout: 30_000 })
    // It stands where he read it till he leaves the page (turn-groups.ts), and is in its own group as he comes back.
    await expect(working.locator('[data-testid="org-thread"]'), 'in the group he read it in while he is on the page').toHaveCount(1)
    await awayAndBack(page)
    // It is in the group of those waiting (the list is grouped by state as on the Org page with every
    // group folding: thread-list-place.ts), that group folded; the answered card stands.
    await expect(list.locator('[data-testid="org-thread-group"][data-group="waiting"]')).toHaveAttribute('data-open', 'false', { timeout: 30_000 })
    // With the Hide all key no clock takes the line it left there (MoveNote `kept`): he does, by a key, the pointer where it rests.
    await working.getByTestId('org-thread-move-close').press('Enter')
    await expect(working, 'its head left with it').toHaveCount(0)
    await expect(list.locator('[data-testid="org-thread"]')).toHaveCount(1, { timeout: 30_000 })
    await page.waitForTimeout(1500)

    // Measured with the pointer where it rests. Grouped by state (the pane), his click opened
    // Working and the card being written came down into it from the list's top: the head he clicked is
    // held under the pointer with room above the list. That head leaves with its group at the reply's
    // end and Waiting's head is drawn where it stood: the room goes then, the rows glide up (once it
    // stayed for good, 243 px: useThreadsHold.ts somethingUnder).
    const under = await page.evaluate(([x, y]) => {
      const el = document.elementFromPoint(x!, y!) as HTMLElement | null
      const row = el?.closest<HTMLElement>('[data-testid="org-thread"], [data-testid="org-thread-group-head"]')
      return row ? `${row.dataset.testid}:${row.closest<HTMLElement>('[data-testid="org-thread-group"]')?.dataset.group ?? ''}` : 'no row'
    }, [rest.x + rest.width / 2, rest.y + rest.height / 2])
    const after = (await measure(page, scope))!
    console.log(`[room] ${where.surface} ${where.width}: while written ${JSON.stringify(before)} after ${JSON.stringify(after)}, under the resting pointer: ${under}`)
    expect(after.inline, 'the keeper left no room at the top').toBe('')
    expect(after.pad, 'the box has its own padding only').toBe(before.pad)
    // The list starts where it started while the reply was written: nothing blank above its first row.
    expect(Math.abs(after.rootTop - before.rootTop), 'the list starts at its top').toBeLessThan(1)
    expect(pageErrors).toEqual([])
  })
}
