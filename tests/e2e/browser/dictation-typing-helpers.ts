/**
 * A word typed while a take's words land stays whole, in a real engine. Shared by
 * dictation-typing.spec.ts (Chromium) and dictation-typing.webkit.spec.ts (the Mac app's engine).
 *
 * 2026-12-18: the browser fuzz of the mic typed a word at the moment a take's words landed, and
 * the box read "...so much1222x2 w": the word's first letter behind the rest of it. Three ways a
 * landing split a word, and the rules that end them, are in web/src/utils/dictation-landing.ts.
 *
 * Nothing here is left to chance. The engine's answers are held until the scenario lets them go
 * (`engine.draft`, `engine.final`), so the words land between two keys the scenario chose. And
 * the page's frames can be held (`holdFrames`): a key typed while they are held is a key typed
 * before the next frame, which is the gap the first way needed and a busy page gives.
 *
 * What is judged is the text in the box (every word typed is in it whole, where it was typed)
 * and where the caret is. Each scenario prints what it read before it judges.
 *
 * The review of the first fix found four more ways a landing went wrong for a person in the
 * box, and each has its scenario here: a draft that left the caret at the end of the box, a
 * landing that closed the popup of a command being typed, text the + menu put in that moved a
 * live draft's place twice, and a landing written into the text an input method was composing.
 * The review of that found that a composition whose end is never heard held the words for good:
 * one more scenario. (The ways the box's words leave it while words wait for an input method
 * need a running turn and a send that waits for the mic: tests/web/composer-dictation.test.ts
 * runs those in the real composer.) And the review of that found that a second take spoken
 * while one word was typed landed in front of the first take's words: one more.
 *
 * An input method: Chromium's can be driven for real (its debugging protocol), and that scenario
 * judges what the engine leaves in the box. Both engines also get the composition as the events
 * and edits an engine makes (compositionstart, the letters as input events, the committed
 * characters, compositionend), in the two orders engines send the last two: that judges the
 * page's rule (nothing is written while one composes), not an engine's input method.
 *
 * One reading judges nothing: what one undo does after words landed and more was typed (what an
 * engine's own undo keeps of a value written by script is the engine's).
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { DRAFTED, FULL, type Dictation } from './stt-failure-helpers'
import { openPressComposer } from './mic-press-first-frame-helpers'

/**
 * What a scenario reads and presses: a text box and its mic button. The composer's is one, and
 * so is every plain box with a mic (box-dictation-typing-helpers.ts drives those with the same
 * steps).
 */
export interface TypedBox { textarea: Locator; mic: Locator }

export interface Gate { open: () => void; opened: Promise<void> }
export const gate = (): Gate => {
  let open!: () => void
  const opened = new Promise<void>((done) => { open = done })
  return { open, opened }
}

export interface Engine { draft: Gate; final: Gate }

export interface Box { value: string; from: number; to: number; focused: boolean }

/** The frames of the page can be held and let go. Call before the page loads. */
async function watchFrames(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const win = window as unknown as { __framesHeld?: boolean; __letFramesGo?: () => void }
    const real = window.requestAnimationFrame.bind(window)
    const held: FrameRequestCallback[] = []
    win.__framesHeld = false
    window.requestAnimationFrame = (run: FrameRequestCallback): number => {
      if (!win.__framesHeld) return real(run)
      held.push(run)
      return 0
    }
    win.__letFramesGo = () => {
      win.__framesHeld = false
      const due = held.splice(0)
      real((at) => { for (const run of due) run(at) })
    }
  })
}

const holdFrames = (page: Page) => page.evaluate(() => { (window as unknown as { __framesHeld: boolean }).__framesHeld = true })

/** The held frames run, and the two after them. */
const letFramesGo = (page: Page) => page.evaluate(() => new Promise<void>((done) => {
  (window as unknown as { __letFramesGo: () => void }).__letFramesGo()
  requestAnimationFrame(() => requestAnimationFrame(() => done()))
}))

