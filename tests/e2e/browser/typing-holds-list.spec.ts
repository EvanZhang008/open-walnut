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
 *  Time (the key budget: 50 ms from a key to its frame). Rounds of the same typing alternate with
 *  no writes and with a write about every 0.7 s. In every round whose times are judged, with
 *  writes or without, no key is over the budget as it holds on this machine: 50 ms where the
 *  reference draw takes what it takes on a fast desktop core, more in proportion on a slower
 *  machine, never less (cpu-reference.ts longTaskBudget). A round's times are judged when the
 *  machine had a core to spare (cpu-reference.ts machineQuiet) from before its reference draw to
 *  its last key, and that draw is at most MAX_BUDGET_SCALE times a fast core's (so a budget of
 *  150 ms at most; typing-round-judge.ts). The reference is drawn anew for each round, inside
 *  the stretch the machine is judged over, as a host's load moves. Every round's times are
 *  printed, judged or not. With no judged round of each kind the test says NO CONCLUSION and is
 *  skipped, never passed: a time on a loaded or a much slower machine says nothing either way. A
 *  draws rule that failed stays a failure.
 *
 *  A key with no time fails its round on any machine: every key typed has the frame after it.
 *
 *  A toast (judged on any machine). A notice the server sends toasts while he types and is taken
 *  down by its own timer 3 s later, inside the same burst. Home, its task list and the chat
 *  columns draw 0 times for it: they read the notifications for what they do with them, never the
 *  toast stack (web/src/contexts/notifications/notification-context.ts). Before, each of them read
 *  the context that holds the stack, and one toast drew Home twice, its list twice and the four
 *  columns' bodies eight times, between his keys (2026-12-18, read in a browser on this page).
 *
 *  A row (judged on any machine; the last test). What waited is read off the page, not off a
 *  count: a row of the spec's own on screen has its title written by the server while he types.
 *  Inside the typing the row reads as it did; after the pause it reads what the server wrote.
 *
 *  A round says nothing, and is typed again, when the runner stalled between two keys (the page
 *  saw two bursts), or when something the spec did not send reached the page's task list (a task
 *  event, or a list read; typing-hold-page.ts keeps both out): a round with no writes has none.
 *  A gap between two keys is the runner's only when no key waited across it: the runner sends a
 *  key once the page has handled the one before, so a page that holds its main thread makes the
 *  same gap, and then the round is judged, and red for the key that waited (typing-round-judge.ts
 *  gapCause, roundUse; on a machine whose times are not judged the two cannot be told apart, and
 *  the round is typed again). A round typed again prints what it read first: its draws, its
 *  keys' times, the gap and the page's longest task. At most four rounds are typed again.
 *
 *  No try again: a failure of this spec is a failure of the run (the config's retries are off
 *  here), since its draws rule is a count that is the same on any machine.
 *
 *  Old against new: the config builds this tree's front end itself. For the build of another
 *  commit, name it before the config loads: PW_BUILT_SPA=1 WALNUT_WEB_STATIC_DIR=<a copy of that
 *  commit's dist/web/static>. On the build before the hold the draws rule is red.
 *
 * Each key's time is from the key's own event time to the task after the frame that follows it,
 * read inside the page, so the test process and its pipe are not in it.
 */
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { draftComposer, REAL_PANEL } from './draft-helpers'
import { serveProductionBundle } from './production-bundle'
import { FAST_CORE_ISOLATED_MS, isolatedReferenceWallMs, longTaskBudget, machineQuiet } from './cpu-reference'
import { servedBuildDir } from './test-spa'
import {
  AFTER_PAUSE_MS, COUNTED, HOME_SHOWN, KEY_BUDGET_MS, KEY_GAP_MS, LETTERS, NEW_TASK, WRITE_GAP_MS,
  ROW_TITLE, boxState, deliver, draws, keySummary, keyTimes, longTasks, oneBurst, only, openHeavyHome, ownRowOnScreen, quiet, statusWrite, typeKeys, widestKeyGap, type Counts, type KeySummary,
} from './typing-hold-page'
import { anchorSend, endWithoutConclusion, listenerNote, unconcluded } from './event-start'
import { openListProject } from './todo-panel-helpers'
import { MAX_BUDGET_SCALE, gapCause, roundUse, timeIsJudged, type GapCause, worstKey } from './typing-round-judge'

