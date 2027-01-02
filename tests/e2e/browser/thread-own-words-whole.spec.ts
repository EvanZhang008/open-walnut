/**
 * A sent message can be read in full where it was sent from: a text taller than a Request's Reply field must not be cut off
 * with nothing that opens the rest, and the answer to a decision stands in that decision, at full size. The field keeps its
 * height on send, so nothing on the page moves; a text longer than the field ends in "Show all", which draws it whole in its
 * place. This holds in every view, at both tested widths, and after a reload. A reloaded page keeps the question, its greyed
 * options and the answer in one box, whoever asked it, both while the reply is pending and once the agent replied, because an
 * answer drawn as a separate "Message" loses its link to the question. Real server, real keys, invented garden words.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { nodeSays, removeTask, send, startNode, writeLeadThreads } from './thread-reply-card-helpers'
import { PROD } from './thread-leave-stay-helpers'
import { openWaiting } from './threads-waiting-open'
import { framesDrawn } from './thread-close-motion-helpers'
import { LIGHT_RUN } from './card-look-run'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response', 'threads_answer_before_ask', 'threads_ack_clear', 'threads_organize', 'threads_ack_every_card', 'threads_sweep']
const SERVER_ON = Object.fromEntries(['threads_kept_by_walnut', 'threads_card_stream', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_box_input', 'threads_card_boxes', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_ack_stays', 'threads_reply_said', 'threads_request_response', 'threads_choice_reads_box', 'threads_answer_before_ask', 'letters_as_threads'].map((k) => [k, true]))
const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const SIZES = [[1568, 995], [390, 844]] as const
const VIEWS = ['list', 'time', 'conversation'] as const
type View = typeof VIEWS[number]
/** `reply`: an answer he replies to. `decide`: a decision he answers in words of his own, long; `short`: in one line; `post`: one the agent asked in a thread it opened, under no words of his. */
const CARDS = ['reply', 'decide', 'short', 'post'] as const
type Card = typeof CARDS[number]
const LINES = (of: string) => Array.from({ length: 9 }, (_, i) => `${of} row ${i + 1} needs a new cover`)
const SHORT = 'neither, ask the driver for Thursday', POST = 'let the porter fetch them himself'
const ASK = 'Which day does the van come?', NEWS = 'It is arranged, and the gate stays open.'
const idOf = (s: number, v: number, c: number) => `th-0000d4${s}${v}${c}0`
const threadOf = (id: string, card: Card) => {
  const asks = card !== 'reply', words = asks ? 'The van is free on two days.' : 'All the plants are alive this evening.'
  const ask = ASK, options = ['On Monday', 'On Friday']
  const r = { name: 'A1', id: `rp-${id.slice(3)}1`, at: at(10), filedAt: at(10), placed: true, text: words, ...(asks ? { kind: 'ask', from: 'ask', ask, options, askId: `ask-${id}` } : { kind: 'answer', from: 'answer' }) }
  const post = card === 'post'
  return { title: `Plant order ${id.slice(-5)} ${STAMP}`, titled: true, createdAt: at(30), updatedAt: at(10), latest: 'The plant order', state: asks ? 'needs' : 'answered', ...(asks ? { ask, askId: `ask-${id}`, needsAt: at(10), reply: words, replyAt: at(10), options: options.map((label, i) => ({ id: `o${i + 1}`, label })), user_kind: 'user_own', user_kind_why: 'Only the user knows which day suits' } : { reply: words, replyAt: at(10) }), id, ask, ...(post ? { by: 'agent', opener: { id: `rp-${id.slice(3)}0`, text: words, at: at(10), from: 'node', by: 'agent', req: 1, round: 'A', replies: [r] } } : {}), messages: post ? [] : [{ id: `tm-${id.slice(3)}1`, at: at(20), text: 'what about the plant order', via: 'chat', req: 1, round: 'A', readsNothing: true, replies: [r], ...(asks ? {} : { answer: { text: words, at: at(10) } }) }] }
}
const leads = new Map<string, string>(), tasks = new Map<string, string>()
const made: string[] = []
let release: RestoreServerFlags | undefined
test.describe.configure({ mode: 'parallel' })
test.beforeAll(async ({ request }) => {
  if (PORT === 3456) throw new Error('never production')
  const { walnutHome } = await discoverBrowserFixture(PORT)
  release = await holdServerFlags(request, walnutHome, SERVER_ON)
  for (const [s] of SIZES.entries()) for (const [v] of VIEWS.entries()) {
    const project = `Plants ${s}${v} ${STAMP}`
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Order the plants', project, source: 'local' })).task.id)
    const task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(task)
    writeLeadThreads(walnutHome, task, CARDS.map((c, i) => threadOf(idOf(s, v, i), c)))
    tasks.set(`${s}${v}`, task)
    leads.set(`${s}${v}`, await startNode(request, task))
    await send(request, 'patch', `/api/tasks/${task}`, { threads_only: true })
  }
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of [...made].reverse()) await removeTask(request, id) })

