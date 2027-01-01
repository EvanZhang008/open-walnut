/**
 * Every thread card starts with its name and one line under it (experiment
 * threads_conversation_status; web/src/components/org/thread-tldr.ts headTldrOf, questionSaysTitle).
 * Each card must always have both. The hard case is a thread a task below opened, waiting on a
 * decision, its title its ask: the head must still draw a line, its decision box must not repeat the
 * title as its question, and "Needs you" must not be glued to "<task> opened this" in its first box.
 *
 * On the Threads page (a lead's own card and a thread of its task below) and on a task's own Threads
 * tab beside its chat (its own cards and one of its task below), each card of this shape (title = ask, a long opener, a long summary) and one with
 * its own `latest`:
 * and threads the user opened (the user's first message: with its own latest, with a summary, with neither; with a latest
 * older than its summary, which gives way to it as the folded row's does; with a latest that is its title):
 *  1. its head draws the title and a line that is not empty and not the title (`latest` when it has one); a
 *     thread whose only words besides its title are its messages (an opener, a user message, an answer) draws no
 *     line (a closed card must not read a reply word for word under the title);
 *  2. the title's words are drawn once on the card, the user's own message bubble aside (the decision box asks
 *     nothing the head says);
 *  3. every conversation status word has room after it before the words beside it, measured in pixels by a
 *     Range to the next text in its box, in a decision box and a normal one (0 fails);
 *  4. every folded row (folded by its word at the start, a closed card, one folded by the user's \u00d7) draws its line
 *     from the thread's data, never the title; a row the user folds shows the head's line;
 *  5. in Closed, the rows that keep no words of their own (they must not draw only
 *     their name): a merge's record and the pointer a move leaves, each of a thread the user opened, draw the
 *     line of the thread they went into (`went`, src/core/org/thread-went-words.ts), folded and open.
 *  6. threads a task opened whose first post starts with the title (a bold line, a heading, the title in capitals
 *     with a mark), answered, pending and closed: the title is one leaf on the card,
 *     the head's, and the post's other words are drawn (thread-tldr.ts bodyWithoutTitle).
 * The chat card is covered by tests/web/card-headline-guard.test.ts and tests/web/reply-body-title-guard.test.ts. Invented garden data.
 *
 * HEADLINE_SHOTS names where the stills go (<HEADLINE_LABEL>-latest.png at 1440 wide, -pane.png at the
 * side panel's width, each a card with its own latest); each is taken before the checks, so a build
 * without the fix still leaves its "before" picture.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Berry garden ${STAMP}`
const SHOTS = process.env.HEADLINE_SHOTS ?? 'test-results/headline'
const LABEL = process.env.HEADLINE_LABEL ?? 'after'
/** The production switches with every experiment on, in the form Settings stores them. */
const FLAGS = [
  'every_experiment', 'threads_conversation_status', 'threads_ack_stays', 'threads_box_input', 'threads_card_boxes',
  'threads_fold_by_state', 'threads_layers', 'threads_modes', 'threads_one_card', 'threads_one_matter', 'threads_pop_up',
  'threads_reply_is_card', 'threads_reply_tag', 'threads_ack_every_card',
]
const ON = Object.fromEntries(FLAGS.map((f) => [f, true]))
// own, latest, below: task-opened, waiting on a decision; his*: threads the user opened (a user's first message), with latest, with a summary, with neither.
const T = { opened: 'th-00000000e10b', openedWait: 'th-00000000e10c', openedClosed: 'th-00000000e10d', bare: 'th-00000000e10a', closed: 'th-00000000e109', own: 'th-00000000e101', latest: 'th-00000000e102', below: 'th-00000000e103', hisLatest: 'th-00000000e104', hisSummary: 'th-00000000e105', hisBare: 'th-00000000e106', hisStale: 'th-00000000e107', hisSame: 'th-00000000e108' }
/** The same threads on the task whose own Threads tab is checked. */
const T2 = { opened: 'th-00000000e20b', openedWait: 'th-00000000e20c', openedClosed: 'th-00000000e20d', bare: 'th-00000000e20a', closed: 'th-00000000e209', own: 'th-00000000e201', latest: 'th-00000000e202', below: 'th-00000000e203', hisLatest: 'th-00000000e204', hisSummary: 'th-00000000e205', hisBare: 'th-00000000e206', hisStale: 'th-00000000e207', hisSame: 'th-00000000e208' }
/** Closed rows with no words of their own: a merge's record (into hisSummary, on its node) and a move's pointer (to the shed task). */
const R = { merged: 'th-00000000e111', moved: 'th-00000000e112' }
const R2 = { merged: 'th-00000000e211', moved: 'th-00000000e212' }
const GONE = {
  merged: { title: `Leek planting time ${STAMP}?`, line: 'Plant the leeks out in early May, once they are pencil thick.' },
  // Its thread holds only his message and an answer: no line (2026-12-19, never a sentence cut out of a reply).
  moved: { title: `Do the dahlias come up before the frost ${STAMP}?`, answer: 'Lift them this weekend. Dry them for a week, then store them in sand.', line: null },
}
/**
 * Threads he opened: titled with his question, his message saying more after it. `answer`: the node's answer to it,
 * in other words than its summary; with none the summary IS the answer filed again (review r1 of 2026-12-19: that is
 * the conversation, never the head's line).
 */