test.use({ viewport: { width: 1312, height: 790 } })
// No try again (review r3 R3-I3c): the config tries a failed test twice more in CI, and a draws
// rule that fails one run in three would end as flaky, not failed.
test.describe.configure({ mode: 'default', retries: 0 })
test.setTimeout(900_000)
// The build he runs, before anything else of a test: the development build draws every body twice,
// and a count or a time read there is React's debugging, not the page's.
test.beforeEach(async ({ page }) => { await serveProductionBundle(page) })

/**
 * What a key in a box may draw beside the box: its declared neighbours. A copy by hand, by the
 * box's selector, of the two rows of tests/web/key-draws-registry.json `boxes` that name what
 * they draw (DraftSessionPanel.tsx and SearchField.tsx): the registry lists source files.
 */
const DECLARED: Array<{ is: string; draws: string[]; why: string }> = [
  { is: '.draft-session-panel textarea', draws: ['DraftSessionPanel'], why: 'the draft keeps its words in its own state' },
  { is: '.todo-search-input, .todo-search-field input, .todo-search-field textarea', draws: ['TodoPanel', 'TaskRowBody'], why: 'the task search draws its results' },
]

interface Round extends KeySummary {
  /** Task writes the spec sent inside the typing. */
  writes: number
  /** Keys timed from the listener (event-start.ts): their times are lower bounds. */
  fromListener: number
  /** From the listener only: the keys over the budget on their upper bounds, and the worst upper bound (Infinity: none known). */
  overHereUpper?: number
  upperMax?: number
  /** The round's reference draw, and the key budget as it holds here by it, both in ms. */
  reference: number
  budget: number
  /** Whether the machine had a core to spare from before the reference draw to the last key. */
  quiet: boolean
  /** Whether the round's times are judged: quiet, and the reference within MAX_BUDGET_SCALE of a fast core's. */
  timeJudged: boolean
  /** The widest gap between two keys, the page's longest task, both in ms, and who left a gap of a burst's length. */
  gap: number
  longestTask: number
  gapCause: GapCause
  during: Counts
  after: Counts
}

