/**
 * A press outside the selection takes it away in the press's own frame, and a press that leaves
 * the focus in the place being typed in leaves that place its selection. Shared by
 * press-clears-selection.spec.ts (Chromium) and press-clears-selection.webkit.spec.ts (the Mac
 * app's engine).
 *
 * The page removes the selection when the mouse goes down outside it (main.tsx), so the words are
 * never drawn in the colour of a selection that lost the focus. Since 2026-12-18 every clear goes
 * through releasePageSelection (web/src/utils/selection-release.ts), which leaves the selection
 * alone while the focus is in a place the person types in: in WebKit the caret of that place is
 * part of the selection, and removing it left the place focused and dead. These scenarios hold
 * the two sides of that rule where the press-time clear meets them:
 *
 *   a passage in a reply, picked after the composer was typed in: a press on blank space takes it
 *   away in the press's frame, with the focus wherever the engine left it;
 *   the same passage set by script while the composer keeps the focus: the same;
 *   words picked in the notes editor, then a press on blank space outside it: they go in the
 *   press's frame, and are not left in the colour of a selection without the focus;
 *   the same words, then a press on a button outside the editor: the same. This is the press the
 *   engine does nothing about by itself (it takes the focus out of the editor and leaves the
 *   selection as it is), so it is the one that shows the page's own clear: on blank space that
 *   can be selected the engine collapses the selection whatever the page does;
 *   words picked in the notes editor, then a press on a format key (it keeps the focus in the
 *   editor): they stay selected through the press, and the key formats them.
 *
 * What is read: the selection and the focus before the press, after the press's own handlers and
 * the engine's default, in the task after the first frame (what that frame draws), and after the
 * release. Every scenario prints its readings before it judges them, so a run on other code says
 * what that code does.
 *
 * Nothing here touches sound, and every scenario, passed or failed, ends on the count of
 * AudioContexts made on its page, which is none (no-audio-context.ts): the WebKit file may run on
 * a person's Mac.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { expectNoAudioContext } from './no-audio-context'
import { dragPhrase } from './selection-helpers'
import { PHRASE, SESSION_ID, centreRow, openSession, stubSttStatus } from './voice-selection-helpers'

const API = `http://localhost:${process.env.PW_TEST_PORT ?? 3457}`

/** The selection and the focus at one moment. */
interface SelectionRead {
  text: string
  ranges: number
  collapsed: boolean
  /** The focused element as `tag.class`, or `nothing`. */
  focus: string
}

interface PressRead {
  /** As the press found it: read before any of the page's own listeners. */
  before: SelectionRead
  /** After the press's listeners and the engine's default for it (a task after the event). */
  down: SelectionRead | null
  /** In the task after the first frame's callbacks: what the frame after the press draws. */
  frame: SelectionRead | null
}

/**
 * Every trusted left press is read in the page (`__pressReads`). Call before the page loads. The
 * listener is on the window in the capture phase, so it runs before any of the page's and its
 * frame callback is asked for first: its task after that frame reads what every callback of the
 * frame left behind.
 */
async function watchPresses(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const win = window as unknown as { __pressReads?: PressRead[]; __selectionRead?: () => SelectionRead }
    win.__pressReads = []
    const read = (): SelectionRead => {
      const sel = window.getSelection()
      const at = document.activeElement
      return {
        text: sel?.toString() ?? '',
        ranges: sel?.rangeCount ?? 0,
        collapsed: sel?.isCollapsed ?? true,
        focus: at ? `${at.tagName.toLowerCase()}${at.classList[0] ? `.${at.classList[0]}` : ''}` : 'nothing',
      }
    }
    win.__selectionRead = read
    const tasks: Array<() => void> = []
    const channel = new MessageChannel()
    channel.port1.onmessage = () => { tasks.shift()?.() }
    const inATask = (run: () => void) => { tasks.push(run); channel.port2.postMessage(0) }
    window.addEventListener('mousedown', (e) => {
      if (!e.isTrusted || e.button !== 0) return
      const press: PressRead = { before: read(), down: null, frame: null }
      win.__pressReads!.push(press)
      inATask(() => { press.down = read() })
      requestAnimationFrame(() => inATask(() => { press.frame = read() }))
    }, true)
  })
}

const readNow = (page: Page): Promise<SelectionRead> =>
  page.evaluate(() => (window as unknown as { __selectionRead: () => SelectionRead }).__selectionRead())

