/**
 * What the specs of the card that says voice is on share (voice-elsewhere.spec.ts,
 * voice-elsewhere-covers.spec.ts): the mocked session with voice conversation open in it, the
 * card's two faces, and where a press would land.
 *
 * The fakes are the voice specs' own (voice-conversation-helpers.ts): the synthetic mic, the
 * mocked speech routes and the mock session, so nothing reaches a real speech engine. A PW_VIDEO
 * run holds each step for a moment, so the clip can be read; any other run does not wait.
 */
import { expect, type Locator, type Page } from '@playwright/test'
import { pendingApproval } from './corner-stack-room'
import { withCssColor } from './css-color'
import { seedColumnsOnce } from './draft-helpers'
import { injectEvent, MOCK_SESSION_ID, waitForStream, waitForWs } from './mock-session-harness'
import { setup } from './voice-conversation-helpers'

export const TITLE = 'Fix the login redirect'
/** A second session of the fixture, in the column beside. */
export const BESIDE = 'pw-changes-session'
export const SHOTS = 'test-results/voice-elsewhere-shots'

// Where a step shows that nothing changed, it lets the page draw a number of frames (framesDrawn: about 60 a
// second on an idle machine), never a fixed time: the card's own looks ride the page's frames and its second clock.
export const beat = (page: Page, ms = 1_000) => (process.env.PW_VIDEO ? page.waitForTimeout(ms) : Promise.resolve())
export const columnOf = (page: Page) => page.locator(`.main-page-session-column .session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
export const besideOf = (page: Page) => page.locator(`.main-page-session-column .session-panel[data-session-id="${BESIDE}"]`)
export const card = (page: Page) => page.getByTestId('voice-elsewhere')
export const bar = (page: Page) => columnOf(page).getByTestId('voice-bar')
export const voiceClose = (page: Page) => columnOf(page).getByTestId('voice-close')
export const go = (page: Page, where: 'home' | 'calendar' | 'settings' | 'notes') => page.getByTestId(`sidebar-core-app-${where}`).click()

/** A picture the session's answer names when `picture` is asked for: a click on it opens the picture viewer. */
const PICTURE_PATH = '/tmp/pw-voice-card/after-sign-in.png'
const PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="#dfe8f5"/><rect x="40" y="40" width="560" height="56" rx="12" fill="#ffffff"/><rect x="40" y="120" width="360" height="240" rx="12" fill="#ffffff"/><rect x="424" y="120" width="176" height="240" rx="12" fill="#c7d6ee"/></svg>'

/**
 * The mocked session open in a column on Home, by the one load of the page. `columns` seeds Home's
 * columns in that order (`beside`: the second session of the fixture alone), `picture` adds an
 * answer that names a picture, and `origin` is another fixture server's address (the page's own
 * server when left out).
 */
export async function openSession(page: Page, { title = TITLE, beside = false, taskId = 'pw-task-mock-session', columns = beside ? [BESIDE] : [] as string[], picture = false, origin = '' } = {}) {
  if (columns.length > 0) await seedColumnsOnce(page, columns)
  const captured = await setup(page, { serverVoice: true })
  const messages = [
    { role: 'user', text: 'Does it keep the query string?', timestamp: '2026-01-01T00:00:00.000Z' },
    { role: 'assistant', text: 'It is kept too. The user lands on the page they asked for, with its filters.', timestamp: '2026-01-01T00:00:05.000Z' },
  ]
  if (picture) {
    messages.push({ role: 'assistant', text: `The page after sign in:\n\n${PICTURE_PATH}`, timestamp: '2026-01-01T00:00:09.000Z' })
    await page.route((url) => url.pathname === '/api/local-image', (route) => route.fulfill({ contentType: 'image/svg+xml', body: PICTURE }))
  }
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, (route) => {
    const since = new URL(route.request().url()).searchParams.get('since')
    return route.fulfill({ json: { messages: since === null ? messages : messages.slice(Number(since)), cursor: messages.length, delta: since !== null } })
  })
  await page.route((url) => url.pathname === `/api/sessions/${MOCK_SESSION_ID}`, (route) => route.fulfill({
    json: { session: { claudeSessionId: MOCK_SESSION_ID, taskId, project: 'Walnut', process_status: 'idle', mode: 'bypass', startedAt: '2026-01-01T00:00:00.000Z', lastActiveAt: new Date().toISOString(), messageCount: messages.length, title, cwd: process.cwd() } },
  }))
  // The one load; every move after it is a click.
  await page.goto(`${origin}/sessions?id=${MOCK_SESSION_ID}`)
  // A fixture server of its own compiles the page on its first visit: about a minute on a loaded machine.
  await expect(columnOf(page)).toBeVisible({ timeout: origin ? 90_000 : 30_000 })
  if (columns.includes(BESIDE)) await expect(besideOf(page)).toBeVisible({ timeout: 30_000 })
  await waitForWs(page)
  await waitForStream(page)
  return captured
}

/**
 * The cards that wait for an answer, for this page only: what the page reads as waiting is this
 * list, never the shared fixture server's (another spec's card would take the corner). Call it
 * before the page loads. `show` and `clear` change the list and tell the page one changed, as the
 * server's own event does.
 */
export async function waitingCards(page: Page) {
  let waiting: unknown[] = []
  await page.route((url) => url.pathname === '/api/v1/approvals', (route) => (route.request().method() === 'GET'
    ? route.fulfill({ json: { approvals: waiting, keys: [] } })
    : route.fallback()))
  const tell = async (list: unknown[], changed: unknown) => {
    waiting = list
    await injectEvent(page, 'approval:changed', { approval: changed })
  }
  return {
    show: (id: string) => tell([pendingApproval(id)], pendingApproval(id)),
    clear: (id: string) => tell([], { ...(pendingApproval(id) as object), status: 'denied' }),
  }
}

export async function openVoice(page: Page) {
  await columnOf(page).getByTestId('voice-talk-entry').click()
  await expect(bar(page)).toHaveAttribute('data-phase', 'listening', { timeout: 20_000 })
}

/** A phone's window. */
export const PHONE = { width: 390, height: 844 }
export const topBar = (page: Page) => page.locator('.phone-topbar')

/** The session open as the phone draws it, voice on, its keys in front: no card. */
export async function sessionPage(page: Page, opts: { picture?: boolean; taskId?: string } = {}) {
  await openSession(page, opts)
  await openVoice(page)
  await expect(topBar(page)).toHaveAttribute('data-layer', 'session')
  await expectInFront(page)
  await expect(card(page)).toHaveCount(0)
}

/** The card, as a desktop page with no mask over it shows it. `back: false`: its session is in front under a notice, so it has no way back to draw. */
export async function expectOn(page: Page, word: string | RegExp, title = TITLE, { back = true } = {}) {
  await expect(card(page)).toHaveCount(1)
  await expect(card(page)).toHaveAttribute('data-state', 'on')
  await expect(card(page)).not.toHaveClass(/(?:^|\s)is-row(?:\s|$)/)
  await expect(card(page)).toContainText('Voice is on')
  await expect(card(page)).toContainText(word)
  await expect(card(page)).toContainText(`Microphone on \u00b7 ${title}`)
  if (back) await expect(page.getByTestId('voice-elsewhere-back')).toHaveText('Back to session')
  else await expect(page.getByTestId('voice-elsewhere-back')).toHaveCount(0)
  await expect(page.getByTestId('voice-elsewhere-off')).toHaveText('Turn off voice')
  // No close key of any kind while voice is on: its keys are all it has.
  await expect(card(page).getByRole('button')).toHaveCount(back ? 2 : 1)
}

/** The row's height: about 40px (44px on a phone, a finger's key), and its air at most. */
const ROW_MAX_PX = 52

/**
 * The card in its one row (the phone; over a dialog or a viewer): about 40px, the keys short with
 * their whole names kept for a screen reader, and no close key while voice is on.
 */
export async function expectOnRow(page: Page, word: string | RegExp) {
  await expect(card(page)).toHaveCount(1)
  await expect(card(page)).toHaveAttribute('data-state', 'on')
  await expect(card(page)).toHaveClass(/(?:^|\s)is-row(?:\s|$)/)
  await expect(card(page)).toContainText('Voice is on')
  await expect(card(page)).toContainText(word)
  await expect(page.getByTestId('voice-elsewhere-back')).toHaveText('Back')
  await expect(page.getByTestId('voice-elsewhere-back')).toHaveAttribute('aria-label', 'Back to session')
  await expect(page.getByTestId('voice-elsewhere-off')).toHaveText('Turn off')
  await expect(page.getByTestId('voice-elsewhere-off')).toHaveAttribute('aria-label', 'Turn off voice')
  await expect(card(page).getByRole('button')).toHaveCount(2)
  expect((await boxOf(card(page))).h).toBeLessThanOrEqual(ROW_MAX_PX)
}

/**
 * On a phone each key of the row takes a finger (44px each way, in hit testing: the family's own
 * target, buttons.css): 21px over, under and beside its middle a press still lands on it, inside
 * the row. 2026-12-28: Back and Turn off took a 28px tap.
 */
export async function expectFingerKeys(page: Page) {
  await boxOf(card(page))
  expect(await card(page).evaluate((el) => {
    const bad: string[] = []
    const row = el.getBoundingClientRect()
    for (const key of el.querySelectorAll('button')) {
      const r = key.getBoundingClientRect()
      const name = key.getAttribute('aria-label') ?? key.textContent ?? key.className
      for (const [dx, dy] of [[0, -21], [0, 0], [0, 21], [-21, 0], [21, 0]] as const) {
        const x = r.x + r.width / 2 + dx
        const y = r.y + r.height / 2 + dy
        if (y < row.top || y > row.bottom) bad.push(`${name}: its target reaches past the row at ${dx},${dy}`)
        const hit = document.elementFromPoint(x, y)
        if (!hit || !key.contains(hit)) bad.push(`${name}: a press at ${dx},${dy} lands on ${hit ? `${hit.tagName.toLowerCase()}.${String(hit.className)}` : 'nothing'}`)
      }
    }
    return bad
  })).toEqual([])
}

/** The row once voice was turned off from it: greyed where it stood, with its way back and its close. */
export async function expectGreyedRow(page: Page) {
  await expect(card(page)).toHaveAttribute('data-state', 'off')
  await expect(card(page)).toHaveClass(/(?:^|\s)is-row(?:\s|$)/)
  await expect(card(page)).toContainText('Voice is off')
  await expect(page.getByTestId('voice-elsewhere-off')).toHaveCount(0)
  await expect(page.getByTestId('voice-elsewhere-back')).toHaveText('Back')
  await expect(page.getByTestId('voice-elsewhere-dismiss')).toHaveAttribute('aria-label', 'Dismiss')
  await expect(card(page).getByRole('button')).toHaveCount(2)
  expect((await boxOf(card(page))).h).toBeLessThanOrEqual(ROW_MAX_PX)
}

export async function expectGreyed(page: Page, title = TITLE) {
  await expect(card(page)).toHaveAttribute('data-state', 'off')
  await expect(card(page)).toContainText('Voice is off')
  await expect(card(page)).toContainText(`Microphone off \u00b7 ${title}`)
  await expect(page.getByTestId('voice-elsewhere-off')).toHaveCount(0)
  await expect(page.getByTestId('voice-elsewhere-back')).toBeVisible()
  await expect(page.getByTestId('voice-elsewhere-dismiss')).toHaveAttribute('aria-label', 'Dismiss')
  await expect(card(page).getByRole('button')).toHaveCount(2)
}

/** The card's box once its entrance has ended. */
export async function boxOf(l: Locator) {
  await l.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))).then(() => {}))
  return l.evaluate((el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } })
}

/** Nothing of the card is cut, by itself or by the window. */
export async function expectWhole(page: Page) {
  await boxOf(card(page))
  expect(await card(page).evaluate((el) => {
    const bad: string[] = []
    const r = el.getBoundingClientRect()
    if (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) bad.push('the card leaves the window')
    for (const c of el.querySelectorAll<HTMLElement>('*')) {
      const at = c.getBoundingClientRect()
      if (at.width && (at.right > r.right + 1 || at.bottom > r.bottom + 1)) bad.push(`${c.className} leaves the card`)
      const s = getComputedStyle(c)
      if (s.overflow !== 'visible' && (c.scrollWidth > c.clientWidth + 1 || c.scrollHeight > c.clientHeight + 1)) bad.push(`${c.className} is cut`)
    }
    return bad
  })).toEqual([])
}

/** The keys are what the person would press: the point in their middle is theirs. */
export const keysInFront = (page: Page) => page.evaluate((id) => {
  const keys = document.querySelector(`.main-page-session-column .session-panel[data-session-id="${id}"] [data-testid="voice-bar"]`)
  const r = keys?.getBoundingClientRect()
  if (!keys || !r || !r.width || !r.height) return false
  const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
  return !!hit && keys.contains(hit)
}, MOCK_SESSION_ID)
export const expectInFront = (page: Page) => expect.poll(() => keysInFront(page)).toBe(true)

/** What a press in the middle of each of `scope`'s keys would land on, when that is the card. */
export const caughtByCard = (page: Page, scope: string) => page.evaluate((sel) => {
  const own = document.querySelector('[data-testid="voice-elsewhere"]')
  return [...document.querySelectorAll<HTMLElement>(sel)].flatMap((b) => {
    const r = b.getBoundingClientRect()
    if (!r.width || !r.height) return []
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
    return hit && own?.contains(hit) ? [b.getAttribute('aria-label') ?? b.textContent ?? b.className] : []
  })
}, scope)

/** The card is drawn and takes a press: nothing lies over its keys. */
export async function expectPressable(page: Page) {
  await expect(card(page)).toBeVisible()
  for (const key of await card(page).getByRole('button').all()) await key.click({ trial: true, timeout: 5_000 })
}

/**
 * The card stands over whatever covers the window: at its middle and at the middle of each of its
 * keys the top-most element is the card's own, so no mask dims it or takes its press, and its own
 * ground lets nothing of a mask or a dark viewer show through.
 */
export async function expectOverCovers(page: Page) {
  await boxOf(card(page))
  expect(await card(page).evaluate(withCssColor((toRgba) => (el: Element) => {
    const under: string[] = []
    const ground = getComputedStyle(el)
    if (ground.backdropFilter !== 'none' || toRgba(ground.backgroundColor)[3] < 1) under.push(`the card's ground shows what is under it: ${ground.backgroundColor}, ${ground.backdropFilter}`)
    for (const part of [el, ...el.querySelectorAll('button')]) {
      const r = part.getBoundingClientRect()
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
      if (!hit || !el.contains(hit)) under.push(`${part === el ? 'the card' : part.textContent} is under ${hit ? `${hit.tagName.toLowerCase()}.${String(hit.className)}` : 'nothing'}`)
    }
    return under
  }))).toEqual([])
}