test('keys typed while the server writes the task list draw neither Home nor the list, and stay within the key budget', async ({ page, browserName }) => {
  const fastCore = FAST_CORE_ISOLATED_MS[browserName]
  if (!fastCore) throw new Error(`no fast-core reference for ${browserName}`)
  const home = await openHeavyHome(page)
  const sel = `${REAL_PANEL} textarea.chat-input-textarea`
  const box = page.locator(sel).first()
  // 9.9 s of keys: under the hold's bound (30 s), so what a round draws is the typing's own.
  const line = Array.from({ length: 90 }, (_, i) => LETTERS[(i * 7) % LETTERS.length]!).join('')
  let n = 0
  const rounds: Round[] = []
  // The build the page is served: this tree's own, or another one the caller named before the
  // config loaded (WALNUT_WEB_STATIC_DIR, test-spa.ts), told here by its folder: the one before
  // the hold, for a pair.
  const build = servedBuildDir() ? 'this-tree' : path.basename(path.resolve(process.env.WALNUT_WEB_STATIC_DIR ?? 'the-dev-server'))
  const plan = [false, true, true, false, false, true]
  let typedAgain = 0
  for (let at = 0; at < plan.length; at++) {
    const withWrites = plan[at]!
    await box.click()
    await box.fill('')
    await quiet(page)
    await keyTimes(page)
    await widestKeyGap(page)
    home.arrived()
    if (withWrites) {
      const frames = Array.from({ length: 30 }, () => statusWrite(home.tasks, n++))
      await page.evaluate(([f, every]) => (window as unknown as { __writesFromNextKey: (f: unknown[], ms: number) => void }).__writesFromNextKey(f, every), [frames, WRITE_GAP_MS] as const)
    }
    // The machine is judged over the reference draw and the typing together: from here to the
    // last key. Drawn before this stretch began, a reference read on a host busy for that second
    // alone doubled the budget of a round that then counted as quiet (review r3 R3-I3b).
    machineQuiet()
    const reference = await isolatedReferenceWallMs(page)
    const budget = longTaskBudget(KEY_BUDGET_MS, reference, fastCore)
    // The reference draw is three long tasks of the spec's own: not the typing's.
    await longTasks(page)
    // The upper bound's start, for keys whose own time is on another clock (event-start.ts).
    const anchor = await anchorSend(page)
    await typeKeys(page, line, KEY_GAP_MS)
    const calm = machineQuiet()
    const timeJudged = timeIsJudged(calm, reference, fastCore)
    // The last key's frame, still inside the typing.
    await page.waitForTimeout(60)
    const during = await draws(page)
    const writes = withWrites ? await page.evaluate(() => (window as unknown as { __writesStop: () => number }).__writesStop()) : 0
    const gap = Math.round(await widestKeyGap(page))
    const longestTask = Math.max(0, ...await longTasks(page))
    const arrived = home.arrived()
    await page.waitForTimeout(AFTER_PAUSE_MS)
    const after = await draws(page)
    const { times, upper, fromListener } = await keyTimes(page, anchor)
    const keys = keySummary(times, budget)
    const { worstKeyMs, upperMax } = worstKey(keys.max, upper, fromListener)
    const cause = gapCause({ widestGapMs: gap, worstKeyMs, longestTaskMs: longestTask, keyGapMs: KEY_GAP_MS })
    const bounds = fromListener > 0 ? { overHereUpper: keySummary(upper, budget).overHere, upperMax } : {}
    const round: Round = { writes, fromListener, ...bounds, ...keys, reference, budget, quiet: calm, timeJudged, gap, longestTask, gapCause: cause, during: only(during, ['MainPage', 'TodoPanel', 'TaskRowBody', 'SessionPanelBody']), after: only(after, ['MainPage', 'TodoPanel']) }
    const use = roundUse({ cause, timeJudged, notMeant: arrived.taskFrames > writes || arrived.listReads > 0 })
    if (!use.judge) {
      // Not the round this meant to type: it is typed again, never judged. What it read is printed
      // first (it was thrown away, and a page that stalled its own typing left no trace: R3-I3a).
      console.log(`TYPING-HOLD round typed again ${browserName} ${build}: ${use.why}. It read ${JSON.stringify({ ...round, arrived })}`)
      expect(++typedAgain, `rounds that had to be typed again (the last one: ${use.why})`).toBeLessThanOrEqual(4)
      at--
      continue
    }
    rounds.push(round)
    console.log(`TYPING-HOLD round ${browserName} ${build} ${JSON.stringify(round)}`)
    // A gap the page itself made, on a machine whose times are judged: the page's fault, said in
    // so many words. The round is judged like any other below (its draws, and its slow key).
    expect.soft(cause, `the page held a key for ${round.max} ms and left ${gap} ms between two keys (its longest task: ${longestTask} ms), with the machine quiet: its own typing stalled it. Draws inside the typing: ${JSON.stringify(during)}`).not.toBe('page')
    expect((await boxState(page, sel)).value, 'every key typed is in the box').toBe(line)
    expect({ keys: round.keys, missing: round.missing }, 'every key typed has a time: its frame came').toEqual({ keys: line.length, missing: 0 })
    // Soft: on a build without the hold every round still runs and prints what it drew.
    expect.soft({ MainPage: during.MainPage ?? 0, TodoPanel: during.TodoPanel ?? 0 }, `draws inside the typing, ${writes} write(s): ${JSON.stringify(during)}`).toEqual({ MainPage: 0, TodoPanel: 0 })
    if (withWrites) {
      expect(writes, 'writes arrived inside the typing').toBeGreaterThanOrEqual(8)
      expect.soft(after.TodoPanel ?? 0, `what waited shows after the pause: ${JSON.stringify(after)}`).toBeGreaterThanOrEqual(1)
    }
  }
  await box.fill('')
  // The key budget, judged round by round where the round's times are judged (typing-round-judge.ts).
  // From the listener, on the lower bounds (a real red when over), and passed only on the upper ones (event-start.ts).
  const judgedRounds = rounds.filter((r) => r.timeJudged)
  const reasons: string[] = []
  for (const r of judgedRounds) {
    expect.soft(r.overHere, `keys over the ${KEY_BUDGET_MS} ms key budget as it holds here (${r.budget} ms, the reference draw ${r.reference} ms), ${r.writes} write(s): ${JSON.stringify(r)}${listenerNote(r.fromListener, r.keys)}`).toBe(0)
    unconcluded(reasons, `keys over the ${KEY_BUDGET_MS} ms key budget as it holds here (${r.budget} ms), ${r.writes} write(s)`, r.overHere === 0, (r.overHereUpper ?? r.overHere) === 0, JSON.stringify(r))
  }
  const judged = { withWrites: judgedRounds.filter((r) => r.writes > 0).length, withNone: judgedRounds.filter((r) => r.writes === 0).length }
  const notJudged = { busy: rounds.filter((r) => !r.quiet).length, slowerThanTheScale: rounds.filter((r) => r.quiet && !r.timeJudged).length }
  const concluded = judged.withWrites > 0 && judged.withNone > 0
  console.log(`TYPING-HOLD verdict ${browserName} ${build} ${JSON.stringify({ judged, notJudged, concluded, failed: test.info().errors.length > 0 })}`)
  // No conclusion about the time is not a pass. A rule that failed above stays a failure.
  test.skip(test.info().errors.length === 0 && !concluded, `NO CONCLUSION on the key budget: rounds whose times are judged, with writes ${judged.withWrites}, with none ${judged.withNone}; not judged, ${notJudged.busy} on a busy machine and ${notJudged.slowerThanTheScale} with a reference draw over ${MAX_BUDGET_SCALE} times a fast core's. The draws rule held`)
  endWithoutConclusion(test, reasons)
})

