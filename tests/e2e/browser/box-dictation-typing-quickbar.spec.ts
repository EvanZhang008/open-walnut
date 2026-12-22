/**
 * The quick bar's box takes dictation through the plain boxes' hook (useBoxDictation) with a
 * recorder of its own (web/src/components/quickbar/useQuickTake.ts), in Chromium. The bar has
 * one box: it holds the message, or in a search or a question the query.
 *
 *   - A word typed while a take is being written out stays whole: the words go in behind it
 *     and the caret stays in it ("a take runs" is the recorder's own answer).
 *   - Someone typing without a pause while the take's words arrive: the next key, typed before
 *     React draws them, is typed into them, for the hook writes the box itself
 *     (box-dictation-typing-helpers.ts says how React's draw is held, and why it has to be a
 *     key in the middle of a burst).
 *   - In a search with nothing typed yet, the words of the take before it are the message's
 *     alone: nothing of them shows in the query box, and a key typed before React draws is
 *     the query's alone. 2026-12-19: an empty query reads as the empty message, and the hook,
 *     which told a box that shows another text by reading it, wrote the words into the query
 *     once it wrote its box itself. The bar hands the hook no box outside the message now.
 *
 * The engine, the people list and the send are stubbed (quick-bar-helpers.ts); the take's words
 * come when the scenario says so, and no live draft comes at all. What is judged is the text in
 * the box and where the caret is; each scenario prints what it read. The stand-in rules for the
 * same lines run in tests/web/quickbar-take-dictation.test.ts.
 */
import { expect, test, type Page } from '@playwright/test'
import { isolateUiPrefs } from './todo-panel-helpers'
import { useSyntheticMic } from './stt-failure-helpers'
import { bar, openApp, pinFlag, stubAll, type Sends } from './quick-bar-helpers'
import { gate, read, say, until, type Gate, type TypedBox } from './dictation-typing-helpers'
import { BEFORE, FULL, beginBurst, holdDraws, keepDraftsInPage, keptText, letDrawsGo, nextKeyOfBurst, watchDraws } from './box-dictation-typing-helpers'

// Each scenario records a take: one at a time.
test.describe.configure({ mode: 'default' })

const OPEN = 'Meta+k'
const MIC = 'Meta+Shift+k'

interface Quick extends TypedBox { final: Gate; sends: Sends }

/** The bar's one text box, whatever it holds ("Message", "Search tasks"). */
const boxOf = (page: Page) => page.locator('.qb-center textarea.qb-text')

/** The bar open for typing, its message empty, with a synthetic microphone and an engine that answers when the scenario says so. */
async function openQuick(page: Page): Promise<Quick> {
  await watchDraws(page)
  await isolateUiPrefs(page)
  // The message is a draft the app keeps for every window: this page's stays in it.
  await keepDraftsInPage(page)
  await useSyntheticMic(page)
  await pinFlag(page, true)
  const sends = await stubAll(page)
  const draft = gate()
  const final = gate()
  // Registered after the canned engine's routes, so these answer first. The live draft is
  // never let go: the box holds only what the person typed until the take's words come.
  await page.route('**/api/stt/draft', async (route) => {
    await draft.opened
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: '', durationMs: 40 }) }).catch(() => undefined)
  })
  await page.route('**/api/stt/transcribe**', async (route) => {
    await final.opened
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: FULL, durationMs: 60 }) }).catch(() => undefined)
  })
  // A search asks the server as it is typed: it finds nothing here.
  await page.route('**/api/v1/quick/tasks**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ tasks: [] }) }))
  await openApp(page)
  // Cmd-K opens the bar for typing (the mic was never turned on in this window), pressed again
  // while the app has not yet taken the key.
  await expect(async () => {
    if (!(await bar(page).isVisible())) await page.keyboard.press(OPEN)
    await expect(bar(page)).toBeVisible({ timeout: 3_000 })
  }).toPass({ timeout: 45_000 })
  const textarea = boxOf(page)
  await textarea.click()
  await textarea.fill('')
  await expect(textarea).toBeFocused()
  await expect(bar(page)).toHaveAttribute('data-recording', 'false')
  return { textarea, mic: page.locator('.qb-center .qb-mic'), final, sends }
}

/**
 * The mic's key starts a take, and the microphone has been heard in it: a take stopped before
 * that ends with no words (dictation-typing-helpers.ts, `record`). The bar's meter rises above
 * its floor (a column's scaleY of 0.2) with the first sound the page samples.
 */
async function takeHeard(page: Page): Promise<void> {
  await page.keyboard.press(MIC)
  await expect(bar(page)).toHaveAttribute('data-recording', 'true', { timeout: 20_000 })
  // Every column of the meter is 3 px wide: the rule names a column by its class (quickbar.css `span.qb-wave-bar`), so a
  // span drawn in the meter without the class would be no column.
  await expect(page.locator('.qb-center .qb-wave span').first()).toHaveCSS('width', '3px')
  await expect.poll(() => page.locator('.qb-center .qb-wave span').evaluateAll((columns) => columns.some((column) => {
    const scale = /scaleY\(([\d.]+)\)/.exec((column as HTMLElement).style.transform)
    return !!scale && Number(scale[1]) > 0.21
  })), { message: 'the microphone is heard in the take', timeout: 20_000 }).toBe(true)
}

