/**
 * The line under a passage whose question is being answered: while the answer
 * comes in, the mark's underline is a light band sweeping along the passage
 * (the working indicator's scan); when it ends, the scan goes (Conversation
 * Mode: the mark is then red until its card is opened, see
 * session-ask-mark-states.spec.ts).
 *
 * Covers, in Conversation Mode: a follow-up sent from an open card and a new
 * question sent from a draft card each give their passage a scanning line per
 * line of text, right where the underline was; the line moves (a running
 * animation, not a still gradient), stays on the text when the timeline scrolls
 * and when the card closes, holds still under reduced motion, and goes away with
 * the live mark paint once the answer lands; a reload mid-answer comes back
 * with the same passage scanning. In Tree Mode: a question answered while its parent page is on screen
 * scans in the same green as Conversation Mode (no hue per branch, 2026-11-10),
 * and follows the text when the window narrows and it rewraps. In the Files tab: the same line in
 * the markdown editor (an overlay re-placed on scroll, hidden under the toolbar
 * or out of sight) and inside the HTML preview's own document (a table cell on
 * a long page that scrolls).
 *
 * Chromium and WebKit. The tagged fixture session; the mock CLI holds a slow
 * question's first words and its result until the walk opens them (`slowAsk`,
 * gate-files.ts turnGates): a neutral mark scans only once words came in, and
 * every check of the scanning line runs before its answer may land.
 */
import { expect, type Locator, type Page } from '@playwright/test'
import { goToSessionFolder, isolateUiPrefs } from './todo-panel-helpers'
import fs from 'node:fs/promises'
import {
  centreInHistory, expectDragInViewport, humanPress, openThreadsSession, passageRects, readRecord, resetThreadsFixture,
  scrollTextIntoView, selectPassage, sessionPanel, test, currentStack,
} from './threads-helpers'
import { RELOAD_PASSAGE, RELOAD_SESSION, TAGGED_PASSAGE, TAGGED_READY, TAGGED_SESSION, TAGGED_TASK, TAGGED_TEXT } from './threads-fixture'
import { gateFiles, turnGates } from './gate-files'
import { wheelLanded } from './wheel-seen'

const MD_FILE = 'cache-design.md'
const MD_PASSAGE_FULL = 'A late flush can hide an earlier update to the same slot'
const LONG_FILE = 'cache-handbook.html'
const LONG_PASSAGE = 'The tie rule reads slot numbers only'
const gates = gateFiles(`${Date.now()}-${process.pid}`, 'mark-live')
/** A slow question: `words` lead its message; `speak` sends its first words, `done` lands its answer. */
async function slowAsk(name: string): Promise<{ words: string; speak: () => void; done: () => void }> {
  const g = await turnGates(gates, name)
  return { words: `slow:gate MOCK_SPEAK_AT:gate ${g.words}`, speak: () => g.open('speak'), done: () => g.open('done') }
}
const RELOAD_TASK = 'pw-task-threads-reload'

interface Box { left: number; right: number; top: number; bottom: number }
interface TextRect { left: number; right: number; top: number; height: number }

async function shot(page: Page, name: string, around?: TextRect): Promise<void> {
  const dir = `/tmp/thread-live/e2e/${test.info().project.name}`
  await fs.mkdir(dir, { recursive: true })
  const clip = around
    ? { x: Math.max(0, around.left - 40), y: Math.max(0, around.top - 60), width: 640, height: 160 }
    : undefined
  await page.screenshot({ path: `${dir}/${name}.png`, ...(clip ? { clip } : {}) })
}

async function boxes(lines: Locator, offset = { x: 0, y: 0 }): Promise<Box[]> {
  const raw = await lines.evaluateAll((els) => els.map((e) => {
    const r = e.getBoundingClientRect()
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
  }))
  return raw.map((b) => ({ left: b.left + offset.x, right: b.right + offset.x, top: b.top + offset.y, bottom: b.bottom + offset.y }))
}

/** Every line of the passage has a scanning line on its bottom edge, as wide as the text. */
function expectUnder(bars: Box[], rects: TextRect[]): void {
  for (const r of rects) {
    const bottom = r.top + r.height
    const bar = bars.find((b) => Math.abs((b.top + b.bottom) / 2 - bottom) <= 2.5 && b.left <= r.left + 4 && b.right >= r.right - 4)
    expect(bar, `a scanning line under the passage's line ending at y=${bottom.toFixed(1)} (bars: ${JSON.stringify(bars)})`).toBeTruthy()
    expect(bar!.bottom - bar!.top).toBeGreaterThanOrEqual(1.5)
    expect(bar!.bottom - bar!.top).toBeLessThanOrEqual(3)
  }
}

