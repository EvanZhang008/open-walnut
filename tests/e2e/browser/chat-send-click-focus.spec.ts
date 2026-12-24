/**
 * A click on the chat's own Send never takes the focus out of the field: what he types next, with no
 * click in between, goes into the same field, every character, in every engine. The same walk as a
 * thread card's (thread-send-click-focus.spec.ts), in a session column on Home.
 *
 *   at once     he types on in the same breath as his click
 *   at Stop     his send started a turn, so the key he clicked is Stop now (the same place, the field
 *               empty): he types once it is drawn
 *   from page   he clicked on the conversation before Send, so the focus was not in the field
 *   composing   an input method is still composing the last word (Chromium: its DevTools composes): the
 *               click ends it as the browser does, and the whole line goes with that click
 *
 * The focus is read at every animation frame for a second after the pointer goes down, and every time
 * the field loses it. 1440 x 900 and 390 x 844, each walk on a session of its own on the real test
 * server. Never production. Each walk writes what it measured to CHAT_SEND_FOCUS_OUT/<label>-<walk>.json.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import fs from 'node:fs'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { waitForSessionLink } from './home-search-open'
import { removeTask, send } from './thread-reply-card-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const OUT = process.env.CHAT_SEND_FOCUS_OUT ?? 'test-results/chat-send-focus'
const LABEL = process.env.CHAT_SEND_FOCUS_LABEL ?? 'run'
const HOW = ['at once', 'at Stop', 'from page'] as const
const WALKS = [...HOW.flatMap((how) => [1440, 390].map((width) => ({ how: how as (typeof HOW)[number] | 'composing', width }))), { how: 'composing' as const, width: 1440 }]
  .map((w) => ({ ...w, name: `${w.how}, ${w.width} wide` }))

const FIELD = 'textarea.chat-input-textarea'
const SEND = '.chat-send-btn-icon:not(.chat-stop-btn-icon)'
const STOP = '.chat-stop-btn-icon'
const LINE = 'Is the bed ready for sowing'
/** The fixture's engine streams its answer over some 18 s, so Stop is drawn and the turn runs through every read. */
const STREAMED = 'chunk-delay:400 stream-partial-work'
/** Two Chinese characters an input method composes ("seed bed"). */
const COMPOSED = '\u82d7\u5e8a'
const AT_ONCE = 'now'
const LATER = ' and then'

const made: string[] = []
const sids = new Map<string, string>()

test.describe.configure({ mode: 'default' })
test.setTimeout(240_000)

const panelOf = (sid: string) => `.main-page-session-column .session-panel[data-session-id="${sid}"]`

