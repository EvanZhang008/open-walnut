/**
 * A word typed in a plain box while a take's words land stays whole, in a real engine. Shared by
 * box-dictation-typing.spec.ts (a one-line box, Chromium), box-dictation-typing-area.spec.ts (a
 * textarea, Chromium) and box-dictation-typing.webkit.spec.ts (the Mac app's engine). The quick
 * bar, whose take is its own, has box-dictation-typing-quickbar.spec.ts (it holds React's draws
 * with the steps here).
 *
 * 2026-12-19: the rules for someone typing in a box while dictated words arrive
 * (web/src/utils/dictation-landing.ts, R1 to R4) held in the composer only. Every other box with
 * a mic goes through useBoxDictation, which follows them now. The scenarios are the composer's
 * (dictation-typing-helpers.ts, whose steps these use), against two of those boxes as a person
 * finds them in the app:
 *
 *   the new focus tier's name   a one-line MicInput, sent by a button through the box's send gate
 *                               (Settings, Tasks; FocusTiersSection.tsx)
 *   a new command's content     a textarea with its mic inside it (MicField; CommandForm.tsx)
 *
 * And what only a plain box has:
 *
 *   a key typed before React's commit   the hook writes the box itself, in the task the words land
 *     in. Until then the owner's commit was the first to show them: a key typed before it went
 *     into the old text, the owner stored that, and the words were gone. React draws what it is
 *     handed outside an event through its scheduler, which posts over a MessageChannel: the
 *     scenario holds that (`holdDraws`), lets the words arrive, types a key, and lets it go.
 *     WHICH key matters (read 2026-12-20 on the code from before the hook wrote its box, in
 *     Chromium): the first key after a pause lost nothing there. The app's typing watch
 *     (web/src/utils/typing-now.ts, hooks/useHeldWhileTyping.ts) tells its readers at the key
 *     that begins a burst, and React 19 draws what waits from outside an event together with
 *     such an update, so the words were in the box before the letter went in. A key in the
 *     middle of a burst gets no such draw, and that is someone typing without a pause while the
 *     words arrive: so each scenario types one key before the words come (the burst begins),
 *     and the next one right after them. That second key must come while the burst lasts
 *     (TYPING_QUIET_MS after its last key); one that comes later proves nothing, and the
 *     scenario ends with no conclusion.
 *   the send that waits                 words that wait for an input method keep the box's send
 *     waiting; pressed a second time it takes them along. Words that landed and that the box's
 *     owner has not drawn yet keep it waiting too: its send reads the text the owner last drew.
 *     (2026-12-20, read in WebKit: the press on the send took the focus out of the box, the
 *     words that waited landed in the next task, the click came before React drew, and the tier
 *     was named without them.) The scenario holds React's draw, so that the words are not drawn
 *     when the click comes, and presses as a person does, down and then up.
 *   Retry                               a take begun by Retry is a take: what is typed while it
 *     is transcribed is typed during it.
 *
 * Nothing is left to chance: the engine's answers are held until the scenario lets them go. What
 * is judged is the text in the box and where the caret is; each scenario prints what it read.
 */
import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { stubEngine } from './stt-failure-helpers'
import { useSyntheticMic } from './fake-mic'
import { useStandInRecorder } from './webkit-recorder'
import { CHARACTERS, PINYIN, caretTo, composeCommit, composeLetters, draftIn, gate, read, record, say, stop, until, type Engine, type Gate, type TypedBox } from './dictation-typing-helpers'

/** What the canned engine hears: the live preview, the whole clip, and a second take. Short: the tier's name holds 40 characters. */
const DRAFTED = 'why so'
export const FULL = 'why so slow'
const SECOND = 'and more'
export const BEFORE = 'b '

/** How long after its last key a typing burst ends: the app's own constant, read from its source. */
const TYPING_QUIET_MS = Number(/export const TYPING_QUIET_MS = ([\d_]+)/.exec(fs.readFileSync(path.join(import.meta.dirname, '../../../web/src/utils/typing-now.ts'), 'utf8'))?.[1]?.replace(/_/g, ''))
if (!Number.isFinite(TYPING_QUIET_MS)) throw new Error('TYPING_QUIET_MS was not found in web/src/utils/typing-now.ts')

