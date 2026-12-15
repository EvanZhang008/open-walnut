/**
 * Questions about a passage of a FILE in the Files tab: the comment card beside
 * the passage, the same card the conversation uses.
 *
 * Covers: in the markdown preview (the WYSIWYG editor) the bubble menu's `Ask
 * here` opens a draft card beside the selection, its send numbers the question,
 * puts an anchor with a `file:` parent on the record and lands the reply in the
 * card; the asked passage is marked and a click on it reopens the card; the
 * sidebar row opens the Files tab on that file with the card beside the passage;
 * the inline `Ask` on a hovered block asks about the whole block; the main
 * composer with the question as its target replies into the card and the main
 * conversation stays a plain chat; Tree Mode names the file on the question's
 * page; the HTML preview (an iframe) offers the two-action pill and the card
 * follows its passage there too.
 *
 * Chromium and WebKit. The fixture files live in the thread sessions' cwd
 * (test-server.ts: cache-design.md, cache-report.html).
 */
import { expect, type Locator, type Page } from '@playwright/test'
import fs from 'node:fs/promises'
import {
  expectDragInViewport, humanPress, modePill, nextQuestionNumber, openThreadsSession, readRecord, resetThreadsFixture,
  scrollTextIntoView, switchView, unfoldQuestions, test,
} from './threads-helpers'
import { TAGGED_READY, TAGGED_SESSION, TAGGED_TASK } from './threads-fixture'
import { isolateUiPrefsContext } from './status-section-helpers'
import { openSessionFile } from './todo-panel-helpers'

const MD_FILE = 'cache-design.md'
const HTML_FILE = 'cache-report.html'
const MD_PASSAGE = 'A late flush can hide an'
const MD_PASSAGE_FULL = 'A late flush can hide an earlier update to the same slot'
const MD_BLOCK = 'Orphaned ledger rows stay until the next compaction'
const HTML_PASSAGE = 'The p99 rose to 180 ms on Thursday'
const LONG_FILE = 'cache-handbook.html'
const LONG_PASSAGE = 'The tie rule reads slot numbers only'

async function shot(page: Page, name: string): Promise<void> {
  const dir = `/tmp/thread-choices/e2e/${test.info().project.name}`
  await fs.mkdir(dir, { recursive: true })
  await page.screenshot({ path: `${dir}/${name}.png` })
}

async function openSession(page: Page, baseURL: string | undefined): Promise<Locator> {
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.setContent(`<a href="${baseURL}/">Open Walnut</a>`)
  await page.getByRole('link', { name: 'Open Walnut' }).click()
  await page.waitForLoadState('networkidle')
  return openThreadsSession(page, TAGGED_SESSION, TAGGED_TASK, TAGGED_READY, { view: 'linear' })
}

const fileCard = (view: Locator) => view.locator('.fv-thread-layer .thread-card')
const fileRail = (view: Locator) => view.locator('[data-testid="file-question-rail"]')

/** Viewport rects of `needle` inside the view's HTML frame (top-document coordinates). */
async function frameTextRects(view: Locator, needle: string) {
  const frameBox = (await view.locator('.fv-html-preview').boundingBox())!
  const rects = await view.frameLocator('.fv-html-preview').locator('body').evaluate((el, phrase) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const at = (n as Text).data.indexOf(phrase)
      if (at === -1) continue
      const r = document.createRange()
      r.setStart(n, at)
      r.setEnd(n, at + phrase.length)
      return Array.from(r.getClientRects()).map((b) => ({ left: b.left, right: b.right, top: b.top, height: b.height }))
    }
    return null
  }, needle)
  expect(rects, `"${needle}" is not in the frame`).not.toBeNull()
  return rects!.map((b) => ({ ...b, left: b.left + frameBox.x, right: b.right + frameBox.x, top: b.top + frameBox.y }))
}

/**
 * Scroll the view's HTML page to `needle` the way a reader does: the wheel over the page, until
 * the passage sits in the middle half of the frame and holds still. A script's scroll is not the
 * reader's: a page that put its place back keeps going back to it for its first 5 s unless the
 * reader turns the wheel, presses a key or the pointer (preview-dom-state-script.ts, CHASE_MS).
 * A test earlier in the worker that left this file elsewhere is that place, and the built app
 * gets here inside those 5 s (2026-12-15: the passage sat 2000px below the view at the drag).
 */
async function wheelFrameTo(page: Page, view: Locator, needle: string): Promise<void> {
  let last = Number.NaN
  let still = 0
  for (let i = 0; i < 60 && still < 3; i++) {
    // Read again each turn: a wheel the page cannot take any further scrolls the pane around it.
    const fb = (await view.locator('.fv-html-preview').boundingBox())!
    const vh = page.viewportSize()!.height
    const top = Math.max(fb.y, 0)
    const mid = (top + Math.min(fb.y + fb.height, vh)) / 2
    await page.mouse.move(fb.x + fb.width / 2, mid)
    const q = (await frameTextRects(view, needle))[0]
    const off = q.top + q.height / 2 - mid
    if (Math.abs(off) < (Math.min(fb.y + fb.height, vh) - top) / 4) still = Math.abs(q.top - last) < 1 ? still + 1 : 0
    else {
      still = 0
      await page.mouse.wheel(0, Math.max(-1200, Math.min(1200, Math.round(off))))
    }
    last = q.top
    await page.waitForTimeout(100)
  }
  expect(still, `"${needle}" holds still in the middle of the page's view`).toBeGreaterThanOrEqual(3)
}