/** Two frames: the page has drawn and run what follows that draw. */
const settled = (page: Page) =>
  page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))

/** The mouse goes down at a point and stays down; the press as the page read it, once its frame is drawn. */
async function pressAt(page: Page, at: { x: number; y: number }): Promise<PressRead> {
  const before = await page.evaluate(() => (window as unknown as { __pressReads: PressRead[] }).__pressReads.length)
  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
  await expect.poll(() => page.evaluate((n) => {
    const reads = (window as unknown as { __pressReads: PressRead[] }).__pressReads
    const last = reads[reads.length - 1]
    return reads.length > n && !!last && last.down !== null && last.frame !== null
  }, before), { message: 'the frame after the press is drawn', timeout: 15_000 }).toBe(true)
  return page.evaluate(() => {
    const reads = (window as unknown as { __pressReads: PressRead[] }).__pressReads
    return reads[reads.length - 1]!
  })
}

/** The mouse comes up; what is selected and focused once the page has settled. */
async function release(page: Page): Promise<SelectionRead> {
  await page.mouse.up()
  await settled(page)
  return readNow(page)
}

interface BlankSpot { x: number; y: number; what: string; userSelect: string }

/**
 * A point on blank space: no words under it, no control under it or around it, not in the
 * selection nor on anything the selection is inside of, and outside `outside`. The press-time
 * clear leaves a press on something that holds the selection to the engine, so the spot is in
 * another part of the page.
 */
async function blankSpot(page: Page, outside: string): Promise<BlankSpot> {
  const spot = await page.evaluate((avoidSelector) => {
    const sel = window.getSelection()
    const range = sel && sel.rangeCount ? sel.getRangeAt(0) : null
    const avoid = document.querySelector(avoidSelector)
    // Controls, and anything that takes the focus or a drag itself. A landmark or a list (role="main",
    // role="list") is no control: blank space inside one is still blank space.
    const pressable = [
      'a', 'button', 'input', 'textarea', 'select', 'summary', 'label', 'iframe', 'canvas', 'video',
      '[contenteditable]', '[data-keep-selection]', '[draggable="true"]', '[tabindex]:not([tabindex="-1"])',
      ...['button', 'link', 'tab', 'menuitem', 'menuitemradio', 'menuitemcheckbox', 'option', 'checkbox', 'radio', 'switch', 'slider', 'separator', 'textbox', 'combobox', 'treeitem', 'row', 'gridcell']
        .map((role) => `[role="${role}"]`),
    ].join(', ')
    const wordsUnder = (el: Element, x: number, y: number): boolean => {
      for (const node of Array.from(el.childNodes)) {
        if (node.nodeType !== Node.TEXT_NODE || !(node.textContent ?? '').trim()) continue
        const r = document.createRange()
        r.selectNodeContents(node)
        if (Array.from(r.getClientRects()).some((box) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom)) return true
      }
      return false
    }
    for (let y = window.innerHeight - 20; y > 20; y -= 12) {
      for (let x = 20; x < window.innerWidth - 20; x += 12) {
        const el = document.elementFromPoint(x, y)
        if (!el || el === document.body || el === document.documentElement) continue
        if (avoid && (avoid.contains(el) || el.contains(avoid))) continue
        if (range && range.intersectsNode(el)) continue
        if (el.closest(pressable) || el.closest('svg')) continue
        if (wordsUnder(el, x, y)) continue
        return {
          x, y,
          what: `${el.tagName.toLowerCase()}${el.classList[0] ? `.${el.classList[0]}` : ''}`,
          userSelect: getComputedStyle(el).userSelect || getComputedStyle(el).getPropertyValue('-webkit-user-select'),
        }
      }
    }
    return null
  }, outside)
  expect(spot, `blank space outside ${outside} to press on`).not.toBeNull()
  return spot!
}

/** One line for each press: what a run on any code reads. */
function say(scenario: string, where: string, press: PressRead, after: SelectionRead): void {
  const line = `[press-selection] ${scenario}: pressed ${where}; ${JSON.stringify({ before: press.before, down: press.down, frame: press.frame, after })}`
  test.info().annotations.push({ type: 'press-selection', description: line })
  console.log(line)
}