/** Esc during a take only stops listening: its words are on their way, they stay in the box, and no count to a send follows. */
async function stopQuietly(page: Page): Promise<void> {
  await page.keyboard.press('Escape')
  await expect(bar(page)).toHaveAttribute('data-recording', 'false', { timeout: 20_000 })
  await expect(page.locator('.qb-center .qb-foot-live'), 'the take is being written out').toHaveText('Finishing the last words', { timeout: 20_000 })
}

test('the quick bar: a word typed while the take is being written out stays whole: the words go in behind it, the caret stays in it', async ({ page }) => {
  test.setTimeout(120_000)
  const d = await openQuick(page)
  await page.keyboard.type(BEFORE)
  await takeHeard(page)
  await stopQuietly(page)
  await page.keyboard.type('w12')
  d.final.open()
  const landed = await until(d, 'the words are in the box', (box) => box.value.includes(FULL))
  say('the quick bar, a word typed while the take is written out', 'the words landed', landed)
  expect(landed, 'the words are behind the word, the caret in it').toMatchObject({ value: `${BEFORE}w12 ${FULL}`, from: `${BEFORE}w12`.length })
  await expect(d.textarea).toBeFocused()
  await page.keyboard.type('34 ')
  const end = await read(d)
  say('the quick bar, a word typed while the take is written out', 'the rest of the word typed', end)
  expect(end.value, 'the word is whole and the words are behind it').toBe(`${BEFORE}w1234  ${FULL}`)
  expect(end.from, 'the caret is where the person is typing').toBe(`${BEFORE}w1234 `.length)
  expect(d.sends.bodies, 'a take stopped with Esc sends nothing').toHaveLength(0)
})

test('the quick bar: typing without a pause while the take\'s words arrive, the next key before React draws them: the words and the key are both in the box', async ({ page }) => {
  test.setTimeout(120_000)
  const name = 'the quick bar, a key before React draws'
  const d = await openQuick(page)
  await page.keyboard.type(BEFORE)
  await takeHeard(page)
  await stopQuietly(page)
  // React draws nothing it is handed from outside an event from here on, until the key is in.
  await holdDraws(page)
  // The key that begins the burst, then the take's words, then the next key of the burst
  // (box-dictation-typing-helpers.ts says why it has to be that one).
  const began = await beginBurst(page, 'w')
  d.final.open()
  // The words are in the box as soon as the hook has them: it writes the box itself, and
  // React's draw is held.
  say(name, 'the words are in the box, React holds its draw', await until(d, 'the words are in the box', (box) => box.value.includes(FULL)))
  await nextKeyOfBurst(page, '1', began, name)
  const typed = await read(d)
  say(name, 'the next key is in, React still holds its draw', typed)
  expect(typed.value, 'the words are behind the word being typed, and the key is in that word').toBe(`${BEFORE}w1 ${FULL}`)
  expect(typed.from, 'the caret is behind the key').toBe(`${BEFORE}w1`.length)
  await letDrawsGo(page)
  const after = await until(d, 'React drew, and the box is as it was', (box) => box.value === `${BEFORE}w1 ${FULL}`)
  say(name, 'React drew', after)
  await page.keyboard.type('2 ')
  expect((await read(d)).value, 'the next letters follow the key').toBe(`${BEFORE}w12  ${FULL}`)
})

test('the quick bar in a search with nothing typed yet, and the words of the take before it arrive: nothing of them shows in the query box, a key typed before React draws is the query\'s alone, and the message holds the words', async ({ page }) => {
  // The bar reads its message a frame after the words (useQuickTake.ts, afterPaint). React's draw
  // is held longer than that here, so the bar's own line about the take is not judged.
  test.setTimeout(120_000)
  const d = await openQuick(page)
  // A take in an empty message, stopped, its words still on their way.
  await takeHeard(page)
  await stopQuietly(page)
  // Tab lists what the bar does. During a take its highlight starts on the people: the arrows
  // go up to the search, and Enter starts it.
  await page.keyboard.press('Tab')
  const search = page.locator('.qb-picker .qb-mode-row[data-mode-row="tasks"]')
  await expect(search).toBeVisible()
  for (let i = 0; i < 6 && (await search.getAttribute('aria-selected')) !== 'true'; i++) await page.keyboard.press('ArrowUp')
  await expect(search).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Enter')
  await expect(bar(page)).toHaveAttribute('data-mode', 'tasks')
  await expect(d.textarea).toBeFocused()
  expect((await read(d)).value, 'the query is empty, as the message is').toBe('')
  const kept = await keptText(page, d.textarea)
  await holdDraws(page)
  // The page hears the words; React holds its draw of the message. No box shows them here, so
  // the sign that the hook handed them to the message is the bar's own: the text it keeps for
  // the message holds them.
  d.final.open()
  await expect.poll(kept, { message: 'the words reached the message the bar keeps', timeout: 20_000 }).toBe(FULL)
  const heard = await read(d)
  say('the quick bar in a search', 'the words arrived, React holds its draw', heard)
  expect(heard.value, 'nothing of the message is in the query box').toBe('')
  await page.keyboard.type('x')
  await letDrawsGo(page)
  const query = await read(d)
  say('the quick bar in a search', 'a key was typed and React drew', query)
  expect(query.value, 'the key is the query, alone').toBe('x')
  // Esc in a search goes back to the message: it holds the words.
  await page.keyboard.press('Escape')
  await expect(bar(page)).toHaveAttribute('data-mode', 'send')
  const message = await until(d, 'the message holds the take\'s words', (box) => box.value === FULL)
  say('the quick bar in a search', 'back to the message', message)
  expect(d.sends.bodies, 'nothing was sent').toHaveLength(0)
})