const shot = async (page: Page, name: string) => { if (process.env.MY_OUT) await page.screenshot({ path: `${process.env.MY_OUT}/${name}.png` }) }
interface Place { key: string; top: number; tall: number; seen: boolean }
/** Where each card, and each Request and decision in it, stands on the page, or against the card `from`; `seen`: some of it is in his sight. */
const places = (pane: Locator, from?: string): Promise<Place[]> => pane.evaluate((root, id) => {
  const all = [...root.querySelectorAll('[data-testid="org-thread"], [data-testid="thread-time-item"], [data-testid="org-thread-entry"]')].filter((e) => e.getClientRects().length)
  let view = all[0]!.parentElement!
  while (view.parentElement && !(['auto', 'scroll'].includes(getComputedStyle(view).overflowY) && view.scrollHeight > view.clientHeight)) view = view.parentElement
  const sight = view.getBoundingClientRect(), nth = new Map<string, number>()
  const top = id ? all.find((e) => e.getAttribute('data-thread-id') === id)!.getBoundingClientRect().top : 0
  return all.map((e) => {
    const r = e.getBoundingClientRect(), of = e.closest('[data-thread-id]')?.getAttribute('data-thread-id'), name = `${of} ${e.getAttribute('data-kind') ?? e.getAttribute('data-testid')}`, n = nth.get(name) ?? 0
    nth.set(name, n + 1)
    return { key: `${name} ${n}`, top: Math.round(r.top - top), tall: Math.round(r.height), seen: r.bottom > sight.top && r.top < sight.bottom && (!id || of === id) }
  })
}, from)
/**
 * What was in his sight in `was` stands there in `now`, to the pixel the browser rounds a scroll to, and nothing new is among it. The same boxes are
 * compared, never the two lists of what is in sight: the visible part of the list has an edge of its own, which comes and goes over a box that stands still.
 * One he answered folds once it has left his sight, so what was out of it is not compared.
 */
const holds = (now: Place[], was: Place[], what: string) => {
  const before = was.filter((x) => x.seen), had = new Map(was.map((x) => [x.key, x]))
  const after = now.filter((x) => had.get(x.key)?.seen || (x.seen && !had.has(x.key)))
  expect.soft(after.map((x) => `${x.key}, ${x.tall} tall`), what).toEqual(before.map((x) => `${x.key}, ${x.tall} tall`))
  expect.soft(Math.max(0, ...after.map((x) => Math.abs(x.top - (had.get(x.key)?.top ?? x.top)))), `${what}, by px`).toBeLessThanOrEqual(1)
}
/** What of `words` he can read in `el` as it stands: every line of them inside each box that cuts them. */
const readable = (el: Locator, lines: string[]) => el.evaluate((root, all) => {
  const seen = (line: string): boolean => {
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const i = n.textContent!.indexOf(line)
      if (i < 0 || (n.parentElement as HTMLElement).closest('textarea')) continue
      const r = document.createRange()
      r.setStart(n, i); r.setEnd(n, i + line.length)
      const at = r.getBoundingClientRect()
      let cut = !at.height || getComputedStyle(n.parentElement!).visibility === 'hidden'
      for (let p = n.parentElement; p && p !== root; p = p.parentElement) if (getComputedStyle(p).overflowY !== 'visible') { const b = p.getBoundingClientRect(); cut ||= at.top < b.top - 1 || at.bottom > b.bottom + 1 }
      if (!cut) return true
    }
    return false
  }
  return all.filter(seen).length
}, lines)

