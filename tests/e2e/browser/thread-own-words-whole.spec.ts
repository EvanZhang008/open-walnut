/**
 * All he wrote is there to read where he sent it from (2026-12-26, a check of the page he uses): nine lines sent from a
 * Request's Reply stood six lines tall, the sixth cut in half, with nothing that opened the rest; and his own answer to a
 * decision has to stand in that decision, at full size. The room his field had stays as it is at his press, so nothing on
 * the page moves; words longer than it end in "Show all", which draws them whole in their place. In every view, at both widths of
 * daily use, and after a reload. The page drawn anew keeps the question, its greyed options and his answer in one box, whoever
 * asked it, while he waits and once the agent replied (2026-12-26: his answer was a "Message" of its own, the question a line
 * above it). Real server, real keys, invented garden words.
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

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response', 'threads_answer_before_ask', 'threads_ack_clear', 'threads_organize', 'threads_ack_every_card', 'threads_sweep']
const SERVER_ON = Object.fromEntries(['threads_kept_by_walnut', 'threads_card_stream', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_box_input', 'threads_card_boxes', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_ack_stays', 'threads_reply_said', 'threads_request_response', 'threads_choice_reads_box', 'threads_answer_before_ask'].map((k) => [k, true]))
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
/** Where each card, and each Request and decision in it, stands of what is in his sight: on the screen, or against the card `from`. One he answered folds once it has left his sight, so what is out of it is not counted. */
const places = (pane: Locator, from?: string) => pane.evaluate((root, id) => {
  const all = [...root.querySelectorAll('[data-testid="org-thread"], [data-testid="thread-time-item"], [data-testid="org-thread-entry"]')].filter((e) => e.getClientRects().length)
  let view = all[0]!.parentElement!
  while (view.parentElement && !(['auto', 'scroll'].includes(getComputedStyle(view).overflowY) && view.scrollHeight > view.clientHeight)) view = view.parentElement
  const seen = view.getBoundingClientRect()
  const top = id ? all.find((e) => e.getAttribute('data-thread-id') === id)!.getBoundingClientRect().top : 0
  const shown = all.filter((e) => { const r = e.getBoundingClientRect(); return r.bottom > seen.top && r.top < seen.bottom && (!id || e.closest(`[data-thread-id="${id}"]`)) })
  return shown.map((e) => `${e.getAttribute('data-thread-id') ?? e.getAttribute('data-kind')} at ${Math.round(e.getBoundingClientRect().top - top)}, ${Math.round(e.getBoundingClientRect().height)} tall`)
}, from)
/** `now` stands where `was` stood, to the pixel the browser rounds a scroll to. */
const holds = (now: string[], was: string[], what: string) => {
  const at = (rows: string[]) => rows.map((x) => x.replace(/ at -?\d+,/, ''))
  expect.soft(at(now), what).toEqual(at(was))
  const top = (x: string) => Number(/ at (-?\d+),/.exec(x)![1])
  expect.soft(Math.max(0, ...now.map((x, i) => Math.abs(top(x) - top(was[i] ?? x)))), `${what}, by px`).toBeLessThanOrEqual(1)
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
  /** He sends `text` from `field`; nothing else moves. */
  const sends = async (c: Card, field: Locator, text: string, as: string = c) => {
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
    holds(await places(pane), was, `${as}: nothing moves as he sends`)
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
    await sends('reply', cards('reply').first().locator('.org-thread-box-reply textarea').first(), LINES('Reply').join('\n'))
    await whole('reply', LINES('Reply'))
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
    const line = cards(c).locator('[data-testid="org-request-read"].is-answered [aria-expanded="false"], [data-testid="org-request-read"].is-answered[aria-expanded="false"]')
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
    await expect.soft(cards(c).getByText('No reply yet'), `${as} ${c}: said once while it is true`).toHaveCount(yet ? 1 : 0)
    if (!yet) expect.soft(await box.evaluate((el, [his, news]) => { const text = el.textContent ?? ''; return text.indexOf(his!) >= 0 && text.indexOf(news!) > text.indexOf(his!) }, [lines.at(-1)!, NEWS]), `${as} ${c}: the reply comes after his answer`).toBe(true)
  }
  await test.step('after a reload, the agent has not replied', async () => {
    await anew('4-reload', true)
    await together('decide', LINES('Van'), '4-reload', true)
    await together('post', [POST], '4-reload', true)
    if (view !== 'list') return
    for (const [c, lines] of [['short', [SHORT, ...LINES('More')]], ['reply', LINES('Reply')]] as const) {
      await shows(c)
      // A Request with nothing for him in it is a line in a card drawn anew, "No reply yet" at its end: his words open with it.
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
