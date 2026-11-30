/**
 * A question option an agent marked "(Recommended)" shows its words without the mark and
 * "Recommended" at the row's right end, as the phone and the Threads card show it; the answer
 * sent back is still the label as the agent wrote it (2026-11-26).
 *
 * Two of the web's question renderers: the session's question card (PromptCards) and the
 * notification center's answer form (PermissionAnswerForm). The prompt is dispatched on the
 * page's own socket and the feed is served by a route stub, so nothing reaches a real session.
 */
import { expect, test, type Locator, type Page, type Route } from '@playwright/test'
import fs from 'node:fs/promises'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pausePageClock } from './page-clock'
import { pixelContrast } from './pixel-contrast'

const SID = 'pw-option-rec-session'
const TASK_ID = 'pw-task-option-rec'
const SHOTS = `${process.env.WALNUT_TASK_DIR ?? '/tmp'}/shots/option-recommended`

test.use({ viewport: { width: 1512, height: 945 } })

const QUESTIONS = [{
  question: 'Which database should the inventory service use?', header: 'Store', multiSelect: false,
  options: [
    { label: 'Postgres (Recommended)', description: 'A server, already run for orders' },
    { label: 'SQLite', description: 'One file beside the service' },
  ],
}]
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString()

async function shot(target: Locator, name: string): Promise<void> {
  await fs.mkdir(SHOTS, { recursive: true })
  await target.screenshot({ path: `${SHOTS}/${name}.png` })
}

/** The mark CSS draws after the label, or '' when there is none. */
const markOf = (label: Locator) => label.evaluate((el) => getComputedStyle(el, '::after').content.replace(/^"|"$/g, ''))

async function captureSocket(page: Page): Promise<void> {
  await page.addInitScript(() => {
    try { localStorage.setItem('open-walnut-home-chat-visible', 'false') } catch { /* storage off */ }
    const Original = window.WebSocket
    class Captured extends Original {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols)
        const holder = window as unknown as { __promptWs?: WebSocket }
        if (new URL(String(url), location.href).pathname === '/ws' && !holder.__promptWs) holder.__promptWs = this
      }
    }
    for (const key of Object.getOwnPropertyNames(Original)) {
      if (key === 'prototype' || key === 'length' || key === 'name') continue
      try { (Captured as unknown as Record<string, unknown>)[key] = (Original as unknown as Record<string, unknown>)[key] } catch { /* read-only */ }
    }
    window.WebSocket = Captured as typeof WebSocket
  })
}

/** A session panel with a stubbed session, its own socket captured; returns the answers it posts. */
async function openSession(page: Page): Promise<{ panel: Locator; bodies: Record<string, unknown>[] }> {
  await isolateUiPrefs(page)
  await captureSocket(page)
  await page.route(`**/api/sessions/${SID}`, (route: Route) => route.fulfill({
    json: {
      session: {
        claudeSessionId: SID, taskId: TASK_ID, project: 'Walnut', process_status: 'running', mode: 'default',
        startedAt: iso(600_000), lastActiveAt: iso(2000), messageCount: 2, title: 'Inventory store',
      },
      pendingPermissions: [],
    },
  }))
  const messages = [
    { role: 'user', text: 'Pick a store for the inventory service.', timestamp: iso(60_000), msgId: 'u-1' },
    { role: 'assistant', text: 'I have two candidates; one question first.', timestamp: iso(59_000), msgId: 'a-1' },
  ]
  await page.route(`**/api/sessions/${SID}/history**`, (route: Route) => route.fulfill({ json: { messages, cursor: messages.length, delta: false } }))
  const bodies: Record<string, unknown>[] = []
  await page.route(`**/api/sessions/${SID}/permission`, async (route: Route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>
    bodies.push(body)
    await route.fulfill({ json: { status: 'resolved', requestId: body.requestId, allow: true } })
  })
  await page.goto(`/?s1=${SID}`)
  const panel = page.locator(`.session-panel[data-session-id="${SID}"]`).first()
  await expect(panel.locator('[data-message-id="a-1"]')).toBeAttached({ timeout: 30_000 })
  return { panel, bodies }
}

