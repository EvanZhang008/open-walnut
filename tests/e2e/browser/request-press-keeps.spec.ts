/**
 * What he did in a Request stays said there, and nothing moves (2026-12-25, a check of the List and of By conversation):
 *
 *  1. Every message acknowledged by its own press, the first one's Undo: each of the others keeps its own.
 *  2. An answer he acknowledged keeps its Undo as the next answer to that question comes.
 *  3. His Reply to the last answer he had not read: that one says "Replied", his sentence says "No reply yet" at once, and
 *     nothing moves, not as the server files his words either. (A Reply reads the one message over its key since 2026-12-25,
 *     7be912d05e; what it leaves unread is walked in thread-reply-greys-one.spec.ts.)
 *  4. A new answer comes while he types and he presses Enter right then: his words are part of the Request he typed them in.
 *     On no frame does what he looks at move, from the answer's arrival on.
 *
 * At the widths of daily use, made-up threads only.
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { nodeSays, startNode } from './thread-reply-card-helpers'
import { T, cleanLook, seedLook, shot, type Look } from './thread-look-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at, items } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = [...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view']
const WIDTHS = [2504, 390] as const, VIEWS = ['time', 'list'] as const
type Width = (typeof WIDTHS)[number]
type View = (typeof VIEWS)[number]
/** A thread of its own for each walk, by width and view: one walk leaves nothing for another. */
const KIND = { undo: 1, next: 2, reply: 3, race: 4, both: 5, jump: 6 } as const
const code = (kind: number, w: Width, v: View) => `${kind}${w === 390 ? 2 : 1}${v === 'list' ? 2 : 1}`
const ID = (kind: number, w: Width, v: View) => `th-0f6${code(kind, w, v)}000000`
const NAMES: Record<number, string> = { 1: 'Pond liner', 2: 'Rain barrel', 3: 'Seed trays', 4: 'Tool shed', 5: 'Hedge trim', 6: 'Bird table' }
const SAID = ['The first part is measured.', 'The second part is ordered.', 'The third part is on its way.']
let look: Look | undefined
let release: RestoreServerFlags | undefined
test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  const now = Date.now(), ago = (min: number) => new Date(now - min * 60_000).toISOString()
  look = await seedLook(request, 'Press keeps', STAMP, ({ thread }) => WIDTHS.flatMap((w) => VIEWS.flatMap((v) => Object.values(KIND).map((k) => {
    const old = (v === 'list' ? 10 : 0) + k, said = SAID.slice(0, k === KIND.undo ? 3 : k === KIND.reply || k === KIND.both ? 2 : 1), c = code(k, w, v)
    const replies = said.map((text, i) => ({ id: `rp-0f6${c}00000${i}`, name: `A${i + 1}`, at: ago(30 - i + old), filedAt: ago(30 - i + old), kind: 'answer', text: `${text} ${c}`, from: 'answer', placed: true }))
    const last = replies.at(-1)!
    return { ...thread(ID(k, w, v), `${NAMES[k]} ${w} ${v}`, [{ id: `tm-0f6${c}0000a1`, at: ago(40 + old), text: `How far is the ${NAMES[k]!.toLowerCase()} ${c}?`, asks: `How far is the ${NAMES[k]!.toLowerCase()}?`, via: 'chat', readsNothing: true, req: 1, round: 'A', answer: { text: last.text, at: last.at }, replies }], 30 + old), reply: last.text, replyAt: last.at }
  }))) as never)
  release = await holdServerFlags(request, (await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))).walnutHome, { ...TIME_SERVER_ON, threads_request_response: true, threads_ack_clear: true })
  await startNode(request, look.lead)
})
test.afterAll(async ({ request }) => { await release?.(request); await cleanLook(request, look) })