const HIS = {
  latest: { title: `Do the tomato seedlings need more light ${STAMP}?`, more: 'They look leggy on the kitchen sill.', latest: 'Moved them under the grow lamp' },
  summary: { title: `When do the leeks go out ${STAMP}?`, more: 'The tray is full.', reply: 'Plant the leeks out in early May, once they are pencil thick. Water them in well.', answer: 'Early May, when they are as thick as a pencil.' },
  bare: { title: `Is the hose by the shed still split ${STAMP}?`, more: 'It sprayed the path on Sunday.' },
  // Its latest was written 20 minutes before the summary it no longer describes.
  stale: { title: `Are the apple trees ready for pruning ${STAMP}?`, more: 'The leaves are all down.', reply: 'Prune them in late January, on a dry day. Start with the crossing branches.', answer: 'Yes, from late January.', latest: 'Checking the frost forecast first', latestAgo: 20 },
  // Its latest says its title word for word.
  // Closed after its answer, its summary that answer filed again: no line, so the card does not repeat the reply under the title.
  closed: { title: `Did the garlic go in ${STAMP}?`, more: 'Before the frost, I hope.', reply: 'The garlic is in, two rows by the gate. It went in on Tuesday.' },
  same: { title: `Where should the compost bin go ${STAMP}?`, more: 'The old spot floods.', reply: 'Put it behind the shed, on the higher ground. It drains there.', answer: 'Behind the shed, where the ground is higher.', latest: `Where should the compost bin go ${STAMP}?` },
}
/**
 * Threads a task opened whose first post starts with the title (answered, pending and closed: the title must be drawn
 * in the head only, not again as the reply's first paragraph): a bold line, a heading, and a plain line, each a paragraph of
 * its own (one glued to the words under it, or in other words, is kept: tests/web/reply-body-title-guard.test.ts). `more` is
 * the rest of the post, drawn under the head.
 */
const OPENED = {
  answered: { title: `Mulch the rose beds ${STAMP}`, head: (t: string) => `**${t}**\n\n`, more: 'The bark came on Friday, four bags. Two went under the climbing roses.', answer: 'Five centimetres deep, and keep it off the stems.' },
  pending: { title: `Stake the young apple trees ${STAMP}`, head: (t: string) => `## ${t}\n\n`, more: 'The wind loosened two of them last night. The stakes and ties are in the shed.' },
  closed: { title: `Clear the leaves from the pond ${STAMP}`, head: (t: string) => `${t}\n\n`, more: 'The net caught most of them, and the pump runs clean again.' },
}
const ASK = `Should we net the strawberry bed before the blackbirds find it ${STAMP}?`
const OPENER = 'The strawberries on the south bed are turning red, and the blackbirds came twice this week to look at them. '.repeat(3)
  + 'Last June they took about half the crop in four days, so a net needs to go on before the first ripe ones.'
const SUMMARY = 'Two nets fit the bed: a fine 2 cm mesh at 18 euros that also keeps the thrushes off, and a coarse 5 cm one at 9 euros. '
  + 'The fine one is easier to lift for picking and lasts about five seasons. '.repeat(2) + 'I recommend the fine one.'