async function prompt(page: Page, data: Record<string, unknown>): Promise<void> {
  await page.evaluate((d) => {
    const ws = (window as unknown as { __promptWs?: WebSocket }).__promptWs
    if (!ws) throw new Error('socket not captured')
    ws.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'event', name: 'session:permission-request', data: d, seq: Date.now() }) }))
  }, { sessionId: SID, taskId: TASK_ID, ...data })
}

const fillOf = (el: Locator) => el.evaluate((e) => getComputedStyle(e).backgroundColor)
/** The family's primary key fill on this page, from a probe key. */
const primaryFill = (page: Page) => page.evaluate(() => {
  const probe = document.createElement('button')
  probe.className = 'btn btn-primary'
  probe.style.cssText = 'position:absolute;visibility:hidden'
  document.body.appendChild(probe)
  const c = getComputedStyle(probe).backgroundColor
  probe.remove()
  return c
})

test('the session question card shows the recommended option without "(Recommended)", marked at the right and filled', async ({ page }) => {
  const { panel, bodies } = await openSession(page)
  await prompt(page, { requestId: 'req-option-rec', toolName: 'AskUserQuestion', input: { questions: QUESTIONS } })

  const card = panel.locator('.ask-user-question-card')
  await expect(card).toBeVisible()
  await shot(page.locator('body'), 'session-card-window')
  await shot(card, 'session-card')
  const best = card.locator('.qp-option').first()
  await expect(best).not.toContainText('(Recommended)')
  await expect(best.locator('.option-label')).toHaveText('Postgres')
  expect(await markOf(best.locator('.option-label'))).toBe('Recommended')
  expect(await markOf(card.locator('.qp-option').nth(1).locator('.option-label'))).not.toBe('Recommended')
  // The mark sits at the row's right end, past the words.
  const [row, label] = await Promise.all([best.boundingBox(), best.locator('.option-label').boundingBox()])
  expect(label!.x + label!.width).toBeGreaterThan(row!.x + row!.width - 30)
  // It stands out in the main colour before any pick; the other row does not.
  expect(await fillOf(best)).toBe(await primaryFill(page))
  expect(await fillOf(card.locator('.qp-option').nth(1))).not.toBe(await primaryFill(page))

  // Another row picked: the recommended one gives up its fill (its mark stays), so the pick reads strongest.
  await card.locator('.qp-option').nth(1).click()
  expect(await fillOf(best)).not.toBe(await primaryFill(page))
  expect(await markOf(best.locator('.option-label'))).toBe('Recommended')
  await best.click()
  await page.mouse.move(0, 0) // off the row: its hover fill is darker
  expect(await fillOf(best)).toBe(await primaryFill(page))
  await card.getByRole('button', { name: /^Submit/ }).click()
  await expect.poll(() => bodies.length).toBe(1)
  expect(bodies[0]).toMatchObject({ requestId: 'req-option-rec', allow: true, answers: { [QUESTIONS[0]!.question]: 'Postgres (Recommended)' } })
})

/** A choice's look as drawn, with the off look's tokens resolved in the same page. */
const choiceLook = (el: Locator) => el.evaluate((e) => {
  const probe = document.createElement('span')
  probe.style.color = 'var(--btn-off-text)'
  probe.style.backgroundColor = 'var(--btn-off-fill)'
  e.parentElement!.append(probe)
  const off = { color: getComputedStyle(probe).color, fill: getComputedStyle(probe).backgroundColor }
  probe.remove()
  const cs = getComputedStyle(e)
  const label = e.querySelector('.option-label')
  const mark = label ? getComputedStyle(label, '::after') : null
  let chain = 1
  for (let n: Element | null = e; n; n = n.parentElement) chain *= Number(getComputedStyle(n).opacity)
  return { color: cs.color, fill: cs.backgroundColor, shadow: cs.boxShadow, cursor: cs.cursor, chain, markColor: mark?.color ?? '', markOpacity: mark?.opacity ?? '', off }
})
const settled = (el: Locator) => el.evaluate((e) => Promise.all(e.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => undefined))))

