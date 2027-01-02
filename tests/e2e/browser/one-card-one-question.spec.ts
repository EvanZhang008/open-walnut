/**
 * The Card view: a press is for the question he is on, and for no other (one-card-question.ts).
 *
 * Every fault of the kind had a way of its own: back to a choice and a number, words after Back, an agent's answer in between, two
 * quick presses, a question that had moved. So this walks at random over cards with two and three questions, and asks one thing
 * after each step: is anything stored for a question he was not on? What he is on is read off the screen alone, as he reads it: the
 * question he went Back to or took back, else the one that shows the numbers, else the field he writes in. A new way to press is one more
 * line in `STEPS`. A failed walk names its seed and its steps: WALK_SEED=<n> walks it again.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { storedThreads } from '../../helpers/numbered-threads.js'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { useSyntheticMic } from './fake-mic'
import { stubEngine } from './send-waits-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { removeTask, send, startNode } from './thread-reply-card-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at } from './thread-time-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457), STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = [...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view', 'threads_card_view']
const WALKS = [[1440, 'thread', 11], [1440, 'request', 12], [390, 'thread', 13], [390, 'request', 14]] as const
const STEPS_EACH = Number(process.env.WALK_STEPS ?? 45), SEED = Number(process.env.WALK_SEED ?? 0)
const LINES = Array.from({ length: 12 }, (_, n) => `Row ${n + 1} was walked from the wall to the lane, and each tree on it was looked at twice.`).join('\n\n')
const WOODS = ['Larch', 'Oak', 'Pine']
type Lead = { project: string; id: string; made: string[]; headers: Record<string, string> }
const leads = new Map<number, Lead>()
let release: RestoreServerFlags | undefined
test.setTimeout(600_000)
/** The question an option is of: each has its own number in its label. */
const questionIn = (label: string | null | undefined): string | null => label?.match(/\d+\.\d+/)?.[0] ?? null
const idOf = (seed: number, n: number) => `th-0c${seed}${String(n).padStart(2, '0')}00000`

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (PORT === 3456) throw new Error('never production')
  const { walnutHome } = await discoverBrowserFixture(PORT), ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
  release = await holdServerFlags(request, walnutHome, { ...TIME_SERVER_ON, threads_request_response: true })
  for (const [w, way, seed] of [...WALKS, [0, 'pairs', 15]] as const) {
    const project = `One question ${w} ${way} ${STAMP}`, made = [(await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Garden', project, source: 'local' })).task.id]
    const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(lead)
    const asked = (t: number, questions: number, far: boolean) => {
      const key = (n: number) => `0c${seed}${t}${n}`, words = (q: number) => `Which wood for bed ${t}.${q}?`
      const ask = (q: number) => ({ id: `rp-${key(q)}`, name: `A${q + 1}`, at: ago(40 - q * 5), filedAt: ago(40 - q * 5), kind: 'ask', from: 'ask', placed: true, text: `About it: ${words(q)}${far ? `\n\n${LINES}` : ''}`, ask: words(q), askId: `ak-${key(q)}`, options: WOODS.map((x) => `${x} ${t}.${q}`), ...(q < questions ? { undecided: true, keptOpen: ago(20) } : {}) })
      const last = ask(questions)
      return { id: idOf(seed, t), title: `The bed ${t}`, titled: true, state: 'needs', createdAt: ago(600), updatedAt: ago(20), ask: last.ask, askId: last.askId, needsAt: last.at, reply: last.text, replyAt: last.at, options: last.options.map((label, n) => ({ id: `o${n + 1}`, label })), userKind: 'user_own', userKindWhy: 'The test plays a decision only the user makes',
        messages: [{ id: `tm-${key(0)}`, at: ago(60), text: `how is bed ${t}`, via: 'chat', readsNothing: true, req: 1, round: 'A', asks: `How is bed ${t}?`, replies: [{ id: `rp-${key(0)}`, name: 'A1', at: ago(45), filedAt: ago(45), kind: 'answer', from: 'answer', placed: true, text: 'It is dug.' }, ...Array.from({ length: questions }, (_, q) => ask(q + 1))] }] }
    }
    // A choice of a Board, which leaves no stored question, beside a question with the very same options.
    const board = (t: number, title: string, on: string) => ({ id: idOf(seed, t), title, titled: true, ask: title, state: 'needs', createdAt: ago(600), updatedAt: ago(20), userKind: 'outward', userKindWhy: 'The test plays an answer that goes out', opener: { text: title, at: ago(50), from: 'node', ref: 'board-choice' }, choice: { board: on, id: `pick-${seed}${t}`, options: ['Yes', 'No'].map((label, n) => ({ value: `v${n}`, label })) },
      messages: [{ id: `tm-0c${seed}${t}0`, at: ago(60), text: 'how is the raft', via: 'chat', readsNothing: true, req: 1, round: 'A', asks: 'How is the raft?', replies: [{ id: `rp-0c${seed}${t}1`, name: 'A1', at: ago(30), filedAt: ago(30), kind: 'ask', from: 'ask', placed: true, text: 'About it: A rope too?', ask: 'A rope too?', askId: `ak-0c${seed}${t}1`, options: ['Yes', 'No'], undecided: true, keptOpen: ago(20) }] }] })
    fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
    fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, storedThreads({ version: 1, taskId: lead, threads: [
      ...Array.from({ length: w ? 9 : 1 }, (_, n) => asked(n + 1, n % 3 === 2 ? 3 : 2, n % 4 === 3)),
      ...(w ? [] : [board(2, 'The raft', lead)]),
      { id: idOf(seed, 99), title: 'The lawn', titled: true, state: 'answered', createdAt: ago(600), updatedAt: ago(20), messages: [{ id: 'tm-0c99', at: ago(90), text: 'how is the lawn', via: 'chat', readsNothing: true, req: 1, round: 'A', asks: 'How is the lawn?', replies: [{ id: 'rp-0c99', name: 'A1', at: ago(60), filedAt: ago(60), kind: 'answer', from: 'answer', placed: true, text: 'It was cut.' }] }] },
    ] }))
    const headers = { 'x-walnut-caller-sid': await startNode(request, lead) }
    // And threads an agent opened itself, its questions put one after the other.
    for (const t of w ? [11, 12, 13] : []) {
      const opened = await request.post(`/api/v1/tasks/${lead}/threads/open`, { headers, data: { title: `The bed ${t}`, text: `The bed ${t} came up.`, reply: `The bed ${t} came up.`, from: 'task', state: 'answered' } })
      expect(opened.status(), await opened.text()).toBe(201)
      const id = ((await opened.json()) as { thread: { id: string } }).thread.id
      for (const q of [1, 2]) expect((await request.patch(`/api/v1/tasks/${lead}/threads/${id}`, { headers, data: { state: 'needs', ask: `Which wood for bed ${t}.${q}?`, reply: 'Each stands the rain there.', options: WOODS.map((x) => ({ label: `${x} ${t}.${q}` })), user_kind: 'user_own', user_kind_why: 'The test plays a decision only the user makes' } })).ok()).toBe(true)
    }
    leads.set(seed, { project, id: lead, made, headers })
  }
})
test.afterAll(async ({ request }) => { await release?.(request); for (const l of leads.values()) for (const id of [...l.made].reverse()) await removeTask(request, id) })