const LATEST = 'Waiting on your pick of the strawberry net'
// A decision with no words of its own (title = its ask, no summary): its box's head reads "<task> asks" after its status word.
const BARE = { title: `Cover the seed bed tonight ${STAMP}?`, opener: 'Frost is forecast for tonight. The lettuce seedlings are up.' }
const made: string[] = []
const ids = { lead: '', below: '', task: '', taskBelow: '', shed: '', sid: '' }
let releaseServer: RestoreServerFlags | undefined

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, ON)
  // A project has a lead only once it holds work (org-store.ts resolve): one task in it first.
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Weed the paths ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  ids.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  ids.below = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Strawberry crew ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: ids.lead })).task.id
  made.push(ids.below)
  // The task whose own Threads tab is checked beside its chat: a plain task and a task below it, as task-threads-groups.spec.ts has them.
  ids.task = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Berry beds ${STAMP}`, project: `Berry beds ${STAMP}`, source: 'local' })).task.id
  made.push(ids.task)
  ids.taskBelow = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Blueberry crew ${STAMP}`, project: `Berry beds ${STAMP}`, source: 'local', parent_task_id: ids.task })).task.id
  made.push(ids.taskBelow)
  // Where the moved threads live now: a plain task of its own, below neither node.
  ids.shed = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Dahlia shed ${STAMP}`, project: `Dahlia shed ${STAMP}`, source: 'local' })).task.id
  made.push(ids.shed)
  for (const id of [ids.lead, ids.below, ids.task, ids.taskBelow]) await send(request, 'patch', `/api/tasks/${id}`, { threads_on: true })
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  // The base shape: a thread the task opened, waiting on a decision, its title its ask, a long opener and a long summary.
  // Request data (numbers and named replies, as conversation-status.spec.ts stores them): without it no box draws a
  // status word, and a gap check over none passes on nothing.
  const reply = (name: string, when: string, text: string, more: Record<string, unknown> = {}) => ({ name, at: when, filedAt: when, kind: 'answer', text, from: 'answer', ...more })
  // An earlier user question on it, answered and read, so its decision box and the user's box each say a status.
  const asked = (id: string, min: number) => ({ id: `tm-${id.slice(3)}0`, at: at(min + 8), text: 'How long is the bed?', via: 'chat', readAt: at(min + 5), answer: { at: at(min + 6), text: 'Four metres by one.' }, req: 1, round: 'A', replies: [reply('A1', at(min + 6), 'Four metres by one.', { acted: { at: at(min + 5), how: 'ack' } })] })
  const shape = (id: string, title: string, min: number, extra: Record<string, unknown> = {}) => ({
    id, title, titled: true, state: 'needs', ask: title, createdAt: at(min + 10), updatedAt: at(min), needsAt: at(min), reply: SUMMARY, replyAt: at(min), tno: 1,
    opener: { text: OPENER, at: at(min + 10), from: 'node', by: 'agent' }, messages: [asked(id, min)], user_kind: 'user_own', user_kind_why: 'It picks the shed colour.', ...extra,
  })
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  const shedThreads: unknown[] = []
  for (const [own, below, x, r] of [[ids.lead, ids.below, T, R], [ids.task, ids.taskBelow, T2, R2]] as const) {
    const his = (id: string, h: { title: string; more: string; reply?: string; answer?: string; latest?: string; latestAgo?: number }, min: number) => ({
      id, title: h.title, titled: true, state: h.reply || h.latest ? 'answered' : 'working', createdAt: at(min + 10), updatedAt: at(min), tno: 1,
      ...(h.reply ? { reply: h.reply, replyAt: at(min) } : {}), ...(h.latest ? { latest: h.latest, latest_at: at(min + (h.latestAgo ?? 0)) } : {}),
      messages: [{ id: `tm-${id.slice(3)}1`, at: at(min + 10), text: `${h.title} ${h.more}`, via: 'chat', ...(h.reply ? { answer: { at: at(min), text: h.answer ?? h.reply, part: true } } : {}), req: 1, round: 'A', replies: h.reply ? [reply('A1', at(min), h.answer ?? h.reply)] : [] }],
    })
    const taskOpened = (id: string, o: { title: string; head: (t: string) => string; more: string; answer?: string }, min: number, extra: Record<string, unknown> = {}) => ({
      id, title: o.title, titled: true, state: o.answer ? 'answered' : 'pending', createdAt: at(min + 10), updatedAt: at(min), tno: 1, by: 'agent',
      opener: { text: `${o.head(o.title)}${o.more}`, at: at(min + 10), from: 'node', by: 'agent' },
      messages: o.answer ? [{ id: `tm-${id.slice(3)}1`, at: at(min + 5), text: 'How deep should it go?', via: 'chat', answer: { at: at(min), text: o.answer, part: true }, req: 1, round: 'A', replies: [reply('A1', at(min), o.answer)] }] : [],
      ...extra,
    })
    writeLeadThreads(walnutHome, own, [
      taskOpened(x.opened, OPENED.answered, 18), taskOpened(x.openedWait, OPENED.pending, 19),
      taskOpened(x.openedClosed, OPENED.closed, 56, { closed: { how: 'acked', at: at(55), by: 'human' } }),
      shape(x.own, ASK, 20),
      shape(x.latest, `Net the raspberry canes too ${STAMP}?`, 25, { latest: LATEST, latest_at: at(25) }),
      // Its request is its opener's (no message of his): the decision box has no words, so its head says "<task> asks".
      { ...shape(x.bare, BARE.title, 22), reply: undefined, replyAt: undefined, messages: [], opener: { text: BARE.opener, at: at(32), from: 'node', by: 'agent', req: 1, round: 'A', replies: [] } },
      his(x.hisLatest, HIS.latest, 30), his(x.hisSummary, HIS.summary, 35), his(x.hisBare, HIS.bare, 40),
      his(x.hisStale, HIS.stale, 45), his(x.hisSame, HIS.same, 50),
      { ...his(x.closed, HIS.closed, 55), closed: { how: 'acked', at: at(54), by: 'human' } },
      // A merge's record (thread-merged-record.ts): no message, its words in hisSummary now.
      { id: r.merged, title: GONE.merged.title, state: 'answered', messages: [], createdAt: at(70), updatedAt: at(60), by: 'human', closed: { how: 'dropped', at: at(60), by: 'human', told: true }, mergedInto: { id: x.hisSummary, title: HIS.summary.title, at: at(60), by: 'human' }, opened: { by: 'him', at: at(70), via: 'chat' } },
      // A move's pointer (threads-model.ts moveThreadOut, pointerOnly): no message, no summary; the thread lives on the shed task.
      { id: r.moved, title: GONE.moved.title, state: 'answered', messages: [], createdAt: at(80), updatedAt: at(62), by: 'agent', closed: { how: 'dropped', at: at(62), by: 'agent', told: true }, movedTo: { task: ids.shed, title: `Dahlia shed ${STAMP}`, at: at(62), by: 'agent', kind: 'work' } },
    ])
    // The moved thread where it lives: his first message (its title) and an answer, read and closed there.
    shedThreads.push({ id: r.moved, title: GONE.moved.title, titled: true, state: 'answered', createdAt: at(80), updatedAt: at(61), tno: 1, closed: { how: 'acked', at: at(61), by: 'human' },
      messages: [{ id: `tm-${r.moved.slice(3)}1`, at: at(80), text: GONE.moved.title, via: 'chat', readAt: at(61), answer: { at: at(63), text: GONE.moved.answer } }] })
    writeLeadThreads(walnutHome, below, [shape(x.below, `Net the blueberries before the thrushes come ${STAMP}?`, 15)])
  }
  writeLeadThreads(walnutHome, ids.shed, shedThreads)
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: ids.task })
  await expect.poll(async () => (ids.sid = (await (await request.get(`/api/tasks/${ids.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
})

