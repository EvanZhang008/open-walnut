/**
 * Tree Mode's split screen (design 4, the path bar; 2026-11-03, the user: "4 is
 * good"). On its own fixture session (threads-fixture.ts `SPLIT_SESSION`:
 * Main > 1 > 1.1 > 1.1.1, siblings 2 and 1.2), in the full-screen sheet at
 * 1440x900, with real clicks and keys:
 *
 *  The split shows the last levels of the path side by side, up to three pages
 *  (2026-11-16, the user: "3 veirficle pannel"), the question on screen on the
 *  right, equal widths by default (2026-11-11: "parent and child are equal").
 *  A. Asking a new question: the level it was asked from beside it, the new
 *     question on the right with its own composer; each page's composer sends
 *     into its own question (the record's anchor and the send's `question` hint).
 *  B. Cmd+[ / Cmd+] (Ctrl elsewhere) slide the pages along the path; the path bar
 *     keeps the deeper levels; a segment's list shows the questions at its level
 *     with their status words, and a pick switches it and cuts the levels after it.
 *  C. Closing the left page shows one page fewer (one page is the view the reader
 *     turned on; Split brings the pages back); closing the right page takes it
 *     off screen, its level stays greyed on the path bar and one click opens it
 *     again. A chat area narrower than 960px shows two pages, under 600px one;
 *     wide again, the pages come back. With pages open a child of the chat column
 *     that no rule names covers the whole column; with one page it has no grid
 *     place (chat-col-child.ts). From pages to one page and back to pages, what
 *     stays in the panel keeps its box (box-kept-helpers.ts), the levels of the
 *     path bar first: the chat column goes from a grid to a flex column and back,
 *     and the bar under it is a query container.
 *  D. His wide window (1568x1100): Main | 1 | 1.1, and every page whose question
 *     has a sibling shows it above, in its own column (a third of the height).
 *  The split survives a reload. An Ask from a passage in the LEFT page (an answer
 *  still streaming there) hangs the new question on that page.
 *  What keeps the pages through comments, list picks and turns:
 *  session-tree-panes-keep.spec.ts.
 */
import { expect, type Locator, type Page } from '@playwright/test'
import { boxesLost, noteBoxes } from './box-kept-helpers'
import { expectUnnamedChild } from './chat-col-child'
import { mainComposer, openThreadsSession, switchView, readRecord, resetThreadsFixture, test } from './threads-helpers'
import { SPLIT_PASSAGES, SPLIT_READY, SPLIT_SESSION, SPLIT_TASK, SPLIT_TITLES, buildSplitSession } from './threads-fixture'
import {
  bar, captureSends, hintOf, leftHalf, leftHeader, middlePage, openQuestion, openSheet, pagesOnScreen, rightBody,
  rightComposer, rightHeader, segments, selectIn, send, shot, siblingBoxes, siblingPage, sidePages,
} from './tree-split-helpers'

const middleComposer = (panel: Locator) => middlePage(panel).locator('textarea.chat-input-textarea')
const middleHeader = (panel: Locator) => middlePage(panel).locator('.thread-stack-header[data-half="M"]')

const leftComposer = (panel: Locator) => leftHalf(panel).locator('textarea.chat-input-textarea')
async function expectPages(panel: Locator, pages: string[]): Promise<void> {
  await expect.poll(() => pagesOnScreen(panel), { timeout: 10_000 }).toEqual(pages)
}

/**
 * After the chat column changed between pages and one page: what was noted before, is still in
 * the panel and is drawn by its style has a box, the path bar (a query container) among it, and
 * every level of the bar has one. 2026-12-20: with the rule that places the column's children
 * said without the column's state (tree-split.css), Chromium left the bar's list, its hint and
 * every level with no box once the column went from one page back to pages. Their style still
 * drew them; nothing was painted and no click reached them.
 */
async function expectBoxesKept(panel: Locator, when: string): Promise<void> {
  const levels = await bar(panel).locator('.tree-path-seg-main').evaluateAll((els) => ({ all: els.length, noBox: els.filter((el) => el.getClientRects().length === 0).length }))
  expect(levels.all, `${when}: the path bar shows its levels`).toBeGreaterThan(0)
  expect(levels.noBox, `${when}: levels of the path bar with no box`).toBe(0)
  const boxes = await boxesLost(panel)
  expect(boxes.kept, `${when}: parts of the panel noted before the change are still on the page`).toBeGreaterThan(0)
  expect(boxes.containersKept, `${when}: a query container is among them (the path bar)`).toBeGreaterThan(0)
  expect(boxes.lost, `${when}: parts of the panel drawn by their style with no box`).toEqual([])
}