async function open(page: Page, width: Width, view: View): Promise<void> {
  await preparePage(page, width < 500 ? { width: 1256, height: 775, theme: 'light' } : { width, height: 1363, theme: 'light' }, FLAGS)
  await openLead(page, look!.project, T.beds[38]!)
  if (width < 500) await page.setViewportSize({ width, height: 844 })
  if (view === 'time') { await at(page, 'org-threads-view-time').click(); await at(page, 'org-threads-time-conversation').click() }
  await framesDrawn(page, 8)
}
/** The items of a thread, or its card in the List. */
const ofThread = (page: Page, id: string, view: View) => (view === 'time' ? items(page) : at(page, 'org-thread')).and(page.locator(`[data-thread-id="${id}"]`))
const button = (el: Locator, name: string) => el.getByRole('button', { name, exact: true }).filter({ visible: true })
const message = (el: Locator, words: string) => el.getByTestId('org-request-response').filter({ hasText: words })
interface Kept { id: string; text: string; sameAs?: string; replies?: Array<{ text: string; acted?: { how: string } }> }
const stored = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/v1/tasks/${look!.lead}/threads?rows=whole&limit=200`)).json()) as { threads: Array<{ id: string; messages: Kept[] }> }).threads.find((t) => t.id === id)!.messages
const pane = (page: Page) => at(page, 'org-threads').first()
/** What is drawn right under `card`, an item or a card. */
async function under(page: Page, card: Locator, view: View): Promise<Locator> {
  const all = view === 'time' ? items(page) : at(page, 'org-thread')
  return all.nth(1 + await all.evaluateAll((els, x) => els.indexOf(x as HTMLElement), await card.elementHandle()))
}
/** How often each walk of a race is run (KEEPS_TRIES): what goes wrong now and then shows in ten. */
const TRIES = Number(process.env.KEEPS_TRIES ?? 2)
interface Frame { t: number; tops: number[] }
/** Reads the top of each of `els` on every frame from now on, a frame for each change; `framesRead` stops it. */
async function readFrames(page: Page, els: Locator[]): Promise<void> {
  const hs = await Promise.all(els.map((x) => x.elementHandle()))
  await page.evaluate((list) => {
    const w = window as Window & { frames?: Frame[] | null }
    interface Frame { t: number; tops: number[] }
    const all: Frame[] = w.frames = []
    const read = () => { if (w.frames !== all) return; const tops = list.map((x) => (x!.isConnected && x!.getClientRects().length ? Math.round(x!.getBoundingClientRect().top * 2) / 2 : NaN)); if (`${all.at(-1)?.tops}` !== `${tops}`) all.push({ t: Math.round(performance.now()), tops }); requestAnimationFrame(read) }
    read()
  }, hs)
}
const framesRead = (page: Page): Promise<Frame[]> => page.evaluate(() => { const w = window as Window & { frames?: Array<{ t: number; tops: number[] }> | null }, f = w.frames!; w.frames = null; return f })
/** The tops of `els` on every frame while `during` runs: the most each was off where it stood. */
async function moved(page: Page, els: Locator[], during: () => Promise<void>): Promise<number[]> {
  const hs = await Promise.all(els.map((x) => x.elementHandle()))
  await page.evaluate((list) => {
    const w = window as Window & { offs?: number[] | null }, was = list.map((x) => x!.getBoundingClientRect().top)
    w.offs = list.map(() => 0)
    const read = () => { if (!w.offs) return; list.forEach((x, i) => { w.offs![i] = Math.max(w.offs![i]!, x!.isConnected ? Math.abs(x!.getBoundingClientRect().top - was[i]!) : 1e4) }); requestAnimationFrame(read) }
    read()
  }, hs)
  await during()
  await framesDrawn(page, 20)
  return page.evaluate(() => { const w = window as Window & { offs?: number[] | null }, o = w.offs!; w.offs = null; return o })
}

for (const width of WIDTHS) for (const view of VIEWS) {
  test(`${width}, ${view}: all acknowledged one by one, the Undo of the first: each of the others keeps its own`, async ({ page, request }) => {
    const id = ID(KIND.undo, width, view), c = code(KIND.undo, width, view)
    await open(page, width, view)
    const card = ofThread(page, id, view)
    await card.first().scrollIntoViewIfNeeded()
    for (const s of SAID) await button(message(card, `${s} ${c}`), 'Acknowledge').click()
    await expect.poll(async () => (await stored(request, id))[0]!.replies!.map((r) => !!r.acted)).toEqual([true, true, true])
    await framesDrawn(page, 10)
    await shot(page, pane(page), `keeps-undo-${view}-${width}-all`)
    // In the List his last press alone has the keys; by conversation each its own.
    const [taken, left] = view === 'time' ? [0, [1, 2]] as const : [2, [1]] as const
    await button(view === 'time' ? message(card, `${SAID[taken]} ${c}`) : card, 'Undo').click()
    await expect.poll(async () => (await stored(request, id))[0]!.replies!.map((r) => !!r.acted)).toEqual(SAID.map((_, i) => i !== taken))
    await expect(button(message(card, `${SAID[taken]} ${c}`), 'Acknowledge')).toBeVisible()
    await framesDrawn(page, 20)
    await shot(page, pane(page), `keeps-undo-${view}-${width}-back`)
    for (const i of left) await expect(button(message(card, `${SAID[i]} ${c}`), 'Undo'), `${SAID[i]} keeps its own`).toBeVisible()
    await expect(button(card, 'Undo')).toHaveCount(left.length)
    // And each does what it says.
    await button(message(card, `${SAID[left[0]]} ${c}`), 'Undo').click()
    await expect.poll(async () => (await stored(request, id))[0]!.replies!.map((r) => !!r.acted)).toEqual(SAID.map((_, i) => i !== taken && i !== left[0]))
  })

  test(`${width}, ${view}: the next answer comes: the one he acknowledged keeps its Undo`, async ({ page, request }) => {
    const id = ID(KIND.next, width, view), c = code(KIND.next, width, view), first = `${SAID[0]} ${c}`, next = `The barrel is full ${c}.`
    await open(page, width, view)
    const card = ofThread(page, id, view)
    await card.first().scrollIntoViewIfNeeded()
    await button(message(card, first), 'Acknowledge').click()
    await expect(button(card, 'Undo')).toBeVisible()
    await expect.poll(async () => (await stored(request, id))[0]!.replies!.map((r) => !!r.acted)).toEqual([true])
    await nodeSays(request, look!.lead, id, { reply: next, state: 'answered' })
    await expect(message(card, next)).toHaveCount(1, { timeout: 30_000 })
    await framesDrawn(page, 20)
    await shot(page, pane(page), `keeps-next-${view}-${width}`)
    await expect(button(message(card, next), 'Acknowledge')).toBeVisible()
    await expect(message(card, first), 'drawn once').toHaveCount(1)
    await expect(card.locator('.org-request-title').first(), 'it asks him to read').toContainText('Needs you')
    await expect(button(message(card, first), 'Undo'), 'its Undo').toBeVisible({ timeout: 5_000 })
    await expect(button(message(card, next), 'Acknowledge')).toBeEnabled()
    await button(message(card, first), 'Undo').click()
    await expect.poll(async () => (await stored(request, id))[0]!.replies!.map((r) => !!r.acted)).toEqual([false, false])
    await expect(button(message(card, first), 'Acknowledge')).toBeVisible()
  })

  test(`${width}, ${view}: two acknowledged by one key, then the next answer comes: their one Undo stands at the last of them`, async ({ page, request }) => {
    const id = ID(KIND.both, width, view), c = code(KIND.both, width, view), next = `The last side is cut ${c}.`
    await open(page, width, view)
    const card = ofThread(page, id, view), acted = async () => (await stored(request, id))[0]!.replies!.map((r) => !!r.acted)
    await card.first().scrollIntoViewIfNeeded()
    await button(card, 'Acknowledge all 2').click()
    await expect(button(card, 'Undo')).toHaveCount(1)
    await expect.poll(acted).toEqual([true, true])
    await framesDrawn(page, 10)
    await shot(page, pane(page), `keeps-both-${view}-${width}-pressed`)
    await nodeSays(request, look!.lead, id, { reply: next, state: 'answered' })
    await expect(button(message(card, next), 'Acknowledge')).toBeEnabled({ timeout: 30_000 })
    await framesDrawn(page, 20)
    await shot(page, pane(page), `keeps-both-${view}-${width}`)
    await expect(button(card, 'Undo')).toHaveCount(1)
    await expect(button(message(card, `${SAID[1]} ${c}`), 'Undo')).toBeVisible({ timeout: 5_000 })
    await button(message(card, `${SAID[1]} ${c}`), 'Undo').click()
    await expect.poll(acted).toEqual([false, false, false])
  })

  test(`${width}, ${view}: his Reply: "Replied" on what it reads, "No reply yet" at once, and nothing moves`, async ({ page, request }) => {
    const id = ID(KIND.reply, width, view), c = code(KIND.reply, width, view), words = `Use the deep ones ${c}`
    await open(page, width, view)
    const card = ofThread(page, id, view), box = card.first().locator('[data-request]').first()
    await card.first().scrollIntoViewIfNeeded()
    const how = async () => (await stored(request, id))[0]!.replies!.map((r) => r.acted?.how)
    await button(message(card, `${SAID[0]} ${c}`), 'Acknowledge').click()
    await expect.poll(how).toEqual(['ack', undefined])
    await box.locator('.org-thread-entry-meta').getByRole('button', { name: 'Reply', exact: true }).click()
    await page.keyboard.type(words)
    await expect(box.locator('textarea')).toHaveValue(words)
    const off = await moved(page, [box, await under(page, card.first(), view)], async () => {
      await page.keyboard.press('Enter')
      await expect(box.locator('.org-request-said').filter({ hasText: words })).toHaveCount(1)
      await expect(box.locator('.org-request-said').filter({ hasText: words }).locator('.org-request-when'), 'beside its time').toContainText('No reply yet')
      await expect(box.locator('.org-request-title'), 'and its name says nothing in its place').not.toContainText(/No reply yet|Acknowledged/)
      await expect.poll(async () => (await stored(request, id)).find((m) => m.text === words)?.sameAs, { timeout: 30_000 }).toBe(`tm-0f6${c}0000a1`)
      await expect.poll(how).toEqual(['ack', 'reply'])
    })
    await page.waitForLoadState('networkidle').catch(() => undefined)
    await framesDrawn(page, 30)
    await shot(page, pane(page), `keeps-reply-${view}-${width}`)
    expect(Math.max(...off), 'the Request and what is below it').toBeLessThan(1)
    await expect(message(card, `${SAID[1]} ${c}`)).toContainText('Replied')
    await expect(message(card, `${SAID[1]} ${c}`)).not.toContainText('Acknowledged')
    await expect(card.getByText(words), 'once').toHaveCount(1)
  })

  test(`${width}, ${view}: an answer comes as he types and he presses Enter: his words are in the Request he typed in`, async ({ page, request }) => {
    const id = ID(KIND.race, width, view), c = code(KIND.race, width, view), words = `Paint it green ${c}, and the door too if there is some left. ${'The rest can wait until the weather is dry again. '.repeat(12).trim()}`, next = `The roof is on ${c}.`
    await open(page, width, view)
    const card = ofThread(page, id, view), box = card.first().locator('[data-request]').first()
    await card.first().scrollIntoViewIfNeeded()
    await box.locator('.org-thread-entry-meta').getByRole('button', { name: 'Reply', exact: true }).click()
    await page.keyboard.insertText(words)
    await nodeSays(request, look!.lead, id, { reply: next, state: 'answered' })
    await expect(message(card, next)).toHaveCount(1, { timeout: 30_000 })
    await framesDrawn(page, 20)
    // More lines than the field shows (six): they end in "Show all" in the room it had, at his send and once filed, and lie on nothing under them.
    const sent = box.getByTestId('org-thread-box-reply-sent'), room = await box.getByTestId('org-thread-box-reply-field').evaluate((el) => { const c = getComputedStyle(el); return el.getBoundingClientRect().height + parseFloat(c.marginTop) + parseFloat(c.marginBottom) })
    const held = async (when: string) => {
      const [row, its, scrolls] = await sent.evaluate((el) => { const r = el.closest('[data-in-room]')!, q = el.querySelector('.org-thread-q')!; return [r.getBoundingClientRect().height, el.getBoundingClientRect().bottom - r.getBoundingClientRect().bottom, q.scrollHeight > q.clientHeight + 1] as const })
      expect.soft(Math.abs(row - room), `${when}: as tall as the field was (${row} for ${room})`).toBeLessThan(1)
      expect.soft(its, `${when}: nothing of it spills`).toBeLessThan(1)
      expect.soft(scrolls, `${when}: the room hides some of the words`).toBe(true)
      await expect.soft(box.getByRole('button', { name: 'Show all', exact: true }), `${when}: and says so`).toHaveCount(1)
    }
    const off = await moved(page, [box, await under(page, card.first(), view)], async () => {
      await page.keyboard.press('Enter')
      await expect(sent).toHaveCount(1)
      await held('at his send')
      await expect.poll(async () => (await stored(request, id)).find((m) => m.text === words)?.sameAs, { timeout: 30_000 }).toBe(`tm-0f6${c}0000a1`)
      await framesDrawn(page, 60)
      await held('filed')
    })
    await shot(page, pane(page), `keeps-race-${view}-${width}`)
    await expect(card.locator('[data-request]'), 'one Request').toHaveCount(1)
    await expect(card.getByText(words), 'once').toHaveCount(1)
    await expect(box.locator('.org-request-said').filter({ hasText: words })).toHaveCount(1)
    expect(Math.max(...off), 'the Request and what is below it').toBeLessThan(1)
  })
  test(`${width}, ${view}: an answer comes as he types, Enter right after: nothing jumps on any frame`, async ({ page, request }) => {
    const id = ID(KIND.jump, width, view), c = code(KIND.jump, width, view)
    await open(page, width, view)
    // By conversation the next answer is under his newest words, an item of their own: one try a run there.
    const tries = view === 'time' ? 1 : TRIES
    const card = ofThread(page, id, view).filter({ hasText: `bird table ${c}?` }), box = card.first().locator('[data-request]').first()
    await card.first().scrollIntoViewIfNeeded()
    const jumps: string[] = []
    for (let i = 0; i < tries; i++) {
      const words = `Put it by the hedge ${c} ${i}`, next = `The table stands ${c} ${i}`, whole = `Two hours of work. ${'It is level and dry. '.repeat(1 + (i % 4) * 4)}${next}.`
      const reply = box.locator('.org-thread-entry-meta').getByRole('button', { name: 'Reply', exact: true })
      await reply.scrollIntoViewIfNeeded()
      await reply.click()
      await page.keyboard.insertText(words)
      const field = box.locator('textarea')
      await expect(field).toHaveValue(words)
      await framesDrawn(page, 20)
      await readFrames(page, [field, box.locator('.org-thread-entry-meta')])
      await nodeSays(request, look!.lead, id, { reply: whole, state: 'answered' })
      await expect(message(card, next)).toHaveCount(1, { timeout: 30_000 })
      const typed = await framesRead(page)
      await readFrames(page, [box, await under(page, card.first(), view)])
      await page.keyboard.press('Enter')
      await expect.poll(async () => (await stored(request, id)).find((m) => m.text === words)?.sameAs, { timeout: 30_000 }).toBe(`tm-0f6${c}0000a1`)
      await expect.poll(async () => (await stored(request, id)).flatMap((m) => m.replies ?? []).some((r) => r.text.includes(next) && !r.acted), { message: 'the new one stays his to read' }).toBe(true)
      await framesDrawn(page, 300)
      const sent = await framesRead(page)
      for (const [what, frames] of [['typing', typed], ['sent', sent]] as const) {
        const off = Math.max(...frames.flatMap((f) => f.tops.map((y, k) => Math.abs(y - frames[0]!.tops[k]!))).filter((y) => !Number.isNaN(y)))
        if (off >= 1.5) jumps.push(`${i} ${what} ${off}: ${frames.map((f) => `${f.t - frames[0]!.t}ms ${f.tops.join('/')}`).join(', ')}`)
      }
      await button(message(card, next), 'Acknowledge').click()
      await expect(button(message(card, next), 'Acknowledge')).toHaveCount(0)
    }
    console.log(`jumps ${view} ${width}: ${jumps.length} of ${tries}; ${jumps.join(' | ')}`)
    await shot(page, pane(page), `keeps-jump-${view}-${width}`)
    expect(jumps).toEqual([])
  })
}