export interface PlainBox extends TypedBox { page: Page; engine: Engine; second: Gate; words: { final: string } }

/** A plain box of the app, by the clicks that bring a person to it. */
export interface BoxKind {
  name: string
  open: (page: Page) => Promise<TypedBox>
}

/** React's draws of what it was handed outside an event can be held and let go. Call before the page loads. */
export async function watchDraws(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const win = window as unknown as { __drawsHeld?: boolean; __letDrawsGo?: () => void }
    const Real = window.MessageChannel
    const held: Array<() => void> = []
    win.__drawsHeld = false
    class Held extends Real {
      constructor() {
        super()
        // Every channel of the page goes through here (the scheduler's is one of them): whatever
        // a caller hands over is passed on as it came.
        const post = this.port2.postMessage.bind(this.port2) as (...given: unknown[]) => void
        this.port2.postMessage = ((...given: unknown[]) => {
          if (win.__drawsHeld) held.push(() => post(...given))
          else post(...given)
        }) as MessagePort['postMessage']
      }
    }
    window.MessageChannel = Held
    win.__letDrawsGo = () => {
      win.__drawsHeld = false
      for (const go of held.splice(0)) go()
    }
  })
}

/** From here React draws nothing it is handed outside an event. A draw already on its way runs first. */
export async function holdDraws(page: Page): Promise<void> {
  await page.evaluate(() => { (window as unknown as { __drawsHeld: boolean }).__drawsHeld = true })
  await page.waitForTimeout(300)
}

export const letDrawsGo = (page: Page) => page.evaluate(() => new Promise<void>((done) => {
  (window as unknown as { __letDrawsGo: () => void }).__letDrawsGo()
  requestAnimationFrame(() => requestAnimationFrame(() => done()))
}))

const pageNow = (page: Page) => page.evaluate(() => performance.now())

/** A key that begins a typing burst (the last one was a while ago). When it was typed, on the page's clock. */
export async function beginBurst(page: Page, letter: string): Promise<number> {
  await page.keyboard.type(letter)
  return pageNow(page)
}

/**
 * The next key of the burst `began` started: someone typing without a pause. A key that comes
 * after the burst ended is the first of a new one, which the app's typing watch makes React
 * draw for: it proves nothing of the gap, so the scenario ends there with no conclusion.
 */
export async function nextKeyOfBurst(page: Page, letter: string, began: number, scenario: string): Promise<void> {
  const gap = Math.round((await pageNow(page)) - began)
  await page.keyboard.type(letter)
  const line = `[dictation-typing] ${scenario}: the next key came ${gap} ms after the one before it (a burst ends ${TYPING_QUIET_MS} ms after its last key)`
  test.info().annotations.push({ type: 'dictation-typing', description: line })
  console.log(line)
  test.skip(gap >= TYPING_QUIET_MS - 100, `no conclusion: the next key came ${gap} ms after the one before it, too late to be in the same typing burst`)
}

/**
 * The text the page keeps for a box, as it is now: a draft of this browser, under the key the box
 * carries. The box's owner writes it on a timer of the page's own when its text is set, so it is
 * read while React's draw is held: the sign that words reached the owner's text where no box
 * shows them (a one-line box the person left, the quick bar's message during a search).
 */
export async function keptText(page: Page, box: Locator): Promise<() => Promise<string>> {
  const key = await box.getAttribute('data-draft-key')
  expect(key, 'the box carries the key its text is kept under').toBeTruthy()
  return () => page.evaluate((k) => localStorage.getItem(k) ?? '', key!)
}

/**
 * What a box holds is a draft the app mirrors on its server, for every window. The fixture server
 * is shared by every spec: what is typed here stays in this page, and nothing another spec typed
 * comes into it. Call before the page loads.
 */
export async function keepDraftsInPage(page: Page): Promise<void> {
  await page.route((url) => url.pathname.startsWith('/api/drafts'), (route) => route.fulfill({ json: route.request().method() === 'GET' ? { drafts: {} } : { ok: true } }))
}