// 2026-11-29 review: while the card is locked its choices still looked pressable: the others tinted
// under the pointer and a picked recommended one stayed solid blue. Locked, every choice reads off at
// full strength, nothing lights under the pointer, the picked one keeps a neutral ring on the off grey;
// only Submit says it works (busy, its blue). A failed send unlocks it.
// The card is locked only on a phone (useArmAfterAppear): its first half second, and the beat an
// answer shows as sent before it settles; on a desktop it settles to "Answered" the moment it is sent.
// The page's clock is paused for that beat, so it holds while it is measured.
test.describe('locked, at a phone width', () => {
  test.use({ viewport: { width: 390, height: 844 } })
  for (const pick of ['recommended', 'other'] as const) {
    test(`while it sends (${pick} picked): no choice looks pressable, Submit is busy in its blue; a failure unlocks it`, async ({ page }) => {
      await page.clock.install()
      const { panel } = await openSession(page)
      let fail = true
      await page.route(`**/api/sessions/${SID}/permission`, async (route: Route) => {
        if (fail) await route.fulfill({ status: 500, json: { error: 'the agent could not take it' } })
        else await route.fulfill({ json: { status: 'resolved', requestId: 'req-option-lock', allow: true } })
      })
      await prompt(page, { requestId: 'req-option-lock', toolName: 'AskUserQuestion', input: { questions: QUESTIONS } })
      const card = panel.locator('.ask-user-question-card')
      await expect(card).toBeVisible()
      const best = card.locator('.qp-option').first()
      const other = card.locator('.qp-option').nth(1)
      const [picked, unpicked] = pick === 'recommended' ? [best, other] : [other, best]
      // Armed once it has settled in; then the pick holds.
      await expect(best).toBeEnabled()
      await picked.click()
      await expect(picked).toHaveClass(/qp-option-selected/)
      const submit = card.getByRole('button', { name: /^Submit|^Sending/ })
      await expect(submit).toBeEnabled()
      await page.mouse.move(0, 0)
      await settled(card)
      const rest = await choiceLook(picked)

      // The send fails: the card comes back as it was, the pick kept, and its choices take a tap again.
      await submit.click()
      await expect(submit).toHaveText('Submit')
      await expect(best).toBeEnabled()
      await expect(picked).toHaveClass(/qp-option-selected/)
      await page.mouse.move(0, 0)
      await settled(card)
      const back = await choiceLook(picked)
      expect(back.color).toBe(rest.color)
      expect(back.fill).toBe(rest.fill)

      // Sent: the beat it shows as sent, held on a paused clock.
      fail = false
      await pausePageClock(page, { leadMs: 20 })
      await submit.click()
      await expect(submit).toHaveText('Sending...')
      await expect(submit).toHaveAttribute('aria-busy', 'true')
      await expect(best).toBeDisabled()
      await page.mouse.move(0, 0)
      await settled(card)
      expect(await fillOf(submit), 'Submit is busy, not off: its blue').toBe(await primaryFill(page))
      const p = await choiceLook(picked)
      expect(p.color, 'the picked one: the off words').toBe(p.off.color)
      expect(p.fill, 'the picked one: the off grey, never the main colour').toBe(p.off.fill)
      expect(p.shadow, 'the picked one: a neutral ring').toContain(p.off.color)
      expect(p.chain).toBe(1)
      const u = await choiceLook(unpicked)
      expect(u.color, 'the other one: the off words').toBe(u.off.color)
      expect(u.fill).not.toBe(await primaryFill(page))
      expect(u.cursor).toBe('default')
      expect(u.chain).toBe(1)
      const rec = await choiceLook(best)
      expect(rec.markColor, '"Recommended" in the off words').toBe(rec.off.color)
      expect(rec.markOpacity).toBe('1')
      // As the screen paints them, the locked words still read (4.5:1).
      for (const [what, row] of [['picked', picked], ['other', unpicked]] as const) {
        const c = await pixelContrast(row.locator('.option-label'))
        expect(c.ratio, `${what}: ${c.words} on ${c.fill}`).toBeGreaterThanOrEqual(4.5)
      }
      await shot(card, `session-card-locked-${pick}`)
      // Under the pointer nothing lights up.
      await unpicked.hover({ force: true })
      await settled(card)
      const under = await choiceLook(unpicked)
      expect(under.fill).toBe(u.fill)
      expect(under.color).toBe(u.color)
      // The beat ends: the card settles to its answer.
      await page.clock.resume()
      await expect(panel.locator('.ask-user-answer-line')).toContainText(pick === 'recommended' ? 'Postgres' : 'SQLite')
    })
  }
})

