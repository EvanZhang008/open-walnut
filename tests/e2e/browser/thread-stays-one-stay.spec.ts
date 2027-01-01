/**
 * A card his press holds is one stay till his Clear all: his question on a decision greys it "Replied",
 * the node's answer never moves it, and his next words (from the card's field or a box's own, the answer
 * read or not) grey it again where it stands. Walked on invented garden threads of a lead, every write
 * to the real test server, his words typed in the real field. Never production.
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import fs from 'node:fs'
import { discoverBrowserFixture } from './codex-test-audit'
import { removeTask, send } from './thread-reply-card-helpers'
import { cardSel, endTimer, openCard, preparePage, resting } from './thread-leave-stay-helpers'
import { loadHome } from './draft-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { THREAD_FLAGS as FLAGS, THREAD_OFF as OFF } from './threads-switches'
import { headOf, type ThreadGroup } from '../../../src/core/org/thread-groups'
import { gates, sayDirective } from './card-stream-helpers'

const GATES = gates(`undecided-${Date.now().toString(36)}`)
const ANSWER = ['It fits: the sill is 24 cm deep and the pot 22 cm. With wet soil it weighs about 9 kg.', '<walnut-card thread="{thread}" state="answered" latest="The big pot fits the sill"/>']

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const OUT = process.env.STAYS_OUT ?? 'test-results/thread-stays'
const WALKS = (process.env.STAYS_WALKS ?? 'foot,box,unread,clear,part').split(',')
const WIDTHS = (process.env.STAYS_WIDTHS ?? '1560').split(',').map(Number)
/** The `part` walk's two unread messages: of another Request, and of the decision's own. */
const SUN = 'Yes: it gets six hours of sun.', STOCK = 'The shop has both kinds in stock.'
let unread = { other: '', own: '' }
const made: string[] = []
let restore: RestoreServerFlags | null = null
const walks = new Map<string, { project: string; lead: string; sid: string; pot: string; hose: string }>()

test.describe.configure({ mode: 'default' })
test.setTimeout(300_000)

const taskOf = async (request: APIRequestContext, id: string) => ((await (await request.get(`/api/tasks/${id}`)).json()) as { task?: { session_id?: string } }).task
const threadOf = async (request: APIRequestContext, lead: string, id: string) =>
  (((await (await request.get(`/api/v1/tasks/${lead}/threads`)).json()) as { threads?: Array<Record<string, unknown> & { id: string }> }).threads ?? []).find((t) => t.id === id)