/** The box with a synthetic microphone and an engine that answers when the scenario says so. */
async function openBox(page: Page, kind: BoxKind): Promise<PlainBox> {
  await watchDraws(page)
  await isolateUiPrefs(page)
  await keepDraftsInPage(page)
  // An engine with no recorder of its own (Linux WebKit) gets the stand-in one and a mic with no sound.
  await useStandInRecorder(page)
  const standIn = page.context().browser()?.browserType().name() === 'webkit' && process.platform === 'linux'
  await useSyntheticMic(page, standIn ? { bare: true } : {})
  const lane = await stubEngine(page)
  lane.phase = 'recovered'
  const engine: Engine = { draft: gate(), final: gate() }
  const second = gate()
  const words = { final: FULL }
  // Registered after the canned engine's routes, so these answer first.
  await page.route('**/api/stt/draft', async (route) => {
    await engine.draft.opened
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: DRAFTED, durationMs: 40 }) }).catch(() => undefined)
  })
  let finals = 0
  await page.route('**/api/stt/transcribe**', async (route) => {
    const mine = ++finals
    await (mine === 1 ? engine.final.opened : second.opened)
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: mine === 1 ? words.final : SECOND, durationMs: 60 }) }).catch(() => undefined)
  })
  await loadHome(page)
  const box = await kind.open(page)
  await box.textarea.click()
  await box.textarea.fill('')
  await expect(box.textarea).toBeFocused()
  return { ...box, page, engine, second, words }
}

/** The mic is idle again: the take's words were handed over (they may still wait for an input method). */
const idle = (d: TypedBox) => expect(d.mic).not.toHaveClass(/mic-recording|mic-transcribing/, { timeout: 20_000 })

/**
 * The scenarios every plain box runs. The spec file that registers them runs one scenario at a
 * time (`test.describe.configure({ mode: 'default' })`, once per file: Playwright refuses a
 * second one in the same scope): each records a take, and the tiers the send scenarios add are
 * the server's.
 */