test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of [...made].reverse()) await removeTask(request, id)
})

const cardIn = (root: Locator, id: string) => root.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)

/** Every group folded by default, and the folded "in progress" line, opened with a click, as he opens them. */
async function unfold(root: Locator): Promise<void> {
  await expect(root.locator('section[data-testid="org-thread-group"]').first()).toBeVisible({ timeout: 30_000 })
  for (let i = 0; i < 12; i++) {
    const shut = root.locator('section[data-testid="org-thread-group"][data-open="false"] [data-testid="org-thread-group-head"]')
    if (!(await shut.count())) break
    await shut.first().click()
  }
  const hidden = root.getByTestId('org-threads-hidden')
  if ((await hidden.count()) && (await hidden.first().getAttribute('aria-expanded')) !== 'true') await hidden.first().click()
}

/** A card folded by its word opens with a click on its line, as he opens it. */
async function opened(card: Locator): Promise<void> {
  await expect(card).toBeVisible({ timeout: 30_000 })
  const show = card.getByRole('button', { name: 'Show', exact: true })
  if (await show.count()) await show.first().click()
  else if (await card.getByTestId('org-thread-folded-words').count()) await card.getByTestId('org-thread-folded-words').click()
  await expect(card.getByTestId('org-thread-head').or(card.getByTestId('org-thread-popped')).first()).toBeVisible({ timeout: 15_000 })
}