/** Viewport rects of `needle` inside `root` (the top document). */
async function textRects(root: Locator, needle: string) {
  const rects = await root.evaluate((el, phrase) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const at = (n as Text).data.indexOf(phrase)
      if (at === -1) continue
      const r = document.createRange()
      r.setStart(n, at)
      r.setEnd(n, at + phrase.length)
      return Array.from(r.getClientRects()).map((b) => ({ left: b.left, right: b.right, top: b.top, height: b.height }))
    }
    return null
  }, needle)
  expect(rects, `"${needle}" is not rendered`).not.toBeNull()
  return rects!
}

async function dragSelect(page: Page, rects: Array<{ left: number; right: number; top: number; height: number }>) {
  expectDragInViewport(page, rects)
  const first = rects[0]
  const last = rects[rects.length - 1]
  await page.mouse.move(first.left + 1, first.top + first.height / 2)
  await page.mouse.down()
  await page.mouse.move((first.left + last.right) / 2, (first.top + last.top) / 2 + first.height / 2, { steps: 4 })
  await page.mouse.move(last.right - 1, last.top + last.height / 2, { steps: 4 })
  await page.mouse.up()
}

test.describe('Questions about a file passage (Files tab)', () => {
  test.describe.configure({ mode: 'serial' })
  test.setTimeout(240_000)

  test.beforeEach(async ({ request, context }) => {
    await resetThreadsFixture(request, TAGGED_SESSION)
    // The file's reading place is a synced pref: through the shared fixture server the
    // next test (a repeat, a retry) opened the long page where this one left it, and the
    // page's restore then pulled it off the passage the test had just scrolled to
    // (2026-11-12: after one failure, every later repeat missed its Ask here).
    await isolateUiPrefsContext(context)
  })

  test('Ask here on a selection in the markdown preview: a draft card beside the passage, numbered by its send, the reply inside', async ({ page, request, baseURL }) => {
    const panel = await openSession(page, baseURL)
    const next = await nextQuestionNumber(request, TAGGED_SESSION)
    const view = await openSessionFile(panel, MD_FILE)
    const editor = view.locator('.fv-wysiwyg-editor .ProseMirror')
    await expect(editor).toContainText(MD_PASSAGE_FULL)
    await expect(view.locator('.fv-thread-layer')).toHaveCount(1)

    // No question about this file yet: no rail.
    await expect(fileRail(view)).toHaveCount(0)
    await scrollTextIntoView(page, editor, MD_PASSAGE_FULL)
    const rects = await textRects(editor, MD_PASSAGE_FULL)
    await dragSelect(page, rects)
    await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe(MD_PASSAGE_FULL)
    const askHere = page.locator('[data-testid="bubble-ask-here"]')
    await expect(askHere).toBeVisible()
    await expect(page.locator('[data-testid="bubble-ask-quote"]')).toHaveText('Quote in chat')
    // mousedown is the bubble's trigger (it keeps the selection alive).
    await humanPress(page, askHere)

    const card = fileCard(view)
    await expect(card).toBeVisible()
    await expect(card).toHaveAttribute('data-draft', 'true')
    await expect(card.locator('.thread-card-title')).toHaveText('New question')
    const input = card.locator('.thread-card-input')
    await expect(input).toBeFocused()
    // Beside the passage: below its last line, inside the file view.
    const passage = (await textRects(editor, MD_PASSAGE_FULL)).at(-1)!
    const cb = (await card.boundingBox())!
    const vb = (await view.boundingBox())!
    expect(cb.y).toBeGreaterThanOrEqual(passage.top + passage.height - 1)
    expect(cb.y - (passage.top + passage.height)).toBeLessThan(40)
    expect(cb.x).toBeGreaterThanOrEqual(vb.x)
    expect(cb.x + cb.width).toBeLessThanOrEqual(vb.x + vb.width + 1)
    // The rail appears with the draft: one dashed mark, under the document bar at the left edge.
    const rail = fileRail(view)
    await expect(rail.locator('.thread-map-mark')).toHaveCount(1)
    await expect(rail.locator('.thread-map-mark')).toHaveAttribute('data-kind', 'pending')
    const rb = (await rail.boundingBox())!
    const tb = (await view.locator('.fv-doc-bar').first().boundingBox())!
    expect(rb.y).toBeGreaterThanOrEqual(tb.y + tb.height)
    expect(rb.y - (tb.y + tb.height)).toBeLessThan(12)
    expect(rb.x - vb.x).toBeLessThan(10)
    await shot(page, 'file-q-draft')

    await input.fill('Why keep both versions until compaction?')
    await input.press('Enter')
    await expect(card).not.toHaveAttribute('data-draft', 'true', { timeout: 30_000 })
    await expect(card.locator('.thread-card-head .thread-map-num')).toHaveText(String(next))
    // The question as typed: no file line, no quote block.
    await expect(card.locator('.thread-card-q').first()).toHaveText('Why keep both versions until compaction?')
    await expect(card.locator('.thread-card-body')).toContainText('processed your message', { timeout: 60_000 })
    expect(await card.locator('.thread-card-body').innerText()).not.toMatch(/\[Q\s?\d+\]|About `/)
    await expect(input).toHaveAttribute('placeholder', /Reply in/)
    // The record: an anchor whose parent names the file, and a numbered meta entry.
    const rec = await readRecord(request, TAGGED_SESSION)
    const anchor = (rec.threadAnchors as Array<{ msgId: string; parent: string; quote?: { exact: string } }>)
      .find((a) => a.parent.startsWith('file:') && a.parent.endsWith(`/${MD_FILE}`))
    expect(anchor, 'a file anchor on the record').toBeTruthy()
    expect(anchor!.quote?.exact).toContain(MD_PASSAGE)
    expect(rec.threadMeta!.find((m) => m.headId === anchor!.msgId)?.seq).toBe(next)
    // The sidebar lists it (a rail of marks: the chat column beside the Files tab
    // is narrow); the bubble names the file by its path from the session's cwd.
    await expect(panel.locator('.thread-map [data-kind="thread"]')).toHaveCount(3)
    // The session rail's marks sit close together (10px pitch, not 14).
    const markBox = (await panel.locator('.thread-map .thread-map-mark').first().boundingBox())!
    expect(markBox.height).toBeLessThanOrEqual(10.5)
    // The file's rail: the question's mark is now a solid, current one.
    await expect(rail.locator('.thread-map-mark')).toHaveCount(1)
    await expect(rail.locator('.thread-map-mark')).toHaveAttribute('data-kind', 'thread')
    await expect(rail.locator('.thread-map-mark')).toHaveAttribute('data-current', 'true')
    // Conversation Mode folds the question to one line even while it is the
    // target (2026-10-23).
    const head = panel.locator('.session-history .thread-turn-head')
      .filter({ has: page.locator('.thread-map-num', { hasText: new RegExp(`^${next}$`) }) })
    await expect(head).toHaveCount(1)
    await expect(head).toHaveAttribute('data-folded', 'true')
    await expect(head.locator('.thread-map-num')).toHaveText(String(next))
    await shot(page, 'file-q-answered')

    // Esc closes; the folded line's chevron shows the bubble. Its file line rides the
    // send for the model and is folded under one closed marker (2026-11-16, the user:
    // "this should be hidden, collapse by default can open to see"); opened, it names
    // the file by its path from the session's cwd (a press in the chat would close an open card).
    await input.press('Escape')
    await expect(card).toHaveCount(0)
    await head.locator('.thread-turn-fold').click()
    const framing = panel.locator('.session-history .session-msg--threaded [data-testid="injected-banner"][data-banner-name="Sent with"]')
    await expect(framing).toHaveCount(1)
    await expect(framing.locator('.tool-run-label')).toHaveText('About a passage of a file')
    await expect(panel.locator('.session-history .session-msg--threaded').filter({ hasText: `About ${MD_FILE}:` })).toHaveCount(0)
    await framing.locator('.tool-run-toggle').click()
    const asked = framing.locator('[data-testid="injected-banner-body"]')
    await expect(asked).toContainText(`About ${MD_FILE}:`)
    await expect(asked).not.toContainText('/projects/editor-fixture/')
    await framing.locator('.tool-run-toggle').click()
    await head.locator('.thread-turn-fold').click()
    await expect(head).toHaveAttribute('data-folded', 'true')
    // The passage is marked and a click on it reopens the card.
    expect(await page.evaluate(() => CSS.highlights?.has('thread-mark-neutral') ?? false), 'the passage wears a mark').toBe(true)
    const r = (await textRects(editor, MD_PASSAGE_FULL))[0]
    await page.mouse.click(r.left + 8, r.top + r.height / 2)
    await expect(card).toBeVisible()
    await expect(card.locator('.thread-card-head .thread-map-num')).toHaveText(String(next))

    // The rail's list: a hover or a focus opens nothing (2026-10-23: nothing
    // pops up unless clicked); a click names the question; its row opens the card.
    await input.press('Escape')
    await expect(card).toHaveCount(0)
    const list = rail.locator('.thread-map-overlay')
    await rail.locator('.thread-map-rail').hover()
    await page.waitForTimeout(400)
    await expect(list).toHaveCount(0)
    await rail.locator('.thread-map-rail').focus()
    await page.waitForTimeout(400)
    await expect(list).toHaveCount(0)
    await rail.locator('.thread-map-rail').click()
    await expect(list).toBeVisible()
    await expect(list.locator('.thread-map-title')).toHaveText('In this file')
    await expect(list.locator('.thread-map-row')).toHaveCount(1)
    await expect(list.locator('.thread-map-row .thread-map-num')).toHaveText(String(next))
    await shot(page, 'file-q-rail-list')
    await list.locator('.thread-map-row').click()
    await expect(list).toHaveCount(0)
    await expect(card).toBeVisible()
    await expect(card.locator('.thread-card-head .thread-map-num')).toHaveText(String(next))
  })

  test('a sidebar row opens the Files tab on the file with the card beside the passage; Quote in chat targets it; × is plain chat', async ({ page, request, baseURL }) => {
    const panel = await openSession(page, baseURL)
    const next = await nextQuestionNumber(request, TAGGED_SESSION)
    const view = await openSessionFile(panel, MD_FILE)
    const editor = view.locator('.fv-wysiwyg-editor .ProseMirror')
    await scrollTextIntoView(page, editor, MD_PASSAGE_FULL)
    await dragSelect(page, await textRects(editor, MD_PASSAGE_FULL))
    await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe(MD_PASSAGE_FULL)
    await humanPress(page, page.locator('[data-testid="bubble-ask-here"]'))
    const card = fileCard(view)
    await card.locator('.thread-card-input').fill('Is the ledger bounded?')
    await card.locator('.thread-card-input').press('Enter')
    await expect(card.locator('.thread-card-head .thread-map-num')).toHaveText(String(next), { timeout: 30_000 })
    await expect(card.locator('.thread-card-body')).toContainText('processed your message', { timeout: 60_000 })

    // Asking never quotes the question into the composer (2026-10-27); the
    // card's Quote in chat does, and survives closing the Files tab.
    const composer = panel.locator('.chat-input-textarea').first()
    await expect(composer).not.toHaveAttribute('placeholder', /Reply in/)
    await card.getByRole('button', { name: 'Quote in chat' }).click()
    await expect(card).toHaveCount(0)
    await panel.getByRole('button', { name: 'Files', exact: true }).click()
    await expect(panel.locator('.session-file-explorer')).toHaveCount(0)
    await expect(composer).toHaveAttribute('placeholder', /Reply in/)
    // A send from the main composer goes INTO the question (prefix routing).
    await composer.fill('Follow-up from the main composer')
    await composer.press('Enter')
    await expect(composer).toHaveValue('')
    // In Conversation Mode the question is one folded line in the main chat, the
    // target included (2026-10-23): its turns show once it is unfolded.
    await unfoldQuestions(panel)
    await expect(panel.locator('.session-history')).toContainText('Follow-up from the main composer', { timeout: 30_000 })

    // × on the chip: no target, a plain chat placeholder.
    await panel.locator('[data-testid="composer-thread-target-clear"]').click()
    await expect(composer).not.toHaveAttribute('placeholder', /Reply in/)

    // The sidebar row of the file question: the Files tab opens on the file,
    // the card sits beside the passage, with the follow-up in it.
    const fileRow = panel.locator('.thread-map .thread-map-row[data-kind="thread"]').nth(2)
    await fileRow.click()
    const view2 = panel.locator('.session-file-explorer .file-content-view')
    await expect(view2).toBeVisible({ timeout: 15_000 })
    await expect(view2.locator('.fv-wysiwyg-editor .ProseMirror')).toContainText(MD_PASSAGE_FULL, { timeout: 15_000 })
    const card2 = fileCard(view2)
    await expect(card2).toBeVisible({ timeout: 15_000 })
    await expect(card2.locator('.thread-card-head .thread-map-num')).toHaveText(String(next))
    await expect(card2.locator('.thread-card-body')).toContainText('Follow-up from the main composer')
    await expect(fileRail(view2).locator('.thread-map-mark[data-current="true"]')).toHaveCount(1)
    const passage = (await textRects(view2.locator('.fv-wysiwyg-editor .ProseMirror'), MD_PASSAGE_FULL)).at(-1)!
    const cb = (await card2.boundingBox())!
    expect(cb.y).toBeGreaterThanOrEqual(passage.top + passage.height - 1)
    expect(cb.y - (passage.top + passage.height)).toBeLessThan(40)
    await shot(page, 'file-q-from-sidebar')

    // The question's turn rule in the timeline is the question too, the same as
    // its label: from another file, the Files tab goes to its file with the card
    // beside the passage (it used to open the file with no card).
    await card2.locator('.thread-card-input').press('Escape')
    await expect(card2).toHaveCount(0)
    const other = await openSessionFile(panel, HTML_FILE)
    await expect(other.frameLocator('.fv-html-preview').locator('body')).toContainText(HTML_PASSAGE, { timeout: 15_000 })
    const bar = panel.locator('.session-history .session-msg--threaded', { hasText: 'Is the ledger bounded?' }).first()
    await bar.scrollIntoViewIfNeeded()
    await page.waitForTimeout(200)
    const bb = (await bar.boundingBox())!
    await page.mouse.click(bb.x + 1, bb.y + Math.min(bb.height / 2, 20))
    const view3 = panel.locator('.session-file-explorer .file-content-view')
    await expect(view3.locator('.fv-wysiwyg-editor .ProseMirror')).toContainText(MD_PASSAGE_FULL, { timeout: 15_000 })
    const card3 = fileCard(view3)
    await expect(card3).toBeVisible({ timeout: 15_000 })
    await expect(card3.locator('.thread-card-head .thread-map-num')).toHaveText(String(next))
  })

  test('the inline Ask on a hovered block asks about the whole block; Tree Mode names the file on the page', async ({ page, request, baseURL }) => {
    const panel = await openSession(page, baseURL)
    const next = await nextQuestionNumber(request, TAGGED_SESSION)
    const view = await openSessionFile(panel, MD_FILE)
    const editor = view.locator('.fv-wysiwyg-editor .ProseMirror')
    // The block sits below the first screen of the file.
    await editor.locator('p', { hasText: MD_BLOCK }).scrollIntoViewIfNeeded()
    const r = (await textRects(editor, MD_BLOCK))[0]
    await page.mouse.move(r.left + 20, r.top + r.height / 2, { steps: 3 })
    const askBlock = view.locator('.fv-ask-block')
    await expect(askBlock).toBeVisible()
    await askBlock.click()
    const card = fileCard(view)
    await expect(card).toHaveAttribute('data-draft', 'true')
    await card.locator('.thread-card-input').fill('When does compaction run?')
    await card.locator('.thread-card-input').press('Enter')
    await expect(card.locator('.thread-card-head .thread-map-num')).toHaveText(String(next), { timeout: 30_000 })
    const rec = await readRecord(request, TAGGED_SESSION)
    const anchors = rec.threadAnchors as Array<{ parent: string; quote?: { exact: string } }>
    const mine = anchors.find((a) => a.quote?.exact.startsWith(MD_BLOCK))
    expect(mine, 'the block is the quote').toBeTruthy()
    expect(mine!.quote!.exact).toContain('never runs while a flush is in progress')

    // Tree Mode: the question is a page whose head names the file.
    await switchView(panel, 'stack')
    await expect(modePill(panel)).toHaveAttribute('data-view-mode', 'stack')
    await expect(panel.locator('.thread-quote-from-title')).toHaveText(MD_FILE)
    await expect(panel.locator('.session-history .thread-card')).toHaveCount(0)
    await switchView(panel, 'linear')
  })

  test('the HTML preview: a selection inside the frame gets the two-action pill, Ask here opens the card over the passage', async ({ page, request, baseURL }) => {
    const panel = await openSession(page, baseURL)
    const next = await nextQuestionNumber(request, TAGGED_SESSION)
    const view = await openSessionFile(panel, HTML_FILE)
    const frame = view.frameLocator('.fv-html-preview')
    await expect(frame.locator('body')).toContainText(HTML_PASSAGE, { timeout: 15_000 })
    /** Viewport rects of the passage: the frame's own rects plus the frame's offset. */
    const passageRects = async () => {
      const frameBox = (await view.locator('.fv-html-preview').boundingBox())!
      const rects = await frame.locator('body').evaluate((el, phrase) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const at = (n as Text).data.indexOf(phrase)
          if (at === -1) continue
          const r = document.createRange()
          r.setStart(n, at)
          r.setEnd(n, at + phrase.length)
          return Array.from(r.getClientRects()).map((b) => ({ left: b.left, right: b.right, top: b.top, height: b.height }))
        }
        return null
      }, HTML_PASSAGE)
      expect(rects).not.toBeNull()
      return rects!.map((b) => ({ ...b, left: b.left + frameBox.x, right: b.right + frameBox.x, top: b.top + frameBox.y }))
    }
    const shifted = await passageRects()
    await dragSelect(page, shifted)
    const pill = page.locator('[data-testid="file-ask-pill"]')
    await expect(pill).toBeVisible()
    await expect(pill.locator('[data-testid="file-ask-quote"]')).toHaveText('Quote in chat')
    // Every painted frame from the press on: the page reports where the passage
    // is a moment after the card asks (its own origin), and the card waits for
    // it unseen. It showed at the top first and then moved, 300px (2026-11-09).
    await page.evaluate(() => {
      const out: Array<{ top: number; seen: boolean }> = []
      ;(window as unknown as { __cardFrames: typeof out }).__cardFrames = out
      const t0 = performance.now()
      const tick = () => {
        const el = document.querySelector<HTMLElement>('.fv-thread-layer > .thread-card')
        if (el) out.push({ top: el.getBoundingClientRect().top, seen: getComputedStyle(el).opacity !== '0' })
        if (performance.now() - t0 < 4_000) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    await pill.locator('[data-testid="file-ask-here"]').click()
    const card = fileCard(view)
    await expect(card).toHaveAttribute('data-draft', 'true')
    const last = shifted.at(-1)!
    await page.waitForTimeout(2_000)
    const frames = await page.evaluate(() => (window as unknown as { __cardFrames: Array<{ top: number; seen: boolean }> }).__cardFrames)
    const seen = frames.filter((f) => f.seen)
    expect(seen.length, 'the card shows within 2s').toBeGreaterThan(0)
    for (const f of seen) {
      expect(f.top, 'the card shows under its passage from its first painted frame').toBeGreaterThanOrEqual(last.top + last.height - 1)
      expect(f.top - (last.top + last.height)).toBeLessThan(40)
    }
    await card.locator('.thread-card-input').fill('What caused the Thursday spike?')
    await card.locator('.thread-card-input').press('Enter')
    await expect(card.locator('.thread-card-head .thread-map-num')).toHaveText(String(next), { timeout: 30_000 })
    await expect(card.locator('.thread-card-body')).toContainText('processed your message', { timeout: 60_000 })
    // The frame's own document wears the mark; a click on the passage reopens the card.
    await card.locator('.thread-card-input').press('Escape')
    await expect(card).toHaveCount(0)
    expect(await frame.locator('body').evaluate(() => (window as unknown as { CSS: { highlights?: Map<string, unknown> } }).CSS.highlights?.has('thread-mark-neutral') ?? false)).toBe(true)
    // Measured again: a banner above the panel (the fixture CLI exits after its
    // turn, which the server reports) can have moved the frame since the drag.
    const again = (await passageRects())[0]
    await page.mouse.click(again.left + 8, again.top + again.height / 2)
    await expect(card).toBeVisible()
    await expect(card.locator('.thread-card-head .thread-map-num')).toHaveText(String(next))
    // The rail sits over the frame too, and its row reaches the card.
    await card.locator('.thread-card-input').press('Escape')
    await expect(card).toHaveCount(0)
    const rail = fileRail(view)
    await expect(rail.locator('.thread-map-mark')).toHaveCount(1)
    // Under the toolbar even here: the preview is a block taller than its pane,
    // whose scroll (the card's own scroll-into-view) moves the sticky toolbar
    // against the view. The first build pinned the rail to the view's top and
    // the toolbar slid over it.
    await expect.poll(async () => {
      const rb = (await rail.boundingBox())!
      const tb = (await view.locator('.fv-doc-bar').first().boundingBox())!
      return rb.y - (tb.y + tb.height)
    }).toBeGreaterThanOrEqual(0)
    await rail.locator('.thread-map-rail').click()
    await rail.locator('.thread-map-overlay .thread-map-row').click()
    await expect(card).toBeVisible()
    // Opaque from its first frame (it slides in, never fades from 0: WebKit under
    // load renders a frame every ~300ms, and a fade left it at 0 here). The wait
    // is for the shot of the settled card over the frame.
    await page.waitForTimeout(300)
    // Shown once its page has said where the passage is (unseen until then).
    await expect.poll(() => card.evaluate((el) => el.parentElement!.hasAttribute('data-card-measure'))).toBe(false)
    const opaque = await card.evaluate((el) => {
      const cs = getComputedStyle(el)
      return { opacity: cs.opacity, bg: cs.backgroundColor, z: getComputedStyle(el.parentElement!).zIndex }
    })
    expect(opaque.opacity).toBe('1')
    expect(opaque.bg).not.toMatch(/rgba\(\d+, \d+, \d+, 0\)|transparent/)
    await shot(page, 'file-q-html')
  })

  test('an Ask here closed with nothing written leaves no card, no mark and no rail', async ({ page, baseURL }) => {
    const panel = await openSession(page, baseURL)
    const view = await openSessionFile(panel, MD_FILE)
    const editor = view.locator('.fv-wysiwyg-editor .ProseMirror')
    await expect(editor).toContainText(MD_PASSAGE_FULL)
    await expect(view.locator('.fv-thread-layer')).toHaveCount(1)
    await expect(fileRail(view)).toHaveCount(0)
    const askOnce = async () => {
      const askHere = page.locator('[data-testid="bubble-ask-here"]')
      // Measured on each try: a banner from the previous test's turn can move the
      // panel between the measure and the drag (seen once at load ~15). The view
      // reopens at the scroll an earlier test left, and rects of text off screen
      // still measure: bring the passage into view first.
      await expect(async () => {
        await scrollTextIntoView(page, editor, MD_PASSAGE_FULL)
        await dragSelect(page, await textRects(editor, MD_PASSAGE_FULL))
        await expect(askHere).toBeVisible({ timeout: 3_000 })
      }).toPass({ timeout: 30_000 })
      await humanPress(page, askHere)
      await expect(fileCard(view)).toHaveAttribute('data-draft', 'true')
      await expect(fileRail(view).locator('.thread-map-mark[data-kind="pending"]')).toHaveCount(1)
    }
    const nothingLeft = async () => {
      await expect(fileCard(view)).toHaveCount(0)
      await expect(fileRail(view)).toHaveCount(0)
      await expect(panel.locator('.thread-map .thread-map-row[data-kind="draft"], .thread-map .thread-map-row[data-kind="pending"]')).toHaveCount(0)
      await expect(panel.locator('[data-testid="composer-thread-target"]')).toHaveCount(0)
    }
    await askOnce()
    await fileCard(view).locator('.thread-card-input').press('Escape')
    await nothingLeft()
    await askOnce()
    await fileCard(view).locator('.thread-card-close').click()
    await nothingLeft()
    // Another file takes the view while the Ask is open: it goes too.
    await askOnce()
    await openSessionFile(panel, HTML_FILE)
    await expect(view.frameLocator('.fv-html-preview').locator('body')).toContainText(HTML_PASSAGE, { timeout: 15_000 })
    await nothingLeft()
  })

  test('a long HTML page keeps the place being read when the view changes width', async ({ page, browserName, baseURL }) => {
    const panel = await openSession(page, baseURL)
    const view = await openSessionFile(panel, LONG_FILE)
    const frame = view.frameLocator('.fv-html-preview')
    await expect(frame.locator('body')).toContainText(LONG_PASSAGE, { timeout: 15_000 })
    await wheelFrameTo(page, view, LONG_PASSAGE)
    // The page at rest: its report of the place is what the console then keeps (a size change
    // while a scroll has not come to rest keeps nothing, preview-bridge-script.ts).
    await expect.poll(() => page.evaluate((name) => Object.entries(JSON.parse(localStorage.getItem('open-walnut-file-view-scroll') ?? '{}') as Record<string, { top: number }>)
      .find(([k]) => k.endsWith(`/${name}`))?.[1].top ?? 0, LONG_FILE)).toBeGreaterThan(5000)
    const at = async () => Math.round((await frameTextRects(view, LONG_PASSAGE))[0].top)
    const before = await at()
    // The chat's column opening beside the files took 80px from the view and gave it
    // back: WebKit kept the page's scrollY, so the reflowed page showed text about 2000px
    // further on, and an open card docked at the top, away from its passage (2026-11-12).
    // The page's bridge keeps the line at the view's middle in place there; Chromium's own
    // scroll anchoring keeps a line of its choosing (about 200px off here), which the bridge
    // leaves alone.
    // The kept line is the view's middle, not this passage: the text between them reflows too,
    // so the passage may move by a line or two (50px in 1 of 9 runs). Unkept, it moved ~2000px.
    const near = browserName === 'webkit' ? 120 : 240
    for (const width of ['calc(100% - 80px)', '']) {
      await view.locator('.fv-html-preview').evaluate((el, w) => { (el as HTMLElement).style.width = w }, width)
      await page.waitForTimeout(400)
      expect(Math.abs(await at() - before), `the passage stays on screen where it was (width ${width || 'back'})`).toBeLessThan(near)
    }
    // Scrolled to the top, and the width changes before the page has reported that scroll
    // (a resize runs before the frame's scroll events): the page stays at its top, never
    // taken back down to the place it left (2026-11-12, under load).
    await view.locator('.fv-html-preview').evaluate((el) => {
      (el as HTMLIFrameElement).contentWindow!.postMessage({ walnutPreview: 1, type: 'scroll-to', top: 0 }, '*')
      ;(el as HTMLElement).style.width = 'calc(100% - 80px)'
    })
    await page.waitForTimeout(400)
    expect(await frame.locator('body').evaluate(() => Math.round(scrollY)), 'the page stays at its top').toBeLessThan(5)
  })

  test('a long HTML page: a question reopened from the rail after scrolling away brings its passage back, card beside it', async ({ page, baseURL }) => {
    const panel = await openSession(page, baseURL)
    const view = await openSessionFile(panel, LONG_FILE)
    const frame = view.frameLocator('.fv-html-preview')
    await expect(frame.locator('body')).toContainText(LONG_PASSAGE, { timeout: 15_000 })
    await wheelFrameTo(page, view, LONG_PASSAGE)
    await dragSelect(page, await frameTextRects(view, LONG_PASSAGE))
    await page.locator('[data-testid="file-ask-here"]').click()
    const card = fileCard(view)
    await card.locator('.thread-card-input').fill('Which slot wins?')
    await card.locator('.thread-card-input').press('Enter')
    await expect(card.locator('.thread-card-body')).toContainText('processed your message', { timeout: 60_000 })
    await card.locator('.thread-card-input').press('Escape')
    await expect(card).toHaveCount(0)
    // Away to the top of the page, then the rail's row.
    await frame.locator('body').evaluate(() => window.scrollTo(0, 0))
    await page.waitForTimeout(300)
    const vb = (await view.boundingBox())!
    expect((await frameTextRects(view, LONG_PASSAGE))[0].top, 'scrolled away').toBeGreaterThan(vb.y + vb.height)
    const rail = fileRail(view)
    // The rail keeps its place under the toolbar in the very event the pane around the
    // view scrolls in, not a frame later: its open list had moved 43px under the pointer
    // between a press on a row and its release, which went to the page under it, and the
    // row never opened (2026-12-15). Read in the pane's own scroll listener, which runs
    // after the layer's (a capture listener on the document).
    const paneScroll = await view.evaluate((el) => new Promise<{ scrolled: number; moved: number }>((resolve) => {
      const pane = el.closest('.session-file-explorer-preview') as HTMLElement
      const chip = el.querySelector('.fv-file-rail') as HTMLElement
      const from = pane.scrollTop
      const room = pane.scrollHeight - pane.clientHeight
      if (room < 1) { resolve({ scrolled: 0, moved: 0 }); return }
      const before = chip.getBoundingClientRect().top
      pane.addEventListener('scroll', () => {
        resolve({ scrolled: pane.scrollTop - from, moved: chip.getBoundingClientRect().top - before })
        pane.scrollTop = from
      }, { once: true })
      pane.scrollTop = from > 0 ? 0 : Math.min(40, room)
    }))
    expect(Math.abs(paneScroll.scrolled), 'the pane around the view scrolls').toBeGreaterThan(0)
    expect(Math.abs(paneScroll.moved), `the rail stays put as the pane scrolls ${paneScroll.scrolled}px`).toBeLessThan(1)
    await rail.locator('.thread-map-rail').click()
    await rail.locator('.thread-map-overlay .thread-map-row').click()
    await expect(card).toBeVisible()
    // The passage is on screen again and the card sits just below it, not
    // docked at an edge over whatever was showing.
    const onScreen = async () => {
      const box = (await view.boundingBox())!
      const q = (await frameTextRects(view, LONG_PASSAGE))[0]
      return q.top > box.y && q.top + q.height < box.y + box.height
    }
    await expect.poll(onScreen, { timeout: 5_000 }).toBe(true)
    // Shown only once it is beside the passage: never at the place from before
    // the page's scroll (2026-11-09: shown there, then moved 80px up).
    await expect.poll(() => card.evaluate((el) => el.parentElement!.hasAttribute('data-card-measure')), { timeout: 400 }).toBe(false)
    // Beside it: under its last line, or over its first when the view leaves
    // too little room under it (placeFileCard). The passage sits near the end
    // of the page, which the page cannot scroll past to center it; how near the
    // view's foot depends on the view's width (fullscreen widens the sheet while
    // the chat's review column is open), so either side happens.
    const rects = await frameTextRects(view, LONG_PASSAGE)
    const p = rects.at(-1)!
    const pTop = rects[0].top
    const cb = (await card.boundingBox())!
    const cardAbove = cb.y + cb.height <= pTop + 1
    if (cardAbove) {
      expect(pTop - (cb.y + cb.height), `card over the passage, foot ${Math.round(cb.y + cb.height)}, passage top ${Math.round(pTop)}`).toBeLessThan(40)
    } else {
      expect(cb.y, `card under the passage's bottom ${Math.round(p.top + p.height)}`).toBeGreaterThanOrEqual(p.top + p.height - 1)
      expect(cb.y - (p.top + p.height)).toBeLessThan(40)
    }
    await shot(page, 'file-q-long-reopen')
    // Twice in a row: the same question, after scrolling away again.
    await card.locator('.thread-card-input').press('Escape')
    await frame.locator('body').evaluate(() => window.scrollTo(0, 0))
    await page.waitForTimeout(300)
    await rail.locator('.thread-map-rail').click()
    await rail.locator('.thread-map-overlay .thread-map-row').click()
    await expect.poll(onScreen, { timeout: 5_000 }).toBe(true)
    // Shown beside the passage soon after the page's report, not left waiting
    // unseen at the top until its wait runs out (2026-11-10: up to 600ms more,
    // read here as a card at the top of the view).
    await expect.poll(() => card.evaluate((el) => el.parentElement!.hasAttribute('data-card-measure')), { timeout: 400 }).toBe(false)

    // ⤢ grows the card where it is: the same edge at the passage (its top under
    // it, or its foot over it), as wide as the view allows (placeFileCard: up to
    // 960px, a gap of 8px each side), inside the view; Esc brings it back to its
    // size. The view's width is the layout's: fullscreen keeps side margins and
    // the chat pane sits beside the files, so the grown width is read from the
    // layer, never a fixed gain. A view no wider than the card offers no ⤢ (the
    // card fits the view, placeFileCard 2026-11-08), so the window widens first:
    // the file then has room for the card to grow into.
    await page.setViewportSize({ width: 1720, height: 820 })
    await expect.poll(onScreen, { timeout: 5_000 }).toBe(true)
    await expect(card).toBeVisible()
    await page.waitForTimeout(300)
    const small = (await card.boundingBox())!
    // Its edge's distance to the passage, read with the passage as it is then: a column
    // opening beside the files can still narrow the view meanwhile, which moves both.
    const passage = async () => {
      const r = await frameTextRects(view, LONG_PASSAGE)
      return { top: r[0].top, bottom: r.at(-1)!.top + r.at(-1)!.height }
    }
    const p0 = await passage()
    const overIt = small.y + small.height <= p0.top + 1
    const gapOf = (b: { y: number; height: number }, p: { top: number; bottom: number }) => overIt ? p.top - (b.y + b.height) : b.y - p.bottom
    // Read from the layer as it is when the card has grown: the view can still settle its width
    // after the reopen (1 of 6 Linux WebKit runs, 2026-11-12: measured 80px wider before the click
    // than the layer the grown card was then placed in).
    const wide = async () => {
      const layer = (await view.locator('.fv-thread-layer').boundingBox())!
      return Math.round(Math.max(small.width, Math.min(960, layer.width - 16)))
    }
    await card.locator('.thread-card-expand').click()
    await expect(card).toHaveAttribute('data-expanded', 'true')
    await expect.poll(async () => Math.abs((await card.boundingBox())!.width - await wide())).toBeLessThanOrEqual(1)
    await page.waitForTimeout(300)
    const big = (await card.boundingBox())!
    expect(Math.abs(gapOf(big, await passage()) - gapOf(small, p0)), overIt ? 'its foot stays over the passage' : 'its top stays under the passage').toBeLessThan(2)
    const vb2 = (await view.boundingBox())!
    expect(big.x).toBeGreaterThanOrEqual(vb2.x)
    expect(big.x + big.width).toBeLessThanOrEqual(vb2.x + vb2.width + 1)
    await shot(page, 'file-q-long-expanded')
    await card.locator('.thread-card-input').press('Escape')
    await expect(card).not.toHaveAttribute('data-expanded', 'true')
    await expect.poll(async () => Math.round((await card.boundingBox())!.width)).toBe(Math.round(small.width))

    // Esc from inside the page (a click gave the frame focus) reaches the panel:
    // with the card closed, fullscreen ends.
    await card.locator('.thread-card-input').press('Escape')
    await expect(card).toHaveCount(0)
    if (!(await panel.evaluate((el) => el.classList.contains('open-walnut-fullscreen')))) {
      await panel.getByRole('button', { name: 'Expand session to full screen' }).click()
    }
    await expect(panel).toHaveClass(/open-walnut-fullscreen/)
    await frame.locator('td', { hasText: /^slot 66$/ }).click()
    expect(await frame.locator('body').evaluate(() => document.hasFocus())).toBe(true)
    await page.keyboard.press('Escape')
    await expect(panel).not.toHaveClass(/open-walnut-fullscreen/)
  })
})