export function registerBoxTypingScenarios(kind: BoxKind): void {
  test(`${kind.name}: a take's words land in a word half typed: the word stays whole, the caret in it, and the words follow it`, async ({ page }) => {
    test.setTimeout(120_000)
    const d = await openBox(page, kind)
    await page.keyboard.type(BEFORE)
    await record(d)
    await stop(d)
    await page.keyboard.type('w12')
    d.engine.final.open()
    const landed = await until(d, 'the words are in the box', (box) => box.value.includes(FULL))
    say(`${kind.name}, words land in a word half typed`, 'the words landed', landed)
    expect(landed, 'the words are behind the word, the caret in it').toMatchObject({ value: `${BEFORE}w12 ${FULL}`, from: `${BEFORE}w12`.length, focused: true })
    await page.keyboard.type('34 ')
    const end = await read(d)
    say(`${kind.name}, words land in a word half typed`, 'the rest of the word typed', end)
    expect(end.value, 'the word is whole and the words are behind it').toBe(`${BEFORE}w1234  ${FULL}`)
    expect(end.from, 'the caret is where the person is typing').toBe(`${BEFORE}w1234 `.length)
  })

  test(`${kind.name}: nobody typing: the words land at the caret, and a word typed then follows them`, async ({ page }) => {
    test.setTimeout(120_000)
    const d = await openBox(page, kind)
    await page.keyboard.type(BEFORE)
    await record(d)
    await stop(d)
    d.engine.final.open()
    const landed = await until(d, 'the words are in the box', (box) => box.value === BEFORE + FULL)
    say(`${kind.name}, nobody typing`, 'the words landed', landed)
    expect(landed, 'the caret is behind the words, in the box').toMatchObject({ from: (BEFORE + FULL).length, to: (BEFORE + FULL).length, focused: true })
    await page.keyboard.type(' x')
    expect((await read(d)).value).toBe(`${BEFORE}${FULL} x`)
  })

  test(`${kind.name}: two takes spoken while one word is typed: the second take's words stand behind the first's`, async ({ page }) => {
    test.setTimeout(120_000)
    const d = await openBox(page, kind)
    await page.keyboard.type(BEFORE)
    await record(d)
    await stop(d)
    await page.keyboard.type('w12')
    d.engine.final.open()
    const first = await until(d, 'the first take\'s words are in the box', (box) => box.value === `${BEFORE}w12 ${FULL}`)
    expect(first.from, 'the caret is in the word').toBe(`${BEFORE}w12`.length)
    await idle(d)
    await record(d)
    await stop(d)
    d.second.open()
    const both = await until(d, 'the second take\'s words are in the box', (box) => box.value.includes(SECOND))
    say(`${kind.name}, two takes while a word is typed`, 'the second take landed', both)
    expect(both.value, 'the takes stand in the order they were spoken').toBe(`${BEFORE}w12 ${FULL} ${SECOND}`)
  })

  test(`${kind.name}: typing behind a live draft, then the stop and the refined words: the person goes on where they were`, async ({ page }) => {
    test.setTimeout(120_000)
    const d = await openBox(page, kind)
    await page.keyboard.type(BEFORE)
    await record(d)
    await draftIn(page, d, d.engine, BEFORE + DRAFTED)
    expect((await read(d)).from, 'the caret is behind the draft\'s words, not at the engine\'s end of the box').toBe((BEFORE + DRAFTED).length)
    await page.keyboard.type(' w12')
    // The stop hands the draft over as the take's words at once; the refined words come later.
    await stop(d)
    await page.keyboard.type('34')
    const stopped = await read(d)
    say(`${kind.name}, typing behind a live draft`, 'after the stop, two more letters', stopped)
    expect(stopped.value, 'the word is whole behind the draft\'s words').toBe(`${BEFORE}${DRAFTED} w1234`)
    d.engine.final.open()
    await until(d, 'the refined words are in the box', (box) => box.value.includes(FULL))
    await page.keyboard.type(' z')
    const end = await read(d)
    say(`${kind.name}, typing behind a live draft`, 'after the refined words, one more word', end)
    expect(end.value, 'the refined words are in, and what was typed is whole behind them').toBe(`${BEFORE}${FULL} w1234 z`)
  })

  test(`${kind.name}: a live draft lands with the caret in the middle of the box: the caret is behind the draft, not at the end of the box`, async ({ page }) => {
    test.setTimeout(120_000)
    const d = await openBox(page, kind)
    await page.keyboard.type('Hi tail')
    await caretTo(d, 2)
    await record(d)
    await draftIn(page, d, d.engine, `Hi ${DRAFTED} tail`)
    const drafted = await read(d)
    say(`${kind.name}, a draft in the middle`, 'the draft landed', drafted)
    expect(drafted.from, 'the caret is behind the draft\'s words').toBe(`Hi ${DRAFTED}`.length)
    await page.keyboard.type('x')
    expect((await read(d)).value, 'a letter typed then is behind the draft').toBe(`Hi ${DRAFTED}x tail`)
  })

  for (const order of ['the last input, then the end', 'the end, then the last input'] as const) {
    test(`${kind.name}: a take's words arrive while pinyin is being composed (${order}): nothing is written until it ends, then the words land behind the characters`, async ({ page }) => {
      test.setTimeout(120_000)
      const d = await openBox(page, kind)
      await page.keyboard.type(BEFORE)
      await record(d)
      await stop(d)
      await composeLetters(d, PINYIN)
      d.engine.final.open()
      await idle(d)
      const held = await read(d)
      say(`${kind.name}, composing, ${order}`, 'the words arrived during the composition', held)
      expect(held.value, 'nothing is written under the composition').toBe(BEFORE + PINYIN)
      await composeCommit(d, PINYIN, CHARACTERS, order === 'the end, then the last input' ? 'first' : 'last')
      const end = await until(d, 'the words are in the box', (box) => box.value.includes(FULL))
      say(`${kind.name}, composing, ${order}`, 'the composition ended and the words landed', end)
      expect(end.value, 'no letter of the composition is left, the characters are whole, the words are behind them').toBe(`${BEFORE}${CHARACTERS} ${FULL}`)
      expect(end.from, 'the caret is where the person is typing, behind the characters').toBe((BEFORE + CHARACTERS).length)
    })
  }

  test(`${kind.name}: a composition whose end the page never hears: the next key lands the words that waited`, async ({ page }) => {
    test.setTimeout(120_000)
    const d = await openBox(page, kind)
    await page.keyboard.type(BEFORE)
    await record(d)
    await stop(d)
    await composeLetters(d, PINYIN)
    await composeCommit(d, PINYIN, CHARACTERS, 'never')
    d.engine.final.open()
    await idle(d)
    const held = await read(d)
    say(`${kind.name}, an end never heard`, 'the words arrived, the box still waits', held)
    expect(held.value, 'nothing is written while the box thinks one composes').toBe(BEFORE + CHARACTERS)
    // An ordinary key: no input method is handling it.
    await page.keyboard.type('x')
    const landed = await until(d, 'the words are in the box', (box) => box.value.includes(FULL))
    say(`${kind.name}, an end never heard`, 'a key was typed and the words landed', landed)
    expect(landed.value, 'the words are behind the word being typed').toBe(`${BEFORE}${CHARACTERS}x ${FULL}`)
    expect(landed.from, 'the caret is in that word').toBe((BEFORE + CHARACTERS).length + 1)
  })

  test(`${kind.name}: a take's words arrive while a real input method is composing (Chromium): the same`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'a real input method can be driven only in Chromium (its debugging protocol)')
    test.setTimeout(120_000)
    const d = await openBox(page, kind)
    await page.keyboard.type(BEFORE)
    await record(d)
    await stop(d)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Input.imeSetComposition', { text: PINYIN, selectionStart: PINYIN.length, selectionEnd: PINYIN.length })
    d.engine.final.open()
    await idle(d)
    const held = await read(d)
    say(`${kind.name}, a real input method`, 'the words arrived during the composition', held)
    expect(held.value, 'nothing is written under the composition').toBe(BEFORE + PINYIN)
    await cdp.send('Input.insertText', { text: CHARACTERS })
    const end = await until(d, 'the words are in the box', (box) => box.value.includes(FULL))
    say(`${kind.name}, a real input method`, 'the input method committed and the words landed', end)
    await cdp.detach()
    expect(end.value, 'no letter of the composition is left, the characters are whole, the words are behind them').toBe(`${BEFORE}${CHARACTERS} ${FULL}`)
    expect(end.from, 'the caret is where the person is typing, behind the characters').toBe((BEFORE + CHARACTERS).length)
  })

  test(`${kind.name}: typing without a pause while the final words arrive, the next key before React draws them: the words and the key are both in the box`, async ({ page }) => {
    test.setTimeout(120_000)
    const name = `${kind.name}, a key before React draws`
    const d = await openBox(page, kind)
    await page.keyboard.type(BEFORE)
    await record(d)
    await stop(d)
    // React draws nothing it is handed from outside an event from here on, until the key is in.
    await holdDraws(page)
    const began = await beginBurst(page, 'w')
    d.engine.final.open()
    // The words are in the box as soon as the hook has them: it writes the box itself, and
    // React's draw is held.
    say(name, 'the words are in the box, React holds its draw', await until(d, 'the words are in the box', (box) => box.value.includes(FULL)))
    await nextKeyOfBurst(page, '1', began, name)
    const typed = await read(d)
    say(name, 'the next key is in, React still holds its draw', typed)
    expect(typed.value, 'the words are behind the word being typed, and the key is in that word').toBe(`${BEFORE}w1 ${FULL}`)
    expect(typed.from, 'the caret is behind the key').toBe(`${BEFORE}w1`.length)
    await letDrawsGo(page)
    await idle(d)
    const after = await read(d)
    say(name, 'React drew', after)
    expect(after.value, 'and React\'s draw changes nothing').toBe(`${BEFORE}w1 ${FULL}`)
    await page.keyboard.type('2 ')
    expect((await read(d)).value, 'the next letters follow the key').toBe(`${BEFORE}w12  ${FULL}`)
  })

  test(`${kind.name}: typing without a pause while a live draft arrives, the next key before React draws it: the draft and the key are both in the box, and the refined words take the draft's place`, async ({ page }) => {
    test.setTimeout(120_000)
    const name = `${kind.name}, a key before React draws a draft`
    const d = await openBox(page, kind)
    await page.keyboard.type(BEFORE)
    // The take asks for its live draft, which waits behind the gate.
    const asked = page.waitForRequest((req) => req.url().includes('/api/stt/draft'), { timeout: 20_000 }).then(() => true, () => false)
    await record(d)
    const drafted = await asked
    const standIn = await page.evaluate(() => !!(window as unknown as { __standInRecorder?: boolean }).__standInRecorder)
    test.skip(standIn && !drafted, 'no conclusion: the recorder here is a stand-in and no live draft came from its take')
    expect(drafted, 'the take asked for a live draft').toBe(true)
    await holdDraws(page)
    const began = await beginBurst(page, 'w')
    d.engine.draft.open()
    // The draft is in the box as soon as the hook has it: React's draw is held.
    await until(d, 'the draft is in the box', (box) => box.value.includes(DRAFTED))
    await nextKeyOfBurst(page, '1', began, name)
    const typed = await read(d)
    say(name, 'the next key is in, React still holds its draw', typed)
    expect(typed.value, 'the draft is behind the word being typed, and the key is in that word').toBe(`${BEFORE}w1 ${DRAFTED}`)
    await letDrawsGo(page)
    // The stop hands the draft over as the take's words; the refined words replace them.
    await stop(d)
    d.engine.final.open()
    const after = await until(d, 'the refined words are in the box', (box) => box.value.includes(FULL))
    say(name, 'the refined words landed', after)
    expect(after.value, 'the words are in once, behind the word').toBe(`${BEFORE}w1 ${FULL}`)
  })
}