async function still(page: Page, card: Locator, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await card.scrollIntoViewIfNeeded()
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  await card.screenshot({ path: `${SHOTS}/${name}.png`, animations: 'disabled' })
}

/** The checks of one card: its head's title and line, its title's words once, room after each status word. */
async function headlineOf(card: Locator, title: string, line?: string | null): Promise<void> {
  await expect(card.getByTestId('org-thread-title').first()).toHaveText(title)
  const tldr = card.getByTestId('org-thread-tldr')
  // `null`: no words of its own besides its title and its messages, so no line (never a message's sentence).
  if (line === null) await expect(tldr, 'no line cut out of a message').toHaveCount(0)
  else {
    await expect(tldr, 'the head draws one line under its title').toHaveCount(1)
    const words = (await tldr.innerText()).trim()
    expect(words.length).toBeGreaterThan(0)
    expect(words.toLowerCase()).not.toBe(title.toLowerCase())
    if (line) expect(words).toBe(line)
  }
  // His own message keeps its words in his bubble (the conversation): the title is counted on the rest of the card.
  const text = await card.evaluate((el) => { const c = el.cloneNode(true) as HTMLElement; c.querySelectorAll('.session-msg-user').forEach((n) => n.remove()); document.body.append(c); const t = c.innerText; c.remove(); return t })
  expect(text.split(title).length - 1, `the title is drawn once on the card:\n${text}`).toBe(1)
  await gapsAfterStatus(card)
}

/**
 * A card a task opened whose first post starts with its title: the title is ONE leaf on the card (the head's), the
 * post's own words under it still drawn (QA 12-18: a bare <p> in org-thread-reply said the title a second time).
 * A leaf: the deepest element whose words, case and marks aside, are the title's.
 */
async function titleLeaves(card: Locator, title: string, more: string): Promise<void> {
  await expect(card.getByText(more.split('. ')[0]!, { exact: false }).first(), 'the post under the head is drawn').toBeVisible()
  const leaves = await card.evaluate((el, want) => {
    const words = (s: string) => (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(' ')
    const w = words(want)
    return [...el.querySelectorAll('*')]
      .filter((n) => words(n.textContent ?? '') === w && ![...n.children].some((c) => words(c.textContent ?? '') === w))
      .map((n) => `${n.tagName}${n.getAttribute('data-testid') ? `#${n.getAttribute('data-testid')}` : ''}`)
  }, title)
  expect(leaves, `the title is one leaf on the card: ${leaves.join(', ')}`).toEqual(['SPAN#org-thread-title'])
}

/** Each kind of box whose status word was measured with words after it on its line, over the whole run (a decision's, at least), and each whose status word ends its line. */
const measured = new Set<string>(), endsLine = new Set<string>()

/**
 * Every status word has room after it, MEASURED in pixels (QA 12-18 05:10Z: a text read passes a glued
 * word): from its right edge to the left edge of the next text in document order inside its box, by a
 * Range, a bare text node too. On the same line it is 4 px or more; 0 fails.
 */
async function gapsAfterStatus(card: Locator): Promise<void> {
  // Its boxes behind Earlier too (a read one, the opener's "<task> opened this"), opened as he opens them.
  const earlier = card.getByTestId('org-thread-history')
  if ((await earlier.count()) && (await earlier.first().getAttribute('aria-expanded')) !== 'true') await earlier.first().click()
  const gaps = await card.locator('[data-testid="org-conversation-status"]').evaluateAll((els) => els.map((el) => {
    const box = el.closest('[data-kind], .org-thread-box, [data-testid="org-thread"]') ?? el.parentElement!
    const kind = el.closest('[data-kind]')?.getAttribute('data-kind') ?? (el.closest('.org-thread-decision, [data-testid*="decision"]') ? 'decision' : 'other')
    const walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT)
    let node: Node | null = null
    let past = false
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (el.contains(n)) { past = true; continue }
      if (past && (n.textContent ?? '').trim()) { node = n; break }
    }
    if (!past || !node) return { kind, gap: null as number | null, sameLine: false }
    const range = document.createRange()
    range.selectNodeContents(node)
    const after = Array.from(range.getClientRects()).find((r) => r.width > 0)
    const me = el.getBoundingClientRect()
    if (!after) return { kind, gap: null, sameLine: false }
    const sameLine = after.top < me.bottom && after.bottom > me.top
    return { kind, gap: Math.round(after.left - me.right), sameLine }
  }))
  for (const g of gaps) {
    if (g.gap === null || !g.sameLine) { endsLine.add(g.kind); continue }
    measured.add(g.kind)
    expect(g.gap, `room after a status word in a ${g.kind} box`).toBeGreaterThanOrEqual(4)
  }
}