test('the notification center answer form shows the same mark, and answers with the label as written', async ({ page }) => {
  await isolateUiPrefs(page)
  const t = Date.now()
  const feed = [{
    id: 'nfc-option-rec', kind: 'permission', severity: 'warning', title: 'AskUserQuestion', body: QUESTIONS[0]!.question,
    timestamp: t - 5_000, read: false, dedupKey: 'perm:pw-option-rec', requestId: 'pw-option-rec',
    toolName: 'AskUserQuestion', sessionId: SID, input: { questions: QUESTIONS },
    host: 'nfc-host', sessionTitle: 'PW option rec session', project: 'Walnut',
  }]
  await page.routeWebSocket(/\/ws(?:\?|$)/, (ws) => { const server = ws.connectToServer(); server.onMessage((m) => { if (!String(m).includes('notification:')) ws.send(m) }) })
  await page.route('**/api/notifications', (route) => route.fulfill({ json: { feed, unreadCount: 1 } }))
  await page.route('**/api/notifications/mark-read', (route) => route.fulfill({ json: { unreadCount: 0 } }))
  let submitted: Record<string, unknown> | undefined
  await page.route(`**/api/sessions/${SID}/permission`, async (route) => {
    submitted = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({ json: { status: 'resolved', requestId: 'pw-option-rec', allow: true } })
  })
  await page.goto('/')
  await expect(page.locator('.main-page')).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Notifications' }).click()
  const panel = page.locator('.notification-panel')
  const opts = panel.locator('.nfc-answer-opt')
  await expect(opts).toHaveCount(2)
  await shot(page.locator('body'), 'notification-window')
  await shot(panel, 'notification-panel')
  await expect(opts.first()).not.toContainText('(Recommended)')
  await expect(opts.first().locator('.option-label')).toHaveText('Postgres')
  expect(await markOf(opts.first().locator('.option-label'))).toBe('Recommended')
  expect(await fillOf(opts.first())).toBe(await primaryFill(page))
  expect(await fillOf(opts.nth(1))).not.toBe(await primaryFill(page))
  await opts.first().click()
  await panel.getByRole('button', { name: 'Submit' }).click()
  await expect.poll(() => submitted).toMatchObject({ allow: true, answers: { [QUESTIONS[0]!.question]: 'Postgres (Recommended)' } })
})

const RULE_CHOICES = [
  { optionId: 'allow_once', kind: 'allow_once', name: 'Allow once' },
  { optionId: 'allow_session', kind: 'allow_always', name: 'Allow for this session', detail: 'Bash(npm test:*)' },
  { optionId: 'reject_once', kind: 'reject_once', name: 'Deny', takesNote: true },
]

/** Each choice row's box, its words' box and its number key's top (null without one). */
const rowBoxes = (rows: Locator) => rows.evaluateAll((els) => els.map((el) => {
  const r = el.getBoundingClientRect()
  const w = el.querySelector('.permission-choice-text, .permission-choice-label')!.getBoundingClientRect()
  const k = el.querySelector('.prompt-key')?.getBoundingClientRect()
  const label = el.querySelector('.permission-choice-label')!.getBoundingClientRect()
  return { top: r.top, bottom: r.bottom, wordsTop: w.top, wordsBottom: w.bottom, labelTop: label.top, keyTop: k ? k.top : null }
}))