async function newSession(request: APIRequestContext, cwd: string, title: string): Promise<string> {
  const { task } = await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project: `Kitchen bed ${STAMP}`, source: 'local' })
  made.push(task.id)
  const { sessionId } = await send<{ sessionId: string }>(request, 'post', '/api/sessions/quick-start', { cwd, message: 'snapshot-clean-turn:Started.', taskId: task.id })
  await waitForSessionLink(request, task.id, sessionId, { readyMs: 120_000 })
  return sessionId
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(900_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and sessions: run it on a test server, never production')
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  fs.mkdirSync(OUT, { recursive: true })
  for (const [i, walk] of WALKS.entries()) sids.set(walk.name, await newSession(request, `${fixtureRoot}/projects/walnut`, `Sowing walk ${i + 1} ${STAMP}`))
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

/** The session's column on Home at the walk's width, its first turn over. */
async function open(page: Page, sid: string, width: number): Promise<void> {
  await page.setViewportSize({ width, height: width < 800 ? 844 : 900 })
  await isolateUiPrefs(page)
  if (width < 800) await page.goto(`/?s1=${sid}`)
  else { await seedColumns(page, [sid]); await loadHome(page) }
  const panel = page.locator(panelOf(sid))
  await expect(panel.locator(FIELD).first()).toBeVisible({ timeout: 60_000 })
  await expect(panel.locator('.session-history')).toContainText('Started.', { timeout: 60_000 })
  await expect(panel.locator(STOP)).toHaveCount(0, { timeout: 30_000 })
}

interface Seen { frames: Array<{ ms: number; at: string }>; keys: Array<{ key: string; at: string; ms: number }>; left: Array<{ ms: number; to: string }>; done: boolean; pressedAt: number }

/** From his press on Send: where the focus is at every animation frame for a second, and every key with where it went. */
async function watchFocus(page: Page, sid: string): Promise<void> {
  await page.evaluate(([panel, FIELD, SEND]) => {
    const field = () => document.querySelector<HTMLTextAreaElement>(`${panel} ${FIELD}`)
    const where = () => {
      const a = document.activeElement as HTMLElement | null
      if (!a || a === document.body) return 'page'
      return a === field() ? 'field' : `${a.tagName.toLowerCase()}[${a.dataset.testid ?? a.className.toString().split(' ')[0] ?? ''}]`
    }
    const cf: Seen = { frames: [], keys: [], left: [], done: false, pressedAt: 0 }
    ;(window as unknown as { __cf: Seen }).__cf = cf
    const since = () => Math.round(performance.now() - cf.pressedAt)
    const tick = () => {
      cf.frames.push({ ms: since(), at: where() })
      if (since() < 1000) requestAnimationFrame(tick); else cf.done = true
    }
    document.querySelector<HTMLElement>(`${panel} ${SEND}`)!.addEventListener('pointerdown', () => { cf.pressedAt = performance.now(); requestAnimationFrame(tick) }, { capture: true, once: true })
    // The field losing the focus, however briefly: no frame has to fall inside the gap to see it.
    document.addEventListener('focusout', (e) => { if (cf.pressedAt && (e.target as Element | null)?.matches?.('textarea')) cf.left.push({ ms: since(), to: (e.relatedTarget as HTMLElement | null)?.className ?? 'nothing' }) }, true)
    document.addEventListener('keydown', (e) => { if (cf.pressedAt && e.key.length === 1) cf.keys.push({ key: e.key, at: where(), ms: since() }) }, true)
  }, [panelOf(sid), FIELD, SEND] as const)
}
const seenNow = (page: Page) => page.evaluate(() => (window as unknown as { __cf: Seen }).__cf)

for (const walk of WALKS) {
  test(`${walk.name}: a clicked Send leaves the focus in the chat's field and every key he types on goes there`, async ({ page, browserName }, info) => {
    test.skip(walk.how === 'composing' && browserName !== 'chromium', 'only Chromium lets a test compose with an input method')
    const sid = sids.get(walk.name)!
    const line = walk.how === 'at Stop' ? STREAMED : LINE
    await open(page, sid, walk.width)
    const panel = page.locator(panelOf(sid))
    const field = panel.locator(FIELD).first()
    await field.click()
    await page.keyboard.type(line)
    await expect(field).toHaveValue(line)
    if (walk.how === 'from page') {
      const b = (await panel.locator('.session-history').boundingBox())!
      await page.mouse.click(b.x + b.width - 40, b.y + b.height - 12)
      await expect(field).not.toBeFocused()
    }
    if (walk.how === 'composing') {
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Input.imeSetComposition', { text: COMPOSED, selectionStart: COMPOSED.length, selectionEnd: COMPOSED.length })
      await expect(field).toHaveValue(`${line}${COMPOSED}`)
    }
    const key = panel.locator(SEND).first()
    await expect(key).toBeEnabled()
    await watchFocus(page, sid)
    // A real click, then his next word: nothing is waited for between them, but the turn he started.
    await key.click()
    if (walk.how === 'at Stop') await expect(panel.locator(STOP).first()).toBeVisible({ timeout: 40_000 })
    const wentAtOnce = walk.how !== 'composing' || await expect(field).toHaveValue('', { timeout: 5_000 }).then(() => true, () => false)
    await page.keyboard.type(AT_ONCE)
    await expect.poll(async () => (await seenNow(page)).done, { message: 'a second of frames was read', timeout: 20_000 }).toBe(true)
    await expect(panel.locator('.session-history')).toContainText(line, { timeout: 20_000 })
    await page.keyboard.type(LATER)
    const seen = await seenNow(page)
    const value = await field.inputValue()
    // His click from the page puts the focus in the field as the click ends, and a word being composed is ended by
    // the press taking the focus out for that moment: the frames before it are the browser's own.
    const own = walk.how === 'from page' || walk.how === 'composing'
    const from = own ? Math.max(0, seen.frames.findIndex((f) => f.at === 'field')) : 0
    const off = seen.frames.slice(from).filter((f) => f.at !== 'field')
    const lost = seen.keys.filter((k) => k.at !== 'field')
    fs.writeFileSync(`${OUT}/${LABEL}-${info.project.name}-${walk.name.replace(/[^a-z0-9]+/gi, '-')}.json`, JSON.stringify({
      walk: walk.name, engine: info.project.name, frames: seen.frames.length, framesOffField: off.length, offFrom: off[0]?.ms ?? null, offTo: off.at(-1)?.ms ?? null,
      offAt: Array.from(new Set(off.map((f) => f.at))), fieldLeft: seen.left, wentAtOnce, keys: seen.keys, lostKeys: lost.length, value,
    }, null, 1))
    // A loaded host draws few frames in a second: the field's own focus events hold what falls between them.
    expect.soft(seen.frames.length, 'frames were read after his press').toBeGreaterThan(1)
    expect.soft(wentAtOnce, 'the line went with his click').toBe(true)
    expect.soft(seen.left.length, `the field never loses the focus after his click (${JSON.stringify(seen.left)})`).toBeLessThanOrEqual(walk.how === 'composing' ? 1 : 0)
    expect.soft(off.map((f) => `${f.at} at ${f.ms} ms`), 'the focus is in the chat\'s field at every frame after his click').toEqual([])
    expect.soft(lost.map((k) => `${k.key}@${k.at}`), 'every key he typed after his click went to the chat\'s field').toEqual([])
    expect(value, 'every character he typed after his click is in the chat\'s field').toBe(`${AT_ONCE}${LATER}`)
  })
}