/** The new focus tier's name (Settings, Tasks): a one-line MicInput, added by a button through the box's send gate. */
export const TIER_BOX: BoxKind = {
  name: 'a one-line box (the new focus tier)',
  open: async (page) => {
    await page.locator('.sidebar-nav a[href^="/settings"]').first().click()
    await page.getByTestId('settings-nav-tasks').click()
    const section = page.locator('#focus-tiers')
    await section.scrollIntoViewIfNeeded()
    const textarea = section.locator('#focus-tiers-new')
    await expect(textarea).toBeVisible({ timeout: 30_000 })
    return { textarea, mic: textarea.locator('xpath=..').locator('.mic-btn').first() }
  },
}

/** A new command's content (Commands, New command): a textarea with its mic inside it. */
export const COMMAND_BOX: BoxKind = {
  name: 'a textarea (a new command\'s content)',
  open: async (page) => {
    await page.locator('.sidebar-nav a[href^="/settings"]').first().click()
    const link = page.getByTestId('settings-nav-commands')
    await expect(link).toBeVisible({ timeout: 30_000 })
    // The first click can land before the page is ready: it is retried until the URL moves.
    await expect.poll(async () => {
      if (!page.url().includes('/commands')) await link.click({ timeout: 5000 }).catch(() => undefined)
      return page.url()
    }, { timeout: 30_000 }).toContain('/commands')
    await page.getByRole('button', { name: 'New command' }).click()
    const form = page.locator('form.cmd-form')
    const textarea = form.locator('#cmd-content')
    await expect(textarea).toBeVisible({ timeout: 30_000 })
    return { textarea, mic: form.locator('.mic-field').filter({ has: page.locator('#cmd-content') }).locator('.mic-btn').first() }
  },
}