/** The words sit in the row's middle, and a number key on the first line of the words. */
async function expectWordsCentred(rows: Locator, what: string): Promise<void> {
  for (const [i, b] of (await rowBoxes(rows)).entries()) {
    const above = b.wordsTop - b.top
    const below = b.bottom - b.wordsBottom
    expect(Math.abs(above - below), `${what} row ${i + 1}: words ${above.toFixed(1)} px under the top, ${below.toFixed(1)} px over the bottom`).toBeLessThanOrEqual(3)
    if (b.keyTop !== null) expect(Math.abs(b.keyTop - b.labelTop), `${what} row ${i + 1}: the key is on the words' first line`).toBeLessThanOrEqual(4)
  }
}

test.describe('at a phone width', () => {
  test.use({ viewport: { width: 390, height: 844 } })
  test("a rules list's one-line choices keep their words in the middle of the 44 px row", async ({ page }) => {
    const { panel } = await openSession(page)
    await prompt(page, { requestId: 'req-rules-phone', toolName: 'Bash', input: { command: 'npm test', description: 'Run the tests' }, reason: 'This command requires approval', acpOptions: RULE_CHOICES })
    const card = panel.locator('.permission-request-card[data-request-id="req-rules-phone"]')
    await expect(card).toBeVisible()
    await card.scrollIntoViewIfNeeded()
    await shot(card, 'rules-card-390')
    const rows = card.locator('.permission-request-choice')
    await expect(rows).toHaveCount(3)
    await expectWordsCentred(rows, '390')
  })
})

test("a Claude prompt's list that names rules still fills its main action, Allow once", async ({ page }) => {
  const { panel } = await openSession(page)
  await prompt(page, {
    requestId: 'req-rules', toolName: 'Bash', input: { command: 'npm test', description: 'Run the tests' }, reason: 'This command requires approval',
    acpOptions: [
      { optionId: 'allow_once', kind: 'allow_once', name: 'Allow once' },
      { optionId: 'allow_session', kind: 'allow_always', name: 'Allow for this session', detail: 'Bash(npm test:*)' },
      { optionId: 'reject_once', kind: 'reject_once', name: 'Deny', takesNote: true },
    ],
  })
  const card = panel.locator('.permission-request-card[data-request-id="req-rules"]')
  await expect(card).toBeVisible()
  await shot(card, 'rules-card')
  const rows = card.locator('.permission-request-choice')
  await expect(rows).toHaveCount(3)
  await expect(card.locator('.permission-request-choice.btn-primary')).toHaveCount(1)
  await expect(rows.first()).toHaveClass(/btn-primary/)
  expect(await fillOf(rows.first())).toBe(await primaryFill(page))
  expect(await fillOf(rows.nth(1))).not.toBe(await primaryFill(page))
  // Its words read on the fill, not in the text colour.
  expect(await rows.first().locator('.permission-choice-label').evaluate((e) => getComputedStyle(e).color)).toBe(await rows.first().evaluate((e) => getComputedStyle(e).color))
  await expectWordsCentred(rows, '1512')
})

/** The gap above and below the words of each row, read from the text itself. */
const textGaps = (rows: Locator) => rows.evaluateAll((els) => els.map((el) => {
  const r = el.getBoundingClientRect()
  const range = document.createRange()
  range.selectNodeContents(el)
  const rects = [...range.getClientRects()].filter((x) => x.height > 0 && x.width > 0)
  return { above: Math.min(...rects.map((x) => x.top)) - r.top, below: r.bottom - Math.max(...rects.map((x) => x.bottom)) }
}))

