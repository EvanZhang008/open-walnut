/**
 * The Calendar's event dialogs draw their keys with the button family (styles/buttons.css), and a key
 * that cannot be pressed reads at full strength (standard.md, "The off key"; the user's pick of
 * 2026-11-29). Through the real UI and the fixture server's mock calendar (test-server.ts); every
 * event this spec makes is its own and deleted after.
 *
 *   - An event: Hide event, Save, Delete in that order, each a small family key: Save the blue main
 *     key, Delete red-worded, its second press ("Really delete?") the solid red confirm, and while it
 *     is armed Save the plain grey key of the same size (one main action at a time).
 *   - Save with no title: off, opaque, the off words on the plain key's grey.
 *   - A read-only calendar's event: Hide event alone; its title's mic is off at full strength (the off
 *     words, nothing faded, its unconfigured fade too) and stays so under the pointer.
 *   - A new event: Cancel the quiet key (a dismissal beside the main action, as in every dialog:
 *     tests/web/dismissal-key-guard.test.ts), Add event off until it has a title, blue once it can be
 *     pressed, and blue while it adds (aria-busy: it is busy, not off).
 *   - A task: Save, Unschedule and Open task, Open task at the row's end.
 *   - On a phone (390 wide): both dialogs are on the phone layer, so every key takes a finger (44 px),
 *     the new event's date, times and calendar pick too, and the armed footer still fits its dialog.
 *   - The new event's title shows the focus edge on its card (rule 19).
 *   - The live "set up dictation" mic reads at its rest colour, never fainter than the off one.
 */
import { test, expect, type Page, type Locator } from '@playwright/test'
import { isolateUiPrefs } from './todo-panel-helpers'
import { calendarSlotPoint } from './calendar-helpers'
import { openDrawer } from './phone-helpers'
import { pixelContrast } from './pixel-contrast'

test.use({ viewport: { width: 1280, height: 900 } })
test.setTimeout(120_000)

const API = `http://localhost:${process.env.PW_TEST_PORT ?? 3457}`

function localDay(offset = 0): string {
  const d = new Date()
  d.setDate(d.getDate() + offset)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

async function openCalendar(page: Page): Promise<void> {
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  await page.click('.sidebar-nav a[href^="/calendar"]')
  await expect(page.locator('.cal-toolbar')).toBeVisible()
}

type Look = { cls: string; opacity: string; color: string; bg: string; radius: number; height: number }
/** The key's settled look: a family key eases between its states (its colour transition), so the
 *  look is read once that has run. */
async function look(key: Locator): Promise<Look> {
  await key.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished.catch(() => undefined))))
  return key.evaluate((el) => {
    const cs = getComputedStyle(el)
    return { cls: el.className, opacity: cs.opacity, color: cs.color, bg: cs.backgroundColor, radius: parseFloat(cs.borderTopLeftRadius), height: el.getBoundingClientRect().height }
  })
}

/** What the family draws for these classes (and the off words), read from probe keys put beside the
 *  dialog's own (a surface can set the grey under a key: --btn-under). */
async function family(host: Locator): Promise<{ plainBg: string; primaryBg: string; dangerText: string; dangerFill: string; offText: string; ghostBg: string }> {
  return host.evaluate((root) => {
    const probe = (cls: string) => {
      const b = document.createElement('button')
      b.className = cls
      b.textContent = 'probe'
      root.appendChild(b)
      const cs = getComputedStyle(b)
      const out = { bg: cs.backgroundColor, color: cs.color }
      b.remove()
      return out
    }
    const words = document.createElement('span')
    words.style.color = 'var(--btn-off-text)'
    root.appendChild(words)
    const offText = getComputedStyle(words).color
    words.remove()
    return {
      plainBg: probe('btn btn-sm').bg,
      primaryBg: probe('btn btn-sm btn-primary').bg,
      dangerText: probe('btn btn-sm btn-danger').color,
      dangerFill: probe('btn btn-sm btn-primary btn-danger').bg,
      offText,
      ghostBg: probe('btn btn-sm btn-ghost').bg,
    }
  })
}

