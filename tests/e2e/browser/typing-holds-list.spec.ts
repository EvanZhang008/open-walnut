/**
 * Typing on a heavy Home (heavy-page.ts) while the server writes the task list: no key runs
 * Home's body or the task list's, in any box on show, nothing typed is lost, and the writes show
 * once the typing ends (web/src/hooks/useHeldWhileTyping.ts, web/src/utils/typing-now.ts).
 *
 * 2026-12-17: in real use the keys over their 50 ms budget came while the server wrote the task
 * list, each `[budget] key over budget` line naming the scheduler's callback and Home (MainPage)
 * and the task list (TodoPanel) as drawn between the key and its frame. A key drops the draw React
 * makes in the background for a list write and starts it again behind the key.
 *
 * The rules, written before the first run:
 *
 *  Draws (judged on any machine; the regression is a count, not a time). While keys come closer
 *  than the typing's quiet gap and task writes arrive, MainPage and TodoPanel draw 0 times; after
 *  the pause that follows, TodoPanel draws at least once (what waited shows). Before the hold each
 *  write drew both at least once inside the typing.
 *
 *  Time (judged only where the machine is quiet, cpu-reference.ts machineQuiet; printed always).
 *  Rounds of the same typing alternate with no writes and with a write every 2 s. The rounds with
 *  no writes are the noise floor: the page's own cost of a key plus whatever the machine adds. The
 *  rounds with writes pass when their worst count of keys over 50 ms is at most the floor's worst
 *  count plus 2 keys (of about 90). A time on a loaded machine is no conclusion either way.
 *
 *  Old against new: run this spec on a worktree of the commit before the hold in turns with this
 *  one (walnut-dev new <name> --at <commit>, the spec copied in). There the draws rule is red.
 *
 * Each key's time is from the key's own event time to the task after the frame that follows it,
 * read inside the page, so the test process and its pipe are not in it.
 */
import { test, expect } from '@playwright/test'
import { draftComposer, REAL_PANEL } from './draft-helpers'
import { machineQuiet } from './cpu-reference'
import {
  AFTER_PAUSE_MS, COUNTED, HOME_SHOWN, KEY_BUDGET_MS, KEY_GAP_MS, LETTERS, NEW_TASK, ONE_BURST_MS, WRITE_GAP_MS,
  boxState, deliver, draws, keySummary, keyTimes, oneBurst, only, openHeavyHome, quiet, statusWrite, typeKeys, type Counts,
} from './typing-hold-page'

test.use({ viewport: { width: 1312, height: 790 } })
test.describe.configure({ mode: 'default' })
test.setTimeout(900_000)

/** What a key in a box may draw beside the box: its declared neighbours (tests/web/key-draws-registry.test.ts HOME_BOXES). */
const DECLARED: Array<{ is: string; draws: string[]; why: string }> = [
  { is: '.draft-session-panel textarea', draws: ['DraftSessionPanel'], why: 'the draft keeps its words in its own state' },
  { is: '.todo-search-input, .todo-search-field input, .todo-search-field textarea', draws: ['TodoPanel', 'TaskRowBody'], why: 'the task search draws its results' },
]