/** The session's history, the passage centred in it, and the composer's box. */
async function openReply(page: Page): Promise<{ panel: Locator; textarea: Locator; history: string }> {
  await stubSttStatus(page)
  await watchPresses(page)
  await page.goto('/')
  const panel = await openSession(page)
  const textarea = panel.locator('textarea.chat-input-textarea').first()
  await expect(textarea).toBeVisible()
  return { panel, textarea, history: `.session-panel[data-session-id="${SESSION_ID}"] .session-history` }
}

const NOTE_WORDS = 'first line'

/** A note of this test's own, open in the /notes editor with the caret in it. */
async function openNote(page: Page, title: string, repeat: number): Promise<Locator> {
  const name = `${title.replace(/[^a-z0-9]+/gi, ' ').trim().slice(0, 40)} ${repeat}`
  const res = await fetch(`${API}/api/notes-v2/content/PressSelection/${name}.md`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: `# Press\n\n${NOTE_WORDS}\n\nsecond line\n` }),
  })
  expect(res.ok, 'the note is seeded').toBe(true)
  await watchPresses(page)
  await page.goto('/notes')
  const folder = page.locator('.notes-tree-folder', { hasText: 'PressSelection' })
  await folder.waitFor({ state: 'visible', timeout: 60_000 })
  // Once opened the note is also listed under the tree's Recent group: either row opens it.
  const file = page.locator('.notes-tree-file', { hasText: name }).first()
  if (!(await file.isVisible().catch(() => false))) await folder.click()
  await file.click()
  const editor = page.locator('.notes-editor-pane .notes-editor .tiptap').first()
  await expect(editor).toBeVisible({ timeout: 10_000 })
  await expect(editor.locator('p', { hasText: NOTE_WORDS })).toBeVisible()
  // The caret into the note by a click, as a person puts it there. The editor may also take the
  // focus by itself once it has a box (it does in Chromium; in Playwright's Linux WebKit it was
  // read not to, 2026-12-18): it leaves a focus that is already in it alone, and two frames here
  // let one that was on its way land before the drag.
  const last = editor.locator('p', { hasText: 'second line' })
  const box = (await last.boundingBox())!
  await last.click({ position: { x: box.width - 3, y: box.height / 2 } })
  await expect(editor).toBeFocused({ timeout: 10_000 })
  await settled(page)
  return editor
}

const EDITOR = '.notes-editor-pane .notes-editor .tiptap'

export function registerPressClearsSelectionScenarios(): void {
  test.describe('a press and the selection', () => {
    test.afterEach(async ({ page }, info) => { await expectNoAudioContext(page, info.title) })
    pressClearsSelectionScenarios()
  })
}