async function createEvent(title: string, calendarId = 'cal-home', hour = 20): Promise<string> {
  const today = localDay(0)
  const res = await fetch(`${API}/api/calendar/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ calendarId, title, start: `${today}T${hour}:00:00`, end: `${today}T${hour}:30:00` }),
  })
  expect(res.ok).toBe(true)
  return ((await res.json()) as { event: { id: string } }).event.id
}

async function eventExists(id: string): Promise<boolean> {
  const today = localDay(0)
  const res = await fetch(`${API}/api/calendar/events?from=${today}&to=${today}`)
  const body = (await res.json()) as { events: Array<{ id: string }> }
  return body.events.some((e) => e.id === id)
}

test.beforeEach(async ({ page }) => {
  await isolateUiPrefs(page)
  await page.addInitScript(() => localStorage.setItem('open-walnut-calendar-grid-settings', JSON.stringify({ zoom: 1, fullDay: true })))
})

test('an event: Hide event, Save and Delete are the family keys; Save off reads at full strength', async ({ page }) => {
  const today = localDay(0)
  const id = await createEvent(`CalKeys ${Date.now()}`)
  try {
    await openCalendar(page)
    const chip = page.locator(`.cal-day-col .cal-chip[data-day="${today}"][data-item-id="event:${id}"]`)
    await chip.scrollIntoViewIfNeeded()
    await chip.click()
    const popover = page.getByTestId('cal-item-popover')
    await expect(popover).toBeVisible()
    const fam = await family(popover.locator('.cal-item-footer'))

    const keys = popover.locator('.cal-item-footer > button')
    await expect(keys).toHaveText(['Hide event', 'Save', 'Delete'])
    const [hide, save, del] = [keys.nth(0), keys.nth(1), keys.nth(2)]
    for (const k of [hide, save, del]) {
      const l = await look(k)
      expect(l.cls).toMatch(/(^|\s)btn btn-sm(\s|$)/)
      expect(l.radius, 'a family key is round').toBeGreaterThanOrEqual(l.height / 2 - 0.5)
      expect(l.height).toBe(28)
    }
    expect((await look(hide)).bg).toBe(fam.plainBg)
    expect((await look(save)).bg).toBe(fam.primaryBg)
    expect((await look(del)).color).toBe(fam.dangerText)

    // The title's mic takes a click (with no dictation set up it opens the setup): it looks like a
    // key that does, at its rest colour, never faded (2026-11-29 review: at 0.55 it read 2.8:1,
    // fainter than the off mic's 6:1).
    const mic = popover.locator('.mic-btn').first()
    await expect(mic).toBeEnabled()
    await page.mouse.move(2, 2)
    const chain = await mic.evaluate((el) => { let op = 1; for (let n: Element | null = el; n; n = n.parentElement) op *= Number(getComputedStyle(n).opacity); return op })
    expect(chain, 'the live mic: nothing faded').toBe(1)
    expect((await look(mic)).color).not.toBe(fam.offText)
    const live = await pixelContrast(mic)
    expect(live.ratio, `the live mic: ${live.words} on ${live.fill}`).toBeGreaterThanOrEqual(4.5)

    // No title: Save cannot be pressed. It loses its blue and reads the off words at full strength.
    await popover.locator('.cal-item-title').fill('')
    await expect(save).toBeDisabled()
    const off = await look(save)
    expect(off.opacity).toBe('1')
    expect(off.color).toBe(fam.offText)
    expect(off.bg).toBe(fam.plainBg)
    expect(off.bg).not.toBe(fam.primaryBg)

    // Delete's first press arms it: the solid red confirm, the one main action; Save steps down to
    // the plain grey key of the same size. Escape leaves the event as it was.
    await popover.locator('.cal-item-title').fill('CalKeys armed')
    await expect(save).toBeEnabled()
    await del.click()
    await expect(del).toHaveText('Really delete?')
    await page.mouse.move(2, 2) // off the key: its look at rest, not under the pointer
    expect((await look(del)).bg).toBe(fam.dangerFill)
    const armedSave = await look(save)
    expect(armedSave.cls).not.toMatch(/btn-primary/)
    expect(armedSave.bg).toBe(fam.plainBg)
    expect(armedSave.height).toBe(28)
    await page.keyboard.press('Escape')
    await expect(popover).toHaveCount(0)
    expect(await eventExists(id)).toBe(true)
  } finally {
    await fetch(`${API}/api/calendar/events/${id}`, { method: 'DELETE' })
  }
})

test('a read-only calendar\'s event shows Hide event alone', async ({ page }) => {
  await openCalendar(page)
  await page.locator('.cal-grid-allday .cal-chip[data-item-id="event:ev-e2e-holiday"]').click()
  const popover = page.getByTestId('cal-item-popover')
  await expect(popover).toBeVisible()
  await expect(popover.locator('.cal-item-footer > button')).toHaveText(['Hide event'])
  expect((await look(popover.locator('.cal-item-footer > button').first())).cls).toMatch(/(^|\s)btn btn-sm(\s|$)/)
  // Its title cannot be changed, so its mic is off: the off words at full strength, its own
  // "not set up" fade gone too, and nothing lights it under the pointer (2026-11-29 review: 2.1:1).
  const mic = popover.locator('.mic-btn').first()
  await expect(mic).toBeDisabled()
  const fam = await family(popover)
  const micLook = async () => {
    const l = await look(mic)
    const chain = await mic.evaluate((el) => { let op = 1; for (let n: Element | null = el; n; n = n.parentElement) op *= Number(getComputedStyle(n).opacity); return op })
    const fade = await mic.evaluate((el) => getComputedStyle(el).filter)
    return { ...l, chain, fade }
  }
  const rest = await micLook()
  expect(rest.chain).toBe(1)
  expect(rest.fade).toBe('none')
  expect(rest.color).toBe(fam.offText)
  await mic.hover({ force: true })
  const under = await micLook()
  expect(under.color).toBe(rest.color)
  expect(under.bg).toBe(rest.bg)
  expect(under.chain).toBe(1)
  await page.keyboard.press('Escape')
})

test('a new event: Cancel is the quiet key; Add event is off until it has a title, and blue while it adds', async ({ page }) => {
  const today = localDay(0)
  const title = `CalKeysNew ${Date.now()}`
  await openCalendar(page)
  const point = await calendarSlotPoint(page, today, 15)
  await page.mouse.click(point.x, point.y)
  const popover = page.locator('.cal-create-popover')
  await expect(popover).toBeVisible()
  await popover.locator('.cal-create-tabs [role="radio"]:has-text("Event")').click()
  const fam = await family(popover.locator('.cal-event-form-footer'))

  const cancel = popover.getByRole('button', { name: 'Cancel', exact: true })
  const add = popover.locator('.cal-event-form-create')
  // One main action per dialog (Add event). Cancel only dismisses, so it is the quiet key beside it,
  // as in every other dialog (standard.md, the key family); an option that does something stays plain.
  expect((await look(cancel)).cls).toMatch(/(^|\s)btn btn-sm btn-ghost(\s|$)/)
  expect((await look(cancel)).bg).toBe(fam.ghostBg)
  expect(fam.ghostBg).not.toBe(fam.plainBg)

  // The title has no box of its own: its card shows the focus edge (rule 19), grey, never a ring.
  const card = popover.locator('.cal-form-card:has(.cal-event-form-title)')
  const edge = () => card.evaluate((el) => {
    const probe = document.createElement('span')
    probe.style.color = 'var(--input-focus-edge, var(--border-strong))'
    el.append(probe)
    const want = getComputedStyle(probe).color
    probe.remove()
    const cs = getComputedStyle(el)
    return { border: cs.borderTopColor, shadow: cs.boxShadow, want }
  })
  await popover.locator('.cal-event-form-title').focus()
  const focused = await edge()
  expect(focused.border).toBe(focused.want)
  expect(focused.shadow).toBe('none')
  await cancel.focus()
  expect((await edge()).border).toBe('rgba(0, 0, 0, 0)')

  await popover.locator('.cal-event-form-title').fill('')
  await expect(add).toBeDisabled()
  const off = await look(add)
  expect(off.opacity).toBe('1')
  expect(off.color).toBe(fam.offText)
  expect(off.bg).toBe(fam.plainBg)

  await popover.locator('.cal-event-form-title').fill(title)
  await expect(popover.getByTestId('cal-event-form-calendar')).toBeEnabled()
  await expect(add).toBeEnabled()
  expect((await look(add)).bg).toBe(fam.primaryBg)

  // While it adds (the fixture's write held back), it says so and keeps its blue: busy, not off.
  let release!: () => void
  const held = new Promise<void>((r) => { release = r })
  await page.route('**/api/calendar/events', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    await held
    await route.continue()
  })
  await add.click()
  await expect(add).toHaveText('Adding…')
  await expect(add).toHaveAttribute('aria-busy', 'true')
  const busy = await look(add)
  expect(busy.opacity).toBe('1')
  expect(busy.bg).toBe(fam.primaryBg)
  release()
  let createdId: string | undefined
  await expect.poll(async () => {
    const res = await fetch(`${API}/api/calendar/events?from=${today}&to=${today}`)
    createdId = ((await res.json()) as { events: Array<{ id: string; title: string }> }).events.find((e) => e.title === title)?.id
    return createdId
  }, { timeout: 10_000 }).toBeTruthy()
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await isolateUiPrefs(page)
  if (createdId) await fetch(`${API}/api/calendar/events/${encodeURIComponent(createdId)}`, { method: 'DELETE' })
})

test('a task: Save, Unschedule and Open task are family keys, Open task at the end', async ({ page }) => {
  const today = localDay(0)
  const res = await fetch(`${API}/api/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: `CalKeysTask ${Date.now()}`, source: 'local', start_date: `${today}T04:00:00` }),
  })
  const { task } = (await res.json()) as { task: { id: string } }
  try {
    await openCalendar(page)
    const chip = page.locator(`.cal-chip[data-item-id="task-start:${task.id}"]`)
    await chip.scrollIntoViewIfNeeded()
    await chip.click()
    const popover = page.getByTestId('cal-item-popover')
    await expect(popover).toBeVisible()
    const keys = popover.locator('.cal-item-footer > button')
    await expect(keys).toHaveText(['Save', 'Unschedule', 'Open task'])
    for (let i = 0; i < 3; i++) expect((await look(keys.nth(i))).cls).toMatch(/(^|\s)btn btn-sm(\s|$)/)
    // Save the one main action; Unschedule and Open task the plain grey key, never a ghost one.
    const fam = await family(popover.locator('.cal-item-footer'))
    expect((await look(keys.nth(0))).bg).toBe(fam.primaryBg)
    for (const i of [1, 2]) { expect((await look(keys.nth(i))).cls).not.toMatch(/btn-ghost|btn-primary/); expect((await look(keys.nth(i))).bg).toBe(fam.plainBg) }
    const footer = (await popover.locator('.cal-item-footer').boundingBox())!
    const open = (await keys.nth(2).boundingBox())!
    expect(Math.abs(footer.x + footer.width - (open.x + open.width))).toBeLessThan(1.5)
    await page.keyboard.press('Escape')
  } finally {
    await fetch(`${API}/api/tasks/${task.id}`, { method: 'DELETE' })
  }
})