interface Stored { thread: string; title: string; pick?: string; how?: string }
/** What the server holds of every question: how it ended, and what was picked. */
async function stored(request: APIRequestContext, lead: Lead): Promise<Map<string, Stored>> {
  type Reply = { kind: string; ask?: string; options?: string[]; acted?: { how: string; ended?: boolean; pick?: { label: string } } }
  const { threads } = (await (await request.get(`/api/v1/tasks/${lead.id}/threads?rows=whole&limit=100`)).json()) as { threads: Array<{ id: string; title: string; opener?: { replies?: Reply[] }; messages: Array<{ replies?: Reply[] }> }> }
  return new Map(threads.flatMap((t) => [t.opener, ...t.messages].flatMap((m) => m?.replies ?? []).filter((r) => r.kind === 'ask').map((r) => [questionIn(r.ask)!, { thread: t.id, title: t.title, ...(r.acted ? { how: r.acted.how } : {}), ...(r.acted?.pick ? { pick: r.acted.pick.label } : {}) }] as const)))
}

/** As he reads the card: its thread, the question that shows the numbers, the one of the field he is in, the one Enter would close, and what its foot says last. */
const reads = (page: Page) => page.evaluate(() => {
  const card = [...document.querySelectorAll<HTMLElement>('[data-testid="one-card"]')].find((x) => x.getClientRects().length > 0), q = (el?: Element | null) => el?.textContent?.match(/\d+\.\d+/)?.[0] ?? null
  const own = (el?: Element | null) => q(el?.closest('.org-thread-box-choices')?.querySelector('.org-answer-options button')), body = card?.querySelector('[data-testid="one-card-body"]'), on = document.activeElement
  const foot = [...(card?.querySelectorAll('[data-testid="one-card-did"] > *') ?? [])].pop(), close = card?.querySelector('[data-testid="org-thread-decision-ack"][data-cap]')
  return { title: (body as HTMLElement | null)?.innerText.match(/^The bed \d+/m)?.[0] ?? null, numbers: q(card?.querySelector('[data-picks] button')), field: on?.matches('textarea') && body?.contains(on) ? { own: own(on) } : null, closes: close ? own(close) ?? q(close.closest('[data-each], .org-thread-box')?.querySelector('.org-answer-options button')) ?? 'some' : null,
    chose: foot?.textContent?.match(/Chose \D+(\d+\.\d+)/)?.[1] ?? null, back: !!card?.querySelector('[data-testid="one-card-back"]'), news: !!card?.querySelector('[data-testid="one-card-fresh"]'), note: !!card?.querySelector('[data-testid="one-card-note"]'), none: /Nothing needs you/.test(card?.textContent ?? ''),
    // Questions he can answer, whole in his sight.
    asks: body ? [...body.querySelectorAll('.org-answer-options')].filter((x) => { const a = x.getBoundingClientRect(), b = body.getBoundingClientRect(); return a.height > 0 && a.top >= b.top + 80 && a.bottom <= b.bottom && !x.querySelector('[data-chosen]') && !x.closest('[inert]') && !!x.querySelector('button:not(:disabled)') }).map(q) : [] }
})