interface Tier { id: string; label: string }
async function tiers(page: Page): Promise<Tier[]> {
  const res = await page.request.get('/api/focus/tiers')
  expect(res.ok()).toBe(true)
  return ((await res.json()) as { tiers: Tier[] }).tiers
}

/** What only the box with a send has: the Add tier button goes through the box's gate. */
export function registerBoxSendScenarios(): void {
  /**
   * The tier box with final words that wait for a composition whose end the page never hears, and
   * the tiers there were. `asked`: every tier the page asks the server for, as it asks, so "made
   * once" and "nothing is made" are read from what the page did, not after a wait.
   */
  const wordsWait = async (page: Page): Promise<{ d: PlainBox; add: Locator; before: Set<string>; label: string; asked: string[] }> => {
    const d = await openBox(page, TIER_BOX)
    const asked: string[] = []
    page.on('request', (req) => {
      if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/focus/tiers') asked.push(req.postData() ?? '')
    })
    const stamp = `T${Date.now().toString(36).slice(-4)} `
    const before = new Set((await tiers(page)).map((t) => t.id))
    await page.keyboard.type(stamp)
    await record(d)
    await stop(d)
    await composeLetters(d, PINYIN)
    await composeCommit(d, PINYIN, CHARACTERS, 'never')
    d.engine.final.open()
    await idle(d)
    expect((await read(d)).value, 'nothing is written while the box thinks one composes').toBe(stamp + CHARACTERS)
    return { d, add: page.locator('#focus-tiers .focus-tiers-add-row button').filter({ hasText: 'Add tier' }), before, label: `${stamp}${CHARACTERS} ${FULL}`, asked }
  }
  const made = async (page: Page, before: Set<string>) => (await tiers(page)).filter((t) => !before.has(t.id))
  const tidy = async (page: Page, before: Set<string>) => {
    for (const t of await made(page, before)) await page.request.delete(`/api/focus/tiers/${t.id}`)
  }

  test('the send pressed while words wait for an input method: leaving the box ends the composition, and one tier is made, with the words', async ({ page }) => {
    test.setTimeout(120_000)
    const { d, add, before, label, asked } = await wordsWait(page)
    try {
      // The press takes the focus out of the box: no input method composes in it any more.
      await add.click()
      await expect.poll(async () => (await made(page, before)).map((t) => t.label), { timeout: 20_000 }).toEqual([label])
      // The page is done with the send once the server's answer emptied the box.
      await expect(d.textarea).toHaveValue('', { timeout: 20_000 })
      expect(asked, 'the page asked for one tier').toHaveLength(1)
      expect(await made(page, before), 'made once').toHaveLength(1)
    } finally { await tidy(page, before) }
  })

  test('the send pressed, and the click comes after the words that waited landed and before React draws them: one tier is made, with the words', async ({ page }) => {
    // Until 2026-12-20 the click found nothing on its way and made the tier at once, from the
    // text the owner last drew: the name without its last words, which were then dropped.
    test.setTimeout(120_000)
    const { d, add, before, label, asked } = await wordsWait(page)
    try {
      await add.scrollIntoViewIfNeeded()
      const kept = await keptText(page, d.textarea)
      const at = await add.boundingBox()
      expect(at, 'the Add tier button is on the page').not.toBeNull()
      // React draws nothing it is handed from outside an event from here on: the words that land
      // are not drawn when the click comes.
      await holdDraws(page)
      // The press as a person makes it. Down: the box loses the focus, no input method composes
      // in it any more, and the words that waited land in the next task. Then up: the click.
      await page.mouse.move(at!.x + at!.width / 2, at!.y + at!.height / 2)
      await page.mouse.down()
      // The words that waited are the owner's now: the text it keeps holds them. The hook does
      // not write a one-line box the person left, and React has not drawn: the box shows the
      // text from before them.
      await expect.poll(kept, { message: 'the words that waited reached the owner\'s text at the press', timeout: 20_000 }).toContain(FULL)
      expect((await read(d)).value, 'React has not drawn them').not.toContain(FULL)
      await page.mouse.up()
      // The tier the press makes. The send that waits for the owner's draw goes in the click
      // itself (React draws at once for what an event sets), so it needs no draw let go.
      await expect.poll(async () => (await made(page, before)).length, { message: 'the press makes a tier', timeout: 20_000 }).toBeGreaterThan(0)
      const first = (await made(page, before)).map((t) => t.label)
      const line = `[dictation-typing] the send before React draws: the tier the press made, React's draw still held: ${JSON.stringify(first)}`
      test.info().annotations.push({ type: 'dictation-typing', description: line })
      console.log(line)
      expect(first, 'the tier has the words').toEqual([label])
      await letDrawsGo(page)
      // React draws what it held: the server's answer to the send emptied the box.
      await expect(d.textarea).toHaveValue('', { timeout: 20_000 })
      expect(asked, 'the page asked for one tier').toHaveLength(1)
      expect((await made(page, before)).map((t) => t.label), 'made once').toEqual([label])
    } finally { await tidy(page, before) }
  })

  test('the send pressed twice while another app is in front (the box\'s blur ends nothing): the first press waits, the second makes the tier with the words', async ({ page }) => {
    // Until 2026-12-19 the second press cancelled the wait and the third waited again: nothing was
    // made until the person typed a key in the box.
    test.setTimeout(120_000)
    const { d, add, before, label, asked } = await wordsWait(page)
    try {
      // Another app in front: the document has no focus, so the box losing it says nothing of the input method.
      await page.evaluate(() => { document.hasFocus = () => false })
      await add.click()
      await expect(add, 'the first press waits for the words').toHaveAttribute('data-dictation-wait', 'true')
      // The send waits: the page asked the server for nothing. A tier the first press made
      // later would be a second one at the end, where exactly one is asked for and made.
      expect(asked, 'the page asked for no tier while the words wait').toHaveLength(0)
      expect(await made(page, before), 'nothing is made while the words wait').toHaveLength(0)
      expect((await read(d)).value, 'and nothing is written under the composition').not.toContain(FULL)
      await add.click()
      await expect.poll(async () => (await made(page, before)).map((t) => t.label), { timeout: 20_000 }).toEqual([label])
      await expect(add).not.toHaveAttribute('data-dictation-wait', 'true')
      expect(asked, 'the page asked for one tier').toHaveLength(1)
    } finally { await tidy(page, before) }
  })

  test('a take that fails and is tried again (Retry): a word typed while it is transcribed is whole, the caret in it, the words behind it', async ({ page, browserName }) => {
    // Until 2026-12-19 "a take runs" was the press on the mic button, which Retry is not.
    test.skip(browserName !== 'chromium', 'the failed take needs a recording, which Linux WebKit\'s stand-in recorder does not give')
    test.setTimeout(120_000)
    const d = await openBox(page, TIER_BOX)
    const retried = gate()
    // Registered last, so these answer first: the take's own pass fails, and the retry (of the
    // stored clip, or of the audio again) is held until the scenario lets it go.
    let failing = true
    const answer = async (route: Parameters<Parameters<Page['route']>[1]>[0]) => {
      if (failing) { await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'fetch failed' }) }); return }
      await retried.opened
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: FULL, durationMs: 60, recordingId: 'rec-e2e-1' }) }).catch(() => undefined)
    }
    await page.route('**/api/stt/transcribe**', answer)
    await page.route('**/api/stt/recordings/*/transcribe', answer)
    await page.keyboard.type(BEFORE)
    await record(d)
    await d.mic.click()
    const bubble = page.locator('.mic-error-bubble').first()
    await expect(bubble).toBeVisible({ timeout: 20_000 })
    failing = false
    await bubble.getByRole('button', { name: 'Retry' }).click()
    await expect(d.mic).toHaveClass(/mic-transcribing/, { timeout: 20_000 })
    await d.textarea.click()
    await d.textarea.press('End')
    await page.keyboard.type('w12')
    retried.open()
    const landed = await until(d, 'the words are in the box', (box) => box.value.includes(FULL))
    say('Retry', 'the retried words landed', landed)
    expect(landed, 'behind the word, the caret in it').toMatchObject({ value: `${BEFORE}w12 ${FULL}`, from: `${BEFORE}w12`.length })
    await page.keyboard.type('34')
    expect((await read(d)).value, 'the word is whole').toBe(`${BEFORE}w1234 ${FULL}`)
  })
}
