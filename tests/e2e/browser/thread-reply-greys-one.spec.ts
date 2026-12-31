/**
 * A press on one part of a card greys that part alone. A card under "Needs you" with two answers he has not read:
 * his Reply from the first answer's own field greys that answer's box, the other keeps its Acknowledge and stays his
 * to read, the card's head keeps its status word and dot ("Needs you"), and the end of the box he wrote in stays with all
 * under it: his words come in over the field, and the words over them go up (foot-sent.ts replyStays). The
 * card greys whole only once nothing on it is unread; its head still says its status then. Clear all puts away what
 * is greyed. The same from the field at the card's end, which is the last Request's (open-reply.tsx): it files under the newest answer, which then says he replied, the other
 * stays his to read, and his words stand in the newest Request over the field (since 2026-12-26, 99de39ec54). The words over
 * them go up, so the field and all under it stay, unless that would take an answer he has not read off the screen
 * (web/src/components/org/foot-sent.ts). Walked in the List and in the Time view by thread, at a desk's width and a phone's, on made-up garden
 * threads (thread-look-helpers.ts), every write to the real test server. Never production.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { cssColorToRgba } from './css-color'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { openEndField } from './thread-end-field'
import { RAIL, openLead, preparePage } from './thread-leave-stay-helpers'
import { T, cleanLook, seedLook, type Look } from './thread-look-helpers'
import { THREAD_FLAGS as FLAGS, THREAD_OFF as OFF } from './threads-switches'
import { gates, sayDirective } from './card-stream-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const OUT = process.env.REPLY_ONE_OUT ?? 'test-results/thread-reply-greys-one'
const VIEWS = (process.env.REPLY_ONE_VIEWS ?? 'list,time').split(',')
const WIDTHS = (process.env.REPLY_ONE_WIDTHS ?? '1440,390').split(',').map(Number)
const WALKS = VIEWS.flatMap((view) => WIDTHS.map((width) => ({ view, width })))
const WORDS = 'Then mulch the bed before the frost'
/** What the task answers his Reply with, once the spec lets it (the mock holds its turn at the gate). */
const MULCHED = 'The bed is mulched, four fingers deep.'
const ANSWER = [`[[gate]] ${MULCHED}`, '<walnut-card thread="{thread}" state="answered" latest="The bed is mulched"/>']
const GATES = gates(`reply-one-${Date.now().toString(36)}`)

interface Walk { id: string; first: string; second: string }
const walks = new Map<string, Walk>()
/** The Done cards (nothing on them unread), one per width. */
const doneWalks = new Map<number, string>()
const MORE = 'One more thing: oil the shears too'
/** The cards with two unread answers he writes on from the bottom field, one per view and width, and his two lines. */
const footWalks = new Map<string, Walk>()
const FOOT = ['Is the butt big enough for a dry week', 'And who fills it on Sunday']
let look: Look | undefined
let release: RestoreServerFlags | undefined

test.describe.configure({ mode: 'default' })
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  look = await seedLook(request, 'Orchard rows', STAMP, ({ q, thread }) => WALKS.map(({ view, width }, i) => {
    const a = q(30 - i, `Is row ${i + 1} pruned?`, `Row ${i + 1} is pruned, the cuttings are stacked by the gate.`) as { id: string }
    const b = q(20 - i, `And is row ${i + 1} watered?`, `Row ${i + 1} is watered, the butt is half empty now.`) as { id: string }
    const id = `th-0f9${i.toString(16)}`.padEnd(15, '0')
    walks.set(`${view}@${width}`, { id, first: a.id, second: b.id })
    return thread(id, `Orchard row ${i + 1}`, [a, b], 10 + i)
  }).concat(WALKS.map(({ view, width }, i) => {
    const a = q(50 - i, `Is bed ${i + 1} dug?`, `Bed ${i + 1} is dug, two spades deep.`) as { id: string }
    const b = q(45 - i, `Is bed ${i + 1} fed?`, `Bed ${i + 1} is fed, one barrow of leaf mould.`) as { id: string }
    const id = `th-0f8${i.toString(16)}`.padEnd(15, '0')
    footWalks.set(`${view}@${width}`, { id, first: a.id, second: b.id })
    return thread(id, `Orchard bed ${i + 1}`, [a, b], 30 + i)
  })).concat(WIDTHS.map((width, i) => {
    // An id no thread of the look's own seed has (thread-look-helpers.ts T: th-0fa1 is its first card): two threads under one id
    // are read as one card that another's write keeps moving, greyed anew at every read.
    const id = `th-0f7${i.toString(16)}`.padEnd(15, '0')
    doneWalks.set(width, id)
    // His request the node carried out and called done, stored as the node's done line stores it (thread-requests-replies.ts): the
    // thread is Done and open in its own folded group. With nothing left to see it would close by itself (thread-settle.ts) and have no field: he opened it again
    // himself, so no turn that ends in the walks before this one closes it (thread-closed-by.ts openedByHim).
    const said = `Shears ${i + 1} are sharpened and hung by the door.`
    const when = new Date(Date.now() - (59 - i) * 60_000).toISOString()
    const done = { name: 'A1', at: when, filedAt: when, kind: 'answer', text: said, from: 'answer', acted: { at: when, how: 'done' } }
    return { ...thread(id, `Shears ${i + 1}`, [{ ...(q(60 - i, `Are shears ${i + 1} sharpened?`, said) as object), req: 1, round: 'A', replies: [done] }], 40 + i), tno: 1, reply: said, replyAt: when, doneAt: when, reopenedByHim: when }
  })))
  release = await holdServerFlags(request, (await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))).walnutHome, Object.fromEntries(FLAGS.map((f) => [f, true])))
  fs.mkdirSync(OUT, { recursive: true })
})
test.afterAll(async ({ request }) => { GATES.clear(); await release?.(request); await cleanLook(request, look) })