for (const [w, way, seed0] of WALKS) test(`whatever he does, a press answers the question he is on and no other (${w}, ${way})`, async ({ page, request }) => {
  const lead = leads.get(seed0)!, seed = SEED || seed0
  let s = seed * 7919
  const roll = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648 }, oneOf = <T,>(all: readonly T[]): T => all[Math.floor(roll() * all.length)]!
  await preparePage(page, { width: w === 390 ? 1256 : w, height: w === 390 ? 775 : 900, theme: 'light' }, FLAGS)
  await openLead(page, lead.project, idOf(seed0, 99))
  if (w === 390) { await page.setViewportSize({ width: w, height: 844 }); await page.getByTestId('org-rail-fullscreen').first().click() }
  await at(page, 'org-threads-view-card').click()
  await at(page, `org-threads-card-${way}`).click()
  const body = at(page, 'one-card-body')
  await body.focus()
  await framesDrawn(page, 40)

  /** The questions a press of his was for, with each option he pressed there; `any`: he wrote there or closed it. */
  const his = new Map<string, Set<string>>(), log: string[] = []
  /** The question he went back to, till he does something else. */
  let backOn: string | null = null, n = 0
  const may = (q: string | null, what: string) => { if (q) his.set(q, (his.get(q) ?? new Set()).add(what)) }
  const free = async () => { if ((await reads(page)).field) { await page.keyboard.press('Escape'); await framesDrawn(page, 4) } }
  const digit = async (quick: boolean) => {
    await free()
    const k = 1 + Math.floor(roll() * 3), was = await reads(page), on = backOn ?? was.numbers
    if (backOn && was.numbers) expect(was.numbers, `back on ${backOn}, the numbers are another question's\n${log.join('\n')}`).toBe(backOn)
    // Nor are his keys dead before a question he can answer.
    if (!backOn && was.asks.length) expect(was.numbers, `${was.asks.join(', ')} can be answered and no number is its\n${log.join('\n')}`).not.toBeNull()
    may(on, `${WOODS[k - 1]} ${on}`)
    await page.keyboard.press(String(k))
    if (quick) {
      const first = Date.now()
      await framesDrawn(page, oneOf([8, 18, 33]))
      const mid = await reads(page)
      await page.keyboard.press(String(k))
      // On a busy machine it came too late to be the second of two quick ones: it is for the question he sees by then.
      if (Date.now() - first > 600) may(backOn ?? mid.numbers, `${WOODS[k - 1]} ${backOn ?? mid.numbers}`)
    }
    await framesDrawn(page, oneOf([5, 30, 70]))
    const now = await reads(page)
    // Brought in sight and no more: he is on it still.
    if (now.chose === on && on) backOn = null
    return `${k}${quick ? ' twice' : ''} on ${on}${was.asks.length ? ` of ${was.asks.join(', ')}` : ''}`
  }
  const words = async (enter: 'own' | 'key') => {
    const was = await reads(page), on = backOn ?? was.numbers
    if (enter === 'key') { await free(); await page.keyboard.press('0') } else { const reply = at(page, 'one-card').locator('[data-testid="org-thread-box-reply"], .reply-open-plain').last(); if (!(await reply.count())) return 'no Reply'; await reply.click({ timeout: 3000 }).catch(() => {}) }
    await framesDrawn(page, 12)
    const field = (await reads(page)).field
    if (!field) return 'no field'
    // In a question's own field he answers that one. The Reply at the foot is the whole Request's and ends what he had before him, as in the List; after Back his words are about that question, and end no other.
    if (enter === 'key' && backOn && field.own) expect(field.own, `back on ${backOn}, 0 leads to another question\n${log.join('\n')}`).toBe(backOn)
    may(field.own, 'any')
    if (!field.own && !backOn) for (const [q, x] of await stored(request, lead)) if (x.title === was.title && !x.how) may(q, 'any')
    await page.keyboard.type(`word ${++n} on ${field.own ?? on ?? 'it'}`, { delay: 4 })
    await page.keyboard.press('Enter')
    await framesDrawn(page, oneOf([10, 60]))
    backOn = null
    return `words ${n} in ${field.own ?? 'Reply'} (${enter})`
  }
  const STEPS: Record<string, [number, () => Promise<string>]> = {
    digit: [5, () => digit(false)],
    'digit twice': [2, () => digit(true)],
    back: [5, async () => { await free(); const was = await reads(page); if (!was.back) return 'no Back'; if (roll() < 0.5) await page.keyboard.press('z'); else await at(page, 'one-card-back').last().click(); backOn = was.chose; await framesDrawn(page, oneOf([20, 70])); return `back on ${backOn}` }],
    'words by 0': [2, () => words('key')],
    'words in Reply': [1, () => words('own')],
    'an agent says more': [3, async () => { const t = (await reads(page)).title, of = [...(await stored(request, lead)).values()].find((x) => x.title === t); if (!of) return 'nobody'; await request.patch(`/api/v1/tasks/${lead.id}/threads/${of.thread}`, { headers: lead.headers, data: { reply: `More on it ${++n}.` } }); await framesDrawn(page, oneOf([5, 90])); return `said more on ${t}` }],
    'show the news': [1, async () => { if (!(await reads(page)).news) return 'no news'; await at(page, 'one-card-fresh').click({ timeout: 3000 }).catch(() => {}); return 'shown' }],
    enter: [2, async () => { await free(); const was = await reads(page); may(was.closes, 'any'); await page.keyboard.press('Enter'); await framesDrawn(page, 50); return `Enter, closes ${was.closes}` }],
    step: [2, async () => { await free(); await page.keyboard.press(roll() < 0.6 ? 'ArrowRight' : 'ArrowLeft'); backOn = null; return 'stepped' }],
    'away and back': [1, async () => { await free(); await page.keyboard.press('ArrowRight'); await framesDrawn(page, 30); await page.keyboard.press('ArrowLeft'); backOn = null; return 'away and back' }],
    scroll: [1, async () => { await body.evaluate((b, to) => { b.scrollTop = (b.scrollHeight - b.clientHeight) * to }, roll()); return 'scrolled' }],
    wait: [1, async () => { await framesDrawn(page, 210); return 'waited' }],
    'the List and back': [1, async () => { await free(); await at(page, 'org-threads-view-list').click(); await framesDrawn(page, 20); await at(page, 'org-threads-view-card').click(); await body.focus(); backOn = null; return 'the List and back' }],
  }
  const bag = Object.entries(STEPS).flatMap(([name, [times]]) => Array<string>(times).fill(name))
  const judge = async () => {
    const all = await stored(request, lead), not = [...all].filter(([q, x]) => x.how && !(his.has(q) && (!x.pick || his.get(q)!.has(x.pick)))).map(([q, x]) => `${q} ${x.how} ${x.pick ?? ''}`)
    expect(not, `stored for a question he was not on (seed ${seed})\n${log.join('\n')}`).toEqual([])
    return [...all.values()].filter((x) => !x.how).length
  }
  for (let i = 0; i < STEPS_EACH; i++) {
    if ((await reads(page)).none) break
    const name = oneOf(bag)
    log.push(`${i + 1} ${name}: ${await STEPS[name]![1]()}`)
    await framesDrawn(page, 15)
    await judge()
  }
  await framesDrawn(page, 180)
  const open = await judge()
  // And none that waits is left out: with one open, the view never says that nothing needs him.
  await expect.poll(async () => open > 0 && (await reads(page)).none, { message: `a question waits and the view says nothing does (seed ${seed})\n${log.join('\n')}` }).toBe(false)
  console.log(`walk ${w} ${way} seed ${seed}: ${log.length} steps, ${his.size} questions pressed, ${open} open\n${process.env.WALK_LOG ? log.join('\n') : ''}`)
})