/** The composer with a synthetic microphone and an engine that answers when the scenario says so. */
async function openTyping(page: Page): Promise<{ d: Dictation; engine: Engine }> {
  await watchFrames(page)
  const d = await openPressComposer(page)
  const engine: Engine = { draft: gate(), final: gate() }
  // Registered after the canned engine's routes, so these answer first.
  await page.route('**/api/stt/draft', async (route) => {
    await engine.draft.opened
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: DRAFTED, durationMs: 40 }) }).catch(() => undefined)
  })
  await page.route('**/api/stt/transcribe**', async (route) => {
    await engine.final.opened
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: FULL, durationMs: 60 }) }).catch(() => undefined)
  })
  await d.textarea.click()
  await expect(d.textarea).toBeFocused()
  return { d, engine }
}

export const read = (d: TypedBox): Promise<Box> => d.textarea.evaluate((el) => {
  const box = el as HTMLTextAreaElement
  return { value: box.value, from: box.selectionStart, to: box.selectionEnd, focused: document.activeElement === box }
})

/** Read without waiting on a frame: the box may be read while the page's frames are held. */
export async function until(d: TypedBox, what: string, holds: (box: Box) => boolean, timeout = 20_000): Promise<Box> {
  const end = Date.now() + timeout
  let box = await read(d)
  while (!holds(box) && Date.now() < end) {
    await new Promise((done) => setTimeout(done, 50))
    box = await read(d)
  }
  expect(holds(box), `${what}; the box holds ${JSON.stringify(box)}`).toBe(true)
  return box
}

export const say = (scenario: string, step: string, box: Box): void => {
  const line = `[dictation-typing] ${scenario}: ${step}: ${JSON.stringify(box)}`
  test.info().annotations.push({ type: 'dictation-typing', description: line })
  console.log(line)
}

/**
 * A take is recording, and the microphone has been heard in it. A take stopped before that ends
 * with "Nothing was recorded: the microphone had not started yet" and no words, so a scenario
 * that stops right after the press had nothing to judge when the host was slow to hand over the
 * first sound (2026-12-18: three scenarios of one run). The meter in the button rises above
 * its floor (a column's scaleY of 0.167) with the first sound the page samples. An engine whose
 * recorder is a stand-in hands over a part at every stop, heard or not: nothing to wait for.
 */
export async function record(d: TypedBox): Promise<void> {
  await d.mic.click()
  await expect(d.mic).toHaveClass(/mic-recording/, { timeout: 20_000 })
  const standIn = await d.mic.page().evaluate(() => !!(window as unknown as { __standInRecorder?: boolean }).__standInRecorder)
  if (standIn) return
  await expect.poll(() => d.mic.locator('.mic-waveform-bar').evaluateAll((bars) => bars.some((bar) => {
    const scale = /scaleY\(([\d.]+)\)/.exec((bar as HTMLElement).style.transform)
    return !!scale && Number(scale[1]) > 0.17
  })), { message: 'the microphone is heard in the take', timeout: 20_000 }).toBe(true)
}

/** The take is stopped and its words are on their way. */
export async function stop(d: TypedBox): Promise<void> {
  await d.mic.click()
  await expect(d.mic).toHaveClass(/mic-transcribing/, { timeout: 20_000 })
}

/** A live draft is in the box, which then holds `shown`. An engine whose recorder is a stand-in may give none: no conclusion there. */
export async function draftIn(page: Page, d: TypedBox, engine: Engine, shown: string): Promise<void> {
  engine.draft.open()
  const end = Date.now() + 15_000
  while (Date.now() < end && (await read(d)).value !== shown) await page.waitForTimeout(100)
  const standIn = await page.evaluate(() => !!(window as unknown as { __standInRecorder?: boolean }).__standInRecorder)
  test.skip(standIn && (await read(d)).value !== shown, 'no conclusion: the recorder here is a stand-in and no live draft came from its take')
  expect((await read(d)).value, 'the live draft is in the box').toBe(shown)
}

const BEFORE = 'before '
/** Test data: the letters a pinyin input method shows for "hello" while composing, and the two Chinese characters it commits for them. */
export const PINYIN = 'nihao'
export const CHARACTERS = '\u4f60\u597d'

/** The caret to a place in the box, as a click there puts it. */
export const caretTo = (d: TypedBox, pos: number) => d.textarea.evaluate((el, at) => (el as HTMLTextAreaElement).setSelectionRange(at, at), pos)