type Stored = { id: string; state?: string; status5?: { thread?: string }; messages: Array<{ id: string; text: string; readAt?: string; answer?: { text: string; readAt?: string } }> }
const stored = async (request: APIRequestContext, id: string): Promise<Stored> =>
  (((await (await request.get(`/api/v1/tasks/${look!.lead}/threads`)).json()) as { threads?: Stored[] }).threads ?? []).find((t) => t.id === id)!
/** Each answer's read state as the route the page reads serves it. */
const reads = (t: Stored) => t.messages.map((m) => ({ id: m.id, text: m.text.slice(0, 24), read: !!m.readAt || !!m.answer?.readAt, answer: !!m.answer }))

const boxOf = (card: Locator, ack: string) => card.locator(`[data-testid="org-thread-entry"][data-ack-id="${ack}"]`).first()

/** What he reads of the card now. */
async function seen(card: Locator) {
  const { names, ...rest } = await card.evaluate((el) => {
    const c = el as HTMLElement
    const state = c.querySelector<HTMLElement>('[data-testid="org-thread-head"] [data-testid="org-thread-state"], [data-testid="org-thread-state"]')
    const shown = (e: HTMLElement | null) => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden' && Number(getComputedStyle(e).opacity) > 0
    const dot = state?.querySelector<HTMLElement>('.status-dot, [class*="dot"], i, svg') ?? null
    return {
      greyed: c.hasAttribute('data-ack-stay'),
      boxStays: Array.from(c.querySelectorAll<HTMLElement>('[data-ack-stay-box]')).map((b) => b.dataset.ackId ?? b.dataset.entry ?? ''),
      // The boxes whose Acknowledge he can see and press.
      // Each message's own words of its status, as he can read them in its last row: the status beside its time, or what his press
      // left at its key's place (a word given way to its check mark is 1 px wide). `each`: the statuses of the answers in it.
      words: Array.from(c.querySelectorAll<HTMLElement>('[data-testid="org-thread-entry"]')).map((b) => ({
        id: b.dataset.ackId ?? b.dataset.entry ?? '',
        said: Array.from(b.querySelectorAll<HTMLElement>('.org-request-foot .org-request-says, .thread-ack-stay-said')).filter((e) => shown(e) && e.getBoundingClientRect().width > 2).map((e) => (e.innerText ?? '').replace(/\s+/g, ' ').trim()),
        each: Array.from(b.querySelectorAll<HTMLElement>('[data-testid="org-request-response"]')).flatMap((e) => (e.dataset.each ? [e.dataset.each] : [])),
        stay: b.hasAttribute('data-ack-stay-box'), grey: b.hasAttribute('data-grey'),
      })),
      // The names of its Requests something can be read through: each stays in sight over its words, so it has a ground of its own, and nothing of its Request is drawn over it but its last row, whose keys he presses.
      names: Array.from(c.querySelectorAll<HTMLElement>('.is-request:not(.is-line) > .org-request-title')).map((n) => {
        const r = n.getBoundingClientRect(), x = r.left + 60, at = document.elementFromPoint(x, r.top + 24);
        const ground = getComputedStyle(n).backgroundColor, name = (n.innerText ?? '').replace(/\s+/g, ' ').trim();
        const under = at && n.parentElement!.contains(at) && !n.contains(at) && !at.closest('.org-thread-entry-meta') ? at.className : null;
        return { name, ground, under };
      }),
      acks: Array.from(c.querySelectorAll<HTMLElement>('[data-testid="org-thread-entry"]')).filter((b) => shown(b.querySelector<HTMLElement>('[data-testid="org-thread-entry-ack"]'))).map((b) => b.dataset.ackId ?? ''),
      state: shown(state) ? (state!.innerText || state!.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim() : null,
      stateGroup: state?.dataset.group ?? null,
      dot: shown(dot),
      head: (c.querySelector<HTMLElement>('[data-testid="org-thread-head"]')?.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 160),
      labels: Array.from(c.querySelectorAll<HTMLElement>('[data-testid="thread-ack-stay-label"], [data-testid="thread-ack-stay-final"], .thread-ack-stay-word')).map((e) => (e.innerText ?? '').replace(/\s+/g, ' ').trim()),
      top: c.getBoundingClientRect().top,
      // Where each message begins and ends: one he writes in keeps its end.
      boxes: Object.fromEntries(Array.from(c.querySelectorAll<HTMLElement>('[data-testid="org-thread-entry"]')).map((b) => [b.dataset.ackId ?? '', [b.getBoundingClientRect().top, b.getBoundingClientRect().bottom]])) as Record<string, [number, number]>,
      // The cards under it, where they stand.
      below: (() => { const all = Array.from(c.closest('[data-testid="org-rail"]')?.querySelectorAll<HTMLElement>('[data-testid="org-thread"]:not([data-copy])') ?? []); return all.slice(all.indexOf(c) + 1, all.indexOf(c) + 4).map((x) => x.getBoundingClientRect().top) })(),
    }
  })
  // One he can read the words below through, or one something of its Request lies over.
  const seeThrough = names.flatMap((n) => [...(cssColorToRgba(n.ground)[3] === 1 ? [] : [`${n.name}: ${n.ground}`]), ...(n.under ? [`${n.name}: under ${n.under}`] : [])])
  return { ...rest, seeThrough }
}
type Seen = Awaited<ReturnType<typeof seen>>
/** What message `id` says of itself in sight, and the status of each answer in it. */
const wordOf = (s: Seen, id: string) => s.words.find((x) => x.id === id) ?? { said: [], each: [] }
/** How far the cards below moved between two reads. */
const belowMoved = (a: Seen, b: Seen) => Math.max(0, ...a.below.map((y, i) => (b.below[i] === undefined ? 0 : Math.abs(y - b.below[i]!))))

for (const { view, width } of WALKS) test(`${view} at ${width} px: his Reply to one answer greys that answer alone, the other stays his to read, the head keeps its status`, async ({ page, request }) => {
  const w = walks.get(`${view}@${width}`)!
  const name = `${view}-${width}`
  const shot = (step: string) => page.screenshot({ path: `${OUT}/${name}-${step}.png` })
  // What the page sends with his presses: a list that marks other boxes read would show here.
  const sent: string[] = []
  page.on('request', (r) => { if (r.method() !== 'GET' && /\/api\//.test(r.url()) && /thread/i.test(`${r.url()} ${r.postData() ?? ''}`)) sent.push(`${r.method()} ${new URL(r.url()).pathname.replace(look!.lead, '<lead>')} ${(r.postData() ?? '').slice(0, 400)}`) })
  await preparePage(page, { width: Math.max(width, 800), height: 900, theme: 'light' }, FLAGS, OFF)
  await openLead(page, look!.project, T.pond)
  if (view === 'time') {
    await page.locator(`${RAIL} [data-testid="org-threads-view-time"]`).click()
    await page.locator(`${RAIL} [data-testid="org-threads-time-thread"]`).click()
  }
  if (width < 800) await page.setViewportSize({ width, height: 844 })
  const card = page.locator(`${RAIL} [data-testid="org-thread"][data-thread-id="${w.id}"]:not([data-copy])`).first()
  await expect(card).toBeVisible({ timeout: 30_000 })
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
  await framesDrawn(page, 8)
  const first = boxOf(card, w.first), second = boxOf(card, w.second)
  await expect(first.getByTestId('org-thread-entry-ack'), 'the first answer is unread, with its own Acknowledge').toBeVisible()
  await expect(second.getByTestId('org-thread-entry-ack'), 'the second answer is unread, with its own Acknowledge').toBeVisible()
  const start = await seen(card)
  console.log(`[${name}] 1 before: ${JSON.stringify(start)}`)
  expect(start.state, 'the head says its status before his press').toBeTruthy()
  await shot('1-before')

  // 2. His Reply from the first answer's own key.
  await first.getByTestId('org-thread-box-reply').click()
  const field = first.getByTestId('org-thread-box-reply-field').locator('textarea')
  const gate = await GATES.make(name)
  await field.fill(`${sayDirective(ANSWER, gate)} ${WORDS}`)
  await framesDrawn(page, 8)
  const typed = await seen(card)
  await field.press('Enter')
  await expect.poll(async () => (await stored(request, w.id)).messages.some((m) => m.text.includes(WORDS)), { timeout: 30_000 }).toBe(true)
  await page.waitForLoadState('networkidle').catch(() => undefined)
  await page.waitForTimeout(2_500)
  const server = await stored(request, w.id)
  console.log(`[${name}] 2 server after his Reply: state ${server.state}, status5 ${JSON.stringify(server.status5)}, reads ${JSON.stringify(reads(server))}`)
  console.log(`[${name}] 2 the page sent: ${JSON.stringify(sent)}`)
  const replied = await seen(card)
  console.log(`[${name}] 2 replied: ${JSON.stringify(replied)}`)
  await shot('2-replied')
  expect.soft(server.messages.find((m) => m.id === w.second)?.answer?.readAt ?? server.messages.find((m) => m.id === w.second)?.readAt, 'the server holds the second answer unread').toBeUndefined()
  expect.soft(replied.greyed, 'never the card whole').toBe(false)
  // His words wait in that Request from his press on, so it is not greyed (c8af49a037), as after a reload; the answer he replied to says "Replied" (below).
  expect.soft(replied.boxStays, 'a Request that waits for an answer is never greyed').toEqual([])
  expect.soft(replied.labels.join(' '), 'the greyed box says what he did').toMatch(/Replied/)
  expect.soft(replied.acks, 'the other answer keeps its Acknowledge').toEqual([w.second])
  expect.soft(await card.evaluate((el, words) => (el as HTMLElement).innerText.split(words).length - 1, WORDS), 'his words are drawn once').toBe(1)
  expect.soft(replied.state, 'the head keeps its status word').toMatch(/Needs you/)
  expect.soft(replied.dot, 'and its dot').toBe(start.dot)
  expect.soft(Math.abs(replied.boxes[w.first]![1] - typed.boxes[w.first]![1]), 'the end of the message he wrote in, his field with it, stands where it stood').toBeLessThanOrEqual(1)
  // Greyed, the message he sent his words from says what he did, once, and asks him nothing any more.
  expect.soft(wordOf(replied, w.first).said, `the greyed message says what he did, once: ${JSON.stringify(replied.words)}`).toEqual(['Replied'])
  expect.soft(wordOf(replied, w.first).each, 'and it asks him nothing any more').toEqual(['acknowledged'])
  expect.soft(replied.seeThrough, 'the name in sight over the greyed words has a ground of its own').toEqual([])
  expect.soft(belowMoved(replied, typed), 'the cards below stand where they stood').toBeLessThanOrEqual(1)

  // 2b. More words of his on the thread, from elsewhere (his chat with the node): a part of the card is still unread,
  // so they grey nothing more. Before, any words of his the stay did not know greyed the whole card "Replied",
  // its head's status and every Acknowledge gone.
  const more = await request.post(`/api/v1/tasks/${look!.lead}/threads`, { data: { thread: w.id, text: 'And net the row against the birds' } })
  expect(more.ok(), `his words from elsewhere: ${more.status()}`).toBe(true)
  await expect(card.getByText('And net the row against the birds').first()).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(2_500)
  const elsewhere = await seen(card)
  console.log(`[${name}] 2b his words from elsewhere: ${JSON.stringify(elsewhere)}\n[${name}] 2b server: ${JSON.stringify(reads(await stored(request, w.id)))}`)
  await shot('2b-more-words')
  expect.soft(elsewhere.greyed, 'still never the card whole').toBe(false)
  // Those words are in the Request he replied in and wait for an answer, so it is not greyed (c8af49a037); the answer he replied to still says so.
  expect.soft(elsewhere.boxStays, 'a Request that waits for an answer is never greyed').toEqual([])
  expect.soft(wordOf(elsewhere, w.first), 'the answer he replied to still says so, and asks him nothing').toMatchObject({ said: ['Replied'], each: ['acknowledged'] })
  expect.soft(elsewhere.acks, 'the other answer still has its Acknowledge').toEqual([w.second])
  expect.soft(elsewhere.state, 'the head still says what is left for him').toMatch(/Needs you/)
  expect.soft(Math.abs(elsewhere.top - replied.top), 'the card stands where it stood').toBeLessThanOrEqual(1)

  // 3. He acknowledges the other answer: nothing on the card is unread now, so it may grey whole. Its head still says a status.
  // On a phone's width its key is under the fold: he scrolls to it himself, before his press.
  await second.getByTestId('org-thread-entry-ack').scrollIntoViewIfNeeded()
  await framesDrawn(page, 8)
  const before = await seen(card)
  await second.getByTestId('org-thread-entry-ack').click()
  await page.waitForLoadState('networkidle').catch(() => undefined)
  await page.waitForTimeout(2_500)
  const acked = await seen(card)
  console.log(`[${name}] 3 acknowledged: ${JSON.stringify(acked)}\n[${name}] 3 server: ${JSON.stringify(reads(await stored(request, w.id)))}, status5 ${JSON.stringify((await stored(request, w.id)).status5)}`)
  await shot('3-acknowledged')
  expect.soft(acked.greyed || acked.boxStays.length === 2, 'everything he acted on is greyed').toBe(true)
  expect.soft(acked.acks, 'no Acknowledge is left').toEqual([])
  expect.soft(acked.state ?? '', 'a card with nothing unread still says its status in its head').toMatch(/\S/)
  expect.soft(acked.state ?? '', 'and asks him nothing any more').not.toMatch(/Needs you/)
  expect.soft(Math.abs(acked.top - before.top), 'the card stands where it stood at his Acknowledge').toBeLessThanOrEqual(1)
  // The message he acknowledged says so, once, and the one greyed before it still says what he did.
  expect.soft(wordOf(acked, w.second).said, `the acknowledged message says so, once: ${JSON.stringify(acked.words)}`).toEqual(['Acknowledged'])
  expect.soft(wordOf(acked, w.second).each, 'and it asks him nothing any more').toEqual(['acknowledged'])
  expect.soft(wordOf(acked, w.first).said.join(' '), 'the message greyed before it still says what he did, once').toMatch(/^(Replied|Acknowledged)$/)
  expect.soft(acked.seeThrough, 'every name in sight over the greyed words has a ground of its own').toEqual([])
  expect.soft(belowMoved(acked, before), 'the cards below stand where they stood').toBeLessThanOrEqual(1)

  // 3b. The task answers his Reply: news on the card. The new answer is live with its Acknowledge, the head asks him
  // to read again, and the card stands where it stood. How the answers he acted on are drawn then (greyed, or put
  // away) is the rule of each box's own status (conversation-status.ts quietBox), not asserted here.
  const tops = () => card.evaluate((el, ids) => ids.map((id) => el.querySelector(`[data-testid="org-thread-entry"][data-ack-id="${id}"]`)?.getBoundingClientRect().top ?? NaN), [w.first, w.second])
  // What he has in front of him: the message he just acknowledged. His other words leave a Request over it for the box of their answer.
  const looksAt = () => card.getByText('And is row', { exact: false }).last().evaluate((el) => el.getBoundingClientRect().top)
  const quiet = { looksAt: await looksAt(), boxes: await tops() }
  GATES.open(gate)
  await expect.poll(async () => (await stored(request, w.id)).messages.find((m) => m.answer?.text.includes(MULCHED))?.id ?? '', { timeout: 90_000 }).not.toBe('')
  await expect(card.getByText(MULCHED).first()).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(2_500)
  const news = await seen(card)
  console.log(`[${name}] 3b the task answered: ${JSON.stringify(news)}, boxes ${JSON.stringify(await tops())} from ${JSON.stringify(quiet.boxes)}\n[${name}] 3b server: ${JSON.stringify(reads(await stored(request, w.id)))}, status5 ${JSON.stringify((await stored(request, w.id)).status5?.thread)}`)
  await shot('3b-task-answered')
  expect.soft(news.greyed, 'the card is live again: something on it is his to read').toBe(false)
  // The new answer's box is named by the page (one box may hold several of his messages with their one answer).
  const third = news.acks[0] ?? ''
  expect.soft(news.acks.length, `only the new answer has an Acknowledge: ${news.acks.join(' ')}`).toBe(1)
  expect.soft([w.first, w.second], 'and it is neither of the two he acted on').not.toContain(third)
  await expect.soft(boxOf(card, third), 'it is the box that says the answer').toContainText(MULCHED)
  expect.soft(news.state, 'the head asks him to read again').toMatch(/Needs you/)
  expect.soft(Math.abs(await looksAt() - quiet.looksAt), 'what he looks at stands where it stood when the answer came').toBeLessThanOrEqual(1)
  // He reads it: nothing is unread now.
  await boxOf(card, third).getByTestId('org-thread-entry-ack').scrollIntoViewIfNeeded()
  await boxOf(card, third).getByTestId('org-thread-entry-ack').click()
  await page.waitForLoadState('networkidle').catch(() => undefined)
  await page.waitForTimeout(2_500)
  const all = await seen(card)
  console.log(`[${name}] 3c he read the new answer: ${JSON.stringify(all)}`)
  await shot('3c-read-the-answer')
  expect.soft(all.acks, 'no Acknowledge is left').toEqual([])
  expect.soft(all.greyed || all.boxStays.includes(third), 'the answer he read is greyed').toBe(true)
  expect.soft(all.state ?? '', 'the head still says a status').toMatch(/\S/)
  expect.soft(all.state ?? '', 'and asks him nothing any more').not.toMatch(/Needs you/)

  // 4. His Clear all puts the greyed away.
  // Every card of the list that stands greyed, whole or in a box, as he sees it: which, by whose act, with which keys.
  const greyedNow = () => page.evaluate((rail) => Array.from(document.querySelectorAll<HTMLElement>(`${rail} [data-testid="org-thread"]:not([data-copy])`)).filter((c) => c.hasAttribute('data-ack-stay') || !!c.querySelector('[data-ack-stay-box]') || !!c.querySelector('[data-testid="thread-ack-stay-clear"]')).map((c) => ({
    id: c.dataset.threadId ?? '', whole: c.hasAttribute('data-ack-stay'), gone: c.getAttribute('data-ack-gone'), boxes: c.querySelectorAll('[data-ack-stay-box]').length, clear: c.querySelectorAll('[data-testid="thread-ack-stay-clear"]').length,
    says: Array.from(c.querySelectorAll<HTMLElement>('.thread-ack-stay-label')).map((e) => (e.innerText ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 3),
  })), RAIL)
  const atPress = await greyedNow()
  console.log(`[${name}] 4 before his Hide all (${new Date().toISOString()}): ${JSON.stringify(atPress)}`)
  const clear = page.locator(`${RAIL} [data-testid="thread-ack-stay-clear"]`).first()
  await clear.scrollIntoViewIfNeeded()
  await clear.click()
  await expect(page.locator(`${RAIL} [data-testid="org-thread"][data-thread-id="${w.id}"]:not([data-copy])[data-ack-stay], ${RAIL} [data-testid="org-thread"][data-thread-id="${w.id}"]:not([data-copy]) [data-ack-stay-box]`), 'what was greyed is put away').toHaveCount(0)
  // Everything that stood greyed in the list at his press is put away, on every card: no Clear all key is left.
  await expect.soft(page.locator(`${RAIL} [data-testid="thread-ack-stay-clear"]`), 'nothing greyed is left to clear in the list').toHaveCount(0)
  console.log(`[${name}] 4 after his Hide all (${new Date().toISOString()}): ${JSON.stringify(await greyedNow())}`)
  await framesDrawn(page, 8)
  await shot('4-cleared')
})

/** Where the card and the cards under it stand, and what its head says. */
async function place(page: Page, id: string) {
  return page.evaluate(([rail, id]) => {
    const cards = Array.from(document.querySelectorAll<HTMLElement>(`${rail} [data-testid="org-thread"]:not([data-copy])`))
    const i = cards.findIndex((c) => c.dataset.threadId === id)
    const card = cards[i]
    if (!card) return null
    const shown = (e: HTMLElement | null) => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden' && Number(getComputedStyle(e).opacity) > 0
    const state = card.querySelector<HTMLElement>('[data-testid="org-thread-state"]')
    const list = document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!
    // Where words begin for him: under the card's pinned name, and the Request's under that, each pinned below the list's bar.
    const pinned = (x: Element | null | undefined) => (x && getComputedStyle(x).position === 'sticky' ? (parseFloat(getComputedStyle(x).top) || 0) + (x as HTMLElement).offsetHeight : 0)
    const edge = (x: Element) => list.getBoundingClientRect().top + Math.max(parseFloat(getComputedStyle(list).scrollPaddingTop) || 0, pinned(card.querySelector(':scope > .org-thread-head')), pinned(x.closest('[data-request]')?.querySelector('.org-request-title')))
    const inSight = (x: Element) => { const r = x.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + 6); return !!hit && x.contains(hit) }
    // The first answer he has not read: how far under that edge it begins, null while it is out of his sight.
    // The field he writes in: the card's own at its end, else the last Request's, open (the others are plain boxes till he presses them, open-reply.tsx).
    const field = card.querySelector('[data-testid="org-thread-follow-input"]') ?? card.querySelector('[data-testid="org-thread-box-reply"] textarea')
    const unread = card.querySelector('[data-testid="org-thread-entry-ack"]')?.closest('.org-request-response')
    return {
      room: unread && inSight(unread) ? Math.round((unread.getBoundingClientRect().top - edge(unread)) * 10) / 10 : null,
      // The box he writes in, as he sees it: his long words leave it, and once they are filed it is one line again.
      field: Math.round((field?.closest('.chat-input-container')?.getBoundingClientRect().bottom ?? NaN) * 10) / 10,
      fieldTop: Math.round((field?.closest('.chat-input-container')?.getBoundingClientRect().top ?? NaN) * 10) / 10,
      // Where his words start in it: after a send his next ones start where the last did (8996fcc89b).
      typesTop: Math.round((field?.getBoundingClientRect().top ?? NaN) * 10) / 10,
      cardBottom: Math.round(card.getBoundingClientRect().bottom * 10) / 10,
      shownTo: Math.round(list.getBoundingClientRect().bottom * 10) / 10,
      top: Math.round(card.getBoundingClientRect().top * 10) / 10,
      height: Math.round(card.getBoundingClientRect().height * 10) / 10,
      below: cards.slice(i + 1, i + 4).map((c) => Math.round(c.getBoundingClientRect().top * 10) / 10),
      scroll: document.querySelector(`${rail} .org-rail-body`)?.scrollTop ?? 0,
      state: shown(state) ? (state!.innerText || state!.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim() : null,
      greyed: card.hasAttribute('data-ack-stay'),
      boxStays: card.querySelectorAll('[data-ack-stay-box]').length,
      labels: Array.from(card.querySelectorAll<HTMLElement>('[data-testid="thread-ack-stay-label"], [data-testid="thread-stay-sent"]')).map((e) => (e.innerText ?? '').replace(/\s+/g, ' ').trim()),
    }
  }, [RAIL, id] as const)
}
type Place = NonNullable<Awaited<ReturnType<typeof place>>>

/** The card as it stands once `ready` holds and three reads in a row, 300 ms apart, find the same. */
async function settled(page: Page, id: string, ready: (p: Place) => boolean = () => true): Promise<Place> {
  let last = ''
  let same = 0
  let seen: Place | null = null
  await expect.poll(async () => {
    seen = await place(page, id)
    const now = seen && ready(seen) ? JSON.stringify(seen) : ''
    same = now && now === last ? same + 1 : 0
    last = now
    return same >= 2
  }, { message: 'the card stands still', timeout: 30_000, intervals: [300] }).toBe(true)
  return seen!
}

/**
 * How often `card` draws `words` of his. The line under the field may say them too, but only while the message in its
 * Request is out of his sight (c31a7c2dee): it is left out of the count then, and counts as a second time otherwise.
 */
const timesDrawn = (card: Locator, words: string): Promise<number> => card.evaluate((el, words) => {
  const count = (text: string) => text.split(words).length - 1
  const message = Array.from(el.querySelectorAll<HTMLElement>('.org-request-said')).find((e) => count(e.innerText))
  if (!message) return 0
  const r = message.getBoundingClientRect()
  const inSight = [r.top + 3, r.bottom - 3].every((y) => { const hit = document.elementFromPoint(r.left + r.width / 2, y); return !!hit && message.contains(hit) })
  const line = Array.from(el.querySelectorAll<HTMLElement>('.org-thread-field-target')).reduce((n, e) => n + count(e.innerText), 0)
  return count((el as HTMLElement).innerText) - (inSight ? 0 : line)
}, words)

interface HeldSend { message: string; threadId?: string; threadRe?: string }
/**
 * His sends of `words`, each held on its way till the walk has looked. A send from a card goes over the page's socket
 * (`session:send`, web/src/api/session-send.ts), so it is held there. The one HTTP request with his words in it is the
 * draft's save, about a second after his last key while the field still has them: that is no send. Called before the page opens its socket.
 */
async function holdSends(page: Page, words: readonly string[]): Promise<{ sends: HeldSend[]; letGo: () => void }> {
  const sends: HeldSend[] = []
  let waiting: Array<() => void> = []
  await page.routeWebSocket(/\/ws(?:\?|$)/, (socket) => {
    const server = socket.connectToServer()
    server.onMessage((m) => socket.send(m))
    socket.onMessage((m) => {
      const frame = typeof m === 'string' && m.includes('"session:send"') ? JSON.parse(m) as { method?: string; payload?: HeldSend } : null
      if (frame?.method !== 'session:send' || !words.some((x) => frame.payload?.message.includes(x))) { server.send(m); return }
      waiting.push(() => server.send(m))
      sends.push(frame.payload!)
    })
  })
  return { sends, letGo: () => { const go = waiting; waiting = []; for (const send of go) send() } }
}

for (const width of WIDTHS) test(`a Done card at ${width} px: his words from its foot field put WIP in its head at his send, drawn once in its Request, his field and all under it stay`, async ({ page, request }) => {
  const id = doneWalks.get(width)!
  const name = `done-${width}`
  // His send is held on its way: what the page says before the server answered is what it says at his send.
  const { sends, letGo } = await holdSends(page, [MORE])
  await preparePage(page, { width: Math.max(width, 800), height: 900, theme: 'light' }, FLAGS, OFF)
  await openLead(page, look!.project, T.pond)
  if (width < 800) await page.setViewportSize({ width, height: 844 })
  const card = page.locator(`${RAIL} [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`).first()
  // A thread with nothing for him is in a folded group (Done, or Closed): he opens it.
  for (const g of ['finished', 'done']) {
    const group = page.locator(`${RAIL} [data-testid="org-thread-group"][data-group="${g}"]`)
    if (!(await card.count()) && (await group.count()) && (await group.getAttribute('data-open')) !== 'true') {
      await group.getByTestId('org-thread-group-head').click()
      await expect(group).toHaveAttribute('data-open', 'true')
      await framesDrawn(page, 8)
    }
  }
  await expect(card).toBeVisible({ timeout: 30_000 })
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
  // Its one field at the end: its own with its last Request folded to a line, else that Request's (card-foot-field.ts).
  const field = await openEndField(card)
  console.log(`[${name}] 0 the Done card: ${await card.getByTestId('org-thread-entry-ack').count()} Acknowledge key(s) on it, served ${JSON.stringify((await stored(request, id)).status5)}`)
  expect((await stored(request, id)).status5?.thread, 'the server says Done').toBe('done')
  const gate = await GATES.make(name)
  await field.fill(`${sayDirective(ANSWER, gate)} ${MORE}`)
  const before = await settled(page, id)
  console.log(`[${name}] 1 before his send: ${JSON.stringify(before)}`)
  expect(before.state, 'its head says Done before his send').toMatch(/Done/)
  await page.screenshot({ path: `${OUT}/${name}-1-before.png` })
  await field.press('Enter')
  await expect.poll(() => sends.length, { message: 'his send is on its way', timeout: 15_000 }).toBe(1)
  const atSend = await settled(page, id)
  const once = () => timesDrawn(card, MORE)
  const wordsAtSend = await once()
  console.log(`[${name}] 2 at his send, the write still out: ${JSON.stringify(atSend)}, his words drawn ${wordsAtSend} time(s)`)
  await page.screenshot({ path: `${OUT}/${name}-2-at-send.png` })
  expect.soft(atSend.state, 'the head says WIP at his send').toMatch(/WIP/)
  expect.soft(wordsAtSend, 'his words are drawn at once, once').toBe(1)
  expect.soft(Math.max(Math.abs(atSend.field - before.field), Math.abs(atSend.cardBottom - before.cardBottom)), 'his field and the card\'s end stand where they stood').toBeLessThanOrEqual(1)
  expect.soft(Math.abs(atSend.typesTop - before.typesTop), 'his next words start where the last did').toBeLessThanOrEqual(1)
  expect.soft(Math.max(0, ...atSend.below.map((y, i) => Math.abs(y - before.below[i]!))), 'the cards below stand where they stood').toBeLessThanOrEqual(1)
  letGo()
  await expect.poll(async () => (await stored(request, id)).messages.some((m) => m.text.includes(MORE)), { timeout: 30_000 }).toBe(true)
  await page.waitForLoadState('networkidle').catch(() => undefined)
  const filed = await settled(page, id)
  const server = await stored(request, id)
  console.log(`[${name}] 3 filed: ${JSON.stringify(filed)}, his words drawn ${await once()} time(s); server status5 ${JSON.stringify(server.status5)}`)
  await page.screenshot({ path: `${OUT}/${name}-3-filed.png` })
  expect.soft(filed.state, 'the head still says WIP once the server holds his words').toMatch(/WIP/)
  expect.soft(await once(), 'his words are drawn once').toBe(1)
  expect.soft(Math.max(Math.abs(filed.field - before.field), Math.abs(filed.cardBottom - before.cardBottom)), 'his field and the card\'s end stand where they stood').toBeLessThanOrEqual(1)
  expect.soft(Math.max(0, ...filed.below.map((y, i) => Math.abs(y - before.below[i]!))), 'the cards below stand where they stood').toBeLessThanOrEqual(1)
  // His words are answered before the next walk writes to the same lead: a turn still on would hold its answer back.
  GATES.open(gate)
  await expect.poll(async () => (await stored(request, id)).status5?.thread, { message: 'the answer to his words is in', timeout: 60_000 }).not.toBe('wip')
})

for (const { view, width } of WALKS) test(`${view} at ${width} px: a line from the bottom field of a card with two unread answers stands in its Request and leaves the field where it is, at his send, on its way and filed, and so does his next one`, async ({ page, request }) => {
  const w = footWalks.get(`${view}@${width}`)!
  const name = `foot-${view}-${width}`
  // Each send is held on its way till the walk has looked.
  const { sends, letGo } = await holdSends(page, FOOT)
  await preparePage(page, { width: Math.max(width, 800), height: 900, theme: 'light' }, FLAGS, OFF)
  await openLead(page, look!.project, T.pond)
  if (view === 'time') {
    await page.locator(`${RAIL} [data-testid="org-threads-view-time"]`).click()
    await page.locator(`${RAIL} [data-testid="org-threads-time-thread"]`).click()
  }
  if (width < 800) await page.setViewportSize({ width, height: 844 })
  const card = page.locator(`${RAIL} [data-testid="org-thread"][data-thread-id="${w.id}"]:not([data-copy])`).first()
  await expect(card).toBeVisible({ timeout: 30_000 })
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
  await expect(card.getByTestId('org-thread-follow-input'), 'one field at the end of the card').toHaveCount(0)
  const field = await openEndField(card)
  await expect(card.getByTestId('org-thread-entry-ack'), 'two answers unread, each with its Acknowledge').toHaveCount(2)
  const gate = await GATES.make(name)
  const once = (words: string) => timesDrawn(card, words)
  const still = (a: Place, b: Place, when: string) => {
    // The end of the field stays, and the card's end and the cards under it: a field of several lines gets shorter from above, where his words went.
    const moved = Math.max(Math.abs(a.field - b.field), Math.abs(a.cardBottom - b.cardBottom), ...a.below.map((y, i) => Math.abs(y - b.below[i]!)))
    // The answer he has not read is at the edge: it is not pushed off, so the field came down by the rest.
    expect.soft(moved <= 1 || (a.room !== null && Math.abs(a.room) <= 1), `${when}: the field (and the card's end and the cards below) moved ${moved} px, with the unread answer ${a.room} px under the edge`).toBe(true)
    if (b.room !== null) expect.soft(a.room, `${when}: the answer he has not read stays in sight`).not.toBeNull()
  }
  for (const [i, line] of FOOT.entries()) {
    await field.click()
    await field.fill(`${sayDirective(ANSWER, gate)} ${line}`)
    const before = await settled(page, w.id)
    await field.press('Enter')
    await expect.poll(() => sends.length, { message: 'his send is on its way', timeout: 15_000 }).toBe(i + 1)
    const atSend = await settled(page, w.id)
    console.log(`[${name}] line ${i + 1}: before ${JSON.stringify(before)}, at his send ${JSON.stringify(atSend)}`)
    await page.screenshot({ path: `${OUT}/${name}-${i + 1}-at-send.png` })
    expect.soft(await once(line), 'his words are drawn at once, once').toBe(1)
    await expect.soft(field, 'the field is empty for his next words').toHaveValue('')
    still(atSend, before, `line ${i + 1} on its way`)
    // The field that grew for his line is one line again in the draw of the send, and his next words start at its top as the last did.
    expect.soft(atSend.field - atSend.fieldTop, 'the field is one line again').toBeLessThanOrEqual(30)
    expect.soft(Math.abs((atSend.typesTop - atSend.fieldTop) - (before.typesTop - before.fieldTop)), 'his next words start in the field where the last did').toBeLessThanOrEqual(1)
    expect((await stored(request, w.id)).messages.some((m) => m.text.includes(line)), 'the server has not his words yet: the walk looked while they were on their way').toBe(false)
    letGo()
    await expect.poll(async () => (await stored(request, w.id)).messages.some((m) => m.text.includes(line)), { timeout: 30_000 }).toBe(true)
    const filed = await settled(page, w.id, (p) => p.labels.includes('Replied'))
    console.log(`[${name}] line ${i + 1}: filed ${JSON.stringify(filed)}`)
    await page.screenshot({ path: `${OUT}/${name}-${i + 1}-filed.png` })
    expect.soft(await once(line), 'his words are drawn once').toBe(1)
    still(filed, before, `line ${i + 1} filed`)
  }
  const after = await seen(card)
  console.log(`[${name}] both filed: ${JSON.stringify(after)}, his sends ${JSON.stringify(sends.map(({ threadId, threadRe }) => ({ threadId, threadRe })))}`)
  expect.soft(sends[0], 'his line went to the newest answer of this card').toMatchObject({ threadId: w.id, threadRe: w.second })
  expect.soft(after.greyed, 'never the card whole').toBe(false)
  // That answer alone says what he did; its Request holds his words, which wait, so it is not greyed (c8af49a037).
  expect.soft(after.boxStays, 'a Request that waits for an answer is never greyed').toEqual([])
  expect.soft(after.labels, 'and says he replied').toEqual(['Replied'])
  expect.soft(wordOf(after, w.second), 'on the message itself, which asks him nothing any more').toMatchObject({ said: ['Replied'], each: ['acknowledged'] })
  expect.soft(after.acks, 'the other answer keeps its Acknowledge').toEqual([w.first])
  expect.soft(after.state, 'the head keeps its status word').toMatch(/Needs you/)
  // The answer is no longer words of his on their way: it comes as a message of the card, and each of his lines still stands once.
  GATES.open(gate)
  await expect(card.getByText(MULCHED).first(), 'the answer is drawn').toBeVisible({ timeout: 60_000 })
  await settled(page, w.id)
  await page.screenshot({ path: `${OUT}/${name}-3-answered.png` })
  for (const line of FOOT) expect.soft(await once(line), `"${line}" is drawn once beside the answer`).toBe(1)
})