test("the notification center's rules list keeps each choice's words in its middle", async ({ page }) => {
  await isolateUiPrefs(page)
  const feed = [{
    id: 'nfc-rules-mid', kind: 'permission', severity: 'warning', title: 'Bash', body: 'npm test',
    timestamp: Date.now() - 5_000, read: false, dedupKey: 'perm:pw-rules-mid', requestId: 'pw-rules-mid',
    toolName: 'Bash', sessionId: SID, input: { command: 'npm test' }, acpOptions: RULE_CHOICES,
    host: 'nfc-host', sessionTitle: 'PW option rec session', project: 'Walnut',
  }]
  await page.routeWebSocket(/\/ws(?:\?|$)/, (ws) => { const server = ws.connectToServer(); server.onMessage((m) => { if (!String(m).includes('notification:')) ws.send(m) }) })
  await page.route('**/api/notifications', (route) => route.fulfill({ json: { feed, unreadCount: 1 } }))
  await page.route('**/api/notifications/mark-read', (route) => route.fulfill({ json: { unreadCount: 0 } }))
  await page.goto('/')
  await expect(page.locator('.main-page')).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Notifications' }).click()
  const panel = page.locator('.notification-panel')
  const rows = panel.locator('.notification-perm-btn')
  await expect(rows).toHaveCount(3)
  await shot(panel, 'notification-rules')
  for (const [i, g] of (await textGaps(rows)).entries()) {
    expect(Math.abs(g.above - g.below), `panel row ${i + 1}: words ${g.above.toFixed(1)} px under the top, ${g.below.toFixed(1)} px over the bottom`).toBeLessThanOrEqual(2)
  }
})

/**
 * Each kind of recommended row, drawn by the page's own CSS at the width of the Home rail's ask
 * card (174 px, 2026-11-26: a short label was squeezed into four lines beside its mark): the words
 * keep the row's width (at most two lines) and the mark is not beside a column of them.
 */
test('a narrow recommended row keeps its words whole and puts the mark under them', async ({ page }) => {
  await isolateUiPrefs(page)
  await page.goto('/')
  await expect(page.locator('.main-page')).toBeVisible({ timeout: 30_000 })
  const label = 'Renewed it on the dev box'
  const rows = await page.evaluate((words) => {
    const host = document.createElement('div')
    host.id = 'pw-narrow-rows'
    host.style.cssText = 'position:fixed;left:0;top:0;width:174px;padding:8px;display:flex;flex-direction:column;gap:8px;z-index:99999;background:var(--bg)'
    host.innerHTML = `
      <div class="ask-card"><div class="ask-card-answer"><div class="org-answer-options" style="display:flex;flex-wrap:wrap">
        <button type="button" class="btn btn-sm btn-primary" data-recommended="true" data-kind="ask-card">${words}</button></div></div></div>
      <div class="org-answer-options" style="display:flex;flex-wrap:wrap">
        <button type="button" class="btn btn-sm btn-primary" data-recommended="true" data-kind="inline" style="width:100%">${words}</button></div>
      <div class="qp-options"><button type="button" class="qp-option" data-recommended="true" data-kind="qp" style="width:100%">
        <span class="option-label" data-recommended="true">${words}</span></button></div>
      <div class="nfc-answer-opts nfc-answer-opts--rows"><button type="button" class="nfc-answer-opt" data-recommended="true" data-kind="nfc">
        <span class="option-label" data-recommended="true">${words}</span></button></div>`
    document.body.appendChild(host)
    const out = [...host.querySelectorAll<HTMLElement>('[data-kind]')].map((b) => {
      const textNode = [...b.querySelectorAll('*'), b].flatMap((n) => [...n.childNodes]).find((c) => c.nodeType === 3 && c.textContent!.trim())!
      const range = document.createRange()
      range.selectNodeContents(textNode)
      const tops = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top)))
      return { kind: b.dataset.kind!, lines: tops.size, width: Math.round(b.getBoundingClientRect().width) }
    })
    return out
  }, label)
  await shot(page.locator('#pw-narrow-rows'), `narrow-rows${process.env.SHOT_TAG ?? ''}`)
  await page.evaluate(() => document.getElementById('pw-narrow-rows')?.remove())
  expect(rows).toHaveLength(4)
  for (const r of rows) expect(r.lines, `${r.kind} row (${r.width} px): "${label}" in ${r.lines} lines`).toBeLessThanOrEqual(2)
})