test('keys typed while the server writes the task list draw neither Home nor the list, and stay within the budget', async ({ page, browserName }) => {
  const tasks = await openHeavyHome(page)
  const sel = `${REAL_PANEL} textarea.chat-input-textarea`
  const box = page.locator(sel).first()
  // 9.9 s of keys: under the hold's bound (30 s), so what a round draws is the typing's own.
  const line = Array.from({ length: 90 }, (_, i) => LETTERS[(i * 7) % LETTERS.length]!).join('')
  let n = 0
  const rounds: Array<ReturnType<typeof keySummary> & { writes: number; during: Counts; after: Counts }> = []
  // PW_BUNDLE_DIR serves another build (production-bundle.ts): the one before the hold, for a pair.
  const build = process.env.PW_BUNDLE_DIR ? 'other-build' : 'this-build'
  const plan = [false, true, true, false, false, true]
  let stalled = 0
  for (let at = 0; at < plan.length; at++) {
    const withWrites = plan[at]!
    await box.click()
    await box.fill('')
    await quiet(page)
    await keyTimes(page)
    await oneBurst(page)
    if (withWrites) {
      const frames = Array.from({ length: 12 }, () => statusWrite(tasks, n++))
      await page.evaluate(([f, every]) => (window as unknown as { __writesFromNextKey: (f: unknown[], ms: number) => void }).__writesFromNextKey(f, every), [frames, WRITE_GAP_MS] as const)
    }
    await typeKeys(page, line, KEY_GAP_MS)
    // The last key's frame, still inside the typing.
    await page.waitForTimeout(60)
    const during = await draws(page)
    const writes = withWrites ? await page.evaluate(() => (window as unknown as { __writesStop: () => number }).__writesStop()) : 0
    const typedAsOne = await oneBurst(page)
    await page.waitForTimeout(AFTER_PAUSE_MS)
    const after = await draws(page)
    const times = await keyTimes(page)
    if (!typedAsOne) {
      // The runner stalled between two keys: the page saw two bursts. The round is typed again.
      console.log(`TYPING-HOLD round typed again ${browserName}: the runner left a gap of ${ONE_BURST_MS} ms or more between two keys`)
      expect(++stalled, 'rounds the runner could not type as one burst').toBeLessThanOrEqual(3)
      at--
      continue
    }
    const round = { writes, ...keySummary(times), during: only(during, ['MainPage', 'TodoPanel', 'TaskRowBody', 'SessionPanelBody']), after: only(after, ['MainPage', 'TodoPanel']) }
    rounds.push(round)
    console.log(`TYPING-HOLD round ${browserName} ${build} ${JSON.stringify(round)}`)
    expect((await boxState(page, sel)).value, 'every key typed is in the box').toBe(line)
    // Soft: on a build without the hold every round still runs and prints what it drew.
    expect.soft({ MainPage: during.MainPage ?? 0, TodoPanel: during.TodoPanel ?? 0 }, `draws inside the typing, ${writes} write(s): ${JSON.stringify(during)}`).toEqual({ MainPage: 0, TodoPanel: 0 })
    if (withWrites) {
      expect(writes, 'writes arrived inside the typing').toBeGreaterThanOrEqual(3)
      expect.soft(after.TodoPanel ?? 0, `what waited shows after the pause: ${JSON.stringify(after)}`).toBeGreaterThanOrEqual(1)
    }
  }
  await box.fill('')
  const floor = Math.max(...rounds.filter((r) => r.writes === 0).map((r) => r.over))
  const worst = Math.max(...rounds.filter((r) => r.writes > 0).map((r) => r.over))
  const judged = machineQuiet()
  console.log(`TYPING-HOLD verdict ${browserName} ${build} ${JSON.stringify({ floor, worst, judged })}`)
  if (judged) expect(worst, `keys over ${KEY_BUDGET_MS} ms with writes, against ${floor} with none`).toBeLessThanOrEqual(floor + 2)
})