/** A folded row (by its word, by his \u00d7, a closed one): its line from the thread's data (data-tldr), never the title. */
async function foldedLine(card: Locator, title: string, line?: string | null): Promise<string> {
  await expect(card).toHaveAttribute('data-user-folded', 'true')
  await expect(card.getByTestId('org-thread-title').first()).toHaveText(title)
  const tldr = card.locator('[data-testid="org-thread-latest"][data-tldr]')
  if (line === null) {
    await expect(tldr, 'no line cut out of a message').toHaveCount(0)
    return ''
  }
  await expect(tldr, 'a folded row draws its line').toHaveCount(1)
  const words = (await tldr.innerText()).trim()
  expect(words.length).toBeGreaterThan(0)
  expect(words.toLowerCase()).not.toBe(title.toLowerCase())
  if (line) expect(words).toBe(line)
  return words
}

/** Every card folded as the list first draws it (by its word: read, closed): its line, before any click. */
async function foldedFirst(root: Locator, x: Record<string, string>, titles: Record<string, string>): Promise<number> {
  let n = 0
  for (const [k, id] of Object.entries(x)) {
    const card = cardIn(root, id)
    await expect(card).toBeVisible({ timeout: 30_000 })
    if ((await card.getAttribute('data-user-folded')) !== 'true') continue
    await foldedLine(card, titles[k]!, NO_LINE.has(k) ? null : undefined)
    n++
  }
  return n
}

/** His \u00d7 folds an open card to one line: the line it shows is the head's line (one rule, the thread's data). */
async function foldByHim(root: Locator, id: string, title: string): Promise<void> {
  const card = cardIn(root, id)
  const head = (await card.getByTestId('org-thread-tldr').first().innerText()).trim()
  await card.getByTestId('org-thread-close').first().click()
  await foldedLine(cardIn(root, id), title, head)
}

/** The cards whose only words besides their title are their messages: no line on the head or the folded row (2026-12-19). */
const NO_LINE: ReadonlySet<string> = new Set(['opened', 'openedWait', 'openedClosed', 'bare', 'hisBare', 'closed'])

/** Each card's title, by its key in T and T2. */
const TITLES: Record<keyof typeof T, string> = {
  opened: OPENED.answered.title, openedWait: OPENED.pending.title, openedClosed: OPENED.closed.title,
  bare: BARE.title, closed: HIS.closed.title, own: ASK, latest: `Net the raspberry canes too ${STAMP}?`, below: `Net the blueberries before the thrushes come ${STAMP}?`,
  hisLatest: HIS.latest.title, hisSummary: HIS.summary.title, hisBare: HIS.bare.title, hisStale: HIS.stale.title, hisSame: HIS.same.title,
}

async function checkAll(root: Locator, x: typeof T): Promise<void> {
  // Threads a task opened, their first post starting with the title: the title once, as one leaf (6).
  for (const [id, o] of [[x.opened, OPENED.answered], [x.openedWait, OPENED.pending], [x.openedClosed, OPENED.closed]] as const) {
    await headlineOf(cardIn(root, id), o.title, null)
    await titleLeaves(cardIn(root, id), o.title, o.more)
  }
  // Its summary is its answer filed again: the conversation, so no line (review r1 of 2026-12-19).
  await headlineOf(cardIn(root, x.closed), HIS.closed.title, null)
  await headlineOf(cardIn(root, x.bare), BARE.title, null)
  await headlineOf(cardIn(root, x.own), ASK)
  await headlineOf(cardIn(root, x.latest), `Net the raspberry canes too ${STAMP}?`, LATEST)
  await headlineOf(cardIn(root, x.below), `Net the blueberries before the thrushes come ${STAMP}?`)
  await headlineOf(cardIn(root, x.hisLatest), HIS.latest.title, HIS.latest.latest)
  await headlineOf(cardIn(root, x.hisSummary), HIS.summary.title)
  await headlineOf(cardIn(root, x.hisBare), HIS.bare.title, null)
  // A latest older than the summary is not its line (the folded row's rule): the summary's first sentence is.
  await headlineOf(cardIn(root, x.hisStale), HIS.stale.title, 'Prune them in late January, on a dry day.')
  await expect(cardIn(root, x.hisStale)).not.toContainText(HIS.stale.latest)
  // A latest that is its title gives way on the head, and is not drawn under it either: the title once (headlineOf).
  await headlineOf(cardIn(root, x.hisSame), HIS.same.title, 'Put it behind the shed, on the higher ground.')
}