/** Each question on the card: whether the numbers are its, whether one of its options can be pressed, what he chose there. */
const rowsOn = (page: Page) => at(page, 'one-card-list').evaluate((c) => [...c.querySelectorAll('.org-answer-options')].map((x) => ({ numbers: x.hasAttribute('data-picks'), open: !!x.querySelector('button:not(:disabled):not([data-chosen])') && !x.querySelector('[data-chosen]'), chose: x.querySelector('[data-chosen]')?.textContent?.trim() ?? null })))
const openPairs = async (page: Page, title: string) => {
  await preparePage(page, { width: 1440, height: 900, theme: 'light' }, FLAGS)
  await openLead(page, leads.get(15)!.project, idOf(15, 99))
  await at(page, 'org-threads-view-card').click()
  await at(page, 'org-threads-card-thread').click()
  await expect(async () => { if (!(await at(page, 'one-card-list').innerText()).includes(title)) await at(page, 'one-card-next').click(); expect(await at(page, 'one-card-list').innerText()).toContain(title) }).toPass({ timeout: 30_000, intervals: [50] })
  await at(page, 'one-card-body').focus()
  await framesDrawn(page, 40)
}

test('the microphone that opens on the next question is no press of his: two quick numbers still answer one', async ({ page }) => {
  await useSyntheticMic(page, { gain: 0.002 })
  await stubEngine(page)
  await page.route('**/api/stt/draft', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: '', durationMs: 40 }) }))
  await openPairs(page, 'The bed 1')
  await page.keyboard.press('v')
  await expect(at(page, 'one-card-list').locator('.mic-recording')).toBeVisible()
  await framesDrawn(page, 60)
  await page.keyboard.press('1')
  await framesDrawn(page, 18)
  await page.keyboard.press('1')
  await framesDrawn(page, 120)
  expect((await rowsOn(page)).filter((x) => x.chose)).toHaveLength(1)
})

test('a choice of a Board beside a question with the same options: two quick numbers answer one, and Undo gives the numbers back to it', async ({ page }) => {
  await openPairs(page, 'The raft')
  const before = await rowsOn(page), on = before.findIndex((x) => x.numbers)
  expect(before.map((x) => x.open)).toEqual([true, true])
  await page.keyboard.press('1')
  await framesDrawn(page, 18)
  await page.keyboard.press('1')
  await framesDrawn(page, 60)
  const after = await rowsOn(page)
  expect(after.filter((x) => x.chose)).toHaveLength(1)
  expect(after[on]!.chose).toContain('Yes')
  await page.keyboard.press('z')
  await expect.poll(async () => (await rowsOn(page)).map((x) => x.numbers)).toEqual(before.map((x) => x.numbers))
  expect((await rowsOn(page)).filter((x) => x.chose)).toHaveLength(0)
})