test('a key in any text box on show draws only what that box declared, with a list write waiting', async ({ page }) => {
  const { tasks } = await openHeavyHome(page)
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
      let keptFocus = false
      for (let tries = 0; tries < 3 && !typedAsOne; tries++) {
        // Entered as a person enters it, with a press of the pointer. Focus that code takes from
        // the task search box just after its keys is handed back to it (TodoSearchBar.tsx, the
        // typing guard), so the keys meant for the next box went into the search box and its draws
        // were read as that box's (the sweep's first run in a browser, 2026-12-18).
        await box.click()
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
        keptFocus = await box.evaluate((el) => document.activeElement === el)
        await page.waitForTimeout(AFTER_PAUSE_MS)
        after = await draws(page)
        for (let k = 0; k < 5; k++) await page.keyboard.press('Backspace')
      }
      expect(typedAsOne, `${state}, ${facts.name}: five keys typed as one burst within three tries`).toBe(true)
      // Keys that went elsewhere say nothing about this box.
      expect(keptFocus, `${state}, ${facts.name}: the box still has the focus after its five keys (all draws: ${JSON.stringify(during)})`).toBe(true)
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

test('a toast shown and taken down while he types draws neither Home, its task list nor a chat column', async ({ page }) => {
  await openHeavyHome(page)
  const box = page.locator(`${REAL_PANEL} textarea.chat-input-textarea`).first()
  const READ = ['MainPage', 'TodoPanel', 'SessionPanelBody']
  let during: Counts = {}
  let typedAsOne = false
  let life = { seen: 0, gone: 0, end: 0 }
  for (let tries = 0; tries < 3 && !typedAsOne; tries++) {
    const title = `A notice while he types, ${tries}`
    await box.click()
    await quiet(page)
    await oneBurst(page)
    await typeKeys(page, 'xxx', KEY_GAP_MS)
    await page.waitForTimeout(60)
    await draws(page)
    // A notice as the server sends one, of a kind that toasts for 3 s (types.ts TOAST_DURATION_MS),
    // and when it was on show, read in the page.
    await page.evaluate((words) => {
      const w = window as unknown as { __pwSocks: WebSocket[]; __toastLife: { seen: number; gone: number } }
      const sock = w.__pwSocks.find((x) => x.readyState === 1)
      if (!sock?.onmessage) throw new Error('the page has no open socket')
      const at = { seen: 0, gone: 0 }
      w.__toastLife = at
      const look = setInterval(() => {
        const on = [...document.querySelectorAll('.notification-toast')].some((el) => el.textContent?.includes(words))
        if (on && !at.seen) at.seen = performance.now()
        if (!on && at.seen && !at.gone) { at.gone = performance.now(); clearInterval(look) }
      }, 40)
      sock.onmessage(new MessageEvent('message', { data: JSON.stringify({ type: 'event', name: 'notification:new', seq: -1, data: { id: `pw-${words}`, kind: 'sort', severity: 'info', title: words, dedupKey: `pw-${words}`, timestamp: Date.now(), read: false } }) }))
    }, title)
    // He types on for the toast's whole life and more: 44 keys, about 5 s.
    await typeKeys(page, 'x'.repeat(44), KEY_GAP_MS)
    await page.waitForTimeout(60)
    during = await draws(page)
    typedAsOne = await oneBurst(page)
    life = await page.evaluate(() => ({ ...(window as unknown as { __toastLife: { seen: number; gone: number } }).__toastLife, end: performance.now() }))
    await page.waitForTimeout(AFTER_PAUSE_MS)
    await box.fill('')
  }
  console.log(`TYPING-HOLD toast ${JSON.stringify({ during, onShowMs: Math.round(life.gone - life.seen), goneBeforeTheLastKeyMs: Math.round(life.end - life.gone) })}`)
  expect(typedAsOne, 'the keys typed as one burst within three tries').toBe(true)
  expect(life.seen, 'the toast was on show').toBeGreaterThan(0)
  expect(life.gone, 'and was taken down while he was still typing').toBeGreaterThan(life.seen)
  expect(only(during, READ), `draws while the toast came and went (all draws: ${JSON.stringify(during)})`).toEqual({ MainPage: 0, TodoPanel: 0, SessionPanelBody: 0 })
})

// Random use, each seed the same every run: PW_TYPING_SEEDS="3 17 99" picks them.
const SEEDS = (process.env.PW_TYPING_SEEDS ?? '11 23 47').split(/\s+/).map(Number)
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

for (const seed of SEEDS) {
  test(`seed ${seed}: bursts, a long paste, an input method, writes mid-typing, a send, a scroll and a page switch lose nothing`, async ({ page, browserName }) => {
    const { tasks } = await openHeavyHome(page)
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
    // A click on a box that holds words puts the caret where the pointer lands, and the next
    // words went in there, not at the end (the first run of the seeds, 2026-12-18: every word
    // was in the box, some in the middle). He types on at the end: the caret is put there.
    const focus = async (which: number) => {
      if (focused === which) return
      const box = page.locator(sel).nth(which)
      await box.click()
      await box.evaluate((el) => { const b = el as HTMLTextAreaElement; b.setSelectionRange(b.value.length, b.value.length) })
      focused = which
    }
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
        // An input method composing two Chinese characters (test data, as escapes), a write arriving while it composes.
        const half = '\u4f60'
        const whole = '\u4f60\u597d'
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

// What waited shows, read off a row and not off a count (review r2 R2-N2f): a build that lost what
// waited and drew the list for another reason passes every count above. The row is the first of
// the spec's own on screen, the same one every run on this fixture; when the list shows none, the
// group of Project 1 is opened if folded, and its first row brought into sight and taken.
test('a row on screen keeps its title while he types, and reads what the server wrote once he pauses', async ({ page }) => {
  const { tasks } = await openHeavyHome(page)
  // Plain tasks only: Main and the VPs show a title of their role's.
  const own = tasks.filter((t) => !t.org_role).map((t) => String(t.id))
  let id = await ownRowOnScreen(page, own)
  if (!id) {
    const group = page.locator('.todo-group-project').filter({ has: page.locator('.todo-group-project-name', { hasText: /^Project 1$/ }) }).first()
    // Opened only when folded: a press on an open group, its rows out of sight, would fold it.
    await openListProject(page, 'Project 1')
    await expect.poll(async () => {
      const mine = await group.locator('[data-task-id]').evaluateAll((els, ids) => els.findIndex((el) => ids.includes(el.getAttribute('data-task-id') ?? '')), own)
      if (mine >= 0) await group.locator('[data-task-id]').nth(mine).scrollIntoViewIfNeeded()
      return mine
    }, { timeout: 30_000, message: 'Project 1 holds a row of the spec\'s own' }).toBeGreaterThanOrEqual(0)
    await expect.poll(() => ownRowOnScreen(page, own), { timeout: 30_000, message: 'a row of the spec\'s own on screen, Project 1 opened' }).not.toBeNull()
    id = await ownRowOnScreen(page, own)
  }
  const task = tasks.find((t) => t.id === id)!
  const title = page.locator(`.todo-panel [data-task-id="${id}"]`).first().locator(ROW_TITLE).first()
  const box = page.locator(`${REAL_PANEL} textarea.chat-input-textarea`).first()
  console.log(`TYPING-HOLD row ${JSON.stringify({ id, title: await title.innerText() })}`)
  let typedAsOne = false
  for (let tries = 0; tries < 3 && !typedAsOne; tries++) {
    const name = `Renamed while he typed, try ${tries}`
    await box.click()
    await quiet(page)
    await oneBurst(page)
    await typeKeys(page, 'xx', KEY_GAP_MS)
    await deliver(page, [{ task: { ...task, title: name, updated_at: new Date(Date.now() + 60_000 + tries).toISOString() } }])
    await typeKeys(page, 'xxx', KEY_GAP_MS)
    await page.waitForTimeout(60)
    const inside = await title.innerText()
    typedAsOne = await oneBurst(page)
    // Soft: on a build without the hold the test goes on, and the row still ends on the write.
    if (typedAsOne) expect.soft(inside, 'the row inside the typing: as it read before the write').not.toContain(name)
    await expect(title, 'the row after the pause: what the server wrote').toContainText(name, { timeout: AFTER_PAUSE_MS + 15_000 })
    for (let k = 0; k < 5; k++) await page.keyboard.press('Backspace')
  }
  expect(typedAsOne, 'five keys typed as one burst within three tries').toBe(true)
})