/**
 * The Closed rows that keep no words (5): each draws the line of the thread it went into, the merge's
 * record on its own line (it never starts folded) and the pointer folded by its word, then opened.
 */
async function checkWent(root: Locator, r: typeof R): Promise<void> {
  const merged = cardIn(root, r.merged)
  await expect(merged).toBeVisible({ timeout: 30_000 })
  if ((await merged.getAttribute('data-user-folded')) === 'true') await foldedLine(merged, GONE.merged.title, GONE.merged.line)
  else {
    await expect(merged.getByTestId('org-thread-tldr')).toHaveText(GONE.merged.line)
    await expect(merged.getByTestId('org-thread-merged-into')).toBeVisible()
    expect((await merged.innerText()).split(GONE.merged.title).length - 1, 'the title once on the record').toBe(1)
  }
  const moved = cardIn(root, r.moved)
  await expect(moved).toBeVisible({ timeout: 30_000 })
  if ((await moved.getAttribute('data-user-folded')) === 'true') await foldedLine(moved, GONE.moved.title, GONE.moved.line)
  await opened(moved)
  await expect(cardIn(root, r.moved).getByTestId('org-thread-moved-to')).toBeVisible()
  await headlineOf(cardIn(root, r.moved), GONE.moved.title, GONE.moved.line)
}

test('the Threads page: every card its title and a line under it, the title once, room after each status word', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await isolateUiPrefs(page)
  await pinPageFlags(page, ON, ['top_thread'])
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="project:${PROJECT.trim().toLowerCase()}"]`).click()
  const detail = page.getByTestId('org-detail')
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  await unfold(detail)
  // As the list first draws them: every card folded by its word (read, closed) has its line, from the thread's data.
  const foldedAtStart = await foldedFirst(detail, T, TITLES)
  for (const id of Object.values(T)) await opened(cardIn(detail, id))
  // His data has threads_reply_is_card on, so most of his threads keep a latest: a card with one, and one without.
  await still(page, cardIn(detail, T.latest), `${LABEL}-latest`)
  await checkAll(detail, T)
  await checkWent(detail, R)
  // His \u00d7 folds a card he read and a decision with its own latest: each row keeps the head's line.
  await foldByHim(detail, T.hisSummary, TITLES.hisSummary)
  await foldByHim(detail, T.latest, TITLES.latest)
  test.info().annotations.push({ type: 'folded at start', description: String(foldedAtStart) })
  expect(errors).toEqual([])
})

test('a task\'s own Threads tab beside its chat: the same', async ({ page, request }) => {
  await send(request, 'patch', `/api/tasks/${ids.task}`, { threads_only: false })
  await page.setViewportSize({ width: 1440, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, ON, ['top_thread'])
  await seedColumns(page, [ids.sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.sid}"]`)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  const chip = panel.getByTestId('session-threads-chip')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  const pane = panel.getByTestId('session-threads-pane')
  await expect(pane.getByTestId('org-threads')).toBeVisible({ timeout: 30_000 })
  await unfold(pane)
  await foldedFirst(pane, T2, TITLES)
  for (const id of Object.values(T2)) await opened(cardIn(pane, id))
  await still(page, cardIn(pane, T2.latest), `${LABEL}-pane`)
  await checkAll(pane, T2)
  await checkWent(pane, R2)
  await foldByHim(pane, T2.hisSummary, TITLES.hisSummary)
  await foldByHim(pane, T2.below, TITLES.below)
  // The gap was measured, in pixels, in a decision's box (never passed for want of one). Everywhere else a status word ends its line: a
  // message says no kind of itself after it, so no word there can be glued to it, and those were looked at too.
  const kinds = `with words after it: ${[...measured].join(', ')}; at the end of its line: ${[...endsLine].join(', ')}`
  expect([...measured], kinds).toEqual(['decision'])
  expect([...endsLine].some((k) => k !== 'decision'), kinds).toBe(true)
})