/** A composition as an engine makes it: its start, then each letter as an input event that says "composing". */
export const composeLetters = (d: TypedBox, letters: string) => d.textarea.evaluate((el, typed) => {
  const box = el as HTMLTextAreaElement
  box.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  for (const letter of typed) {
    box.setRangeText(letter, box.selectionStart, box.selectionEnd, 'end')
    box.dispatchEvent(new InputEvent('input', { bubbles: true, data: letter, inputType: 'insertCompositionText', isComposing: true }))
  }
}, letters)

/**
 * The input method commits `characters` over its `letters`. `end`: the engines send the
 * composition's end behind the last input event or in front of it; 'never': no end follows, and
 * the last input event still says "composing" (as Chromium's does).
 */
export const composeCommit = (d: TypedBox, letters: string, characters: string, end: 'last' | 'first' | 'never') => d.textarea.evaluate((el, given) => {
  const box = el as HTMLTextAreaElement
  const start = box.selectionStart - given.letters.length
  const commit = () => {
    box.setRangeText(given.characters, start, start + given.letters.length, 'end')
    box.dispatchEvent(given.end === 'never'
      ? new InputEvent('input', { bubbles: true, data: given.characters, inputType: 'insertCompositionText', isComposing: true })
      : new InputEvent('input', { bubbles: true, data: given.characters, inputType: 'insertFromComposition' }))
  }
  const ended = () => box.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: given.characters }))
  if (given.end === 'first') { ended(); commit() } else { commit(); if (given.end === 'last') ended() }
}, { letters, characters, end })