/** A running sweep: the band's position changes over time. */
/** The line's band (its ::after) sweeps: named `name`, moved by transform. */
async function expectScanning(line: Locator, name: RegExp): Promise<void> {
  expect(await line.evaluate((el) => getComputedStyle(el, '::after').animationName)).toMatch(name)
  const first = await line.evaluate((el) => getComputedStyle(el, '::after').transform)
  await expect.poll(() => line.evaluate((el) => getComputedStyle(el, '::after').transform), { timeout: 3_000 }).not.toBe(first)
}

const hasHighlight = (page: Page, name: string) => page.evaluate((n) => CSS.highlights?.has(n) ?? false, name)

test.describe('The scanning line under a passage being answered', () => {
  test.describe.configure({ mode: 'serial' })
  test.setTimeout(240_000)

  test.beforeEach(async ({ page, request }) => {
    await resetThreadsFixture(request, TAGGED_SESSION)
    // This spec's own reading places only: a file opens at the place it was last read at and holds
    // it for its first seconds (use-file-reading-place.ts), and the shared fixture's ui-prefs would
    // bring in a place another spec left for the same fixture file.
    await isolateUiPrefs(page)
  })
  test.afterEach(() => gates.release())
  test.afterAll(() => gates.clear())

  test('Conversation Mode: a follow-up and a new question each scan their passage until the answer lands', async ({ page, baseURL }) => {
    await page.setContent(`<a href="${baseURL}/">Open Walnut</a>`)
    await page.getByRole('link', { name: 'Open Walnut' }).click()
    await page.waitForLoadState('networkidle')
    await page.setViewportSize({ width: 1800, height: 800 })
    await page.addStyleTag({ content: `.main-page-session-column:has(.session-panel[data-session-id="${TAGGED_SESSION}"]) {
      flex: 0 0 1100px !important; width: 1100px !important; min-width: 1100px !important; max-width: 1100px !important; }` })
    const panel = await openThreadsSession(page, TAGGED_SESSION, TAGGED_TASK, TAGGED_READY, { view: 'linear' })
    const history = panel.locator('.session-history')
    const lines = history.locator('.thread-live-layer .thread-live-line')
    const card = panel.locator('.thread-card')
    await expect(lines).toHaveCount(0)

    // A follow-up from the question's own card (its mark opens it).
    await centreInHistory(page, panel, TAGGED_PASSAGE)
    const q1 = await passageRects(panel, TAGGED_PASSAGE)
    await page.mouse.click(q1[0].left + 8, q1[0].top + q1[0].height / 2)
    await expect(card).toBeVisible()
    const input = card.locator('.thread-card-input')
    const restart = await slowAsk('restart')
    await input.fill(`${restart.words} And after a restart?`)
    await input.press('Enter')
    restart.speak()
    await expect(card).toHaveAttribute('data-answering', 'true', { timeout: 30_000 })
    await expect(lines.first()).toBeVisible({ timeout: 10_000 })
    expectUnder(await boxes(lines), await passageRects(panel, TAGGED_PASSAGE))
    expect(await hasHighlight(page, 'thread-mark-live-neutral'), 'the live mark drops its underline').toBe(true)
    await expectScanning(lines.first(), /^thread-live-scan$/)
    await shot(page, 'timeline-followup-a', (await passageRects(panel, TAGGED_PASSAGE))[0])
    await page.waitForTimeout(500)
    await shot(page, 'timeline-followup-b', (await passageRects(panel, TAGGED_PASSAGE))[0])

    // Reduced motion: a still line, no sweep.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    expect(await lines.first().evaluate((el) => getComputedStyle(el).animationName)).toBe('none')
    await page.emulateMedia({ reducedMotion: 'no-preference' })

    // The timeline scrolls: the line rides with the text.
    await history.evaluate((el) => el.scrollBy(0, -90))
    await page.waitForTimeout(150)
    expectUnder(await boxes(lines), await passageRects(panel, TAGGED_PASSAGE))
    // The card closes: the answer is still coming, the line stays.
    await input.press('Escape')
    await expect(card).toHaveCount(0)
    await expect(lines.first()).toBeVisible()
    expectUnder(await boxes(lines), await passageRects(panel, TAGGED_PASSAGE))

    // The answer lands with the card closed: the mark is red (not read yet).
    // The question's turns stay folded to their line in the main chat
    // (utils/thread-fold.ts), so the answer is read in its card.
    restart.done()
    await expect(lines).toHaveCount(0, { timeout: 60_000 })
    await expect.poll(() => hasHighlight(page, 'thread-mark-live-neutral')).toBe(false)
    expect(await hasHighlight(page, 'thread-mark-unread-neutral')).toBe(true)
    await expect(history.locator('[data-thread-fold]').first()).toBeVisible()
    const landed = await passageRects(panel, TAGGED_PASSAGE)
    await page.mouse.click(landed[0].left + 8, landed[0].top + landed[0].height / 2)
    await expect(card.locator('.thread-card-body')).toContainText('processed your message: And after a restart?')
    await expect.poll(() => hasHighlight(page, 'thread-mark-neutral'), { message: 'opened: read' }).toBe(true)
    await card.locator('.thread-card-input').press('Escape')
    await expect(card).toHaveCount(0)

    // A new question from a draft card: the line appears once it is sent.
    await centreInHistory(page, panel, TAGGED_TEXT.aRoot)
    await selectPassage(page, panel, TAGGED_TEXT.aRoot)
    await page.locator('[data-testid="quote-pin-pill"] [data-testid="quote-ask-btn"]').click()
    await expect(card).toHaveAttribute('data-draft', 'true')
    await expect(lines, 'a draft is not being answered').toHaveCount(0)
    const copy = await slowAsk('copy')
    await card.locator('.thread-card-input').fill(`${copy.words} Which copy is that?`)
    await card.locator('.thread-card-input').press('Enter')
    copy.speak()
    await expect(card).toHaveAttribute('data-answering', 'true', { timeout: 30_000 })
    await expect(lines.first()).toBeVisible({ timeout: 10_000 })
    expectUnder(await boxes(lines), await passageRects(panel, TAGGED_TEXT.aRoot))
    await shot(page, 'timeline-new-question', (await passageRects(panel, TAGGED_TEXT.aRoot))[0])
    // The card (open beside the passage) shows the answer as it lands.
    copy.done()
    await expect(card.locator('.thread-card-body')).toContainText('processed your message: Which copy is that?', { timeout: 60_000 })
    await expect(lines).toHaveCount(0, { timeout: 15_000 })
  })

  test('a reload while the answer is coming: the panel comes back with the same passage scanning', async ({ page, request, baseURL }) => {
    // The session whose sends reach its transcript (the mock writes a slow
    // turn's user line when the turn starts, as the real CLI does).
    await resetThreadsFixture(request, RELOAD_SESSION)
    await page.setContent(`<a href="${baseURL}/">Open Walnut</a>`)
    await page.getByRole('link', { name: 'Open Walnut' }).click()
    await page.waitForLoadState('networkidle')
    await page.setViewportSize({ width: 1400, height: 820 })
    let panel = await openThreadsSession(page, RELOAD_SESSION, RELOAD_TASK, 'What does the reader do after a rotation?', { view: 'linear' })
    const phrase = RELOAD_PASSAGE.slice(0, 40)
    await centreInHistory(page, panel, phrase)
    await selectPassage(page, panel, phrase)
    await page.locator('[data-testid="quote-pin-pill"] [data-testid="quote-ask-btn"]').click()
    const card = panel.locator('.thread-card')
    await expect(card).toHaveAttribute('data-draft', 'true')
    const drains = await slowAsk('drains')
    await card.locator('.thread-card-input').fill(`${drains.words} What drains first?`)
    await card.locator('.thread-card-input').press('Enter')
    drains.speak()
    await expect(card).toHaveAttribute('data-answering', 'true', { timeout: 30_000 })
    const linesOf = (p: Locator) => p.locator('.session-history .thread-live-layer .thread-live-line')
    await expect(linesOf(panel).first()).toBeVisible({ timeout: 10_000 })
    // The question is on the record before the reload (the send wrote its anchor).
    await expect.poll(async () => ((await readRecord(request, RELOAD_SESSION)).threadAnchors ?? []).length).toBe(1)

    await page.reload()
    await page.waitForLoadState('networkidle')
    // The reload brings the column back by itself (its id is in the URL).
    panel = sessionPanel(page, RELOAD_SESSION)
    await expect(panel).toBeVisible({ timeout: 30_000 })
    await centreInHistory(page, panel, phrase)
    await expect(linesOf(panel).first()).toBeVisible({ timeout: 20_000 })
    const bars = await boxes(linesOf(panel))
    const rects = await passageRects(panel, phrase)
    expectUnder(bars, rects)
    // Only that passage scans (the question kept its identity across the reload).
    for (const b of bars) {
      expect(rects.some((r) => Math.abs((b.top + b.bottom) / 2 - (r.top + r.height)) <= 2.5), `a line under something else: ${JSON.stringify(b)}`).toBe(true)
    }
    await shot(page, 'reload-mid-answer', rects[0])
    drains.done()
    await expect(linesOf(panel)).toHaveCount(0, { timeout: 90_000 })
    // The question folds to its line in the main chat, also while it was
    // answered; its card shows the answer.
    const fold = panel.locator('.session-history [data-thread-fold]')
    await expect(fold).toHaveCount(1)
    await fold.locator('.thread-turn-label').click()
    await expect(panel.locator('.thread-card .thread-card-body')).toContainText('processed your message: What drains first?', { timeout: 30_000 })
  })

  test('Tree Mode: a question answered while its parent page is on screen scans in the state colour', async ({ page, baseURL }) => {
    await page.setContent(`<a href="${baseURL}/">Open Walnut</a>`)
    await page.getByRole('link', { name: 'Open Walnut' }).click()
    await page.waitForLoadState('networkidle')
    await page.setViewportSize({ width: 1400, height: 820 })
    const panel = await openThreadsSession(page, TAGGED_SESSION, TAGGED_TASK, TAGGED_READY, { view: 'stack' })
    // The panel's own page (the right one while two pages sit side by side).
    const history = panel.locator('.session-panel-body .session-history')
    const depth = (n: number) => expect(currentStack(panel)).toHaveAttribute('data-thread-depth', String(n), { timeout: 15_000 })
    await centreInHistory(page, panel, TAGGED_PASSAGE)
    const q1 = await passageRects(panel, TAGGED_PASSAGE)
    await page.mouse.click(q1[0].left + 8, q1[0].top + q1[0].height / 2)
    await depth(1)
    const box = panel.locator('.session-panel-input:not(.tree-split-input) .chat-input-textarea')
    await box.click()
    const cold = await slowAsk('cold')
    await box.fill(`${cold.words} And on a cold start?`)
    await box.press('Enter')
    cold.speak()
    await expect(box).toHaveValue('')
    await expect(history).toContainText('And on a cold start?')
    // Back on the page the passage is on, while the answer is still coming.
    await page.keyboard.press('Escape')
    await depth(0)
    await centreInHistory(page, panel, TAGGED_PASSAGE)
    const lines = history.locator('.thread-live-layer .thread-live-line')
    await expect(lines.first()).toBeVisible({ timeout: 15_000 })
    expect(await lines.first().getAttribute('data-hue'), 'no hue per branch').toBeNull()
    expect(await hasHighlight(page, 'thread-mark-live-neutral')).toBe(true)
    expectUnder(await boxes(lines), await passageRects(panel, TAGGED_PASSAGE))
    await expectScanning(lines.first(), /^thread-live-scan$/)
    await shot(page, 'tree-live', (await passageRects(panel, TAGGED_PASSAGE))[0])
    // The window narrows: the text rewraps and the line follows it (no DOM change).
    const wide = await passageRects(panel, TAGGED_PASSAGE)
    await page.setViewportSize({ width: 1100, height: 820 })
    await expect.poll(async () => JSON.stringify(await passageRects(panel, TAGGED_PASSAGE)) !== JSON.stringify(wide), { timeout: 5_000 }).toBe(true)
    await expect(async () => {
      expectUnder(await boxes(lines), await passageRects(panel, TAGGED_PASSAGE))
    }).toPass({ timeout: 5_000 })
    cold.done()
    await expect(lines).toHaveCount(0, { timeout: 60_000 })
    // Answered: the mark keeps the state paint (unread until opened, or read).
    await expect.poll(async () => await hasHighlight(page, 'thread-mark-unread-neutral') || await hasHighlight(page, 'thread-mark-neutral')).toBe(true)
  })

  test('Files tab: the markdown editor and the HTML preview scan the asked passage', async ({ page, baseURL }) => {
    await page.setContent(`<a href="${baseURL}/">Open Walnut</a>`)
    await page.getByRole('link', { name: 'Open Walnut' }).click()
    await page.waitForLoadState('networkidle')
    await page.setViewportSize({ width: 1400, height: 820 })
    const panel = await openThreadsSession(page, TAGGED_SESSION, TAGGED_TASK, TAGGED_READY, { view: 'linear' })
    await panel.getByRole('button', { name: 'Files', exact: true }).click()
    const explorer = panel.locator('.session-file-explorer')
    await expect(explorer).toBeVisible({ timeout: 10_000 })
    await goToSessionFolder(explorer)
    const openFile = async (name: string) => {
      await explorer.locator('.session-file-explorer-node', { hasText: name }).first().click()
      const view = explorer.locator('.file-content-view')
      await expect(view).toBeVisible({ timeout: 10_000 })
      return view
    }
    const textRects = (root: Locator, needle: string) => root.evaluate((el, phrase) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const at = (n as Text).data.indexOf(phrase)
        if (at === -1) continue
        const r = document.createRange()
        r.setStart(n, at)
        r.setEnd(n, at + phrase.length)
        return Array.from(r.getClientRects()).map((b) => ({ left: b.left, right: b.right, top: b.top, height: b.height }))
      }
      return []
    }, needle)
    const drag = async (rects: TextRect[]) => {
      expectDragInViewport(page, rects)
      const first = rects[0]
      const last = rects[rects.length - 1]
      await page.mouse.move(first.left + 1, first.top + first.height / 2)
      await page.mouse.down()
      await page.mouse.move((first.left + last.right) / 2, (first.top + last.top) / 2 + first.height / 2, { steps: 4 })
      await page.mouse.move(last.right - 1, last.top + last.height / 2, { steps: 4 })
      await page.mouse.up()
    }

    // ── Markdown (WYSIWYG): an overlay re-placed on scroll ──
    let view = await openFile(MD_FILE)
    const editor = view.locator('.fv-wysiwyg-editor .ProseMirror')
    await expect(editor).toContainText(MD_PASSAGE_FULL)
    // The file opens where this session's view of it was last scrolled, and this
    // test itself scrolls the passage up under the toolbar below: on its retry (CI
    // 2026-11-09) the drag landed on the toolbar, nothing was selected and Ask here
    // never came. The passage is wheeled fully into view first, below the toolbar.
    await scrollTextIntoView(page, editor, MD_PASSAGE_FULL)
    const toolbarBox = (await view.locator('.fv-html-toolbar').first().boundingBox())!
    await expect.poll(async () => (await textRects(editor, MD_PASSAGE_FULL))[0]?.top ?? 0).toBeGreaterThan(toolbarBox.y + toolbarBox.height)
    await drag(await textRects(editor, MD_PASSAGE_FULL))
    await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe(MD_PASSAGE_FULL)
    await humanPress(page, page.locator('[data-testid="bubble-ask-here"]'))
    let card = view.locator('.fv-thread-layer .thread-card')
    await expect(card).toHaveAttribute('data-draft', 'true')
    const versions = await slowAsk('versions')
    await card.locator('.thread-card-input').fill(`${versions.words} Why keep both versions?`)
    await card.locator('.thread-card-input').press('Enter')
    versions.speak()
    await expect(card).toHaveAttribute('data-answering', 'true', { timeout: 30_000 })
    // His PageDown inside the card's passage hold is his scroll, and stays: the question was just
    // read back, which starts the hold again (FileThreadLayer.tsx PIN_PASSAGE_MS), and the hold
    // heard only his wheel and press, so a key's scroll was put back (2026-12-20). His wheel then
    // brings the passage back for the steps below. Focus by script, not a click: a press would
    // end the hold before the key.
    const mdScroller = view.locator('[data-test-md-scroller]')
    const tagged = await editor.evaluate((el) => {
      let s: HTMLElement | null = el.parentElement
      while (s && !(s.scrollHeight > s.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(s).overflowY))) s = s.parentElement
      s?.setAttribute('data-test-md-scroller', '')
      return !!s
    })
    expect(tagged, 'the markdown view has a scroller').toBe(true)
    /** The reader's wheel by `dy` over the editor's text, off the card (a wheel on the card is the card's own). */
    const wheelText = async (dy: number) => {
      const at = await editor.evaluate((el) => {
        const box = el.getBoundingClientRect()
        for (let y = Math.max(box.top, 0) + 8; y < Math.min(box.bottom, innerHeight) - 8; y += 12) {
          for (let x = box.left + 8; x < box.right - 8; x += 40) {
            const hit = document.elementFromPoint(x, y)
            if (hit && el.contains(hit) && !hit.closest('.fv-thread-layer')) return { x, y }
          }
        }
        return null
      })
      expect(at, 'a point on the editor\'s text, off the card, takes the wheel').not.toBeNull()
      await page.mouse.move(at!.x, at!.y)
      expect(await wheelLanded(page, mdScroller, dy), `the editor scrolled by the wheel's ${dy}px`).toBe('moved')
    }
    const editorTop = () => mdScroller.evaluate((el) => el.scrollTop)
    /** The editor's scrollTop once three reads 100 ms apart agree (a key's scroll may animate; a put-back comes a frame after it). */
    const settledTop = async () => {
      let last = NaN
      let same = 0
      await expect.poll(async () => {
        const now = await editorTop()
        same = now === last ? same + 1 : 0
        last = now
        return same >= 2
      }, { intervals: [100], message: 'the editor stood still after the key' }).toBe(true)
      return last
    }
    const beforeKey = await editorTop()
    await editor.focus()
    await page.keyboard.press('PageDown')
    const afterKey = await settledTop()
    expect(afterKey, `his PageDown scrolled the editor and it stayed (scrollTop ${beforeKey} before it)`).toBeGreaterThan(beforeKey + 40)
    // Back to where it was by his wheel (a PageUp from the caret's new line lands elsewhere).
    await wheelText(beforeKey - afterKey)
    let lines = view.locator('.fv-live-lines .thread-live-line')
    await expect(lines.first()).toBeVisible({ timeout: 10_000 })
    expectUnder(await boxes(lines), await textRects(editor, MD_PASSAGE_FULL))
    await expectScanning(lines.first(), /^thread-live-scan$/)
    await shot(page, 'file-md', (await textRects(editor, MD_PASSAGE_FULL))[0])
    // The editor scrolls (its own scroller), by the reader's wheel: the line follows the text.
    // His wheel, not a script's scrollBy: the open card holds its passage where it sat for
    // PIN_PASSAGE_MS after each new key of it (FileThreadLayer.tsx: the question read back after
    // the send starts the hold again), and puts back any scroll but the reader's own (a wheel or
    // a press ends the hold). A scrollBy inside that hold was put back: the passage stayed at
    // y=487, or went under the toolbar and came back with its lines (main CI run 50663764314, 2026-12-20).
    await wheelText(60)
    await expect.poll(async () => {
      const bars = await boxes(lines)
      const rects = await textRects(editor, MD_PASSAGE_FULL)
      return rects.every((r) => bars.some((b) => Math.abs((b.top + b.bottom) / 2 - (r.top + r.height)) <= 2.5))
    }, { timeout: 3_000 }).toBe(true)
    // Scrolled up under the toolbar: no line drawn over it.
    const toolbar = (await view.locator('.fv-html-toolbar').first().boundingBox())!
    const upBy = await editor.evaluate((el, toolbarBottom) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!(n as Text).data.includes('A late flush')) continue
        const r = (n.parentElement as HTMLElement).getBoundingClientRect()
        return Math.ceil(r.bottom - toolbarBottom + 2)
      }
      return 0
    }, toolbar.y + toolbar.height)
    expect(upBy, 'the passage sits below the toolbar before the wheel').toBeGreaterThan(0)
    await wheelText(upBy)
    const under = await textRects(editor, MD_PASSAGE_FULL)
    expect(under.at(-1)!.top + under.at(-1)!.height, 'the passage went up under the toolbar').toBeLessThan(toolbar.y + toolbar.height)
    await expect(lines, 'no line drawn over the toolbar').toHaveCount(0, { timeout: 3_000 })
    versions.done()
    await expect(card.locator('.thread-card-body')).toContainText('processed your message', { timeout: 60_000 })
    await expect(lines).toHaveCount(0, { timeout: 15_000 })

    // ── HTML preview: its page reports the passage's rects, the overlay over it draws the lines ──
    await card.locator('.thread-card-input').press('Escape')
    view = await openFile(LONG_FILE)
    const frame = view.frameLocator('.fv-html-preview')
    await expect(frame.locator('body')).toContainText(LONG_PASSAGE, { timeout: 15_000 })
    await frame.locator('body').evaluate((el, phrase) => {
      Array.from(el.querySelectorAll('td')).find((t) => t.textContent === phrase)!.scrollIntoView({ block: 'center' })
    }, LONG_PASSAGE)
    const frameOffset = async () => {
      const b = (await view.locator('.fv-html-preview').boundingBox())!
      return { x: b.x, y: b.y }
    }
    const frameRects = async () => {
      const o = await frameOffset()
      return (await textRects(frame.locator('body'), LONG_PASSAGE)).map((r) => ({ ...r, left: r.left + o.x, right: r.right + o.x, top: r.top + o.y }))
    }
    // The cell where it rests, inside the frame's box on screen: the page and the frame may still
    // be moving (its scroll, the file view's layout), and a drag measured mid-move started rows
    // above the cell (CI 2026-11-10: the asked range was half the table, the lines drawn under
    // every row but the passage's) or on nothing (its retry: no selection, no Ask here). So the
    // drag waits for two reads that agree, and is made again until the frame holds the passage.
    const restingRects = async () => {
      let prev = ''
      let rects: TextRect[] = []
      await expect.poll(async () => {
        rects = await frameRects()
        const frameBox = (await view.locator('.fv-html-preview').boundingBox())!
        const inside = rects.length > 0 && rects.every((r) => r.top >= Math.max(frameBox.y, 0) && r.top + r.height <= Math.min(frameBox.y + frameBox.height, page.viewportSize()!.height))
        const key = JSON.stringify([rects, frameBox])
        const resting = inside && key === prev
        prev = key
        return resting
      }, { intervals: [150], timeout: 10_000 }).toBe(true)
      return rects
    }
    await expect(async () => {
      await drag(await restingRects())
      expect(await frame.locator('body').evaluate(() => window.getSelection()?.toString().trim() ?? ''), 'the drag selected the passage').toBe(LONG_PASSAGE)
      await expect(page.locator('[data-testid="file-ask-here"]')).toBeVisible({ timeout: 3_000 })
    }).toPass({ timeout: 30_000 })
    await page.locator('[data-testid="file-ask-here"]').click()
    card = view.locator('.fv-thread-layer .thread-card')
    const slot = await slowAsk('slot')
    await card.locator('.thread-card-input').fill(`${slot.words} Which slot wins?`)
    await card.locator('.thread-card-input').press('Enter')
    slot.speak()
    await expect(card).toHaveAttribute('data-answering', 'true', { timeout: 30_000 })
    lines = view.locator('.fv-live-lines .thread-live-line')
    await expect(lines.first()).toBeVisible({ timeout: 10_000 })
    expectUnder(await boxes(lines), await frameRects())
    await expectScanning(lines.first(), /^thread-live-scan$/)
    await shot(page, 'file-html-cell', (await frameRects())[0])
    // The page scrolls: the line rides with the cell. By at most what keeps the cell
    // on screen: the cell does not always sit at the frame's middle (a page near its
    // end), and a fixed 120px took it past the view's bottom, where no line is drawn
    // (CI 2026-11-09: the passage at y=845 in an 820px window).
    const frameBox = (await view.locator('.fv-html-preview').boundingBox())!
    const shownTop = Math.max(frameBox.y, 0)
    const shownBottom = Math.min(frameBox.y + frameBox.height, page.viewportSize()!.height)
    const cell = await frameRects()
    const below = Math.floor(shownBottom - Math.max(...cell.map((r) => r.top + r.height)) - 24)
    const above = Math.floor(Math.min(...cell.map((r) => r.top)) - shownTop - 24)
    // Down when there is room below, else up.
    const dy = below >= 40 ? -Math.min(120, below) : Math.min(120, above)
    expect(Math.abs(dy), `room to scroll the cell and keep it on screen (above ${above}, below ${below})`).toBeGreaterThanOrEqual(40)
    await frame.locator('body').evaluate((_, by) => window.scrollBy(0, by), dy)
    await expect(async () => {
      expectUnder(await boxes(lines), await frameRects())
    }).toPass({ timeout: 3_000 })
    slot.done()
    await expect(card.locator('.thread-card-body')).toContainText('processed your message', { timeout: 60_000 })
    await expect(lines).toHaveCount(0, { timeout: 15_000 })
    expect(await frame.locator('body').evaluate(() => (window as unknown as { CSS: { highlights?: Map<string, unknown> } }).CSS.highlights?.has('thread-mark-neutral') ?? false)).toBe(true)
  })
})