for (const [s, [w, h]] of SIZES.entries()) for (const [v, view] of VIEWS.entries()) test(`all he wrote is there to read: ${view}, ${w}`, async ({ page, request }) => {
  test.skip(LIGHT_RUN, 'the lighter card has its own walk below, and its long words theirs in thread-light-long.spec.ts')
  test.setTimeout(300_000)
  const sid = leads.get(`${s}${v}`)!, id = (c: Card) => idOf(s, v, CARDS.indexOf(c))
  await page.setViewportSize({ width: w, height: h })
  await isolateUiPrefs(page)
  await pinPageFlags(page, PAGE_ON, [])
  await seedColumns(page, [sid])
  await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view')
  const go = async (to: View) => {
    await pane.getByTestId(to === 'list' ? 'org-threads-view-list' : 'org-threads-view-time').click()
    if (to !== 'list') await pane.getByTestId(`org-threads-time-${to === 'time' ? 'thread' : 'conversation'}`).click()
  }
  const cards = (c: Card) => (view === 'conversation' ? pane.locator(`[data-testid="thread-time-item"][data-thread-id="${id(c)}"]`) : pane.locator(`[data-testid="org-thread"][data-thread-id="${id(c)}"]:not([data-copy])`))
  await expect(pane.getByTestId('org-thread').or(pane.getByTestId('thread-time-item')).first()).toBeVisible({ timeout: 60_000 })
  await go(view)
  /** He sends `text` from `field`; nothing else moves. `under`: his words stand whole over the field, so what holds is all that is under his card. */
  const sends = async (c: Card, field: Locator, text: string, as: string = c, under = false) => {
    await field.scrollIntoViewIfNeeded()
    await field.click()
    await page.keyboard.insertText(text)
    await expect(field).toHaveValue(text)
    await framesDrawn(page, 10)
    await shot(page, `${w}-${view}-${as}-1-typed`)
    const was = await places(pane)
    await page.keyboard.press('Enter')
    await framesDrawn(page, 60)
    await shot(page, `${w}-${view}-${as}-2-sent`)
    const rest = (rows: Place[]) => (under ? rows.slice(rows.map((x) => x.key.startsWith(`${id(c)} `)).lastIndexOf(true) + 1) : rows)
    holds(rest(await places(pane)), rest(was), `${as}: nothing moves as he sends`)
  }
  const whole = async (c: Card, lines: string[], as: string = c) => {
    const all = cards(c).first().getByRole('button', { name: 'Show all', exact: true })
    await expect.soft(all, `${as}: the way to the rest`).toHaveCount(1, { timeout: 5000 })
    const was = await places(pane, id(c))
    if (await all.count()) await all.click()
    await framesDrawn(page, 20)
    await shot(page, `${w}-${view}-${as}-3-whole`)
    expect.soft(await readable(cards(c).first(), lines), `${as}: every line`).toBe(lines.length)
    // The same key takes it back, and nothing stands elsewhere than before.
    const less = cards(c).first().getByRole('button', { name: 'Show less', exact: true })
    await less.click()
    await framesDrawn(page, 20)
    holds(await places(pane, id(c)), was, `${as}: as it was before he opened it`)
    await all.click()
    await framesDrawn(page, 20)
    await shot(page, `${w}-${view}-${as}-4-again`)
  }
  await test.step('nine lines from a Reply', async () => {
    await cards('reply').first().getByTestId('org-thread-box-reply').first().click()
    const reply = cards('reply').first()
    await sends('reply', reply.getByTestId('org-thread-box-reply').locator('textarea').first(), LINES('Reply').join('\n'), 'reply', true)
    expect.soft(await readable(reply, LINES('Reply')), 'every line, with no press').toBe(LINES('Reply').length)
  })
  await test.step('nine lines, his own answer to a decision', async () => {
    await sends('decide', cards('decide').first().locator('[data-decision-box] textarea').first(), LINES('Van').join('\n'))
    await whole('decide', LINES('Van'))
  })
  await test.step('one line, his own answer to a decision', async () => {
    await sends('short', cards('short').first().locator('[data-decision-box] textarea').first(), SHORT)
    expect.soft(await readable(cards('short').first().locator('[data-decision-box]').first(), [SHORT]), 'in the decision itself').toBe(1)
  })
  await test.step('one line, his own answer to a decision the agent opened the thread with', async () => {
    await sends('post', cards('post').first().locator('[data-decision-box] textarea').first(), POST)
  })
  await test.step('nine more lines, from the Reply of the decision he answered', async () => {
    await cards('short').first().locator('[data-decision-box]').first().getByTestId('org-thread-box-reply').first().click()
    await sends('short', cards('short').first().locator('.org-thread-box-reply textarea').first(), LINES('More').join('\n'), 'more')
    expect.soft(await readable(cards('short').first().locator('[data-decision-box]').first(), [SHORT]), 'his answer stays in the decision as he writes on under it').toBe(1)
    await whole('short', LINES('More'), 'more')
  })
  /** A card he opened folds again once it is out of his sight, so each is opened as it is read. */
  const shows = async (c: Card) => { const show = pane.locator(`[data-thread-id="${id(c)}"]`).first().getByRole('button', { name: 'Show', exact: true }); if (await show.count()) await show.click() }
  /** The page drawn anew; `waits`: the group of what waits for the agent opened. */
  const anew = async (as: string, waits: boolean) => {
    await page.reload()
    await expect(pane.getByTestId('org-threads-view-list')).toBeVisible({ timeout: 60_000 })
    await framesDrawn(page, 60)
    await shot(page, `${w}-${view}-${as}`)
    if (waits) await openWaiting(pane, [])
  }
  /** The question and its greyed options are one line of the box (2026-12-29: replied to or not); his answer `lines` stands with no press while it waits (`yet`), each of his lines on the page once. */
  const together = async (c: Card, lines: string[], as: string, yet: boolean) => {
    const line = cards(c).locator('[data-testid="org-request-read"][aria-expanded="false"]')
    if (yet) await shows(c)
    await expect.soft(line, `${as} ${c}: one line`).toHaveCount(1)
    await shot(page, `${w}-${view}-${as}-${c}-line`)
    if (yet) expect.soft([await readable(cards(c).first(), lines), await readable(cards(c).first(), ['On Monday', 'On Friday'])], `${as} ${c}: his answer, and no options`).toEqual([lines.length, 0])
    if (await line.count()) await line.first().click()
    await framesDrawn(page, 20)
    const box = cards(c).getByTestId('org-thread-entry').filter({ hasText: ASK })
    await expect.soft(box, `${as} ${c}: one box has the question`).toHaveCount(1)
    if (await box.count() !== 1) return
    await box.scrollIntoViewIfNeeded()
    await framesDrawn(page, 20)
    await shot(page, `${w}-${view}-${as}-${c}`)
    expect.soft(await readable(box, [ASK, 'On Monday', 'On Friday', ...lines]), `${as} ${c}: the question, its options and his answer, in its box`).toBe(3 + lines.length)
    for (const label of ['On Monday', 'On Friday']) await expect.soft(box.getByRole('button', { name: label, exact: true }), `${as} ${c}: greyed`).toBeDisabled()
    for (const line of lines) await expect.soft(cards(c).getByText(line, { exact: false }), `${as} ${c}: once`).toHaveCount(1)
    await expect.soft(cards(c).getByText(/no reply yet/i), `${as} ${c}: no word on whether they are answered`).toHaveCount(0)
    if (!yet) expect.soft(await box.evaluate((el, [his, news]) => { const text = el.textContent ?? ''; return text.indexOf(his!) >= 0 && text.indexOf(news!) > text.indexOf(his!) }, [lines.at(-1)!, NEWS]), `${as} ${c}: the reply comes after his answer`).toBe(true)
  }
  await test.step('after a reload, the agent has not replied', async () => {
    await anew('4-reload', true)
    await together('decide', LINES('Van'), '4-reload', true)
    await together('post', [POST], '4-reload', true)
    if (view !== 'list') return
    for (const [c, lines] of [['short', [SHORT, ...LINES('More')]], ['reply', LINES('Reply')]] as const) {
      await shows(c)
      // A Request with nothing for him in it is a line in a card drawn anew: his words open with it.
      const all = cards(c).first().getByRole('button', { name: 'Expand all', exact: true })
      if (await all.count()) await all.click()
      await cards(c).first().scrollIntoViewIfNeeded()
      await framesDrawn(page, 20)
      await shot(page, `${w}-${view}-${c}-4-reload`)
      expect.soft(await readable(cards(c).first(), [...lines]), `${c}: whole after a reload`).toBe(lines.length)
    }
  })
  await test.step('after a reload, the agent has replied', async () => {
    for (const c of ['decide', 'post'] as const) await nodeSays(request, tasks.get(`${s}${v}`)!, id(c), { state: 'answered', reply: NEWS })
    await anew('5-replied', false)
    await together('decide', LINES('Van'), '5-replied', false)
    await together('post', [POST], '5-replied', false)
  })
})