/**
 * What of the page lies under the card: words, keys, fields and pictures at 45 points of its box.
 * The boxes that only hold them (the page's own padding) do not count.
 */
export const underCard = (page: Page) => card(page).evaluate((el) => {
  const stack = el.closest('.corner-stack')!
  const r = el.getBoundingClientRect()
  const found = new Set<string>()
  for (let ix = 0; ix <= 8; ix++) {
    for (let iy = 0; iy <= 4; iy++) {
      for (const hit of document.elementsFromPoint(r.left + 2 + (r.width - 4) * ix / 8, r.top + 2 + (r.height - 4) * iy / 4)) {
        if (stack.contains(hit)) continue
        const words = [...hit.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() !== '')
        if (words || hit.matches('button, a, input, textarea, select, img, svg, [role="button"], [role="tab"]')) {
          found.add(`${hit.tagName.toLowerCase()}.${String(hit.getAttribute('class') ?? '')}: ${(hit.textContent ?? '').trim().slice(0, 40)}`)
        }
      }
    }
  }
  return [...found]
})

/**
 * Every frame from now on: whether the card is drawn and whether the keys are in front (by where a
 * press would land, not by the product's own answer). `ended` gives each change with its time.
 */
export async function watchCardAndKeys(page: Page) {
  await page.evaluate((id) => {
    const w = window as unknown as { __voiceSeen: { t: number; card: boolean; keys: boolean }[]; __voiceStop?: boolean }
    w.__voiceSeen = []
    const tick = () => {
      if (w.__voiceStop) return
      const own = document.querySelector('[data-testid="voice-elsewhere"]')
      const keys = document.querySelector(`.main-page-session-column .session-panel[data-session-id="${id}"] [data-testid="voice-bar"]`)
      const r = keys?.getBoundingClientRect()
      const hit = r?.width && r.height ? document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) : null
      const now = { t: Math.round(performance.now()), card: !!own && getComputedStyle(own).visibility === 'visible', keys: !!hit && !!keys?.contains(hit) }
      const last = w.__voiceSeen.at(-1)
      if (!last || last.card !== now.card || last.keys !== now.keys) w.__voiceSeen.push(now)
      requestAnimationFrame(tick)
    }
    tick()
  }, MOCK_SESSION_ID)
  return {
    ended: () => page.evaluate(() => {
      const w = window as unknown as { __voiceSeen: { t: number; card: boolean; keys: boolean }[]; __voiceStop?: boolean }
      w.__voiceStop = true
      return [...w.__voiceSeen, { ...w.__voiceSeen.at(-1)!, t: Math.round(performance.now()) }]
    }),
  }
}