test.beforeAll(async ({ request }) => {
  test.setTimeout(600_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  restore = await holdServerFlags(request, walnutHome, Object.fromEntries(FLAGS.map((f) => [f, true])))
  const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  let i = 0
  for (const walk of WIDTHS.flatMap((w) => WALKS.map((k) => `${k}@${w}`))) {
    i++
    const project = `Balcony ${walk} ${STAMP}`
    const below = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Balcony work ${i} ${STAMP}`, project, source: 'local' })).task.id
    made.push(below)
    const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(lead)
    const pot = `th-${`0e${i.toString(16)}a1`.padStart(12, '0')}`
    const hose = `th-${`0e${i.toString(16)}a2`.padStart(12, '0')}`
    const decision = (id: string, title: string, ask: string, a: string, b: string, minAgo: number) => ({
      id, title: `${title} ${STAMP}`, titled: true, state: 'needs', createdAt: at(minAgo + 5), updatedAt: at(minAgo), needsAt: at(minAgo),
      opener: { text: ask, at: at(minAgo + 5), by: `task:${lead}` }, reply: ask, ask,
      user_kind: 'spending', user_kind_why: 'the dearer choice costs twice the budget he set',
      options: [{ id: 'o-a', label: a, recommended: true }, { id: 'o-b', label: b }], messages: [],
    })
    const threads = [
      decision(pot, 'Basil pots', 'One big pot or three small ones for the basil?', 'One big pot', 'Three small pots', 10),
      decision(hose, 'Garden hose', 'A long hose or two short ones for the beds?', 'One long hose', 'Two short hoses', 20),
      decision(`th-${`0e${i.toString(16)}a3`.padStart(12, '0')}`, 'Seed trays', 'Peat trays or plastic ones for the seedlings?', 'Peat trays', 'Plastic trays', 30),
    ]
    // The `part` walk: the decision under an update in its own Request, and an answer in another one, neither read.
    if (walk.startsWith('part')) {
      const n = (k: string) => `${`0e${i.toString(16)}${k}`.padStart(12, '0')}`
      const mine = (id: string, minAgo: number, req: number, text: string, replies: unknown[]) => ({ id: `tm-${id}`, at: at(minAgo), text, by: 'human', via: 'chat', req, round: 'AB'[req - 1], readsNothing: true, asks: text, replies })
      const said = (id: string, name: string, minAgo: number, kind: string, text: string, more = {}) => ({ name, id: `rp-${id}`, at: at(minAgo), filedAt: at(minAgo), placed: true, kind, from: kind === 'ask' ? 'ask' : 'answer', text, ...more })
      const { opener: _o, ...t } = threads[0]!, askId = `ask-${n('d1')}`
      threads[0] = { ...t, createdAt: at(45), replyAt: at(10), askId, messages: [
        mine(n('b1'), 40, 1, 'Is the sill sunny enough for basil?', [said(n('c1'), 'A1', 35, 'answer', SUN)]),
        mine(n('b2'), 30, 2, 'Which pots does the shop have?', [said(n('c2'), 'B1', 25, 'update', STOCK), said(n('c3'), 'B2', 10, 'ask', t.ask, { ask: t.ask, askId, options: t.options.map((o) => o.label) })]),
      ] } as never
      unread = { other: `rp-${n('c1')}`, own: `rp-${n('c2')}` }
    }
    fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify({ version: 1, taskId: lead, threads }))
    await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: lead })
    walks.set(walk, { project, lead, sid: '', pot, hose })
  }
  for (const w of walks.values()) {
    await expect.poll(async () => (w.sid = (await taskOf(request, w.lead))?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  }
  fs.mkdirSync(OUT, { recursive: true })
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
  await restore?.(request)
})

async function open(page: Page, walk: string, width: number): Promise<{ rail: Locator; w: NonNullable<ReturnType<typeof walks.get>> }> {
  const w = walks.get(walk)!
  await preparePage(page, { width: Math.max(width, 800), height: 900, theme: 'light' }, FLAGS, OFF)
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  const key = `project:${w.project.trim().toLowerCase()}`
  await page.locator(`[data-testid="org-channel"][data-key="${key}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', key)
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  const rail = page.getByTestId('org-rail')
  await expect(rail.getByTestId('org-thread-groups')).toBeVisible({ timeout: 30_000 })
  await expect(page.locator(cardSel(w.pot))).toBeVisible({ timeout: 30_000 })
  // The Threads screen at the page's whole width (STAYS_FULL): the card's rows are as wide as the window.
  if (process.env.STAYS_FULL) { await page.getByTestId('org-rail-fullscreen').click(); await page.waitForTimeout(500) }
  await resting(page, rail)
  if (width < 800) await page.setViewportSize({ width, height: 844 })
  return { rail, w }
}

/**
 * The card stands still: `reads` reads in a row, 300 ms apart, find it and the cards below where they were, with
 * `ready` true of what it draws (the change the step waits for is on the page).
 */
async function still(page: Page, id: string, reads: number, ready: (seen: NonNullable<Awaited<ReturnType<typeof look>>>) => boolean = () => true) {
  let last = ''
  let same = 0
  await expect.poll(async () => {
    const seen = await look(page, id)
    const now = seen && ready(seen) ? JSON.stringify([seen.group, seen.at, seen.top, seen.height, seen.below, seen.greyed]) : ''
    same = now && now === last ? same + 1 : 0
    last = now
    return same >= reads - 1
  }, { message: 'the card stands still', timeout: 20_000, intervals: [300] }).toBe(true)
}

/** What he reads of the card and its group now. */
async function look(page: Page, id: string) {
  return page.evaluate((id) => {
    const card = document.querySelector<HTMLElement>(`[data-testid="org-rail"] [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
    if (!card) return null
    const group = card.closest<HTMLElement>('[data-testid="org-thread-group"]')
    const cards = group ? Array.from(group.querySelectorAll<HTMLElement>('[data-testid="org-thread"]:not([data-copy])')) : []
    const text = (sel: string) => Array.from(card.querySelectorAll<HTMLElement>(sel)).map((e) => (e.textContent ?? '').trim())
    return {
      group: group?.dataset.group ?? null,
      at: cards.indexOf(card),
      count: group?.querySelector('[data-testid="org-thread-group-count"]')?.textContent?.trim() ?? null,
      counts: Object.fromEntries(Array.from(document.querySelectorAll<HTMLElement>('[data-testid="org-rail"] [data-testid="org-thread-group"]')).map((g) => [g.dataset.group, g.querySelector('[data-testid="org-thread-group-count"]')?.textContent?.trim() ?? null])),
      greyed: card.hasAttribute('data-ack-stay'),
      top: Math.round(card.getBoundingClientRect().top - (document.querySelector('[data-testid="org-rail"] [data-testid="org-thread-groups"]')?.getBoundingClientRect().top ?? 0)),
      height: Math.round(card.getBoundingClientRect().height),
      below: Array.from(document.querySelectorAll<HTMLElement>('[data-testid="org-rail"] [data-testid="org-thread"]:not([data-copy])')).filter((c) => c !== card).map((c) => Math.round(c.getBoundingClientRect().top - (document.querySelector('[data-testid="org-rail"] [data-testid="org-thread-groups"]')?.getBoundingClientRect().top ?? 0))),
      // The same cards where he sees them: the list may scroll by what grew above, so nothing in his view moves.
      seen: Array.from(document.querySelectorAll<HTMLElement>('[data-testid="org-rail"] [data-testid="org-thread"]:not([data-copy])')).filter((c) => c !== card).map((c) => Math.round(c.getBoundingClientRect().top)),
      // The end of the field he writes in, one line tall or more.
      fieldEnd: Math.round(Math.max(0, ...Array.from(card.querySelectorAll('textarea')).filter((x) => x.getClientRects().length > 0).map((x) => (x.closest('.chat-input-container') ?? x).getBoundingClientRect().bottom))),
      drain: (card.innerText ?? '').includes('drain well'),
      sill: (card.innerText ?? '').includes('how heavy is it'),
      // How many times his words are drawn on the card (a line cut short by an ellipsis still holds them).
      drainN: (card.innerText ?? '').split('drain well').length - 1,
      // Where they are drawn: the innermost elements that hold them.
      drainAt: Array.from(card.querySelectorAll<HTMLElement>('*')).filter((e) => (e.innerText ?? '').includes('drain well') && !Array.from(e.children).some((c) => ((c as HTMLElement).innerText ?? '').includes('drain well'))).map((e) => `${e.dataset.testid ?? e.className}<${e.closest<HTMLElement>('[data-testid="org-thread-entry"]')?.dataset.entry ?? 'card'}`),
      sillN: (card.innerText ?? '').split('how heavy is it').length - 1,
      note: (card.querySelector<HTMLElement>('[data-testid="org-thread-follow-note"], .follow-up-note, [data-testid="thread-sending"]')?.innerText ?? '').slice(0, 80),
      until: card.dataset.ackUntil ?? null,
      state: card.dataset.state ?? null,
      cardGroup: card.dataset.group ?? null,
      head: (card.querySelector<HTMLElement>('[data-testid="org-thread-head"]')?.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 200),
      undecided: !!card.querySelector('[data-testid="org-thread-undecided"]'),
      labels: text('[data-testid="thread-ack-stay-label"], [data-testid="thread-ack-stay-final"], .thread-ack-stay-word, .thread-ack-stay-said'),
      boxStays: Array.from(card.querySelectorAll<HTMLElement>('[data-ack-stay-box]')).map((b) => b.dataset.ackId ?? ''),
      moved: Array.from(document.querySelectorAll<HTMLElement>('[data-testid="org-rail"] [data-testid*="moved"]')).map((e) => `${e.dataset.testid}: ${(e.textContent ?? '').trim()}`),
      filesUnder: card.querySelector<HTMLElement>('[data-files-under]')?.dataset.filesUnder ?? null,
      background: getComputedStyle(card).backgroundColor,
      focusIn: card.contains(document.activeElement),
    }
  }, id)
}

async function typeAndSend(card: Locator, words: string, typed?: () => Promise<void>): Promise<void> {
  const field = card.getByTestId('org-thread-follow-input')
  await field.click()
  if (words.length > 80) await field.fill(words); else await field.pressSequentially(words)
  await typed?.()
  await card.getByTestId('org-thread-follow-send').click()
}

async function shot(page: Page, name: string): Promise<void> {
  await page.getByTestId('org-rail').screenshot({ path: `${OUT}/${name}.png` })
}

const ANSWER2 = ['Yes: it has three holes and a saucer, so basil roots do not sit in water.', '<walnut-card thread="{thread}" state="answered" latest="The big pot drains well"/>']
/** Drawn under the same heading (thread-groups.ts headOf: To read is drawn under Needs you). */
const sameGroup = (a: string | null, b: string | null) => a === b || (!!a && !!b && headOf(a as ThreadGroup) === headOf(b as ThreadGroup))

for (const WIDTH of WIDTHS) for (const kind of WALKS.filter((w) => w !== 'clear' && w !== 'part')) {
  const walk = `${kind}@${WIDTH}`
  test(`${kind} at ${WIDTH} px: his next words on a card his reply holds grey it where it stands`, async ({ page, request }) => {
    const { w } = await open(page, walk, WIDTH)
    // What his Send moves: the card's height and the cards below it, read with his words in the field and again after the send. Read once the field that
    // grew for them is in view whole: in the same frame as the words the list has yet to go up for it, and that is no move of the send.
    let typedAt: Awaited<ReturnType<typeof look>> = null
    const typed = async () => { await framesDrawn(page, 8); typedAt = await look(page, w.pot); await shot(page, `${kind}-${WIDTH}-typed`) }
    const moved = (step: string, after: NonNullable<Awaited<ReturnType<typeof look>>>) => {
      const b = typedAt!
      const d = { card: after.height - b.height, below: after.below.map((y, i) => y - (b.below[i] ?? y)), seen: after.seen.map((y, i) => y - (b.seen[i] ?? y)), field: after.fieldEnd - b.fieldEnd }
      console.log(`[${walk}] ${step}: his Send moved ${JSON.stringify(d)} px`)
      return d
    }
    const say = async (step: string) => {
      const seen = await look(page, w.pot)
      const t = await threadOf(request, w.lead, w.pot)
      console.log(`[${walk}] ${step}: page ${JSON.stringify(seen)}\n[${walk}] ${step}: server ${JSON.stringify({ state: t?.state, messages: (t?.messages as Array<Record<string, unknown>> | undefined)?.map((m) => ({ text: String(m.text).slice(-30), readAt: !!m.readAt, answer: m.answer ? String((m.answer as { text: string }).text).slice(0, 20) : null, answerRead: !!(m.answer as { readAt?: string } | undefined)?.readAt })) })}`)
      return seen!
    }
    const card = await openCard(page, w.pot)
    const first = await say('1 asks')
    // 2. He asks about it instead of deciding.
    const gate = await GATES.make(walk)
    await typeAndSend(card, `${sayDirective(ANSWER, gate)} Wait, does the big pot fit on the sill, and how heavy is it with soil?`, typed)
    await expect.poll(async () => (await threadOf(request, w.lead, w.pot))?.state, { timeout: 30_000 }).not.toBe('needs')
    await still(page, w.pot, 2, (seen) => seen.sillN > 0)
    const asked = await say('2 asked')
    await shot(page, `${kind}-${WIDTH}-2-asked`)
    expect.soft(moved('2 asked', asked).below.every((y) => y === 0), 'the cards below at his question').toBe(true)
    expect.soft(asked.sillN, 'his question is drawn, once').toBe(1)
    expect.soft(asked.greyed, 'greyed at his question').toBe(true)
    expect.soft(asked.top - first.top, 'top at his question').toBe(0)
    // 3. The node answers his question.
    await expect.poll(async () => ((await threadOf(request, w.lead, w.pot))?.messages as Array<{ answer?: unknown }> | undefined)?.some((m) => !!m.answer) ?? false, { timeout: 90_000 }).toBe(true)
    const here = page.locator(cardSel(w.pot))
    await expect(here.getByText('the sill is 24 cm deep').first()).toBeVisible({ timeout: 30_000 })
    const answered = await say('3 answered')
    expect.soft(sameGroup(answered.group, first.group), `group after the answer: ${answered.group}`).toBe(true)
    expect.soft(answered.top - first.top, 'top after the answer').toBe(0)
    if (kind !== 'unread') {
      // 3b. Read on another surface, once the turn that wrote the answer is over: every box the card draws with its own
      // Acknowledge (the answer, and the thread's own question, which a card draws unread till he reads it).
      await expect.poll(async () => {
        const t = await threadOf(request, w.lead, w.pot)
        const drawn = await here.locator('[data-testid="org-thread-entry"][data-ack-id]:has([data-testid="org-thread-entry-ack"])').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.ackId!))
        if (!drawn.length) return 200
        // The time of each thing a box can be named by: his message's answer, one of its replies ("#4 B1"), the first post, the summary.
        const at: Record<string, string | undefined> = { opener: (t?.opener as { at: string } | undefined)?.at, description: t?.replyAt as string | undefined }
        for (const m of (t?.messages ?? []) as Array<{ id: string; req?: number; answer?: { at: string }; replies?: Array<{ name: string; at: string }> }>) {
          at[m.id] = m.answer?.at
          for (const r of m.replies ?? []) at[`#${m.req} ${r.name}`] = r.at
        }
        const reads = drawn.filter((id) => at[id]).map((id) => ({ id, at: at[id]! }))
        const r = await request.patch(`/api/v1/tasks/${w.lead}/threads/${w.pot}`, { data: { ack_answers: reads } })
        console.log(`[${walk}] read elsewhere ${JSON.stringify(reads)} of ${JSON.stringify(drawn)}: ${r.status()} ${(await r.text()).slice(0, 200)}`)
        // Read again until the card draws no Acknowledge.
        return 0
      }, { timeout: 60_000, intervals: [1_500] }).toBe(200)
      await expect(here.getByTestId('org-thread-entry-ack')).toHaveCount(0, { timeout: 30_000 })
      await still(page, w.pot, 5)
      const read = await say('3b read')
      expect.soft(sameGroup(read.group, first.group), `group once read: ${read.group}`).toBe(true)
      expect.soft(read.top - first.top, 'top once read').toBe(0)
      expect.soft(read.greyed, 'read elsewhere, it needs him no more: greyed again').toBe(true)
      await shot(page, `${kind}-${WIDTH}-3b-read`)
    }
    // 4. His next words.
    const before = await say('4 before his words')
    const words = `${sayDirective(ANSWER2, gate)} And does it drain well enough for basil?`
    const key = here.getByTestId('org-thread-box-reply')
    // The decision he answered is closed (bee29425ec): his next words go by a box's Reply. From the decision itself in the `foot` walk, else from
    // the answer under it, the last box.
    await expect(here.getByTestId('org-thread-follow-input').filter({ visible: true }), 'the closed decision offers no field').toHaveCount(0)
    await (kind === 'foot' ? key.first() : key.last()).click()
    const field = here.getByTestId('org-thread-box-reply-field').filter({ visible: true })
    await expect(field, 'one field, where he pressed').toHaveCount(1)
    await field.locator('textarea').fill(words)
    await typed()
    await field.locator('textarea').press('Enter')
    await expect.poll(async () => ((await threadOf(request, w.lead, w.pot))?.messages as Array<{ text: string }> | undefined)?.some((m) => m.text.includes('drain well')) ?? false, { timeout: 30_000 }).toBe(true)
    await still(page, w.pot, 2, (seen) => seen.drainN > 0)
    const after = await say('4 sent')
    const went = moved('4 sent', after)
    // The field he sent from, and all under it, stays where he sees it.
    // (Sent from the decision's own Reply, his words stand where the field was.)
    if (kind !== 'foot') expect.soft(Math.abs(went.field), 'the end of his field at his words').toBeLessThanOrEqual(1)
    expect.soft(went.seen.every((y) => Math.abs(y) <= 1), `the cards below at his words, where he sees them: ${JSON.stringify(went.seen)}`).toBe(true)
    await shot(page, `${kind}-${WIDTH}-4-sent`)
    expect.soft(sameGroup(after.group, before.group), `group after his words: ${after.group}`).toBe(true)
    expect.soft(after.top - before.top, 'top after his words').toBe(0)
    expect.soft(after.greyed || after.boxStays.length > 0, 'greyed after his words').toBe(true)
    expect.soft(after.labels.join(' '), 'label after his words').toMatch(/Replied/)
    expect.soft(after.drainN, 'his words are drawn, once').toBe(1)
    expect.soft(after.moved, 'no moved line').toEqual([])
    // 5. The node's next answer.
    await expect.poll(async () => ((await threadOf(request, w.lead, w.pot))?.messages as Array<{ answer?: { text: string } }> | undefined)?.some((m) => m.answer?.text.includes('three holes')) ?? false, { timeout: 90_000 }).toBe(true)
    await expect(here.getByText('three holes').first()).toBeVisible({ timeout: 30_000 })
    await still(page, w.pot, 5)
    const next = await say('5 answered again')
    await shot(page, `${kind}-${WIDTH}-5-answered-again`)
    expect.soft(sameGroup(next.group, before.group), `group after the next answer: ${next.group}`).toBe(true)
    expect.soft(next.top - before.top, 'top after the next answer').toBe(0)
  })
}

for (const WIDTH of WIDTHS) if (WALKS.includes('clear')) test(`clear at ${WIDTH} px: two cards he chose on stay greyed through his clicks and keys elsewhere, and leave at his Hide all`, async ({ page }) => {
  const { rail, w } = await open(page, `clear@${WIDTH}`, WIDTH)
  const trays = w.pot.replace(/a1$/, 'a3')
  const tops = () => page.evaluate((ids) => ids.map((id) => {
    const c = document.querySelector<HTMLElement>(`[data-testid="org-rail"] [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
    const g = document.querySelector('[data-testid="org-rail"] [data-testid="org-thread-groups"]')!.getBoundingClientRect().top
    return c ? { count: c.closest('[data-testid="org-thread-group"]')?.querySelector('[data-testid="org-thread-group-count"]')?.textContent?.trim() ?? null, top: Math.round(c.getBoundingClientRect().top - g), height: Math.round(c.getBoundingClientRect().height), greyed: c.hasAttribute('data-ack-stay'), group: c.closest<HTMLElement>('[data-testid="org-thread-group"]')?.dataset.group ?? null, label: (c.querySelector<HTMLElement>('[data-testid="thread-ack-stay-label"]')?.innerText ?? '').trim() } : null
  }), [w.pot, w.hose, trays])
  // Numbered by a write before he chooses, as the threads of a node that is at work are.
  await send(page.request, 'patch', `/api/v1/tasks/${w.lead}/threads/${trays}`, { title: `Seed trays for the sill ${STAMP}` })
  await openCard(page, w.hose)
  const start = await tops()
  await page.locator(cardSel(w.pot)).getByTestId('org-answer-option').first().click()
  await page.waitForTimeout(1_500)
  await page.locator(cardSel(w.hose)).getByTestId('org-answer-option').first().click()
  await page.waitForLoadState('networkidle').catch(() => undefined)
  await page.waitForTimeout(2_500)
  const greyed = await tops()
  console.log(`[clear] start ${JSON.stringify(start)}\n[clear] greyed ${JSON.stringify(greyed)}`)
  await shot(page, `clear-${WIDTH}-1-two-greyed`)
  // Elsewhere in the list: a click on the third card's head, words typed in its field, the wheel, a key.
  const other = page.locator(cardSel(trays))
  await other.getByTestId('org-thread-head').click()
  const field = other.getByTestId('org-thread-follow-input')
  if (await field.count()) { await field.click(); await field.pressSequentially('not yet') ; await field.fill('') }
  await other.getByTestId('org-thread-head').hover()
  await page.mouse.wheel(0, 30)
  await page.keyboard.press('Shift')
  await page.waitForTimeout(2_500)
  const after = await tops()
  console.log(`[clear] after his input elsewhere ${JSON.stringify(after)}`)
  await shot(page, `clear-${WIDTH}-2-after-input`)
  expect.soft(after[0]?.count, 'the head counts the one card still live').toBe('1')
  for (const i of [0, 1]) {
    expect.soft(greyed[i]?.greyed, `card ${i} greyed at his choice`).toBe(true)
    expect.soft((greyed[i]?.top ?? -1) - (start[i]?.top ?? 0), `card ${i} top at his choice`).toBe(0)
    expect.soft(after[i]?.greyed, `card ${i} still greyed after his input elsewhere`).toBe(true)
    expect.soft(after[i]?.group, `card ${i} group after his input elsewhere`).toBe(start[i]?.group)
  }
  // His Clear all.
  const clear = rail.getByTestId('thread-ack-stay-clear').first()
  await clear.scrollIntoViewIfNeeded()
  await clear.click()
  await page.waitForTimeout(3_000)
  const cleared = await tops()
  console.log(`[clear] after Hide all ${JSON.stringify(cleared)}`)
  await shot(page, `clear-${WIDTH}-3-cleared`)
  // His choice read the decision wherever the thread holds it: its first post, in the same words, asks nothing more.
  for (const id of [w.pot, w.hose]) {
    const t = await threadOf(page.request, w.lead, id) as { opener: { id: string }; status5: { thread: string; messages: Record<string, string> } }
    expect.soft(t.status5.messages[t.opener.id], `the first post of ${id} after his choice`).toBe('acknowledged')
    expect.soft(t.status5.thread, `${id} after his choice`).not.toMatch(/decide|read/)
  }
  // Let go: no longer greyed.
  for (const i of [0, 1]) expect.soft(!cleared[i] || !cleared[i]!.greyed, `card ${i} let go at his Hide all`).toBe(true)
  await expect(rail.getByTestId('thread-ack-stay-clear'), 'nothing greyed is left to clear').toHaveCount(0)
})

for (const WIDTH of WIDTHS) if (WALKS.includes('part')) test(`part at ${WIDTH} px: his choice reads what stood over it in its Request, and an answer he has not read in another Request keeps the card his where it is`, async ({ page }) => {
  // The whole card greys only when nothing on it is unread by him (2026-12-24). His pick reads every message that stood
  // before him in the decision's own Request (2026-12-29), and nothing of another one.
  const { rail, w } = await open(page, `part@${WIDTH}`, WIDTH)
  const card = await openCard(page, w.pot)
  const requestOf = (words: string) => card.locator('[data-testid="org-thread-entry"][data-request]').filter({ hasText: words })
  const answer = requestOf(SUN), own = requestOf(STOCK)
  const decision = card.locator('[data-decision-box]')
  const head = card.getByTestId('org-thread-state').first()
  const at = () => card.evaluate((el) => ({ top: Math.round(el.getBoundingClientRect().top - document.querySelector('[data-testid="org-rail"] [data-testid="org-thread-groups"]')!.getBoundingClientRect().top), group: el.closest<HTMLElement>('[data-testid="org-thread-group"]')?.dataset.group ?? null }))
  await expect(answer.getByTestId('org-thread-entry-ack'), 'the answer of the other Request is unread, with its own Acknowledge').toBeVisible()
  await expect(own.getByTestId('org-thread-entry-ack'), 'so is the update over the decision').toBeVisible()
  expect((await decision.boundingBox())!.y, 'the decision stands under it, by its time').toBeGreaterThan((await own.getByText(STOCK).last().boundingBox())!.y)
  await expect(head).toContainText('Needs you')
  const was = await at()
  await shot(page, `part-${WIDTH}-1-before`)
  // He chooses.
  await decision.getByTestId('org-answer-option').first().click()
  await expect(decision, 'the decision box greys').toHaveAttribute('data-ack-stay-box', '')
  await expect(card, 'never the card whole').not.toHaveAttribute('data-ack-stay', '')
  await expect(own.getByTestId('org-thread-entry-ack'), 'the update over it asks him nothing more').toHaveCount(0)
  await expect(answer.locator('[data-ack-stay-box]'), 'nothing of the other Request greys').toHaveCount(0)
  await expect(answer).not.toHaveAttribute('data-ack-stay-box', '')
  await expect(head, 'the head says what is left for him, at his press').toContainText('Needs you')
  await expect(head).toBeVisible()
  await expect(answer.getByTestId('org-thread-entry-ack'), 'the unread answer keeps its own Acknowledge').toBeVisible()
  await page.waitForLoadState('networkidle').catch(() => undefined)
  await still(page, w.pot, 4)
  expect.soft(await at(), 'the card where it was at his choice').toEqual(was)
  await expect(answer.getByTestId('org-thread-entry-ack'), 'his choice read nothing else: still unread once the server filed it').toBeVisible()
  const { status5 } = await threadOf(page.request, w.lead, w.pot) as { status5: { thread: string; messages: Record<string, string> } }
  expect([status5.thread, status5.messages[unread.own], status5.messages[unread.other]], 'the server says the same').toEqual(['read', 'acknowledged', 'read'])
  await shot(page, `part-${WIDTH}-2-chose`)
  // His Hide all puts away what is greyed only.
  await rail.getByTestId('thread-ack-stay-clear').first().click()
  await expect(card.locator('[data-ack-stay-box]'), 'the greyed box is put away').toHaveCount(0)
  await expect(rail.getByTestId('thread-ack-stay-clear')).toHaveCount(0)
  await still(page, w.pot, 4)
  await expect(card, 'the card never left').toHaveCount(1)
  const now = await at()
  expect.soft(now.top - was.top, 'the card moved at his Hide all').toBe(0)
  expect.soft(sameGroup(now.group, was.group), `still under its heading: ${now.group}`).toBe(true)
  await expect(head).toContainText('Needs you')
  await expect(answer.getByTestId('org-thread-entry-ack'), 'the unread answer is still his to read').toBeVisible()
  await shot(page, `part-${WIDTH}-3-cleared`)
})