/** Each key's tap target as hit testing sees it: its box, grown to its ::before (the phone outset). */
async function targets(keys: Locator): Promise<Array<{ text: string; w: number; h: number; left: number; right: number; top: number; bottom: number }>> {
  return keys.evaluateAll((els) => els.map((el) => {
    const r = el.getBoundingClientRect()
    const b = getComputedStyle(el, '::before')
    const h = b.content !== 'none' && b.position === 'absolute' ? Math.max(r.height, parseFloat(b.height)) : r.height
    const w = b.content !== 'none' && b.position === 'absolute' ? Math.max(r.width, parseFloat(b.width) || r.width) : r.width
    return { text: (el.textContent ?? '').trim(), w, h, left: r.left, right: r.right, top: r.top, bottom: r.bottom }
  }))
}

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('both dialogs join the phone layer: each key takes a finger, and the armed footer fits', async ({ page }) => {
    const today = localDay(0)
    const id = await createEvent(`CalKeysPhone ${Date.now()}`, 'cal-home', 21)
    try {
      // A phone's pages are in the drawer behind the top bar's menu key.
      await page.goto('/')
      await page.waitForLoadState('networkidle')
      await openDrawer(page)
      await page.locator('#primary-sidebar').getByRole('link', { name: 'Calendar' }).click()
      await expect(page.locator('.cal-toolbar')).toBeVisible({ timeout: 15_000 })
      await expect(page.locator('.sidebar.open')).toHaveCount(0)
      const chip = page.locator(`.cal-chip[data-item-id="event:${id}"]`).first()
      await chip.scrollIntoViewIfNeeded()
      await chip.click()
      const popover = page.getByTestId('cal-item-popover')
      await expect(popover).toBeVisible()
      await expect(popover).toHaveClass(/(^|\s)is-phone-layer(\s|$)/)
      const keys = popover.locator('.cal-item-footer > button')
      await expect(keys).toHaveText(['Hide event', 'Save', 'Delete'])
      for (const t of await targets(keys)) { expect(t.h, `${t.text}: 44 px to tap`).toBeGreaterThanOrEqual(44); expect(t.w, `${t.text}: 44 px wide`).toBeGreaterThanOrEqual(44) }
      await keys.nth(2).click()
      await expect(keys.nth(2)).toHaveText('Really delete?')
      const box = (await popover.boundingBox())!
      const armed = await targets(keys)
      for (const t of armed) {
        expect(t.left, `${t.text} inside the dialog`).toBeGreaterThanOrEqual(box.x - 0.5)
        expect(t.right, `${t.text} inside the dialog`).toBeLessThanOrEqual(box.x + box.width + 0.5)
        expect(t.h).toBeGreaterThanOrEqual(44)
      }
      for (let i = 0; i < armed.length; i++) for (let j = i + 1; j < armed.length; j++) {
        const a = armed[i]!, b = armed[j]!
        const apart = a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5
        expect(apart, `${a.text} and ${b.text} do not overlap`).toBe(true)
      }
      await page.keyboard.press('Escape')
      await expect(popover).toHaveCount(0)
      expect(await eventExists(id)).toBe(true)

      // The new-event dialog too.
      const point = await calendarSlotPoint(page, today, 15)
      await page.mouse.click(point.x, point.y)
      const create = page.locator('.cal-create-popover')
      await expect(create).toBeVisible()
      await expect(create).toHaveClass(/(^|\s)is-phone-layer(\s|$)/)
      await create.locator('.cal-create-tabs [role="radio"]:has-text("Event")').click()
      // Every key of the form, not only its footer (2026-11-29 review: the date key took a 28 px tap):
      // the Event / Task switch, the date and times, the calendar pick, the mic, Cancel and Add event.
      // The element that takes the tap, not its wrapper: the time field is the input inside .cal-when-time-wrap.
      const formKeys = create.locator('button:visible, [role="radio"]:visible, select:visible, input.cal-when-time:visible')
      const all = await targets(formKeys)
      expect(all.length).toBeGreaterThan(5)
      for (const t of all) {
        expect(t.h, `${t.text || 'a key'}: 44 px to tap`).toBeGreaterThanOrEqual(44)
        expect(t.w, `${t.text || 'a key'}: 44 px wide`).toBeGreaterThanOrEqual(44)
      }
      // The date, both times and the calendar pick are among them.
      expect(await create.locator('input.cal-when-time:visible').count()).toBe(2)
      expect(await create.locator('.cal-when-part:visible').count()).toBeGreaterThan(0)
      await page.keyboard.press('Escape')
    } finally {
      await fetch(`${API}/api/calendar/events/${id}`, { method: 'DELETE' })
    }
  })
})