export function registerDictationTypingScenarios(): void {
  test('nobody typing: the words land at the caret, and the caret is behind them in the box', async ({ page }) => {
    test.setTimeout(120_000)
    const { d, engine } = await openTyping(page)
    await page.keyboard.type(BEFORE)
    await record(d)
    await stop(d)
    engine.final.open()
    const landed = await until(d, 'the words are in the box', (box) => box.value === BEFORE + FULL)
    say('nobody typing', 'the words landed', landed)
    expect(landed, 'the caret is behind the words, in the box').toMatchObject({ from: (BEFORE + FULL).length, to: (BEFORE + FULL).length, focused: true })
    await page.keyboard.type(' next')
    expect((await read(d)).value).toBe(`${BEFORE}${FULL} next`)
  })

  test('a letter typed behind a take\'s words before the next frame: the rest of its word follows it', async ({ page }) => {
    test.setTimeout(120_000)
    const { d, engine } = await openTyping(page)
    await page.keyboard.type(BEFORE)
    await record(d)
    await stop(d)
    // The words land, and no frame runs until the first letter is in.
    await holdFrames(page)
    engine.final.open()
    await until(d, 'the words are in the box', (box) => box.value === BEFORE + FULL)
    await page.keyboard.type('w')
    say('a letter before the next frame', 'the letter is in, the frames still held', await read(d))
    await letFramesGo(page)
    await page.keyboard.type('12 ')
    const end = await read(d)
    say('a letter before the next frame', 'the rest of the word typed', end)
    expect(end.value, 'the word is whole, behind the words').toBe(`${BEFORE}${FULL}w12 `)
    expect(end.from, 'the caret is behind the word').toBe(end.value.length)
  })

  test('a take\'s words land in a word half typed: the word stays whole and the words follow it', async ({ page }) => {
    test.setTimeout(120_000)
    const { d, engine } = await openTyping(page)
    await page.keyboard.type(BEFORE)
    await record(d)
    await stop(d)
    await page.keyboard.type('w12')
    engine.final.open()
    const landed = await until(d, 'the words are in the box', (box) => box.value.includes(FULL))
    say('words land in a word half typed', 'the words landed', landed)
    await page.keyboard.type('34 ')
    const end = await read(d)
    say('words land in a word half typed', 'the rest of the word typed', end)
    expect(end.value, 'the word is whole and the words are behind it').toBe(`${BEFORE}w1234  ${FULL}`)
    expect(end.from, 'the caret is where the person is typing').toBe(`${BEFORE}w1234 `.length)

    // A reading, not judged: one undo after words landed and more was typed.
    await page.keyboard.press('ControlOrMeta+z')
    say('words land in a word half typed', 'after one undo (read, not judged)', await read(d))
  })

  test('two takes spoken while one word is typed: the second take\'s words stand behind the first\'s', async ({ page }) => {
    // 2026-12-18 review: the first take's words went in behind the word and left the caret in
    // it, and the second take landed at that caret, in front of the first take's words.
    test.setTimeout(120_000)
    const { d, engine } = await openTyping(page)
    const SECOND = 'and one more'
    let secondTake = false
    const second = gate()
    // Registered last, so it answers first: the second take gets words of its own, when the scenario lets them go.
    await page.route('**/api/stt/transcribe**', async (route) => {
      if (!secondTake) return route.fallback()
      await second.opened
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: SECOND, durationMs: 60 }) }).catch(() => undefined)
    })
    await page.keyboard.type(BEFORE)
    await record(d)
    await stop(d)
    await page.keyboard.type('w12')
    engine.final.open()
    const first = await until(d, 'the first take\'s words are in the box', (box) => box.value === `${BEFORE}w12 ${FULL}`)
    say('two takes while a word is typed', 'the first take landed', first)
    expect(first.from, 'the caret is in the word').toBe(`${BEFORE}w12`.length)
    await expect(d.mic).not.toHaveClass(/mic-recording|mic-transcribing/, { timeout: 20_000 })
    secondTake = true
    await record(d)
    await stop(d)
    second.open()
    const both = await until(d, 'the second take\'s words are in the box', (box) => box.value.includes(SECOND))
    say('two takes while a word is typed', 'the second take landed', both)
    expect(both.value, 'the takes stand in the order they were spoken').toBe(`${BEFORE}w12 ${FULL} ${SECOND}`)
  })

  test('typing behind a live draft, then the stop and the refined words: the person goes on where they were', async ({ page }) => {
    test.setTimeout(120_000)
    const { d, engine } = await openTyping(page)
    await page.keyboard.type(BEFORE)
    await record(d)
    await draftIn(page, d, engine, BEFORE + DRAFTED)
    await page.keyboard.type(' w12')
    say('typing behind a live draft', 'typed behind the draft', await read(d))
    // The stop hands the draft over as the take's words at once; the refined words come later.
    await stop(d)
    await page.keyboard.type('34')
    const stopped = await read(d)
    say('typing behind a live draft', 'after the stop, two more letters', stopped)
    expect(stopped.value, 'the word is whole behind the draft\'s words').toBe(`${BEFORE}${DRAFTED} w1234`)
    engine.final.open()
    await until(d, 'the refined words are in the box', (box) => box.value.includes(FULL))
    await page.keyboard.type(' end')
    const end = await read(d)
    say('typing behind a live draft', 'after the refined words, one more word', end)
    expect(end.value, 'the refined words are in, and what was typed is whole behind them').toBe(`${BEFORE}${FULL} w1234 end`)
  })

  test('a letter typed behind the refined words before the next frame: the rest of its word follows it', async ({ page }) => {
    test.setTimeout(120_000)
    const { d, engine } = await openTyping(page)
    await page.keyboard.type(BEFORE)
    await record(d)
    await draftIn(page, d, engine, BEFORE + DRAFTED)
    await stop(d)
    await until(d, 'the draft\'s words are the take\'s, the caret behind them', (box) => box.value === BEFORE + DRAFTED && box.from === box.value.length)
    await holdFrames(page)
    engine.final.open()
    await until(d, 'the refined words are in the box', (box) => box.value === BEFORE + FULL)
    await page.keyboard.type('w')
    say('a letter behind the refined words', 'the letter is in, the frames still held', await read(d))
    await letFramesGo(page)
    await page.keyboard.type('12 ')
    const end = await read(d)
    say('a letter behind the refined words', 'the rest of the word typed', end)
    expect(end.value, 'the word is whole, behind the refined words').toBe(`${BEFORE}${FULL}w12 `)
  })

  test('typing behind a take\'s words in the middle of the box, then the refined words: the caret stays in the word', async ({ page }) => {
    test.setTimeout(120_000)
    const { d, engine } = await openTyping(page)
    await page.keyboard.type('tail')
    // The caret to the start of the box, as a click there puts it.
    await d.textarea.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(0, 0))
    await record(d)
    await draftIn(page, d, engine, `${DRAFTED} tail`)
    await stop(d)
    await until(d, 'the draft\'s words are the take\'s, the caret behind them', (box) => box.value === `${DRAFTED} tail` && box.from === DRAFTED.length)
    await page.keyboard.type(' w12')
    engine.final.open()
    const refined = await until(d, 'the refined words are in the box', (box) => box.value.includes(FULL))
    say('typing in the middle of the box', 'the refined words landed', refined)
    await page.keyboard.type('34')
    const end = await read(d)
    say('typing in the middle of the box', 'two more letters', end)
    expect(end.value, 'the word is whole where it was typed').toBe(`${FULL} w1234 tail`)
  })

  test('a live draft lands with the caret in the middle of the box, after a space typed in the take: the caret is behind the draft', async ({ page }) => {
    test.setTimeout(120_000)
    const { d, engine } = await openTyping(page)
    await page.keyboard.type('Hi tail')
    await caretTo(d, 2)
    await record(d)
    await page.keyboard.type(' ')
    await draftIn(page, d, engine, `Hi ${DRAFTED} tail`)
    const drafted = await read(d)
    say('a draft in the middle of the box', 'the draft landed', drafted)
    expect(drafted.from, 'the caret is behind the draft\'s words, not at the end of the box').toBe(`Hi ${DRAFTED}`.length)
    await page.keyboard.type('x')
    const end = await read(d)
    say('a draft in the middle of the box', 'a letter typed', end)
    expect(end.value, 'the letter is where the person was typing').toBe(`Hi ${DRAFTED}x tail`)
  })

  test('a live draft lands with the caret in the middle of the box and nothing typed yet: the caret is behind the draft', async ({ page }) => {
    test.setTimeout(120_000)
    const { d, engine } = await openTyping(page)
    await page.keyboard.type('Hi tail')
    await caretTo(d, 2)
    await record(d)
    await draftIn(page, d, engine, `Hi ${DRAFTED} tail`)
    const drafted = await read(d)
    say('a draft in the middle, nothing typed', 'the draft landed', drafted)
    expect(drafted.from, 'the caret is behind the draft\'s words, not at the end of the box').toBe(`Hi ${DRAFTED}`.length)
    await page.keyboard.type('x')
    expect((await read(d)).value, 'a letter typed then is behind the draft').toBe(`Hi ${DRAFTED}x tail`)
  })

  test('a command being typed keeps its popup when a take\'s words land behind it', async ({ page }) => {
    test.setTimeout(120_000)
    const { d, engine } = await openTyping(page)
    await record(d)
    await stop(d)
    await page.keyboard.type('/pro')
    const palette = d.panel.locator('.command-palette')
    await expect(palette.locator('.command-palette-name').first(), 'the command popup is open for "/pro"').toBeVisible({ timeout: 15_000 })
    engine.final.open()
    const landed = await until(d, 'the words are in the box', (box) => box.value.includes(FULL))
    say('a command being typed', 'the words landed', landed)
    expect(landed, 'the words are behind the command, the caret still in it').toMatchObject({ value: `/pro ${FULL}`, from: 4, to: 4 })
    await expect(palette.locator('.command-palette-name').first(), 'the popup is still open').toBeVisible()
  })

  test('a shortcut from the + menu put in in front of a live draft: the take\'s words replace only the draft', async ({ page }) => {
    // The text the page puts in for the person (setRangeText, then an input event) moves the draft's
    // place with it, once. The Schedule prompt is the entry that moved it twice (2026-12-18). This
    // composer is a task's session, whose + menu shows that task's "Add a trigger" row in the
    // Schedule row's place, so the scenario presses the menu's other entry of the same kind. The
    // Schedule row itself is pressed in the real composer by tests/web/composer-dictation.test.ts.
    test.setTimeout(120_000)
    const { d, engine } = await openTyping(page)
    await page.keyboard.type('fix bug')
    await record(d)
    await draftIn(page, d, engine, `fix bug ${DRAFTED}`)
    await caretTo(d, 0)
    await d.panel.locator('.chat-plus-btn').click()
    await d.panel.getByRole('menuitem', { name: 'Mention a task or file', exact: true }).click()
    const put = await until(d, 'the shortcut is in front of the box', (box) => box.value === `@fix bug ${DRAFTED}`)
    say('a shortcut in front of a draft', 'the shortcut is in', put)
    // The stop hands the draft over as the take's words; the refined words replace them.
    await stop(d)
    engine.final.open()
    const end = await until(d, 'the refined words are in the box', (box) => box.value.includes(FULL))
    say('a shortcut in front of a draft', 'the refined words landed', end)
    expect(end.value, 'the words are in once, where the draft was').toBe(`@fix bug ${FULL}`)
  })

  for (const order of ['the last input, then the end', 'the end, then the last input'] as const) {
    test(`a take's words arrive while pinyin is being composed (${order}): nothing is written until it ends, then the words land behind the characters`, async ({ page }) => {
      test.setTimeout(120_000)
      const { d, engine } = await openTyping(page)
      await page.keyboard.type(BEFORE)
      await record(d)
      await stop(d)
      // The composition as an engine makes it: its start, then each letter as an input event.
      await composeLetters(d, PINYIN)
      engine.final.open()
      // The take is over for the mic: its words were handed to the composer, which holds them.
      await expect(d.mic).not.toHaveClass(/mic-recording|mic-transcribing/, { timeout: 20_000 })
      const held = await read(d)
      say(`composing, ${order}`, 'the words arrived during the composition', held)
      expect(held.value, 'nothing is written under the composition').toBe(BEFORE + PINYIN)
      // The input method commits its characters over the letters.
      await composeCommit(d, PINYIN, CHARACTERS, order === 'the end, then the last input' ? 'first' : 'last')
      const end = await until(d, 'the words are in the box', (box) => box.value.includes(FULL))
      say(`composing, ${order}`, 'the composition ended and the words landed', end)
      expect(end.value, 'no letter of the composition is left, the characters are whole, the words are behind them').toBe(`${BEFORE}${CHARACTERS} ${FULL}`)
      expect(end.from, 'the caret is where the person is typing, behind the characters').toBe((BEFORE + CHARACTERS).length)
    })
  }

  test('a composition whose end the page never hears: the next key lands the words that waited', async ({ page }) => {
    // 2026-12-18 review: only a compositionend ended a composition for the composer, so one that
    // was missed left every later draft dropped and every final words waiting until a send.
    test.setTimeout(120_000)
    const { d, engine } = await openTyping(page)
    await page.keyboard.type(BEFORE)
    await record(d)
    await stop(d)
    // A composition starts, its letters go in, the characters are committed over them, and no
    // compositionend follows (the last input event still says "composing", as Chromium's does).
    await composeLetters(d, PINYIN)
    await composeCommit(d, PINYIN, CHARACTERS, 'never')
    engine.final.open()
    await expect(d.mic).not.toHaveClass(/mic-recording|mic-transcribing/, { timeout: 20_000 })
    const held = await read(d)
    say('an end never heard', 'the words arrived, the composer still waits', held)
    expect(held.value, 'nothing is written while the composer thinks one composes').toBe(BEFORE + CHARACTERS)
    // An ordinary key: no input method is handling it.
    await page.keyboard.type('x')
    const landed = await until(d, 'the words are in the box', (box) => box.value.includes(FULL))
    say('an end never heard', 'a key was typed and the words landed', landed)
    expect(landed.value, 'the words are behind the word being typed').toBe(`${BEFORE}${CHARACTERS}x ${FULL}`)
    expect(landed.from, 'the caret is in that word').toBe((BEFORE + CHARACTERS).length + 1)
  })

  test('a take\'s words arrive while a real input method is composing (Chromium): the same', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'a real input method can be driven only in Chromium (its debugging protocol)')
    test.setTimeout(120_000)
    const { d, engine } = await openTyping(page)
    await page.keyboard.type(BEFORE)
    await record(d)
    await stop(d)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Input.imeSetComposition', { text: PINYIN, selectionStart: PINYIN.length, selectionEnd: PINYIN.length })
    say('a real input method', 'the letters are being composed', await read(d))
    engine.final.open()
    await expect(d.mic).not.toHaveClass(/mic-recording|mic-transcribing/, { timeout: 20_000 })
    const held = await read(d)
    say('a real input method', 'the words arrived during the composition', held)
    expect(held.value, 'nothing is written under the composition').toBe(BEFORE + PINYIN)
    await cdp.send('Input.insertText', { text: CHARACTERS })
    const end = await until(d, 'the words are in the box', (box) => box.value.includes(FULL))
    say('a real input method', 'the input method committed and the words landed', end)
    await cdp.detach()
    expect(end.value, 'no letter of the composition is left, the characters are whole, the words are behind them').toBe(`${BEFORE}${CHARACTERS} ${FULL}`)
    expect(end.from, 'the caret is where the person is typing, behind the characters').toBe((BEFORE + CHARACTERS).length)
  })
}