const fixture = buildSplitSession()
const headOf = (title: string) => fixture.threadMeta.find((m) => m.title === title)!.headId
const answerOf = (head: string) => fixture.rows[fixture.rows.findIndex((r) => r.uuid === head) + 1].uuid

/** Watch whether the next pair chord was taken (the window listener added after
 *  the panel router's, so it reads the router's verdict). */
async function watchPairChord(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __pairTaken?: boolean | null; __pairWatch?: boolean }
    w.__pairTaken = null
    if (w.__pairWatch) return
    w.__pairWatch = true
    window.addEventListener('keydown', (e) => {
      if (e.key === '[' || e.key === ']') w.__pairTaken = e.defaultPrevented
    })
  })
}
const pairTaken = (page: Page) => page.evaluate(() => (window as unknown as { __pairTaken?: boolean | null }).__pairTaken ?? null)

/** Ask here (Tree Mode) on `phrase` in `scope`; the split shows the new question on the right. */
async function askHere(page: Page, panel: Locator, scope: Locator, phrase: string): Promise<void> {
  await selectIn(page, scope, phrase)
  await page.locator('[data-testid="quote-pin-pill"] [data-testid="quote-ask-btn"]').click()
  await expect(sidePages(panel).first()).toBeVisible({ timeout: 15_000 })
  await expect(rightHeader(panel).locator('.thread-half-name')).toHaveText('New question')
}

/** The newest anchor the record holds whose question text has `words`. */
async function anchorFor(panel: Locator, words: string): Promise<{ msgId: string; parent: string; quote?: { exact: string } } | undefined> {
  const rec = await readRecord(panel.page().request, SPLIT_SESSION)
  const res = await panel.page().request.get(`/api/sessions/${SPLIT_SESSION}/history`)
  const rows = res.ok() ? ((await res.json()) as { messages?: Array<{ role: string; text?: string; msgId?: string; sourceUuid?: string }> }).messages ?? [] : []
  const row = [...rows].reverse().find((r) => r.role === 'user' && (r.text ?? '').includes(words))
  const id = row?.sourceUuid ?? row?.msgId
  return (rec.threadAnchors as Array<{ msgId: string; parent: string; quote?: { exact: string } }> | undefined)?.find((a) => a.msgId === id)
}