/**
 * What he answered a decision with stands where he gave it, in both looks (2026-12-29, a check on made-up cards): his words to a
 * decision letter left the card as he sent them, his pick lay under the word beside it at 390, and on the lighter card a number
 * took him back to a card he had answered and changed the answer.
 */
for (const [s, [w, h]] of SIZES.entries()) for (const light of [false, true]) test(`his answers stand where he gave them: ${light ? 'the lighter card' : 'the card'}, ${w}`, async ({ page, request }) => {
  test.setTimeout(300_000)
  const { walnutHome } = await discoverBrowserFixture(PORT), as = `${w}-${light ? 'light' : 'card'}`, project = `Vans ${as} ${STAMP}`
  const [plum, pear] = [`th-0000d5${s}${light ? 1 : 0}10`, `th-0000d5${s}${light ? 1 : 0}20`]
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Order the plants', project, source: 'local' })).task.id)
  const task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
  made.push(task)
  /** A decision, and beside it an answer he has not read; `waits`: words of his in the decision's Request that nobody answered. */
  const both = (id: string, min: number, waits = false) => {
    const t = threadOf(id, 'short') as unknown as { messages: object[] }, words = 'The gate is wide enough for it.'
    return { ...t, updatedAt: at(min), messages: [{ id: `tm-${id.slice(3)}5`, at: at(25), text: 'Is the gate wide enough?', asks: 'Is the gate wide enough?', via: 'chat', readsNothing: true, req: 1, round: 'A', replies: [{ name: 'A1', id: `rp-${id.slice(3)}5`, at: at(24), filedAt: at(24), placed: true, kind: 'answer', from: 'answer', text: words }] }, ...t.messages.map((m) => ({ ...m, req: 2, round: 'B' })), ...(waits ? [{ id: `tm-${id.slice(3)}7`, at: at(8), text: 'And the pots?', via: 'chat', readsNothing: true, req: 2, round: 'B', sameAs: `tm-${id.slice(3)}1` }] : [])] }
  }
  writeLeadThreads(walnutHome, task, [both(plum, 7, true), both(pear, 10)])
  const sid = await startNode(request, task)
  await send(request, 'patch', `/api/tasks/${task}`, { threads_only: true })
  const res = await request.post('/api/v1/human-inbox', { headers: { 'x-walnut-caller-sid': sid }, data: { subject: `Who loads the van? ${STAMP}`, type: 'action_required', markdown: 'Two of us are free.', actions: [{ id: 'us', label: 'We do' }, { id: 'them', label: 'The porter does' }], user_kind: 'user_own', user_kind_why: 'He asked to decide it' } })
  expect(res.ok(), await res.text()).toBe(true)
  await page.setViewportSize({ width: w, height: h })
  await isolateUiPrefs(page)
  await pinPageFlags(page, [...PAGE_ON, 'letters_as_threads', ...(light ? ['threads_light_card'] : [])], light ? [] : ['threads_light_card'])
  await seedColumns(page, [sid])
  await loadHome(page)
  const pane = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('threads-only-view')
  const card = (id: string) => pane.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
  const letter = pane.locator('[data-testid="org-thread"]').filter({ hasText: 'Who loads the van?' })
  await expect(card(plum)).toBeVisible({ timeout: 60_000 })
  await expect(letter.getByTestId('org-answer-option')).toHaveCount(2, { timeout: 60_000 })

  await test.step('his own words to a letter', async () => {
    const field = letter.locator('[data-decision-box] textarea'), box = letter.locator('[data-decision-box]')
    await field.scrollIntoViewIfNeeded()
    await field.click()
    await page.keyboard.insertText(SHORT)
    await framesDrawn(page, 10)
    await shot(page, `${as}-letter-1-typed`)
    const tall = Math.round((await box.boundingBox())!.height)
    await page.keyboard.press('Enter')
    for (const when of ['sent', 'taken'] as const) {
      await framesDrawn(page, when === 'sent' ? 10 : 200)
      await shot(page, `${as}-letter-2-${when}`)
      expect.soft(await readable(letter.first(), [SHORT]), `${when}: he reads his words`).toBe(1)
      await expect.soft(letter.first().getByText(SHORT), `${when}: once`).toHaveCount(1)
      expect.soft(Math.abs(Math.round((await box.boundingBox())!.height) - tall), `${when}: the decision is as tall as it was`).toBeLessThanOrEqual(1)
    }
  })

  await test.step('his pick, with an answer beside it he has not read', async () => {
    const box = card(plum).locator('[data-decision-box]')
    await box.scrollIntoViewIfNeeded()
    await framesDrawn(page, 10)
    await shot(page, `${as}-pick-1-before`)
    await box.getByRole('button', { name: 'On Monday', exact: true }).click()
    await framesDrawn(page, 120)
    await box.scrollIntoViewIfNeeded()
    await framesDrawn(page, 10)
    await shot(page, `${as}-pick-2-picked`)
    // Every word and key of its last row is by itself, and whole inside the grey.
    const last = await box.locator('.org-thread-entry-meta').evaluate((row) => {
      const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT), at: { text: string; l: number; r: number; t: number; b: number }[] = []
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const el = n.parentElement!, r = document.createRange()
        r.selectNodeContents(n)
        const x = r.getBoundingClientRect(), cut = el.closest('.thread-ack-stay-said, .thread-ack-stay-label')?.getBoundingClientRect()
        if (n.textContent!.trim() && x.width > 2 && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).opacity !== '0' && !el.closest('[data-r1]')) at.push({ text: n.textContent!.trim(), l: x.left, r: Math.min(x.right, cut?.right ?? x.right), t: x.top, b: x.bottom })
      }
      return at.flatMap((a, i) => at.slice(i + 1).filter((b) => Math.min(a.r, b.r) - Math.max(a.l, b.l) > 1 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 2).map((b) => `${a.text} on ${b.text}`))
    })
    expect.soft(last, 'nothing in its last row lies on anything else').toEqual([])
    const grey = await box.evaluate((el) => { const b = el.getBoundingClientRect(), row = el.querySelector('.org-thread-entry-meta')!.getBoundingClientRect(); return { box: [b.left, b.right, b.bottom], row: [row.left, row.right, row.bottom], keys: [...el.querySelectorAll('.org-thread-box-end button')].map((k) => k.getBoundingClientRect().bottom) } })
    if (!light) {
      expect.soft(Math.abs(grey.row[0]! - grey.box[0]!) + Math.abs(grey.row[1]! - grey.box[1]!), `one width from its top to its foot: ${JSON.stringify(grey)}`).toBeLessThanOrEqual(2)
      for (const k of grey.keys) expect.soft(k, `its keys are inside it: ${JSON.stringify(grey)}`).toBeLessThanOrEqual(grey.box[2]! + 1)
    }
  })
  if (!light) return

  await test.step('the numbers act on the card that waits, never on the one he answered', async () => {
    const picks = async () => ((await (await request.get(`/api/v1/tasks/${task}/threads`)).json()) as { threads: Array<{ id: string; messages: Array<{ text: string }> }> }).threads.filter((t) => [plum, pear].includes(t.id)).map((t) => [t.id === plum ? 'plum' : 'pear', ...t.messages.map((m) => m.text).filter((x) => /^On /.test(x))])
    await expect.poll(async () => (await picks()).find((x) => x[0] === 'plum')).toEqual(['plum', 'On Monday'])
    await pane.getByTestId('thread-sweep-decide').click()
    await expect(card(pear)).toHaveAttribute('data-sweep-keys', 'armed', { timeout: 15_000 })
    await shot(page, `${as}-keys-1-second`)
    await page.keyboard.press('2')
    await expect.poll(async () => (await picks()).find((x) => x[0] === 'pear')).toEqual(['pear', 'On Friday'])
    await framesDrawn(page, 120)
    await shot(page, `${as}-keys-2-pressed`)
    await page.keyboard.press('2')
    await framesDrawn(page, 120)
    expect((await picks()).find((x) => x[0] === 'plum'), 'his first answer is as he gave it').toEqual(['plum', 'On Monday'])
    await expect(card(plum).locator('[data-decision-box][data-light-here]'), 'the mark is not on it').toHaveCount(0)
  })
  // The last row of an answered decision is the field of its Request, till words stand under it: then the field is under those.
  await test.step('words he sends after his pick stand in the Request, in his bubble', async () => {
    for (const [c, words, name] of [[pear, 'And who brings the ramp?', 'thread'], [plum, 'Can it come before noon?', 'decision']] as const) {
      await card(c).getByTestId('org-decision-own-reply').or(card(c).getByTestId('org-request-own-row')).filter({ visible: true }).last().click()
      await page.keyboard.insertText(words)
      await page.keyboard.press('Enter')
      await framesDrawn(page, 30)
      await shot(page, `${as}-${name}-reply`)
      await expect.soft(card(c).getByTestId('org-thread-bubble').filter({ hasText: words, visible: true })).toHaveCount(1)
    }
  })
})
