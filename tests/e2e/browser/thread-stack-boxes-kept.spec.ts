/**
 * Turning Tree Mode on keeps the boxes of what stays on the page.
 *
 * The frame around a session's timeline (ThreadStackFrame) draws no box of its own in Conversation
 * Mode (`display: contents`) and is a box in Tree Mode. That is the shape that left parts of a page
 * without a layout box in an older Chromium when a view opened beside the chat (box-kept-helpers.ts,
 * send-key-beside-view.spec.ts): a wrapper that becomes a box above a query container. A tool call's
 * block is a query container, and the main line's blocks stay on the page when Tree Mode comes on.
 *
 * So: a session with questions and tool calls, in Conversation Mode, its turns opened so the tool
 * blocks are drawn; Tree Mode turned on by the header's pill; and every part of the chat that had a
 * box before, is still on the page and is still drawn by its style, has a box. The count of what
 * stayed (a tool block among it) is asserted too, so a change that draws the whole page anew fails
 * here by name and does not pass as "nothing lost".
 */
import { expect } from '@playwright/test'
import { boxesLost, noteBoxes } from './box-kept-helpers'
import { mainPage, modePill, openThreadsSession, resetThreadsFixture, test } from './threads-helpers'
import { QUEUED_READY, QUEUED_SESSION, QUEUED_TASK } from './threads-fixture'

test('Tree Mode turned on by the header\'s pill: what stays on the page keeps its box', async ({ page, request }) => {
  test.setTimeout(120_000)
  await resetThreadsFixture(request, QUEUED_SESSION)
  await page.goto('/')
  await page.setViewportSize({ width: 1800, height: 900 })
  const panel = await openThreadsSession(page, QUEUED_SESSION, QUEUED_TASK, QUEUED_READY, { view: 'linear' })
  await expect(modePill(panel)).toBeVisible({ timeout: 30_000 })
  const body = mainPage(panel)

  // The turns opened: a turn's steps are folded shut, and a tool block is drawn only inside an open one.
  for (const shut of [
    panel.locator('.session-history .thread-turn-head[data-folded="true"] .thread-turn-fold'),
    body.locator('[data-testid="turn-fold"]:not([data-open="true"]) > .tool-run-toggle'),
  ]) {
    for (let i = 0; i < 8 && await shut.count() > 0; i++) {
      await shut.first().scrollIntoViewIfNeeded()
      await shut.first().click()
    }
  }
  await expect(body.locator('.chat-tool-block').first()).toBeVisible()

  const noted = await noteBoxes(body)
  expect(noted.containers, 'a query container (a tool block) is drawn before Tree Mode comes on').toBeGreaterThan(0)
  await modePill(panel).click()
  await expect(body.locator('.thread-stack').first()).toBeAttached({ timeout: 15_000 })
  await expect(body.locator('.chat-tool-block').first()).toBeVisible()

  const boxes = await boxesLost(body)
  expect(boxes.kept, 'parts of the chat noted before Tree Mode are still on the page').toBeGreaterThan(0)
  expect(boxes.containersKept, 'a tool block noted before Tree Mode is still on the page').toBeGreaterThan(0)
  expect(boxes.lost, 'parts of the chat drawn by their style with no box once Tree Mode is on').toEqual([])
})