test.describe('Tree Mode split screen', () => {
  // One fixture session: tests sending into it must not run side by side.
  test.describe.configure({ mode: 'serial' })
  test.beforeEach(async ({ request }) => { await resetThreadsFixture(request, SPLIT_SESSION) })

  test('A: asking splits, each page sends into its own question, a reload keeps the pages', async ({ page }) => {
    // Two turns and a reload: past the default budget on a loaded host.
    test.setTimeout(180_000)
    const sent = captureSends(page)
    const panel = await openSheet(page)
    await openQuestion(panel, SPLIT_TITLES.Q11)
    // Three levels, three pages: the path bar names each with its place.
    await expect(bar(panel)).toBeVisible()
    expect(await segments(panel)).toEqual(['Main conversation [L]', `1 ${SPLIT_TITLES.Q1} [M]`, `1.1 ${SPLIT_TITLES.Q11} [R]`])
    await expectPages(panel, ['L Main conversation', 'M 1', 'R 1.1'])

    await askHere(page, panel, rightBody(panel), SPLIT_PASSAGES.ASK_Q11)
    // State A: the level it was asked in beside it, its passage on screen there.
    await expect(middleHeader(panel).locator('.thread-half-name')).toHaveText('1.1')
    await expect(middleHeader(panel).locator('.thread-half-badge')).toHaveText('M')
    await expect(middlePage(panel).locator('.session-history')).toContainText(SPLIT_PASSAGES.ASK_Q11)
    await expect(leftHeader(panel).locator('.thread-half-name')).toHaveText('1')
    expect(await segments(panel)).toEqual(['Main conversation', `1 ${SPLIT_TITLES.Q1} [L]`, `1.1 ${SPLIT_TITLES.Q11} [M]`, 'New question [R]'])
    await expectPages(panel, ['L 1', 'M 1.1', 'R New question'])
    await expect(rightComposer(panel)).toBeFocused()
    // Each badge is in its segment's name; only the right page is the current one.
    await expect(bar(panel).getByRole('button', { name: new RegExp(`${SPLIT_TITLES.Q11} \\(middle page\\)$`) })).toBeVisible()
    await expect(bar(panel).getByRole('button', { name: /New question \(right page\)$/ })).toBeVisible()
    await expect(bar(panel).locator('[aria-current="page"]')).toHaveCount(1)
    await expect(bar(panel).locator('.tree-path-seg[data-role="R"] [aria-current="page"]')).toHaveCount(1)

    const rightWords = `Which rule did it miss, split right ${Date.now()}?`
    await send(rightComposer(panel), rightWords)
    await expect(rightBody(panel).locator('.session-history')).toContainText(rightWords, { timeout: 20_000 })
    // The next child of 1.1: 1.1.2 on a fresh fixture, later when an earlier spec of the
    // run asked under 1.1 too (a reset keeps the transcript's old turns).
    await expect(rightHeader(panel).locator('.thread-half-name')).toHaveText(/^1\.1\.\d+$/, { timeout: 20_000 })
    const newNum = (await rightHeader(panel).locator('.thread-half-name').textContent())!.trim()
    expect(Number(newNum.split('.')[2])).toBeGreaterThanOrEqual(2)
    await expect(middlePage(panel).locator('.session-history')).not.toContainText(rightWords)
    await expect(rightHeader(panel).locator('.thread-status-word')).toHaveText(/Answer/, { timeout: 30_000 })
    await expect(rightComposer(panel)).toHaveAttribute('placeholder', /^Reply in /)
    // A long title's placeholder stays on one line in the light composer.
    expect(await rightComposer(panel).evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true)
    await expect(middleComposer(panel)).toHaveAttribute('placeholder', `Reply in \u201c${SPLIT_TITLES.Q11}\u201d\u2026`)
    // The new question is filed under the passage of 1.1's answer.
    await expect.poll(async () => (await anchorFor(panel, rightWords))?.parent, { timeout: 20_000 }).toBe(answerOf(headOf(SPLIT_TITLES.Q11)))
    expect((await anchorFor(panel, rightWords))?.quote?.exact).toBe(SPLIT_PASSAGES.ASK_Q11)
    // Its send told the model which question it is.
    expect(hintOf(sent, rightWords)).toBe(newNum)
    await expect(rightHeader(panel).locator('.thread-status-word')).toHaveText('Answered', { timeout: 30_000 })
    await shot(page, 'A', panel)

    // The middle page's composer posts into 1.1, not into the new question.
    const midWords = `And who reads the binding, split middle ${Date.now()}?`
    await send(middleComposer(panel), midWords)
    await expect(middlePage(panel).locator('.session-history')).toContainText(midWords, { timeout: 20_000 })
    await expect(rightBody(panel).locator('.session-history')).not.toContainText(midWords)
    await expect.poll(async () => (await anchorFor(panel, midWords))?.parent, { timeout: 20_000 }).toBe(answerOf(headOf(SPLIT_TITLES.Q1)))
    expect((await anchorFor(panel, midWords))?.quote?.exact).toBe(SPLIT_PASSAGES.Q11)
    expect(hintOf(sent, midWords)).toBe('1.1')
    // A draft typed in one page stays with its question.
    await leftComposer(panel).fill('left page draft')
    await middleComposer(panel).fill('middle page draft')
    await rightComposer(panel).fill('right page draft')

    // A reload keeps the full screen, Tree Mode, the pages and every draft.
    // Each page's draft is saved under its own question (after the composer's debounce).
    const keys = await Promise.all([leftComposer(panel), middleComposer(panel), rightComposer(panel)].map((b) => b.getAttribute('data-draft-key')))
    expect(new Set(keys).size).toBe(3)
    await expect.poll(() => page.evaluate((ks) => ks.map((k) => localStorage.getItem(k!)), keys))
      .toEqual(['left page draft', 'middle page draft', 'right page draft'])
    await page.reload()
    // 'load', not 'networkidle': the reloaded page polls, and at a high load it never goes quiet for 500ms.
    await page.waitForLoadState('load')
    const again = page.locator(`.main-page-session-column .session-panel[data-session-id="${SPLIT_SESSION}"]`)
    await expect(middlePage(again)).toBeVisible({ timeout: 60_000 })
    await expectPages(again, ['L 1', 'M 1.1', `R ${newNum}`])
    await expect(leftComposer(again)).toHaveValue('left page draft')
    await expect(middleComposer(again)).toHaveValue('middle page draft')
    await expect(rightComposer(again)).toHaveValue('right page draft')
  })

  test('an Ask from the left page while its answer streams hangs on the left page', async ({ page }) => {
    // A long walk over three timelines and their sibling boxes: about 40s in WebKit on a
    // quiet host, twice that at a high load with video, past the 60s CI budget (2026-11-16).
    test.setTimeout(180_000)
    const sent = captureSends(page)
    const panel = await openSheet(page)
    await openQuestion(panel, SPLIT_TITLES.Q1)
    await expect(leftHeader(panel).locator('.thread-half-name')).toHaveText('Main conversation')
    await expect(rightHeader(panel).locator('.thread-half-name')).toHaveText('1')
    // A message in the LEFT page (Main) whose answer streams for seconds.
    await send(leftComposer(panel), 'chunk-delay:2500 stream-partial-long-text')
    const streamed = 'never blocks on a slow writer'
    await expect(leftHalf(panel).locator('.session-history')).toContainText(streamed, { timeout: 20_000 })
    // Still streaming: the passage is not in the question tree yet.
    await expect(leftHalf(panel).locator('.session-history')).not.toContainText('flips the read path over')
    await askHere(page, panel, leftHalf(panel), streamed)
    // The new question is on the page the passage is on: Main | New question,
    // never under the right page (1).
    await expect(leftHeader(panel).locator('.thread-half-name')).toHaveText('Main conversation')
    expect(await segments(panel)).toEqual(['Main conversation [L]', 'New question [R]'])
    // Once the answer has landed, the question asked there is sent as a
    // question on Main (its id `3`, beside 1 and 2), not under 1. (This mock
    // mode keeps no transcript of its streamed turn, so the page is not
    // followed past the send.)
    await expect(leftHalf(panel).locator('.session-history')).toContainText('flips the read path over', { timeout: 30_000 })
    const words = `Which writer does it skip, split stream ${Date.now()}?`
    await send(rightComposer(panel), words)
    await expect.poll(() => hintOf(sent, words), { timeout: 10_000 }).toBe('3')
  })

  test('B: Cmd+[ / Cmd+] slide the pages, a level list switches a segment and cuts the path', async ({ page }) => {
    // A long walk over three timelines and their sibling boxes: about 40s in WebKit on a
    // quiet host, twice that at a high load with video, past the 60s CI budget (2026-11-16).
    test.setTimeout(180_000)
    const panel = await openSheet(page)
    await openQuestion(panel, SPLIT_TITLES.Q111)
    await expectPages(panel, ['L 1', 'M 1.1', 'R 1.1.1'])
    expect(await segments(panel)).toEqual([
      'Main conversation', `1 ${SPLIT_TITLES.Q1} [L]`, `1.1 ${SPLIT_TITLES.Q11} [M]`, `1.1.1 ${SPLIT_TITLES.Q111} [R]`,
    ])
    await rightComposer(panel).focus()
    await page.keyboard.press('ControlOrMeta+BracketLeft')
    await expectPages(panel, ['L Main conversation', 'M 1', 'R 1.1'])
    // The deeper level stays on the path, unmarked, also after a reload.
    const atEnd = [
      'Main conversation [L]', `1 ${SPLIT_TITLES.Q1} [M]`, `1.1 ${SPLIT_TITLES.Q11} [R]`, `1.1.1 ${SPLIT_TITLES.Q111}`,
    ]
    expect(await segments(panel)).toEqual(atEnd)
    await page.reload()
    await page.waitForLoadState('networkidle')
    await expect(middlePage(panel)).toBeVisible({ timeout: 30_000 })
    await expect(rightHeader(panel).locator('.thread-half-name')).toHaveText('1.1')
    expect(await segments(panel)).toEqual(atEnd)
    // Main is at most the left page: one more Cmd+[ is taken (never the
    // browser's back) and moves nothing: the pages, the path, the page.
    await rightComposer(panel).focus()
    await watchPairChord(page)
    await page.keyboard.press('ControlOrMeta+BracketLeft')
    expect(await pairTaken(page)).toBe(true)
    await page.waitForTimeout(300)
    expect(await segments(panel)).toEqual(atEnd)
    await expectPages(panel, ['L Main conversation', 'M 1', 'R 1.1'])
    await page.keyboard.press('ControlOrMeta+BracketRight')
    await expect(rightHeader(panel).locator('.thread-half-name')).toHaveText('1.1.1')
    await expectPages(panel, ['L 1', 'M 1.1', 'R 1.1.1'])

    // State B: the list of a segment's level, with status words.
    const seg1 = bar(panel).locator('.tree-path-seg').nth(1)
    await seg1.locator('.tree-path-caret').click()
    const menu = page.locator('.tree-path-menu')
    await expect(menu).toBeVisible()
    await expect(menu.locator('.tree-path-menu-heading')).toHaveText('Level 1 \u00b7 questions on Main')
    await expect(menu.locator('.tree-path-menu-item')).toHaveCount(2)
    await expect(menu.locator('.tree-path-menu-item').nth(0)).toContainText(SPLIT_TITLES.Q1)
    await expect(menu.locator('.tree-path-menu-item').nth(0)).toHaveAttribute('aria-checked', 'true')
    await expect(menu.locator('.tree-path-menu-item').nth(1).locator('.thread-status-word')).toHaveText('Answered')
    const m = await menu.boundingBox()
    expect(m!.x).toBeGreaterThanOrEqual(0)
    expect(m!.y + m!.height).toBeLessThanOrEqual(900)
    await shot(page, 'B', panel)
    // Picking the question the segment already shows (on screen as the left
    // page) moves nothing.
    await menu.locator('.tree-path-menu-item', { hasText: SPLIT_TITLES.Q1 }).click()
    await expect(menu).toHaveCount(0)
    await page.waitForTimeout(300)
    await expectPages(panel, ['L 1', 'M 1.1', 'R 1.1.1'])
    // Tab leaves the list on its caret.
    await seg1.locator('.tree-path-caret').click()
    await expect(menu).toBeVisible()
    await page.keyboard.press('Tab')
    await expect(menu).toHaveCount(0)
    await expect(seg1.locator('.tree-path-caret')).toBeFocused()
    // Picking 2 switches the segment: Main | 2, and the levels after it are gone.
    await seg1.locator('.tree-path-caret').click()
    await menu.locator('.tree-path-menu-item', { hasText: SPLIT_TITLES.Q2 }).click()
    await expect(menu).toHaveCount(0)
    await expect(rightHeader(panel).locator('.thread-half-name')).toHaveText('2')
    expect(await segments(panel)).toEqual(['Main conversation [L]', `2 ${SPLIT_TITLES.Q2} [R]`])

    // A segment on screen only takes the focus; a deeper list switches only its level.
    await openQuestion(panel, SPLIT_TITLES.Q111)
    await bar(panel).locator('.tree-path-seg').nth(2).locator('.tree-path-seg-main').click()
    await expectPages(panel, ['L 1', 'M 1.1', 'R 1.1.1'])
    await expect(middleComposer(panel)).toBeFocused()
    await bar(panel).locator('.tree-path-seg').nth(2).locator('.tree-path-caret').click()
    await expect(menu.locator('.tree-path-menu-heading')).toHaveText('Level 2 \u00b7 questions on 1')
    await menu.locator('.tree-path-menu-item', { hasText: SPLIT_TITLES.Q12 }).click()
    await expect(rightHeader(panel).locator('.thread-half-name')).toHaveText('1.2')
    // A sibling of the same level: the levels above it beside it.
    expect(await segments(panel)).toEqual(['Main conversation [L]', `1 ${SPLIT_TITLES.Q1} [M]`, `1.2 ${SPLIT_TITLES.Q12} [R]`])
    await expectPages(panel, ['L Main conversation', 'M 1', 'R 1.2'])
    // Esc still goes up one level, as before.
    await rightComposer(panel).focus()
    await page.keyboard.press('Escape')
    await expect(rightHeader(panel).locator('.thread-half-name')).toHaveText('1')
    await expectPages(panel, ['L Main conversation', 'R 1'])
  })

  test('C: closing a page; one page only when the reader asks; a narrow chat shows fewer', async ({ page }) => {
    // A long walk over three timelines and their sibling boxes: about 40s in WebKit on a
    // quiet host, twice that at a high load with video, past the 60s CI budget (2026-11-16).
    test.setTimeout(180_000)
    const panel = await openSheet(page)
    await openQuestion(panel, SPLIT_TITLES.Q111)
    await expectPages(panel, ['L 1', 'M 1.1', 'R 1.1.1'])
    // A child of the chat column that no rule names: the whole column while pages are open.
    await expectUnnamedChild(panel, true, 'three pages')
    await noteBoxes(panel)
    // Close the left page: one page fewer; its level stays on the path; the
    // focus in its composer moves to the composer that stays.
    await leftComposer(panel).focus()
    await leftHeader(panel).getByRole('button', { name: 'Close the left page' }).click()
    await expectPages(panel, ['L 1.1', 'R 1.1.1'])
    await expect(rightComposer(panel)).toBeFocused()
    expect(await segments(panel)).toEqual([
      'Main conversation', `1 ${SPLIT_TITLES.Q1}`, `1.1 ${SPLIT_TITLES.Q11} [L]`, `1.1.1 ${SPLIT_TITLES.Q111} [R]`,
    ])
    // Once more: one page, the view the reader turned on, every level on the path.
    await leftHeader(panel).getByRole('button', { name: 'Close the left page' }).click()
    await expect(sidePages(panel)).toHaveCount(0)
    expect(await segments(panel)).toEqual([
      'Main conversation', `1 ${SPLIT_TITLES.Q1}`, `1.1 ${SPLIT_TITLES.Q11}`, `1.1.1 ${SPLIT_TITLES.Q111} [only]`,
    ])
    await expect(panel.locator('.thread-stack-header .thread-stack-title')).toHaveText(SPLIT_TITLES.Q111)
    await expectUnnamedChild(panel, false, 'one page, the pages closed')
    await expectBoxesKept(panel, 'from three pages to one page')
    // A wide single page offers the split back. Single: Cmd+[ moves the page.
    await expect(page.getByRole('button', { name: 'Split', exact: true })).toBeVisible()
    await rightComposer(panel).focus()
    await page.keyboard.press('ControlOrMeta+BracketLeft')
    await expect(panel.locator('.thread-stack-header .thread-stack-title')).toHaveText(SPLIT_TITLES.Q11)
    await expect(sidePages(panel)).toHaveCount(0)
    await shot(page, 'C', panel)
    // Split again: three pages, and nothing that stayed lost its box on the way back.
    await noteBoxes(panel)
    await page.getByRole('button', { name: 'Split', exact: true }).click()
    await expectPages(panel, ['L Main conversation', 'M 1', 'R 1.1'])
    await expectBoxesKept(panel, 'from one page back to three pages')
    await expectUnnamedChild(panel, true, 'three pages, split again')
    // Close the RIGHT page (1.1.1, no sibling above it): it leaves the screen,
    // its level stays on the bar, greyed after the page worked on (2026-11-16,
    // the user: "show bit grey, but show so user cna know"), and one click on it
    // opens it again.
    await rightComposer(panel).focus()
    await page.keyboard.press('ControlOrMeta+BracketRight')
    await expectPages(panel, ['L 1', 'M 1.1', 'R 1.1.1'])
    await rightHeader(panel).getByRole('button', { name: 'Close the right page' }).click()
    await expectPages(panel, ['L Main conversation', 'M 1', 'R 1.1'])
    expect(await segments(panel)).toEqual([
      'Main conversation [L]', `1 ${SPLIT_TITLES.Q1} [M]`, `1.1 ${SPLIT_TITLES.Q11} [R]`, `1.1.1 ${SPLIT_TITLES.Q111}`,
    ])
    const closed = bar(panel).locator('.tree-path-seg').nth(3)
    await expect(closed).toHaveAttribute('data-ahead', 'true')
    await expect(bar(panel).locator('.tree-path-seg[data-ahead]')).toHaveCount(1)
    expect(await closed.evaluate((el) => getComputedStyle(el).color))
      .not.toBe(await bar(panel).locator('.tree-path-seg').nth(1).evaluate((el) => getComputedStyle(el).color))
    await closed.locator('.tree-path-seg-main').click()
    await expectPages(panel, ['L 1', 'M 1.1', 'R 1.1.1'])
    await expect(bar(panel).locator('.tree-path-seg[data-ahead]')).toHaveCount(0)

    // Narrower: three pages from a 960px chat, two down to 600px; under it one,
    // with the path bar and no Split offer; wide again, the pages are back
    // (the room alone decides: nothing narrow is kept).
    await page.setViewportSize({ width: 900, height: 900 })
    await expectPages(panel, ['L 1.1', 'R 1.1.1'])
    await page.setViewportSize({ width: 800, height: 900 })
    await expectPages(panel, ['L 1.1', 'R 1.1.1'])
    // A 600px window is the phone layout, whose chat is the whole window: exactly 600px still
    // holds two pages (SPLIT_MIN_WIDTH, web/src/utils/tree-split-state.ts); a pixel less, one.
    await page.setViewportSize({ width: 600, height: 900 })
    await expectPages(panel, ['L 1.1', 'R 1.1.1'])
    await page.setViewportSize({ width: 599, height: 900 })
    await expect(sidePages(panel)).toHaveCount(0)
    // One page is the plain page: no sibling above it either.
    await expect(panel.locator('.tree-split-sibling')).toHaveCount(0)
    await expect(bar(panel)).toBeVisible()
    await expect(bar(panel).locator('.tree-path-seg[data-role="only"]')).toHaveCount(1)
    await expect(page.getByRole('button', { name: 'Split', exact: true })).toHaveCount(0)
    await expect(panel.locator('.thread-stack-header .thread-stack-title')).toHaveText(SPLIT_TITLES.Q111)
    await page.setViewportSize({ width: 1440, height: 900 })
    await expectPages(panel, ['L 1', 'M 1.1', 'R 1.1.1'])
  })

  test('D: his wide window (1568x1100): Main | 1 | 1.1, each page with a sibling shows it above', async ({ page }) => {
    // A long walk over three timelines and their sibling boxes: about 40s in WebKit on a
    // quiet host, twice that at a high load with video, past the 60s CI budget (2026-11-16).
    test.setTimeout(180_000)
    // 2026-11-16, the user: "tree mode I said please have 3 veirficle pannel, each
    // pannel cna have 2 current and previous" (the two-page build showed 1 | 1.1).
    const panel = await openSheet(page, 1568, 1100)
    await openQuestion(panel, SPLIT_TITLES.Q11)
    await expectPages(panel, ['L Main conversation', 'M 1', 'R 1.1'])
    // Main has no sibling; page 1's column shows 2 on top, page 1.1's shows 1.2.
    await expect(siblingPage(panel, 'L')).toHaveCount(0)
    await expect(siblingPage(panel, 'M')).toBeVisible()
    await expect(siblingPage(panel, 'R')).toBeVisible()
    await expect(siblingBoxes(panel)).toHaveCount(2)
    await expect(siblingPage(panel, 'M').locator('.thread-half-name')).toHaveText('2')
    await expect(siblingPage(panel, 'M').locator('.thread-half-where')).toHaveText(/^Next/)
    await expect(siblingPage(panel, 'R').locator('.thread-half-name')).toHaveText('1.2')
    // The three columns are equal; each box sits on top of its page, in its column, a third of it.
    const col = async (l: Locator) => (await l.boundingBox())!
    const [left, mid, sibM, sibR, right] = await Promise.all([
      col(leftHalf(panel)), col(middlePage(panel)), col(siblingPage(panel, 'M')), col(siblingPage(panel, 'R')), col(rightBody(panel)),
    ])
    for (const w of [mid.width, right.width]) expect(Math.abs(w - left.width)).toBeLessThan(left.width * 0.08)
    expect(Math.abs(sibM.x - mid.x)).toBeLessThan(3)
    expect(Math.abs(sibM.width - mid.width)).toBeLessThan(3)
    expect(sibM.y + sibM.height).toBeLessThanOrEqual(mid.y + 2)
    expect(Math.abs(sibR.x - right.x)).toBeLessThan(3)
    expect(sibR.y + sibR.height).toBeLessThanOrEqual(right.y + 2)
    const share = sibM.height / (sibM.height + mid.height)
    expect(share).toBeGreaterThan(0.22)
    expect(share).toBeLessThan(0.42)
    // Main's page runs the whole column's height.
    expect(left.y).toBeLessThanOrEqual(sibM.y + 2)
    await page.screenshot({ path: `${process.env.WALNUT_TASK_DIR ?? '/tmp/tree-split'}/shots/three-cols.png` })
    await shot(page, 'D', panel)

    // The boxes never take the right page's composer: Esc works on the right page.
    await rightComposer(panel).focus()
    expect(await page.evaluate(() => !!document.activeElement?.closest('.tree-split-sibling'))).toBe(false)
    await page.keyboard.press('Escape')
    await expectPages(panel, ['L Main conversation', 'R 1'])
    await expect(siblingPage(panel, 'R').locator('.thread-half-name')).toHaveText('2')
    await page.keyboard.press('ControlOrMeta+BracketRight')
    await expectPages(panel, ['L Main conversation', 'M 1', 'R 1.1'])

    // A box's swap in the middle column: 2 becomes the page there (the levels
    // under 1 leave with it); swapping back goes down to 1.1 again.
    await siblingPage(panel, 'M').getByRole('button', { name: 'Swap with the page below' }).click()
    await expectPages(panel, ['L Main conversation', 'R 2'])
    await expect(siblingPage(panel, 'R').locator('.thread-half-name')).toHaveText('1')
    await siblingPage(panel, 'R').locator('.tree-sibling-knob').click()
    await expectPages(panel, ['L Main conversation', 'M 1', 'R 1.1'])
    await expect(siblingPage(panel, 'M').locator('.thread-half-name')).toHaveText('2')

    // Closing the middle column's box closes that one only; its page offers it back.
    await siblingPage(panel, 'M').getByRole('button', { name: 'Close the sibling page' }).click()
    await expect(siblingPage(panel, 'M')).toHaveCount(0)
    await expect(siblingPage(panel, 'R')).toBeVisible()
    await middlePage(panel).getByRole('button', { name: 'Show the sibling question' }).click()
    await expect(siblingPage(panel, 'M')).toBeVisible()

    // Narrow, then his width again: the pages pushed out come back.
    await page.setViewportSize({ width: 760, height: 1100 })
    await expectPages(panel, ['L 1', 'R 1.1'])
    await page.setViewportSize({ width: 1568, height: 1100 })
    await expectPages(panel, ['L Main conversation', 'M 1', 'R 1.1'])
    await expect(siblingBoxes(panel)).toHaveCount(2)

    // The x on one page of a split column closes that page only (2026-11-16, the
    // user: "only close the one I cloed, not all"): 1.1 closes, its sibling 1.2
    // is the right page at full height, the other columns stay.
    await rightHeader(panel).getByRole('button', { name: 'Close the right page' }).click()
    await expectPages(panel, ['L Main conversation', 'M 1', 'R 1.2'])
    await expect(siblingPage(panel, 'R')).toHaveCount(0)
    await expect(siblingPage(panel, 'M')).toBeVisible()
    await expect(rightHeader(panel).getByRole('button', { name: 'Show the sibling question' })).toBeVisible()
    // His case: Main beside 2 with 1 above it; closing 2 leaves 1 there, Main stays.
    await openQuestion(panel, SPLIT_TITLES.Q2)
    await expectPages(panel, ['L Main conversation', 'R 2'])
    await expect(siblingPage(panel, 'R').locator('.thread-half-where')).toHaveText(/^Previous/)
    await rightHeader(panel).getByRole('button', { name: 'Close the right page' }).click()
    await expectPages(panel, ['L Main conversation', 'R 1'])
    await expect(siblingPage(panel, 'R')).toHaveCount(0)
    await expect(rightComposer(panel)).toBeVisible()
    await shot(page, 'D-half-closed', panel)
  })

  test('a notice in the corner as the sheet opens takes no page away', async ({ page }) => {
    // 2026-11-09, CI: a notice in the stack when the column went full screen left Tree Mode with
    // the 1037px column's two pages in the 1107px sheet. A pending approval card, for this page
    // only, is in the stack here; the sheet's width alone picks its pages.
    const now = Date.now()
    await page.route(/\/api\/v1\/approvals(\?|$)/, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      await route.fulfill({ json: { keys: [], approvals: [{
        id: 'apr-pw-tree-split-corner', what: 'Corner notice for the split', digest: '0'.repeat(64), mode: 'tap',
        requester: { host: 'pw-host', local: true, cwd: '/work/site', command: 'release.sh', identity: 'none' },
        createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 30 * 60_000).toISOString(), status: 'pending',
      }] } })
    })
    const panel = await openSheet(page)
    await expect(page.getByTestId('approval-card')).toHaveCount(1, { timeout: 15_000 })
    // The card sits at the bottom left, clear of the question list's icon at the top of the right page.
    await openQuestion(panel, SPLIT_TITLES.Q111)
    await expectPages(panel, ['L 1', 'M 1.1', 'R 1.1.1'])
  })

  test('the path bar never takes Cmd+[ outside Tree Mode, and a column shows as many pages as fit', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await page.waitForLoadState('networkidle')
    const panel = await openThreadsSession(page, SPLIT_SESSION, SPLIT_TASK, SPLIT_READY, { view: 'stack', pages: 'room' })
    await openQuestion(panel, SPLIT_TITLES.Q11)
    // A normal session column: three pages from a 960px chat, two from 600px, else one, with the path bar.
    await expect(bar(panel)).toBeVisible()
    // Measured the way the split measures it (useTreeSplit): the chat column, or the panel where
    // the column has no box (`display: contents`: only a board card's inset panel today; the
    // column of a normal panel is a box in every state. 2026-11-10 CI, when it was not: a column
    // under 900px beside a parallel test's columns threw on a null box). The width and the pages
    // are read together until they agree, so a column that
    // opens beside this one while the split settles is counted.
    const fitNow = () => panel.evaluate((p) => {
      const w = p.querySelector('.session-panel-chat-col')?.getBoundingClientRect().width || p.getBoundingClientRect().width
      return w >= 960 ? 3 : w >= 600 ? 2 : 1
    })
    let fit = 0
    await expect.poll(async () => {
      fit = await fitNow()
      return `${(await pagesOnScreen(panel)).length || 1} of ${fit}`
    }).toMatch(/^(\d) of \1$/)
    // The platform's own chord only (Cmd on a Mac, Ctrl elsewhere): a press of
    // both is no pair chord on any platform.
    const chord = () => page.evaluate(() => {
      const mac = /mac|iphone|ipad/i.test(navigator.platform)
      const ev = new KeyboardEvent('keydown', { key: '[', code: 'BracketLeft', ctrlKey: !mac, metaKey: mac, bubbles: true, cancelable: true })
      window.dispatchEvent(ev)
      return ev.defaultPrevented
    })
    // Tree Mode takes it (the control): the page moves up the path.
    await mainComposer(panel).focus()
    expect(await chord()).toBe(true)
    if (fit === 1) await expect(panel.locator('.thread-stack-header .thread-stack-title')).toHaveText(SPLIT_TITLES.Q1)
    // Two pages slide one level: Main is the left page now.
    else if (fit === 2) await expect.poll(() => pagesOnScreen(panel)).toEqual(['L Main conversation', 'R 1'])
    // Three already show Main: the chord is taken and nothing moves.
    else await expect.poll(() => pagesOnScreen(panel)).toEqual(['L Main conversation', 'M 1', 'R 1.1'])
    // Conversation Mode has no path bar, and the same chord stays the browser's.
    await switchView(panel, 'linear')
    await expect(bar(panel)).toHaveCount(0)
    await mainComposer(panel).focus()
    expect(await chord()).toBe(false)
  })
})