function pressClearsSelectionScenarios(): void {
  test('a passage picked in a reply after the composer was typed in, then a press on blank space: gone in the press\'s frame', async ({ page }) => {
    test.setTimeout(120_000)
    const { panel, textarea, history } = await openReply(page)
    await textarea.click()
    await expect(textarea).toBeFocused()
    await centreRow(page, panel)
    await dragPhrase(page, history, PHRASE)
    const picked = await readNow(page)
    expect(picked.text).toBe(PHRASE)

    const spot = await blankSpot(page, `.session-panel[data-session-id="${SESSION_ID}"]`)
    const press = await pressAt(page, spot)
    const after = await release(page)
    say(`a passage picked in a reply (the focus after the pick: ${picked.focus})`, `${spot.what}, user-select ${spot.userSelect}`, press, after)

    expect(press.before.text, 'the passage was selected when the press came').toBe(PHRASE)
    expect(press.frame!.text, 'the frame after the press draws no selection').toBe('')
    expect(after.text).toBe('')
  })

  test('a passage selected by script while the composer keeps the focus, then a press on blank space: gone in the press\'s frame', async ({ page }) => {
    test.setTimeout(120_000)
    const { panel, textarea, history } = await openReply(page)
    await centreRow(page, panel)
    await textarea.click()
    await expect(textarea).toBeFocused()
    // No gesture leaves the focus in the box and a passage selected in a reply (the pick takes the
    // focus out of the box): only script does, so script sets it here.
    await page.evaluate(({ scope, needle }) => {
      for (const root of Array.from(document.querySelectorAll(scope))) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const at = (n as Text).data.indexOf(needle)
          if (at === -1) continue
          window.getSelection()!.setBaseAndExtent(n, at, n, at + needle.length)
          return
        }
      }
      throw new Error('the passage is not on the page')
    }, { scope: history, needle: PHRASE })
    const set = await readNow(page)
    expect(set.text).toBe(PHRASE)

    const spot = await blankSpot(page, `.session-panel[data-session-id="${SESSION_ID}"]`)
    const press = await pressAt(page, spot)
    const after = await release(page)
    say(`a passage selected by script (the focus after it: ${set.focus})`, `${spot.what}, user-select ${spot.userSelect}`, press, after)

    expect(press.before.text, 'the passage was selected when the press came').toBe(PHRASE)
    expect(press.frame!.text, 'the frame after the press draws no selection').toBe('')
    expect(after.text).toBe('')
  })

  test('words picked in the notes editor, then a press on blank space outside it: gone in the press\'s frame', async ({ page }) => {
    test.setTimeout(120_000)
    const editor = await openNote(page, test.info().title, test.info().repeatEachIndex)
    await dragPhrase(page, EDITOR, NOTE_WORDS)
    const picked = await readNow(page)
    expect(picked.text).toBe(NOTE_WORDS)
    await expect(editor).toBeFocused()

    const spot = await blankSpot(page, '.notes-editor-pane')
    const press = await pressAt(page, spot)
    const after = await release(page)
    say('words picked in the notes editor, a press outside it', `${spot.what}, user-select ${spot.userSelect}`, press, after)

    expect(press.before.text, 'the words were selected when the press came').toBe(NOTE_WORDS)
    expect(press.frame!.text, 'the frame after the press draws no selection: the words are not left in the colour of a selection without the focus').toBe('')
    expect(after.text).toBe('')
  })

  test('words picked in the notes editor, then a press on a button outside it: gone in the press\'s frame', async ({ page }) => {
    test.setTimeout(120_000)
    await openNote(page, test.info().title, test.info().repeatEachIndex)
    await dragPhrase(page, EDITOR, NOTE_WORDS)
    const picked = await readNow(page)
    expect(picked.text).toBe(NOTE_WORDS)

    // A plain button of the notes list. A press on it takes the focus out of the editor (to the
    // button, or to nothing in an engine that gives a pressed button no focus) and no listener of
    // its own touches the selection. Let go away from it: the press is no click, no folder is made.
    const button = page.locator('.notes-tree-actions').getByRole('button', { name: 'New folder' })
    const box = (await button.boundingBox())!
    const away = await blankSpot(page, '.notes-editor-pane')
    const press = await pressAt(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 })
    await page.mouse.move(away.x, away.y)
    const after = await release(page)
    say('words picked in the notes editor, a press on a button outside it', 'the New folder button of the notes list', press, after)

    expect(press.before.text, 'the words were selected when the press came').toBe(NOTE_WORDS)
    expect(press.frame!.focus, 'the press took the focus out of the editor').not.toBe(picked.focus)
    expect(press.frame!.text, 'the frame after the press draws no selection: the words are not left in the colour of a selection without the focus').toBe('')
    expect(after.text).toBe('')
  })

  test('words picked in the notes editor, then a press on a format key: they stay selected, and the key formats them', async ({ page }) => {
    test.setTimeout(120_000)
    const editor = await openNote(page, test.info().title, test.info().repeatEachIndex)
    await dragPhrase(page, EDITOR, NOTE_WORDS)
    const picked = await readNow(page)
    expect(picked.text).toBe(NOTE_WORDS)

    // Bold keeps the focus in the editor (its mousedown is prevented) and acts on the click.
    const bold = page.locator('.notes-format-toolbar').getByRole('button', { name: /^Bold/ })
    const box = (await bold.boundingBox())!
    const press = await pressAt(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 })
    const after = await release(page)
    say('words picked in the notes editor, a press on Bold', 'the Bold key of the format row', press, after)

    expect(press.before.text, 'the words were selected when the press came').toBe(NOTE_WORDS)
    expect(press.frame!.text, 'the words stay selected while the key is held').toBe(NOTE_WORDS)
    expect(press.frame!.focus, 'and the focus stays in the editor').toBe(picked.focus)
    await expect(editor.locator('strong', { hasText: NOTE_WORDS }), 'the key formatted the words').toBeVisible()
    expect(after.text, 'still selected after the key').toBe(NOTE_WORDS)
    await expect(editor).toBeFocused()
  })
}