/** Whether `target`'s box and the card's overlap: true when a part of it lies under the card. */
export async function overlapsCard(page: Page, target: Locator): Promise<boolean> {
  const own = await boxOf(card(page))
  const box = await boxOf(target)
  return box.x < own.x + own.w && box.x + box.w > own.x && box.y < own.y + own.h && box.y + box.h > own.y
}

/** One frame of the page, as watchTop reads it. */
export interface TopFrame { top: number; card: boolean; layer: string | null }

/**
 * Every frame from now on: where the top of `selector`'s first element stands (null while it is
 * not drawn), whether the card is drawn, and the kind of the phone's top layer (the top bar's own
 * word for it). `drawn` gives the frames the element was drawn in, in order: what comes with the
 * card's row stands in one place from its first frame.
 */
export async function watchTop(page: Page, selector: string) {
  await page.evaluate((sel) => {
    const w = window as unknown as { __voiceTops: { top: number | null; card: boolean; layer: string | null }[]; __voiceTopsStop?: boolean }
    w.__voiceTops = []
    w.__voiceTopsStop = false
    const tick = () => {
      if (w.__voiceTopsStop) return
      const el = document.querySelector(sel)
      const r = el?.getBoundingClientRect()
      const drawn = !!el && !!r && r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'
      w.__voiceTops.push({
        top: drawn ? Math.round(r.top) : null,
        card: !!document.querySelector('[data-testid="voice-elsewhere"]'),
        layer: document.querySelector('.phone-topbar')?.getAttribute('data-layer') ?? null,
      })
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, selector)
  return {
    drawn: async (): Promise<TopFrame[]> => (await page.evaluate(() => {
      const w = window as unknown as { __voiceTops: { top: number | null; card: boolean; layer: string | null }[]; __voiceTopsStop?: boolean }
      w.__voiceTopsStop = true
      return w.__voiceTops
    })).filter((frame): frame is TopFrame => frame.top !== null),
  }
}

/** The frames show one place and the card in every one of them: it came with the card's row and never moved. */
export function expectStill(frames: TopFrame[], what: string) {
  expect(frames.length, `${what}: frames it was drawn in`).toBeGreaterThan(10)
  expect([...new Set(frames.map((frame) => frame.top))], `${what} never moves: ${JSON.stringify(frames.slice(0, 12))}`).toHaveLength(1)
  expect(frames.filter((frame) => !frame.card), `${what}: the card is there from its first frame`).toEqual([])
}

/** A toast in the corner, raised as the server raises one (an agent's error on the page's socket). */
export async function raiseToast(page: Page, label: string): Promise<Locator> {
  await injectEvent(page, 'agent:error', { agentId: `agent-voice-card-${label.replace(/\s+/g, '-')}`, error: `401 unauthorized (${label}): the provider refused the request` })
  const toast = page.getByTestId('corner-stack').locator('.notification-toast', { hasText: label })
  await expect(toast).toBeVisible({ timeout: 10_000 })
  return toast
}
