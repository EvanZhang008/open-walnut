/**
 * What he did in a Request stays said there, and nothing moves (2026-12-25, a check of the List and of By conversation):
 *
 *  1. Every message acknowledged by its own press, the first one's Undo: each of the others keeps its own.
 *  2. An answer he acknowledged keeps its Undo as the next answer to that question comes.
 *  3. His Reply to the last answer he had not read: that one says "Replied", his sentence stands with no word on it at once, and
 *     nothing moves, not as the server files his words either. (A Reply reads the one message over its key since 2026-12-25,
 *     7be912d05e; what it leaves unread is walked in thread-reply-greys-one.spec.ts.)
 *  4. A new answer comes while he types and he presses Enter right then: his words are part of the Request he typed them in.
 *     On no frame does what he looks at move, from the answer's arrival on.
 *  5. The card's own key, pressed while words stand in a Request's field and a second answer has come there: its Undo stands
 *     beside that field, the words stay in it, and no key comes in there, not after the Undo either.
 *
 * At the widths of daily use, made-up threads only.
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { nodeSays, startNode } from './thread-reply-card-helpers'
import { T, cleanLook, looksAtEach, seedLook, shot, type Look } from './thread-look-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at, items } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = [...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view']
const WIDTHS = [2504, 390] as const, VIEWS = ['time', 'list'] as const
type Width = (typeof WIDTHS)[number]
type View = (typeof VIEWS)[number]
/** The thread of the card's own key (5), by width: a decision that waits in its first Request, and one answer in the second. */
const OWN = (w: Width) => `th-0f69${w === 390 ? 2 : 1}0000000`
const LATER = (w: Width) => `The lid closes well ${w}.`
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
  const own = (w: Width, thread: (id: string, title: string, messages: unknown[], min: number) => unknown) => {
    const c = `9${w === 390 ? 2 : 1}0`, ask = `Larch or oak for the frame ${c}?`, options = ['Larch', 'Oak'].map((label, i) => ({ id: `o-${i}`, label }))
    const his = (n: number, min: number, about: string, replies: unknown[]) => ({ id: `tm-0f6${c}0000a${n}`, at: ago(min), text: `How far is the ${about} ${c}?`, asks: `How far is the ${about}?`, via: 'chat', readsNothing: true, req: n, round: n === 1 ? 'A' : 'B', replies })
    const filed = (n: number, min: number, more: object) => ({ id: `rp-0f6${c}00000${n}`, at: ago(min), filedAt: ago(min), placed: true, ...more })
    return { ...(thread(OWN(w), `Cold frame ${w}`, [
      his(1, 60, 'frame', [filed(1, 25, { name: 'A1', kind: 'answer', from: 'answer', text: `The glass is cut ${c}.` }), filed(2, 20, { name: 'A2', kind: 'ask', from: 'ask', text: 'Larch is cheaper; oak lasts longer.', ask, askId: `ask-${c}`, options: ['Larch', 'Oak'], choices: options })]),
      his(2, 50, 'lid', [filed(3, 15, { name: 'B1', kind: 'answer', from: 'answer', text: `The lid is hung ${c}.` }), filed(4, 12, { name: 'B2', kind: 'answer', from: 'answer', text: LATER(w) })])], 12) as object), state: 'needs', ask, askId: `ask-${c}`, needsAt: ago(20), options }
  }
  look = await seedLook(request, 'Press keeps', STAMP, ({ thread }) => [...WIDTHS.map((w) => own(w, thread as never)), ...WIDTHS.flatMap((w) => VIEWS.flatMap((v) => Object.values(KIND).map((k) => {
    const old = (v === 'list' ? 10 : 0) + k, said = SAID.slice(0, k === KIND.undo ? 3 : k === KIND.reply || k === KIND.both ? 2 : 1), c = code(k, w, v)
    const replies = said.map((text, i) => ({ id: `rp-0f6${c}00000${i}`, name: `A${i + 1}`, at: ago(30 - i + old), filedAt: ago(30 - i + old), kind: 'answer', text: `${text} ${c}`, from: 'answer', placed: true }))
    const last = replies.at(-1)!
    return { ...thread(ID(k, w, v), `${NAMES[k]} ${w} ${v}`, [{ id: `tm-0f6${c}0000a1`, at: ago(40 + old), text: `How far is the ${NAMES[k]!.toLowerCase()} ${c}?`, asks: `How far is the ${NAMES[k]!.toLowerCase()}?`, via: 'chat', readsNothing: true, req: 1, round: 'A', answer: { text: last.text, at: last.at }, replies }], 30 + old), reply: last.text, replyAt: last.at }
  })))] as never)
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
/** One edge of a thing he looks at. */
type Edge = readonly [Locator, 'top' | 'bottom']
/** The end of the row of keys the field stands in: it stays though a field of several lines is one line high again after a send. */
const rowEnd = (box: Locator): Edge => [box.locator('.org-thread-entry-meta'), 'bottom']
/** On the page: where an edge stands for him. What is under the end of its list he does not see, wherever it is there. */
const seenEdges = async (page: Page) => page.evaluate(() => {
  const w = window as Window & { edgeOf?: (el: Element, edge: 'top' | 'bottom') => number }
  w.edgeOf = (el, edge) => {
    let list = el.parentElement
    while (list && !/auto|scroll/.test(getComputedStyle(list).overflowY)) list = list.parentElement
    return Math.min(el.getBoundingClientRect()[edge], list?.getBoundingClientRect().bottom ?? Infinity, innerHeight)
  }
})
/** Reads each of `edges` on every frame from now on, a frame for each change; `framesRead` stops it. */
async function readFrames(page: Page, edges: readonly Edge[]): Promise<void> {
  await seenEdges(page)
  const hs = await Promise.all(edges.map(async ([x, edge]) => ({ el: await x.elementHandle(), edge })))
  await page.evaluate((list) => {
    const w = window as Window & { frames?: Frame[] | null; edgeOf?: (el: Element, edge: 'top' | 'bottom') => number }
    interface Frame { t: number; tops: number[] }
    const all: Frame[] = w.frames = []
    const read = () => { if (w.frames !== all) return; const tops = list.map(({ el, edge }) => (el!.isConnected && el!.getClientRects().length ? Math.round(w.edgeOf!(el!, edge) * 2) / 2 : NaN)); if (`${all.at(-1)?.tops}` !== `${tops}`) all.push({ t: Math.round(performance.now()), tops }); requestAnimationFrame(read) }
    read()
  }, hs)
}
const framesRead = (page: Page): Promise<Frame[]> => page.evaluate(() => { const w = window as Window & { frames?: Array<{ t: number; tops: number[] }> | null }, f = w.frames!; w.frames = null; return f })
/** `edges` on every frame while `during` runs: the most each was off where it stood. */
async function moved(page: Page, edges: readonly Edge[], during: () => Promise<void>): Promise<number[]> {
  await seenEdges(page)
  const hs = await Promise.all(edges.map(async ([x, edge]) => ({ el: await x.elementHandle(), edge })))
  await page.evaluate((list) => {
    const w = window as Window & { offs?: number[] | null; edgeOf?: (el: Element, edge: 'top' | 'bottom') => number }, was = list.map(({ el, edge }) => w.edgeOf!(el!, edge))
    w.offs = list.map(() => 0)
    const read = () => { if (!w.offs) return; list.forEach((x, i) => { w.offs![i] = Math.max(w.offs![i]!, x.el!.isConnected ? Math.abs(w.edgeOf!(x.el!, x.edge) - was[i]!) : 1e4) }); requestAnimationFrame(read) }
    read()
  }, hs)
  await during()
  await framesDrawn(page, 20)
  return page.evaluate(() => { const w = window as Window & { offs?: number[] | null }, o = w.offs!; w.offs = null; return o })
}