test('a key in any text box on show draws only what that box declared, with a list write waiting', async ({ page }) => {
  const tasks = await openHeavyHome(page)
  let n = 1_000
  const swept: string[] = []
  const sweep = async (state: string) => {
    // Every box a person could type in now: on screen, not covered, not read-only.
    const count = await page.evaluate(() => {
      const NOT_TEXT = new Set(['checkbox', 'radio', 'file', 'range', 'color', 'hidden', 'submit', 'button', 'reset', 'image', 'date', 'datetime-local', 'time', 'month', 'week'])
      for (const el of document.querySelectorAll('[data-pw-box]')) el.removeAttribute('data-pw-box')
      let i = 0
      for (const el of document.querySelectorAll('textarea, input, [contenteditable]')) {
        const box = el as HTMLInputElement
        if (el.tagName === 'INPUT' && NOT_TEXT.has(box.type)) continue
        if (box.disabled || box.readOnly || el.getAttribute('contenteditable') === 'false') continue
        const r = el.getBoundingClientRect()
        const x = r.left + r.width / 2
        const y = r.top + r.height / 2
        if (r.width < 4 || r.height < 4 || x < 0 || y < 0 || x > innerWidth || y > innerHeight) continue
        const top = document.elementFromPoint(x, y)
        if (!top || !(el === top || el.contains(top) || top.contains(el))) continue
        el.setAttribute('data-pw-box', String(i++))
      }
      return i
    })
    expect(count, `${state}: boxes on show`).toBeGreaterThan(0)
    for (let i = 0; i < count; i++) {
      const box = page.locator(`[data-pw-box="${i}"]`)
      if (await box.count() !== 1) continue
      const facts = await box.evaluate((el, declared) => ({
        name: `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : ''}[${el.getAttribute('data-draft-key') ? 'draft' : el.getAttribute('data-no-draft') ?? ''}]`,
        allowed: declared.filter((d) => el.matches(d.is)).flatMap((d) => d.draws),
      }), DECLARED)
      let during: Counts = {}
      let after: Counts = {}
      let typedAsOne = false
      for (let tries = 0; tries < 3 && !typedAsOne; tries++) {
        await box.focus()
        await quiet(page)
        await oneBurst(page)
        // Two keys first: the burst begins, and the box goes from empty to holding words.
        await typeKeys(page, 'xx', KEY_GAP_MS)
        await page.waitForTimeout(60)
        await draws(page)
        await deliver(page, [statusWrite(tasks, n++)])
        await typeKeys(page, 'xxx', KEY_GAP_MS)
        await page.waitForTimeout(60)
        during = await draws(page)
        typedAsOne = await oneBurst(page)
        await page.waitForTimeout(AFTER_PAUSE_MS)
        after = await draws(page)
        for (let k = 0; k < 5; k++) await page.keyboard.press('Backspace')
      }
      expect(typedAsOne, `${state}, ${facts.name}: five keys typed as one burst within three tries`).toBe(true)
      const drew = Object.fromEntries(COUNTED.filter((c) => !facts.allowed.includes(c) && (during[c] ?? 0) > 0).map((c) => [c, during[c]]))
      expect(drew, `${state}, ${facts.name}: components a key drew that the box did not declare (all draws: ${JSON.stringify(during)})`).toEqual({})
      if (!facts.allowed.includes('TodoPanel')) expect(after.TodoPanel ?? 0, `${state}, ${facts.name}: the write shows after the pause`).toBeGreaterThanOrEqual(1)
      swept.push(`${state}: ${facts.name}`)
    }
  }
  await sweep('Home with four chats')
  await page.locator('body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press(NEW_TASK)
  await expect(draftComposer(page)).toBeVisible()
  await sweep('Home with a new task open')
  console.log(`TYPING-HOLD swept ${JSON.stringify(swept)}`)
  expect(swept.some((s) => s.includes('chat-input-textarea')), 'a chat composer was swept').toBe(true)
})

// Random use, each seed the same every run: PW_TYPING_SEEDS="3 17 99" picks them.
const SEEDS = (process.env.PW_TYPING_SEEDS ?? '11 23 47').split(/\s+/).map(Number)
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

for (const seed of SEEDS) {
  test(`seed ${seed}: bursts, a long paste, an input method, writes mid-typing, a send, a scroll and a page switch lose nothing`, async ({ page, browserName }) => {
    const tasks = await openHeavyHome(page)
    const r = rng(seed)
    const pick = <T,>(of: readonly T[]) => of[Math.floor(r() * of.length)]!
    const sel = `${REAL_PANEL} textarea.chat-input-textarea`
    // The two leftmost chats' composers: the first is the dense fixture chat, the one this sends in.
    const model = ['', '']
    let n = 5_000
    let waiting = 0
    const log: string[] = []
    const same = async (which: number, step: string) => {
      const s = await boxState(page, sel, which)
      expect(s.value, `seed ${seed}, ${step}: the box holds what was typed (steps: ${log.join(' | ')})`).toBe(model[which])
      expect([s.start, s.end], `seed ${seed}, ${step}: the caret is at the end`).toEqual([model[which]!.length, model[which]!.length])
    }
    const cdp = browserName === 'chromium' ? await page.context().newCDPSession(page) : null
    let focused = -1
    const focus = async (which: number) => { if (focused !== which) { await page.locator(sel).nth(which).click(); focused = which } }
    for (let step = 0; step < 40; step++) {
      const x = r()
      const which = r() < 0.6 ? 0 : 1
      if (x < 0.45) {
        const text = Array.from({ length: 3 + Math.floor(r() * 10) }, () => pick([...LETTERS])).join('')
        const writeAt = r() < 0.6 ? 1 + Math.floor(r() * (text.length - 1)) : -1
        await focus(which)
        await page.waitForTimeout(450)
        if (waiting === 0) await quiet(page)
        await draws(page)
        await oneBurst(page)
        log.push(`burst ${which} ${text.length}${writeAt >= 0 ? ' +write' : ''}`)
        const gap = 60 + Math.floor(r() * 80)
        if (writeAt < 0) await typeKeys(page, text, gap)
        else {
          await typeKeys(page, text.slice(0, writeAt), gap)
          waiting++
          await deliver(page, [statusWrite(tasks, n++)])
          await typeKeys(page, text.slice(writeAt), gap)
        }
        await page.waitForTimeout(40)
        const during = await draws(page)
        const typedAsOne = await oneBurst(page)
        model[which] += text
        await same(which, `step ${step} burst`)
        // Judged only when the runner typed it as one burst (oneBurst).
        if (writeAt >= 0 && waiting === 1 && typedAsOne) expect({ MainPage: during.MainPage ?? 0, TodoPanel: during.TodoPanel ?? 0 }, `seed ${seed}, step ${step}: draws inside a burst with a write (${JSON.stringify(during)})`).toEqual({ MainPage: 0, TodoPanel: 0 })
      } else if (x < 0.55) {
        const long = `pasted ${step} ` + 'a long line of pasted words, '.repeat(60 + Math.floor(r() * 60))
        await focus(which)
        log.push(`paste ${which} ${long.length}`)
        await page.keyboard.insertText(long)
        model[which] += long
        await same(which, `step ${step} paste`)
      } else if (x < 0.65 && cdp) {
        // An input method composing two Chinese characters (test data), a write arriving while it composes.
        const half = '你'
        const whole = '你好'
        await focus(which)
        log.push(`ime ${which}`)
        await cdp.send('Input.imeSetComposition', { text: half, selectionStart: 1, selectionEnd: 1 })
        waiting++
        await deliver(page, [statusWrite(tasks, n++)])
        await cdp.send('Input.imeSetComposition', { text: whole, selectionStart: 2, selectionEnd: 2 })
        await cdp.send('Input.insertText', { text: whole })
        model[which] += whole
        await same(which, `step ${step} input method`)
      } else if (x < 0.78) {
        log.push('pause')
        await page.waitForTimeout(AFTER_PAUSE_MS + Math.floor(r() * 400))
        if (waiting > 0) {
          await draws(page)
          await page.waitForTimeout(300)
          // Shown by now: one more write draws the list at once.
          await deliver(page, [statusWrite(tasks, n++)])
          await page.waitForTimeout(600)
          expect((await draws(page)).TodoPanel ?? 0, `seed ${seed}, step ${step}: the list follows a write once nobody types`).toBeGreaterThanOrEqual(1)
          waiting = 0
        }
      } else if (x < 0.86) {
        log.push('write')
        waiting++
        await deliver(page, [statusWrite(tasks, n++)])
      } else if (x < 0.93 && model[0]) {
        // Type, send, scroll: the dense chat takes the words and its box is empty again.
        await focus(0)
        log.push('send+scroll')
        await page.keyboard.press('Enter')
        await expect(page.locator(sel).first(), `seed ${seed}, step ${step}: the box empties on send`).toHaveValue('', { timeout: 15_000 })
        model[0] = ''
        await page.locator(`${REAL_PANEL} .markdown-body`).first().hover()
        await page.mouse.wheel(0, -1_200)
        await page.waitForTimeout(200)
        await page.mouse.wheel(0, 2_400)
        focused = -1
        await same(1, `step ${step} after a send in the other chat`)
      } else {
        // Leave for the Org page, come back, and type at once.
        log.push('switch')
        await page.locator('[data-testid="sidebar-org"]').click()
        await expect(page.locator('[data-testid="org-page"]')).toBeVisible({ timeout: 30_000 })
        await page.locator('.sidebar-home-group a[href="/"]').click()
        await expect(page.locator(HOME_SHOWN).first()).toBeVisible({ timeout: 30_000 })
        focused = -1
        await focus(which)
        await typeKeys(page, 'back', 90)
        model[which] += 'back'
        await same(which, `step ${step} after a page switch`)
      }
    }
    await page.waitForTimeout(AFTER_PAUSE_MS)
    await same(0, 'the end')
    await same(1, 'the end')
    console.log(`TYPING-HOLD random ${browserName} seed ${seed} ${JSON.stringify(log)}`)
    for (const which of [0, 1]) await page.locator(sel).nth(which).fill('')
  })
}