for (const width of WIDTHS) test(`${width}: the card's own key as words stand in a field and a second answer is in: its Undo is said beside them`, async ({ page, request }) => {
  const id = OWN(width), next = LATER(width)
  // The second answer is held back from the page till he has typed: while a question waits, what the node says next is the question's.
  let came = false
  await page.route((url) => /\/api\/.*threads/.test(url.pathname), async (route) => {
    if (route.request().method() !== 'GET' || came) return route.fallback()
    const res = await route.fetch(), body = await res.text()
    if (!body.includes(next)) return route.fulfill({ response: res, body })
    const less = (x: unknown): unknown => (Array.isArray(x) ? x.filter((y) => (y as { text?: string } | null)?.text !== next).map(less) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, less(v)])) : x)
    return route.fulfill({ response: res, json: less(JSON.parse(body)) })
  })
  await open(page, width, 'list')
  const card = ofThread(page, id, 'list'), box = card.locator('[data-request][data-n="2"]'), end = box.locator('.org-thread-entry-meta .org-thread-box-end')
  await box.scrollIntoViewIfNeeded()
  await end.getByTestId('org-thread-box-reply').click()
  await page.keyboard.insertText('And the hinge, is it oiled?')
  await expect(message(box, next)).toHaveCount(0)
  came = true
  expect((await request.patch(`/api/v1/tasks/${look!.lead}/threads/${id}`, { data: { watch: true } })).ok()).toBe(true)
  await expect(message(box, next)).toHaveCount(1, { timeout: 30_000 })
  await looksAtEach(card)
  await framesDrawn(page, 40)
  const words = () => expect(box.locator('textarea')).toHaveValue('And the hinge, is it oiled?'), noKey = () => expect(end.getByTestId('org-thread-entry-ack'), 'no key comes in beside his words').toHaveCount(0)
  await words()
  await noKey()
  await shot(page, pane(page), `keeps-own-${width}-before`)
  await card.getByTestId('org-thread-ack-all').click()
  await expect(end.getByRole('button', { name: 'Undo', exact: true })).toBeVisible()
  await words()
  await noKey()
  await end.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await shot(page, pane(page), `keeps-own-${width}-pressed`)
  const acted = async () => (await stored(request, id)).flatMap((m) => m.replies ?? []).filter((x) => x.text.startsWith('The ')).map((x) => !!x.acted)
  await expect.poll(acted).toEqual([true, true, true])
  await end.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect.poll(acted).toEqual([false, false, false])
  await words()
  await noKey()
})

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
    // The key reads what he has had on his screen: at a phone's width the first answer stands behind the names at first.
    await looksAtEach(card)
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

  test(`${width}, ${view}: his Reply: "Replied" on what it reads, no word on his own, and nothing moves`, async ({ page, request }) => {
    const id = ID(KIND.reply, width, view), c = code(KIND.reply, width, view), words = `Use the deep ones ${c}`
    await open(page, width, view)
    const card = ofThread(page, id, view), box = card.first().locator('[data-request]').first()
    await card.first().scrollIntoViewIfNeeded()
    const how = async () => (await stored(request, id))[0]!.replies!.map((r) => r.acted?.how)
    await button(message(card, `${SAID[0]} ${c}`), 'Acknowledge').click()
    await expect.poll(how).toEqual(['ack', undefined])
    await box.locator('.org-thread-entry-meta').getByTestId('org-thread-box-reply').click()
    await page.keyboard.type(words)
    await expect(box.locator('textarea')).toHaveValue(words)
    const off = await moved(page, [rowEnd(box), [await under(page, card.first(), view), 'top']], async () => {
      await page.keyboard.press('Enter')
      await expect(box.locator('.org-request-said').filter({ hasText: words })).toHaveCount(1)
      await expect(box.getByText(/no reply yet/i), 'no word on whether it is answered').toHaveCount(0)
      await expect(box.locator('.org-request-title'), 'and its name claims nothing').not.toContainText('Acknowledged')
      await expect.poll(async () => (await stored(request, id)).find((m) => m.text === words)?.sameAs, { timeout: 30_000 }).toBe(`tm-0f6${c}0000a1`)
      await expect.poll(how).toEqual(['ack', 'reply'])
    })
    await page.waitForLoadState('networkidle').catch(() => undefined)
    await framesDrawn(page, 30)
    await shot(page, pane(page), `keeps-reply-${view}-${width}`)
    expect(Math.max(...off), `the end of the row he types in, and what is below the Request: ${off.join(', ')}`).toBeLessThan(1)
    await expect(message(card, `${SAID[1]} ${c}`)).toContainText('Replied')
    await expect(message(card, `${SAID[1]} ${c}`)).not.toContainText('Acknowledged')
    await expect(card.getByText(words), 'once').toHaveCount(1)
  })

  test(`${width}, ${view}: an answer comes as he types and he presses Enter: his words are in the Request he typed in`, async ({ page, request }) => {
    const id = ID(KIND.race, width, view), c = code(KIND.race, width, view), words = `Paint it green ${c}, and the door too if there is some left. ${'The rest can wait until the weather is dry again. '.repeat(12).trim()}`, next = `The roof is on ${c}.`
    await open(page, width, view)
    const card = ofThread(page, id, view), box = card.first().locator('[data-request]').first()
    await card.first().scrollIntoViewIfNeeded()
    await box.locator('.org-thread-entry-meta').getByTestId('org-thread-box-reply').click()
    await page.keyboard.insertText(words)
    await nodeSays(request, look!.lead, id, { reply: next, state: 'answered' })
    await expect(message(card, next)).toHaveCount(1, { timeout: 30_000 })
    await framesDrawn(page, 20)
    // More lines than the field shows: they stand whole at his send and once filed, over the field, which is empty again.
    const said = box.locator('.org-request-said').filter({ hasText: words }), field = box.getByTestId('org-thread-box-reply').locator('textarea')
    const held = async (when: string) => {
      await expect.soft(said, `${when}: once`).toHaveCount(1)
      expect.soft(await said.locator('.org-thread-q').evaluate((q) => q.scrollHeight <= q.clientHeight + 1), `${when}: none of his words is hidden`).toBe(true)
      // One reading of each: the sent words are drawn anew as the stored message, and may be neither for that moment.
      await expect.poll(async () => { const [q, f] = [await said.boundingBox(), await field.boundingBox()]; return q && f ? q.y + q.height - f.y : null }, { message: `${when}: over the field` }).toBeLessThanOrEqual(1)
      await expect.soft(field, when).toHaveValue('')
    }
    const off = await moved(page, [rowEnd(box), [await under(page, card.first(), view), 'top']], async () => {
      await page.keyboard.press('Enter')
      await held('at his send')
      await expect.poll(async () => (await stored(request, id)).find((m) => m.text === words)?.sameAs, { timeout: 30_000 }).toBe(`tm-0f6${c}0000a1`)
      await framesDrawn(page, 60)
      await held('filed')
    })
    await shot(page, pane(page), `keeps-race-${view}-${width}`)
    await expect(card.locator('[data-request]'), 'one Request').toHaveCount(1)
    await expect(card.getByText(words), 'once').toHaveCount(1)
    await expect(box.locator('.org-request-said').filter({ hasText: words })).toHaveCount(1)
    expect(Math.max(...off), `the end of the row he types in, and what is below the Request: ${off.join(', ')}`).toBeLessThan(1)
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
      const reply = box.locator('.org-thread-entry-meta').getByTestId('org-thread-box-reply')
      await reply.scrollIntoViewIfNeeded()
      await reply.click()
      await page.keyboard.insertText(words)
      const field = box.locator('textarea')
      await expect(field).toHaveValue(words)
      await framesDrawn(page, 20)
      await readFrames(page, [[field, 'top'], [box.locator('.org-thread-entry-meta'), 'top'], rowEnd(box), [await under(page, card.first(), view), 'top']])
      await nodeSays(request, look!.lead, id, { reply: whole, state: 'answered' })
      await expect(message(card, next)).toHaveCount(1, { timeout: 30_000 })
      // Long enough for the answer to count as had on his screen: a key for all of them would come then.
      await framesDrawn(page, 40)
      const typed = await framesRead(page)
      await readFrames(page, [rowEnd(box), [await under(page, card.first(), view), 'top']])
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
