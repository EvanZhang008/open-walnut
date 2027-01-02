/**
 * The Card view of a Threads list (web/src/components/org/OneCardView.tsx, experiment threads_card_view) at a desk's and a
 * phone's width: a lead's Threads on a real server, invented garden threads, real presses.
 *
 *  1. One thing at a time, the decisions first; his press brings the next at once, and Undo the one before.
 *  2. A decision that goes out takes two presses on the same option, waits, and Undo sends nothing.
 *  3. One thread at a time shows a whole card until nothing on it is his; the pick of the way is kept.
 *  4. Send while he speaks: the next one is there before the voice is words, and the words land where he said them. Not heard:
 *     the foot keeps the recording, and Try again sends it.
 *  5. Back shows what he picked, to change it; one closed meanwhile goes out of use as he saw it; more on the thread he is on is
 *     said; his keys work at once; List and back keeps his place; a reload keeps the Undo of what has not gone.
 *
 * Stills: LOOK_SHOTS=<directory>.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { storedThreads } from '../../helpers/numbered-threads.js'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { nodeOpens, nodeSays, removeTask, send, startNode } from './thread-reply-card-helpers'
import { shot } from './thread-look-helpers'
import { useSyntheticMic } from './stt-failure-helpers'
import { FULL, stubEngine } from './send-waits-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const FLAGS = [...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view', 'threads_card_view']
/** What he says, as the engine hears it, and what he typed before it. */
const TYPED = 'Two things:'
const WIDTHS = [1440, 390] as const
type Width = (typeof WIDTHS)[number]
const tid = (w: Width, n: number) => `th-0c${w === 390 ? 'b' : 'a'}${n}00000000`
const PLANTS = 'Plant order', BEDS = 'Winter beds', TOOLS = 'Garden tools', BENCH = 'The old bench', FAIR = 'The garden fair'
const LONG = Array.from({ length: 24 }, (_, i) => `Bed ${i + 1}: every plant in it is alive, and the straw over it stays on until the nights are warm again.`).join('\n\n')
const TABLE = '| Plant | Ordered | Packed |\n|---|---|---|\n| Lavender | 6 | 6 |\n| Salvia | 5 | 4 |\n| Fennel | 3 | 2 |'
interface Lead { project: string; id: string; made: string[] }
const leads = new Map<Width, Lead>(), more = new Map<Width, Lead>(), third = new Map<Width, Lead>(), fourth = new Map<Width, Lead>()
const APART = 'The shed', HEDGE = 'The long hedge', POLES = 'Bean poles', ROWS = 'Bean rows', MAIL = 'The note to the street', STAKES = 'Vine stakes', PAILS = 'The pails', CROCKS = 'The crocks', MESH = 'The mesh', GATE = 'The gate'
let release: RestoreServerFlags | undefined
/** Two questions of one thread, the older kept open beside its own; `apart`: each on a Request of its own, the older under a long answer he has not read. */
function pail(w: Width, x: string, apart: boolean, now: number) {
  const ago = (min: number) => new Date(now - min * 60_000).toISOString(), k = `${w === 390 ? 'b' : 'a'}${x}`
  const said = (n: number, min: number, o: object) => ({ id: `rp-0fd0000${k}${n}`, name: `A${n}`, at: ago(min), filedAt: ago(min), kind: 'answer', from: 'answer', placed: true, ...o })
  const ask = (n: number, min: number, q: string, options: string[], o: object = {}) => said(n, min, { kind: 'ask', from: 'ask', text: `About it: ${q}`, ask: q, askId: `ak-0fd0000${k}${n}`, options, ...o })
  const older = ask(2, 30, 'Zinc or wood for the last pail?', ['Zinc', 'Wood'], { undecided: true, keptOpen: ago(20) }), newer = ask(3, 20, 'Which pail for the well?', ['The small one', 'The deep one'])
  const req = (n: number, min: number, text: string, asks: string, replies: object[]) => ({ id: `tm-0fd0000${k}${n}`, at: ago(min), text, via: 'chat', readsNothing: true, req: n, round: 'A', asks, replies })
  return { id: `th-0d${k}00000000`, title: `Pail ${x}`, titled: true, state: 'needs', createdAt: ago(600), updatedAt: ago(20), ask: 'Which pail for the well?', askId: `ak-0fd0000${k}3`, needsAt: ago(20), reply: 'About it: Which pail for the well?', replyAt: ago(20), options: ['The small one', 'The deep one'].map((label, n) => ({ id: `o${n + 1}`, label })), userKind: 'user_own', userKindWhy: 'The test plays a decision only the user makes',
    messages: apart ? [req(1, 60, 'how are the pails', 'How are the pails?', [said(1, 40, { text: `Nine are whole.\n\n${LONG}` }), older]), req(2, 25, 'and the well', 'And the well?', [newer])] : [req(1, 60, 'how are the pails', 'How are the pails?', [said(1, 40, { text: 'Nine are whole.' }), older, newer])] }
}
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (PORT === 3456) throw new Error('never production')
  const { walnutHome } = await discoverBrowserFixture(PORT)
  release = await holdServerFlags(request, walnutHome, { ...TIME_SERVER_ON, threads_request_response: true })
  const now = Date.now(), ago = (min: number) => new Date(now - min * 60_000).toISOString()
  for (const w of WIDTHS) {
    const project = `One card ${w} ${STAMP}`, made: string[] = []
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Garden', project, source: 'local' })).task.id)
    const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(lead)
    leads.set(w, { project, id: lead, made })
    const k = w === 390 ? 'b' : 'a'
    const said = (n: number, name: string, min: number, text: string) => ({ id: `rp-0fc0000${k}${n}${name.slice(1)}`, name, at: ago(min), filedAt: ago(min), kind: 'answer', text, from: 'answer', placed: true })
    const asked = (n: number, min: number, text: string, asks: string, replies: object[]) => ({ id: `tm-0fc00000${k}${n}`, at: ago(min), text, via: 'chat', readsNothing: true, req: n, round: 'A', asks, replies })
    const thread = (n: number, title: string, messages: unknown[], idle: number) => ({ id: tid(w, n), title, titled: true, state: 'answered', createdAt: ago(idle + 600), updatedAt: ago(idle), messages })
    fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
    fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, storedThreads({ version: 1, taskId: lead, threads: [
      thread(1, PLANTS, [
        asked(1, 200, 'order the plants for the south bed', 'Order the plants for the south bed', [said(1, 'A1', 60, `The nursery packed twelve of the fourteen plants.\n\n${TABLE}`), said(1, 'A2', 50, 'The last two came in this morning.')]),
        asked(2, 90, 'who drives the van on Monday', 'Who drives the van on Monday?', [said(2, 'A1', 40, 'The nursery sends its own driver at nine.')]),
      ], 40),
      thread(2, BEDS, [asked(3, 100, 'go through all the beds', 'Which plants came through the frost?', [said(3, 'A1', 20, `All of them.\n\n${LONG}`)])], 20),
      thread(3, TOOLS, [asked(4, 80, 'are the tools sharp', 'Are the tools sharp?', [said(4, 'A1', 15, 'All sharp, the shears are new.')])], 15),
    ] }))
    await startNode(request, lead)
    await nodeOpens(request, lead, { title: BENCH, text: `The old bench stands in the way of the path. The green one is lighter and fits by the pond.\n\n${LONG}`, state: 'needs', options: [{ id: 'a', label: 'Move the green one' }, { id: 'b', label: 'Move the old one' }], user_kind: 'user_own', user_kind_why: 'The test plays a decision only the user makes' })
    await nodeOpens(request, lead, { title: FAIR, text: 'The garden fair needs a judge. This asks the neighbour, by mail, to judge the roses on Sunday at ten.', state: 'needs', options: [{ id: 'a', label: 'Ask the neighbour' }, { id: 'b', label: 'Ask nobody' }], user_kind: 'outward', user_kind_why: 'A mail to a neighbour in the name of the user' })
    // Another list: a thread with two questions open, and one that goes out under a long text.
    const other = `One card more ${w} ${STAMP}`
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Garden', project: other, source: 'local' })).task.id)
    const two = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: other })).task.id
    more.set(w, { project: other, id: two, made: [two] })
    const question = (n: number, min: number, ask: string, options: string[], o: object = {}) => ({ ...said(9, `A${n}`, min, `About it: ${ask}`), kind: 'ask', from: 'ask', ask, askId: `ak-0fc0000${k}9${n}`, options, userKind: 'user_own', ...o })
    fs.writeFileSync(`${walnutHome}/org/threads/${two}.json`, storedThreads({ version: 1, taskId: two, threads: [
      { ...thread(8, POLES, [asked(9, 60, 'how are the bean poles doing', 'How are the bean poles doing?', [said(9, 'A1', 40, 'Nine poles stand and the string is on.'), question(2, 30, 'Reed or willow for the last pole?', ['Reed', 'Willow'], { undecided: true, keptOpen: ago(20) }), question(3, 20, 'Which can waters them?', ['The tin one', 'The long one'])])], 20),
        state: 'needs', ask: 'Which can waters them?', askId: `ak-0fc0000${k}93`, needsAt: ago(20), reply: 'About it: Which can waters them?', replyAt: ago(20), options: ['The tin one', 'The long one'].map((label, n) => ({ id: `o${n + 1}`, label })), userKind: 'user_own', userKindWhy: 'The test plays a decision only the user makes' },
      { ...thread(9, ROWS, [asked(5, 50, 'how are the bean rows doing', 'How are the bean rows doing?', [question(7, 28, 'Straw or bark between the rows?', ['Straw', 'Bark'], { undecided: true, keptOpen: ago(18) }), question(8, 18, 'Who ties them up?', ['The boy', 'The neighbour'])])], 18),
        state: 'needs', ask: 'Who ties them up?', askId: `ak-0fc0000${k}98`, needsAt: ago(18), reply: 'About it: Who ties them up?', replyAt: ago(18), options: ['The boy', 'The neighbour'].map((label, n) => ({ id: `o${n + 1}`, label })), userKind: 'user_own', userKindWhy: 'The test plays a decision only the user makes' },
    ] }))
    await startNode(request, two)
    await nodeOpens(request, two, { title: MAIL, text: `The note tells the street about the wall.\n\n${LONG}\n\n${LONG}`, state: 'needs', options: [{ id: 'a', label: 'Hand it out' }, { id: 'b', label: 'Keep it' }], user_kind: 'outward', user_kind_why: 'It goes to the neighbours' })
    // A third: two questions of one thread, each on a Request of its own, the older under an answer he has not read; and a question that stands alone.
    const last = `One card third ${w} ${STAMP}`
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Garden', project: last, source: 'local' })).task.id)
    const three = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: last })).task.id
    third.set(w, { project: last, id: three, made: [three] })
    fs.writeFileSync(`${walnutHome}/org/threads/${three}.json`, storedThreads({ version: 1, taskId: three, threads: [
      { ...thread(7, APART, [asked(7, 60, 'how is the shed', 'How is the shed?', [said(7, 'A1', 40, 'The walls are dry.'), question(5, 30, 'Tin or tar paper for its roof?', ['Tin', 'Tar paper'], { undecided: true, keptOpen: ago(20) })]), asked(8, 25, 'and the ladder', 'And the ladder?', [question(6, 20, 'May the ladder stay?', ['It may stay', 'It goes back'])])], 20),
        state: 'needs', ask: 'May the ladder stay?', askId: `ak-0fc0000${k}96`, needsAt: ago(20), reply: 'About it: May the ladder stay?', replyAt: ago(20), options: ['It may stay', 'It goes back'].map((label, n) => ({ id: `o${n + 1}`, label })), userKind: 'user_own', userKindWhy: 'The test plays a decision only the user makes' },
    ] }))
    await startNode(request, three)
    await nodeOpens(request, three, { title: HEDGE, text: 'The hedge is two metres high.', state: 'needs', options: [{ id: 'a', label: 'Cut it to one' }, { id: 'b', label: 'Let it grow' }], user_kind: 'user_own', user_kind_why: 'The test plays a decision only the user makes' })
    // A fourth: an older question under an answer he has read, the newer one far below it.
    const far = `One card fourth ${w} ${STAMP}`
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Garden', project: far, source: 'local' })).task.id)
    const four = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: far })).task.id
    fourth.set(w, { project: far, id: four, made: [four] })
    const read = { acted: { how: 'ack', at: ago(10) } }
    fs.writeFileSync(`${walnutHome}/org/threads/${four}.json`, storedThreads({ version: 1, taskId: four, threads: [
      { ...thread(6, STAKES, [asked(6, 60, 'how are the stakes', 'How are the stakes?', [{ ...said(6, 'A1', 40, 'They stand.'), ...read }, question(1, 30, 'Oak or ash for the last stake?', ['Oak', 'Ash'], { undecided: true, keptOpen: ago(20) })]), asked(4, 25, 'and the wire', 'And the wire?', [{ ...said(4, 'A1', 22, `The wire is long enough.\n\n${LONG}`), ...read }, question(4, 20, 'May the wire rust?', ['It may', 'It may not'])])], 20),
        state: 'needs', ask: 'May the wire rust?', askId: `ak-0fc0000${k}94`, needsAt: ago(20), reply: 'About it: May the wire rust?', replyAt: ago(20), options: ['It may', 'It may not'].map((label, n) => ({ id: `o${n + 1}`, label })), userKind: 'user_own', userKindWhy: 'The test plays a decision only the user makes' },
      { ...thread(5, PAILS, [asked(9, 50, 'how are the pails doing', 'How are the pails doing?', [said(9, 'A1', 40, 'Nine pails are whole.'), question(2, 30, 'Zinc or wood for the last pail?', ['Zinc', 'Wood'], { undecided: true, keptOpen: ago(20) }), question(3, 20, 'Which pail for the well?', ['The small one', 'The deep one'])])], 20),
        state: 'needs', ask: 'Which pail for the well?', askId: `ak-0fc0000${k}93`, needsAt: ago(20), reply: 'About it: Which pail for the well?', replyAt: ago(20), options: ['The small one', 'The deep one'].map((label, n) => ({ id: `o${n + 1}`, label })), userKind: 'user_own', userKindWhy: 'The test plays a decision only the user makes' },
      ...['1', '2', '3', '4', '5', '6'].map((x) => pail(w, x, false, now)), ...['a', 'b'].map((x) => pail(w, x, true, now)),
      { ...thread(3, MESH, [asked(3, 90, 'tell me about the mesh', 'Which mesh for the frames?', [{ ...said(3, 'A1', 60, `The mesh keeps birds out.\n\n${LONG}`), ...read }, ...Array.from({ length: 30 }, (_, i) => ({ ...said(3, `A${i + 60}`, 58 - i, `Frame ${i + 1} is measured.\n\n${TABLE}`), ...read })), question(5, 19, 'Which mesh for the frames?', ['Fine mesh', 'Wide mesh'])])], 19),
        state: 'needs', ask: 'Which mesh for the frames?', askId: `ak-0fc0000${k}95`, needsAt: ago(19), reply: 'About it: Which mesh for the frames?', replyAt: ago(19), options: ['Fine mesh', 'Wide mesh'].map((label, n) => ({ id: `o${n + 1}`, label })), userKind: 'user_own', userKindWhy: 'The test plays a decision only the user makes' },
      { ...thread(2, GATE, [asked(7, 60, 'how is the gate', 'How is the gate?', [question(6, 30, 'Which paint for the gate?', ['Red paint', 'Blue paint'])]), asked(8, 25, 'and the hinge', 'And the hinge?', [said(8, 'A1', 18, `The hinge is new.\n\n${LONG}`)])], 18),
        state: 'needs', ask: 'Which paint for the gate?', askId: `ak-0fc0000${k}96`, needsAt: ago(30), reply: 'About it: Which paint for the gate?', replyAt: ago(30), options: ['Red paint', 'Blue paint'].map((label, n) => ({ id: `o${n + 1}`, label })), userKind: 'user_own', userKindWhy: 'The test plays a decision only the user makes' },
      thread(4, CROCKS, [asked(1, 70, 'are the crocks washed', 'Are the crocks washed?', [said(1, 'A1', 60, 'They are washed.')]), asked(2, 50, 'and the lids', 'And the lids?', [said(2, 'A1', 45, 'Two lids are cracked.'), said(2, 'A2', 40, 'New ones come on Friday.')])], 40),
    ] }))
    await startNode(request, four)
  }
})
test.afterAll(async ({ request }) => { await release?.(request); for (const l of [...leads.values(), ...more.values(), ...third.values(), ...fourth.values()]) for (const id of [...l.made].reverse()) await removeTask(request, id) })

const thing = (page: Page) => at(page, 'one-card-list')
const pos = (page: Page) => at(page, 'one-card-pos')
const still = (page: Page, name: string, w: Width) => shot(page, at(page, 'org-threads').first(), `${w}-${name}`)
const options = (page: Page) => thing(page).getByTestId('org-answer-option')
const threadsOf = async (request: APIRequestContext, w: Width) => ((await (await request.get(`/api/v1/tasks/${leads.get(w)!.id}/threads`)).json()) as { threads: Array<{ id: string; title: string; state: string; opener?: { text: string; replies?: Array<{ acted?: unknown }> }; messages: Array<{ text: string; replies?: Array<{ acted?: unknown }> }> }> }).threads
async function open(page: Page, w: Width, first = tid(w, 1), lead = leads.get(w)!): Promise<void> {
  await preparePage(page, { width: w === 390 ? 1256 : w, height: w === 390 ? 775 : 900, theme: 'light' }, FLAGS)
  await openLead(page, lead.project, first)
  if (w === 390) { await page.setViewportSize({ width: w, height: 844 }); await page.getByTestId('org-rail-fullscreen').first().click() }
  await at(page, 'org-threads-view-card').click()
  await expect(thing(page)).toBeVisible()
  await framesDrawn(page, 8)
}
/** What is drawn of `el` lies inside the pane. */
const inPane = async (page: Page, el: Locator) => { const a = (await el.boundingBox())!, b = (await at(page, 'one-card-body').boundingBox())!; return a.y >= b.y - 1 && a.y + a.height <= b.y + b.height + 1 }

for (const w of WIDTHS) test.describe.serial(`${w}`, () => {
  test('his Acknowledge of a decision brings the next, and Undo brings the decision back with nothing sent', async ({ page, request }) => {
    await open(page, w)
    if (await thing(page).getByText(FAIR).count()) { await at(page, 'one-card-next').click(); await framesDrawn(page, 4) }
    await expect(thing(page)).toContainText('green one')
    const was = await thing(page).getAttribute('data-thing'), before = JSON.stringify((await threadsOf(request, w)).find((t) => t.title === BENCH))
    await thing(page).getByTestId('org-thread-decision-ack').click()
    await expect(thing(page)).not.toHaveAttribute('data-thing', was!)
    await expect(at(page, 'one-card-did')).toContainText(`${BENCH} \u00b7 Acknowledged`)
    await framesDrawn(page, 8)
    await still(page, '0-acknowledged', w)
    await at(page, 'one-card-did').getByRole('button', { name: 'Undo' }).click()
    await expect(thing(page)).toHaveAttribute('data-thing', was!)
    await expect(options(page).first()).toBeEnabled()
    await expect(thing(page).getByTestId('org-thread-decision-ack')).toBeVisible()
    expect(JSON.stringify((await threadsOf(request, w)).find((t) => t.title === BENCH)), 'nothing went').toBe(before)
  })

  test('one Request at a time: the decisions first, his press brings the next at once, Undo the one before', async ({ page, request }) => {
    await open(page, w)
    await still(page, '1-first', w)
    await expect(pos(page)).toHaveText('1 / 6')
    await expect(options(page).first()).toBeVisible()
    expect(await inPane(page, options(page).last()), 'every option is in sight with no scrolling').toBe(true)
    // The one that goes out is passed by here: the test below takes it.
    if (await thing(page).getByText(FAIR).count()) { await at(page, 'one-card-next').click(); await framesDrawn(page, 4) }
    await expect(thing(page)).toContainText('green one')
    await still(page, '1b-long', w)
    expect(await inPane(page, options(page).first()) && await inPane(page, options(page).last()), 'the choices of a long decision stand in sight').toBe(true)
    const was = await thing(page).getAttribute('data-thing')
    // A double click is one press: the second one was made for the card before, and answers nothing on this one.
    await options(page).first().dblclick()
    await expect(thing(page)).not.toHaveAttribute('data-thing', was!)
    await expect(pos(page)).toHaveText(/ 5$/)
    await expect(at(page, 'one-card-did')).toContainText('The old bench')
    await framesDrawn(page, 8)
    await still(page, '2-next', w)
    await expect.poll(async () => (await threadsOf(request, w)).find((t) => t.title === BENCH)?.state).not.toBe('needs')
  })

  test('one that goes out goes at one press, waits, and Undo sends nothing', async ({ page, request }) => {
    await open(page, w)
    for (let i = 0; i < 6 && !(await thing(page).getByText('garden fair').count()); i++) { await at(page, 'one-card-next').click(); await framesDrawn(page, 4) }
    await expect(thing(page)).toContainText('garden fair')
    const was = await thing(page).getAttribute('data-thing')
    await options(page).first().click()
    await expect(thing(page)).not.toHaveAttribute('data-thing', was!)
    await expect(at(page, 'one-card-goes')).toBeVisible()
    await still(page, '4-goes', w)
    await at(page, 'one-card-back').click()
    await expect(thing(page)).toHaveAttribute('data-thing', was!)
    await framesDrawn(page, 8)
    await still(page, '5-back', w)
    await expect(thing(page).getByText('Not sent'), 'he took it back: nothing failed').toHaveCount(0)
    expect((await threadsOf(request, w)).find((t) => t.title === FAIR)?.state).toBe('needs')

    // His own words to it wait the same seconds, and come back into their field.
    const said = (await threadsOf(request, w)).find((t) => t.title === FAIR)!.messages.length, field = thing(page).locator('textarea:visible').last()
    await at(page, 'one-card-body').focus()
    await page.keyboard.press('0')
    await expect(field).toBeFocused()
    await page.keyboard.type('yes, both')
    await page.keyboard.press('Enter')
    await expect(thing(page)).not.toHaveAttribute('data-thing', was!)
    await expect(at(page, 'one-card-goes')).toBeVisible()
    await at(page, 'one-card-back').click()
    await expect(thing(page)).toHaveAttribute('data-thing', was!)
    await expect(field).toHaveValue('yes, both')
    await still(page, '5-words-back', w)
    const after = (await threadsOf(request, w)).find((t) => t.title === FAIR)!
    expect([after.state, after.messages.length]).toEqual(['needs', said])
    await field.fill('')
    await page.keyboard.press('Escape')
  })

  test('Send while he speaks: the next one at once, his words land where he said them, and one not heard is kept', async ({ page, request }) => {
    await useSyntheticMic(page)
    const engine = await stubEngine(page)
    await open(page, w)
    const words = async (title: string) => (await threadsOf(request, w)).find((t) => t.title === title)!.messages.map((m) => m.text)
    const speak = async (title: string) => {
      for (let i = 0; i < 6 && !(await thing(page).getByText(title).count()); i++) { await at(page, 'one-card-next').click(); await framesDrawn(page, 4) }
      const was = await thing(page).getAttribute('data-thing')
      // The Reply of a Request is a field that stands open (open-reply.tsx), a plain box till he goes into it.
      const reply = thing(page).getByTestId('org-thread-box-reply')
      if (await reply.count()) await reply.first().click()
      const field = thing(page).locator('textarea:visible').last()
      await field.click()
      await page.keyboard.type(TYPED)
      engine.final = false
      await page.evaluate(() => { (window as unknown as { __micOpen: { gain: number } }).__micOpen = { gain: 0.3 } })
      await thing(page).locator('.reply-composer:visible, .answer-box:visible').last().locator('.mic-btn').first().click()
      await expect(field).not.toHaveValue(TYPED, { timeout: 30_000 })
      engine.held = true
      // The next card's own mic hears nobody.
      await page.evaluate(() => { (window as unknown as { __micOpen: { gain: number } }).__micOpen = { gain: 0 } })
      await page.keyboard.press('Enter')
      await expect(thing(page), 'the next one is there while the engine still hears').not.toHaveAttribute('data-thing', was!)
      return was!
    }
    await speak(TOOLS)
    await still(page, '8-spoken', w)
    expect((await words(TOOLS)).join('\n')).not.toContain('Two things')
    engine.release()
    await expect.poll(async () => (await words(TOOLS)).at(-1)).toBe(`${TYPED} ${FULL}`)
    engine.fail = true
    // The mic came on with the next card (card-voice.ts); the List and back ends that.
    await at(page, 'org-threads-view-list').click()
    await at(page, 'org-threads-view-card').click()
    await expect(thing(page)).toBeVisible()
    const beds = await speak(BEDS)
    engine.release()
    // Said at once where he looks for what he did last; its line, with the ways on, comes with the next card and moves nothing before it.
    await expect(at(page, 'one-card-did')).toContainText('Voice not sent')
    await expect(thing(page)).not.toHaveAttribute('data-thing', beds)
    await at(page, 'one-card-next').click()
    await expect(at(page, 'one-card-unheard')).toContainText(BEDS)
    await still(page, '9-not-heard', w)
    expect((await words(BEDS)).join('\n')).not.toContain('Voice')
    // One slip lets go of no recording: Discard is taken back by one press.
    await at(page, 'one-card-unheard-drop').click()
    await expect(at(page, 'one-card-unheard')).toContainText('Discarded')
    await at(page, 'one-card-unheard-undo').click()
    await expect(at(page, 'one-card-unheard')).toContainText('Not sent')
    engine.fail = false
    await at(page, 'one-card-unheard-retry').click()
    await expect.poll(async () => (await words(BEDS)).at(-1)).toBe(`${TYPED} ${FULL}`)
    await expect(at(page, 'one-card-unheard')).toHaveCount(0)
  })

  test('one thread at a time: a whole card till nothing on it is his, and the way is kept', async ({ page, request }) => {
    await open(page, w)
    await at(page, 'org-threads-card-thread').click()
    for (let i = 0; i < 6 && !(await thing(page).getByText(PLANTS).count()); i++) { await at(page, 'one-card-next').click(); await framesDrawn(page, 4) }
    await expect(thing(page)).toContainText(PLANTS)
    await still(page, '6-thread', w)
    // What says that more stands below has a row of its own under the pane: it lies on nothing, and stands still as he scrolls.
    const body = at(page, 'one-card-body'), end = await body.evaluate((el) => el.scrollHeight - el.clientHeight), stood = new Set<string>()
    for (let top = 0; top <= end; top += 24) {
      await body.evaluate((el, y) => { el.scrollTop = y }, top)
      await framesDrawn(page, 3)
      stood.add(await page.evaluate(() => {
        const key = document.querySelector('[data-testid="one-card-below"]')?.getBoundingClientRect(), pane = document.querySelector('[data-testid="one-card-body"]')!.getBoundingClientRect()
        // An answer's own key never stands in sight before its first line does.
        const early = [...document.querySelectorAll('[data-testid="one-card-body"] [data-needs-him]')].some((el) => { const top = el.getBoundingClientRect().top, foot = el.querySelector(':scope > .org-request-foot')?.getBoundingClientRect(); return !!foot && top > pane.top && foot.top < pane.bottom - 4 && foot.top - top < 20 })
        return `${Math.round(pane.bottom)} ${key ? (key.top >= pane.bottom ? 'under the pane' : 'on the card') : ''}${early ? ' on the card: a key before its words' : ''}`
      }))
    }
    if (end > 0) expect([...stood].filter((x) => x.includes('on the card')).concat(new Set([...stood].map((x) => x.split(' ')[0])).size === 1 ? [] : ['the pane moved']), [...stood].join(', ')).toEqual([])
    await still(page, '6-thread-more', w)
    await body.evaluate((el) => { el.scrollTop = 0 })
    const was = await thing(page).getAttribute('data-thing'), acks = thing(page).getByRole('button', { name: 'Acknowledge', exact: true })
    // One of three answers read: the foot says that, with its own Undo, and he stays where he is.
    const three = await acks.count()
    await acks.first().click()
    await expect(at(page, 'one-card-did')).toContainText(`${PLANTS} \u00b7 Acknowledged`)
    await expect(acks).toHaveCount(three - 1)
    await still(page, '7-thread-part', w)
    await at(page, 'one-card-back').click()
    await expect(acks).toHaveCount(three)
    await expect(at(page, 'one-card-did')).not.toContainText(PLANTS)
    await expect(thing(page)).toHaveAttribute('data-thing', was!)
    // Enter reads one answer at a time, never one he has not come to: where its end is below, it comes in sight first.
    await at(page, 'one-card-body').focus()
    const reads = async () => { const before = await acks.count(); for (let i = 0; i < 8 && (await acks.count()) === before; i++) { await page.keyboard.press('Enter'); await framesDrawn(page, 6) } return before - (await acks.count()) }
    expect(await reads(), 'one answer a press').toBe(1)
    await page.keyboard.press('z')
    await expect(acks).toHaveCount(three)
    for (let i = 0; i < 6 && (await thing(page).getAttribute('data-thing')) === was; i++) { await acks.first().click(); await framesDrawn(page, 6); await still(page, `7-thread-ack-${i}`, w) }
    await expect(thing(page)).not.toHaveAttribute('data-thing', was!)
    await expect.poll(async () => (await threadsOf(request, w)).find((t) => t.title === PLANTS)!.messages.every((m) => m.replies!.every((r) => !!r.acted))).toBe(true)
    await page.reload()
    await expect(at(page, 'one-card')).toHaveAttribute('data-way', 'thread', { timeout: 60_000 })
  })

  test('what comes back, what is closed or said meanwhile, his keys and his place', async ({ page, request }) => {
    const lead = leads.get(w)!.id, ask = (title: string, text: string, options: string[]) => nodeOpens(request, lead, { title, text, state: 'needs', options: options.map((label, i) => ({ id: 'ab'[i], label })), user_kind: 'user_own', user_kind_why: 'The test plays a decision only the user makes' })
    const seeds = await ask('Seeds for spring', 'Two mixes of seed are in stock.', ['Take the wild mix', 'Take the herb mix'])
    const hedge = await ask('The hedge', 'The hedge is over the fence by a hand.', ['Cut it now', 'Leave it'])
    const gate = await ask('The gate', 'The gate hangs low and drags on the stones.', ['Mend it', 'Buy a new one'])
    await ask('The shed', 'The shed needs a roof before the snow.', ['Tin', 'Tar paper'])
    const go = (title: string) => expect(async () => { if (!(await thing(page).getByText(title).count())) { await page.keyboard.press('ArrowRight'); await framesDrawn(page, 4) } expect(await thing(page).getByText(title).count()).toBeGreaterThan(0) }, `the card of ${title}`).toPass({ timeout: 40_000 })
    await open(page, w, seeds)
    await expect(at(page, 'one-card-body'), 'his keys act on the card he sees').toBeFocused()

    await go('Seeds for spring')
    const picked = await thing(page).getAttribute('data-thing')
    await page.keyboard.press('1')
    await expect(thing(page)).not.toHaveAttribute('data-thing', picked!)
    await expect.poll(async () => (await threadsOf(request, w)).find((t) => t.id === seeds)?.state).not.toBe('needs')
    await at(page, 'one-card-back').click()
    await expect(thing(page)).toContainText('Seeds for spring')
    await expect(options(page).filter({ hasText: 'wild mix' })).toHaveAttribute('aria-pressed', 'true')
    await still(page, 'a-back', w)
    // Come back to, its options have their numbers again.
    await expect(options(page).filter({ hasText: 'herb mix' })).toBeEnabled()
    await page.keyboard.press('2')
    await expect(at(page, 'one-card-did')).toContainText('Take the herb mix')
    await expect(thing(page)).not.toContainText('Seeds for spring')
    await expect.poll(async () => (await threadsOf(request, w)).find((t) => t.id === seeds)!.messages.map((m) => m.text)).toContain('Take the herb mix')

    await go('The hedge')
    await at(page, 'org-threads-view-list').click()
    await at(page, 'org-threads-view-card').click()
    await expect(thing(page), 'List and back keeps his place').toContainText('The hedge')
    await nodeSays(request, lead, hedge, { close: 'dropped', close_why: 'The gardener cut it.' })
    await expect(at(page, 'one-card-over')).toContainText('Closed meanwhile')
    await expect(thing(page)).toContainText('Cut it now')
    await expect(thing(page)).toHaveAttribute('inert', '')
    await still(page, 'b-closed', w)
    await page.keyboard.press('1')
    await expect(thing(page), 'no key answers it').toContainText('The hedge')
    await at(page, 'one-card-over').click()
    await expect(thing(page)).not.toContainText('The hedge')

    await go('The gate')
    await nodeSays(request, lead, gate, { state: 'answered', reply: 'The smith can come on Friday and look at it.' })
    // It stands in his sight as it comes: said in place, and as new by neither the head nor the bar.
    await expect(thing(page).getByText('The smith can come on Friday')).toBeVisible()
    await expect(thing(page)).toContainText('Mend it')
    await framesDrawn(page, 12)
    await expect(at(page, 'one-card-fresh')).toHaveCount(0)
    await expect(at(page, 'thread-light-news')).toHaveCount(0)
    await still(page, 'c-more', w)

    // One that goes out, and the page is loaded again before it went.
    const goesOut = async () => {
      await go('garden fair')
      await options(page).first().click()
      await expect(at(page, 'one-card-goes')).toBeVisible()
    }
    await goesOut()
    // A slow host loads the page for longer than the wait: it is made longer first.
    await page.evaluate(() => { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i)!, v = localStorage.getItem(k)!; if (v.includes('"hold"') && v.includes('"after"')) localStorage.setItem(k, JSON.stringify({ ...JSON.parse(v), after: new Date(Date.now() + 90_000).toISOString() })) } })
    await page.reload()
    await expect(at(page, 'one-card-goes')).toBeVisible({ timeout: 60_000 })
    await still(page, 'd-reload', w)
    await at(page, 'one-card-back').click()
    await expect(thing(page)).toContainText('garden fair')
    expect((await threadsOf(request, w)).find((t) => t.title === FAIR)?.state).toBe('needs')
    // The List and back keeps that Undo; and what he writes right after it is sent.
    await goesOut()
    await at(page, 'org-threads-view-list').click()
    await at(page, 'org-threads-view-card').click()
    await expect(at(page, 'one-card-goes'), 'a look at the List keeps the Undo').toBeVisible()
    await at(page, 'one-card-back').click()
    await expect(thing(page)).toContainText('garden fair')
    await thing(page).locator('textarea:visible').last().click()
    await page.keyboard.type('No, ask Anna')
    await page.keyboard.press('Enter')
    await expect(thing(page)).not.toContainText('garden fair')
    await expect.poll(async () => JSON.stringify((await threadsOf(request, w)).find((t) => t.title === FAIR)!.messages)).toContain('No, ask Anna')

    // One whole thread: Back opens what he picked, to change.
    await at(page, 'org-threads-card-thread').click()
    await go('The shed')
    // Past the time in which a second quick press is taken for the card before (SETTLE_MS).
    await framesDrawn(page, 40)
    const shed = await thing(page).getAttribute('data-thing')
    // It came by his send: a press within 0.4 s of that is the second of two quick ones, and picks nothing (OneCardView.tsx early).
    await page.keyboard.press('Shift', { delay: 500 })
    await options(page).filter({ hasText: 'Tin' }).click()
    await expect(page.locator(`[data-testid="one-card-list"][data-thing="${shed}"]`)).toHaveCount(0)
    await expect.poll(async () => (await threadsOf(request, w)).find((t) => t.title === 'The shed')?.state).not.toBe('needs')
    await at(page, 'one-card-back').click()
    await expect(options(page).filter({ hasText: 'Tin' })).toHaveAttribute('aria-pressed', 'true')
    await still(page, 'e-thread-back', w)
    await expect(options(page).filter({ hasText: 'Tar paper' })).toBeEnabled()
    await page.keyboard.press('2')
    await expect.poll(async () => (await threadsOf(request, w)).find((t) => t.title === 'The shed')!.messages.map((m) => m.text)).toContain('Tar paper')
    await expect(at(page, 'one-card-did'), 'the other pick went').toContainText('Chose Tar paper')

    // Words he typed on a whole thread are said as sent.
    await nodeOpens(request, lead, { title: 'The barrel', text: 'The barrel is full again.', state: 'answered' })
    await go('The barrel')
    const barrel = await thing(page).getAttribute('data-thing')
    await thing(page).locator('.reply-open').first().click()
    await page.keyboard.type('Water the beds with it')
    await page.keyboard.press('Enter')
    await expect(page.locator(`[data-testid="one-card-list"][data-thing="${barrel}"]`)).toHaveCount(0)
    await expect(at(page, 'one-card-did')).toContainText(/The barrel.*(Sent|Replied)/)
    await expect.poll(async () => (await threadsOf(request, w)).find((t) => t.title === 'The barrel')!.messages.map((m) => m.text)).toContain('Water the beds with it')
    // Another pick on one that went out goes out too, with its own wait.
    await nodeOpens(request, lead, { title: 'The notice', text: 'The notice for the neighbours is written.', state: 'needs', options: [{ id: 'a', label: 'Hand it out' }, { id: 'b', label: 'Keep it' }], user_kind: 'outward', user_kind_why: 'It goes to the neighbours' })
    await go('The notice')
    const press = async (n: 0 | 1) => { await options(page).nth(n).click(); await expect(at(page, 'one-card-goes')).toBeVisible() }
    await press(1)
    await expect(at(page, 'one-card-goes'), 'it went').toHaveCount(0, { timeout: 30_000 })
    await expect.poll(async () => (await threadsOf(request, w)).find((t) => t.title === 'The notice')?.state).not.toBe('needs')
    await at(page, 'one-card-back').click()
    await expect(thing(page)).toContainText('The notice')
    await expect(options(page).nth(0)).toBeEnabled()
    await press(0)
    await still(page, 'f-other-goes', w)
    await at(page, 'one-card-back').click()
    await expect(thing(page)).toContainText('The notice')
    await still(page, 'g-other-undone', w)
    expect((await threadsOf(request, w)).find((t) => t.title === 'The notice')!.messages.map((m) => m.text)).not.toContain('Hand it out')
    // Beside a decision too: what he wrote there is his doing, never "Handled elsewhere".
    await ask('The ladder', 'The ladder has a loose step.', ['Mend the step', 'Buy a ladder'])
    await go('The ladder')
    const ladder = await thing(page).getAttribute('data-thing')
    await thing(page).locator('.reply-open').last().click()
    await page.keyboard.type('Which step is it')
    // Its field has the width of the card, and its Send is in it.
    const field = thing(page).locator('.reply-open[data-open]').last(), whole = (await thing(page).boundingBox())!, sends = (await field.getByRole('button', { name: 'Send' }).boundingBox())!
    expect((await field.boundingBox())!.width).toBeGreaterThan(whole.width * 0.6)
    expect(sends.x + sends.width).toBeLessThanOrEqual(whole.x + whole.width)
    await still(page, 's-beside', w)
    await page.keyboard.press('Enter')
    await expect(at(page, 'one-card-did')).toContainText(/The ladder.*(Sent|Replied)/)
    await expect(page.locator(`[data-testid="one-card-list"][data-thing="${ladder}"]`)).toHaveCount(0)
    await expect.poll(async () => (await threadsOf(request, w)).find((t) => t.title === 'The ladder')!.messages.map((m) => m.text)).toContain('Which step is it')
  })

  test('what came on the card and has been on his screen is new to him no more, in the bar as in the head', async ({ page, request }) => {
    const lead = leads.get(w)!.id, bar = at(page, 'one-card-fresh'), head = at(page, 'thread-light-news')
    const pump = await nodeOpens(request, lead, { title: 'The pump', text: `The pump stands still.\n\n${LONG}`, state: 'answered' })
    await open(page, w, pump)
    await at(page, 'org-threads-card-thread').click()
    await expect(async () => { if (!(await thing(page).getByText('The pump', { exact: true }).count())) { await page.keyboard.press('ArrowRight'); await framesDrawn(page, 4) } expect(await thing(page).getByText('The pump', { exact: true }).count()).toBe(1) }).toPass()
    await expect(thing(page)).toContainText('The pump stands still.')
    await nodeSays(request, lead, pump, { state: 'answered', reply: 'The pump runs again.' })
    await expect(bar).toContainText('1 new on this')
    await expect(head).toContainText('1 new')
    await still(page, 'w-new', w)
    // Enter pages down to it, with no press on either key.
    const it = thing(page).getByText('The pump runs again.')
    await expect(async () => {
      if (!(await it.count()) || !(await inPane(page, it))) { await page.keyboard.press('Enter'); await framesDrawn(page, 20) }
      expect(await inPane(page, it)).toBe(true)
    }).toPass()
    await expect(head).toHaveCount(0)
    await expect(bar).toHaveCount(0)
    await still(page, 'w-had', w)
    expect((await threadsOf(request, w)).find((t) => t.id === pump)!.state, 'and nothing was read by it').not.toBe('acknowledged')
  })

  test('he never picks what he does not see, a question beside another has its own Undo, and words he began are named when their card is gone', async ({ page, request }) => {
    const l = more.get(w)!, rows = async () => ((await (await request.get(`/api/v1/tasks/${l.id}/threads`)).json()) as { threads: Array<{ id: string; title: string; state: string; messages: Array<{ text: string }> }> }).threads
    const go = (title: string) => expect(async () => { if (!(await thing(page).getByText(title, { exact: true }).count())) { await page.keyboard.press('ArrowRight'); await framesDrawn(page, 4) } expect(await thing(page).getByText(title, { exact: true }).count()).toBeGreaterThan(0) }, `the card of ${title}`).toPass({ timeout: 40_000 })
    await open(page, w, tid(w, 8), l)
    for (const way of ['request', 'thread'] as const) {
      await at(page, `org-threads-card-${way}`).click()
      await go(MAIL)
      // A whole thread stands at its question, whose own first line is in sight under the pinned names.
      if (way === 'thread') await expect.poll(() => inPane(page, thing(page).getByText('The note tells the street about the wall.'))).toBe(true)
      // Its choices stay at the foot, and the words go on under them: one press is the answer, and Undo the way back.
      await expect.poll(() => inPane(page, options(page).last())).toBe(true)
      await expect(at(page, 'one-card-below')).toContainText('More below')
      await still(page, `h-below-${way}`, w)
      await page.keyboard.press('1')
      await expect(at(page, 'one-card-goes')).toBeVisible()
      await page.keyboard.press('z')
      await go(MAIL)
      await expect(options(page).first()).toBeEnabled()
    }

    // The older of two open questions: its own line and the way on, and the numbers are the other's then.
    await at(page, 'org-threads-card-request').click()
    await go(POLES)
    await thing(page).getByRole('button', { name: 'Reed' }).click()
    await expect(at(page, 'one-card-did')).toContainText(`${POLES}`)
    await expect(at(page, 'one-card-did')).toContainText('Chose Reed')
    await still(page, 'j-older', w)
    await expect(thing(page)).toContainText('Which can waters them?')
    const poles = await thing(page).getAttribute('data-thing')
    await expect(async () => { if ((await thing(page).getAttribute('data-thing').catch(() => null)) === poles) await page.keyboard.press('1'); await expect(page.locator(`[data-testid="one-card-list"][data-thing="${poles}"]`)).toHaveCount(0, { timeout: 1_500 }) }).toPass({ timeout: 30_000 })
    await expect(at(page, 'one-card-did')).toContainText('Chose The tin one')
    await expect.poll(async () => (await rows()).find((t) => t.title === POLES)!.messages.map((m) => m.text).join('\n')).toMatch(/Reed[^]*The tin one/)
    // The newer of two answered first: the older stays his, on the card he is on, and goes with his answer to it.
    await go(ROWS)
    await thing(page).getByRole('button', { name: 'The boy' }).click()
    await expect(at(page, 'one-card-did')).toContainText('Chose The boy')
    await expect(thing(page).getByText('Straw or bark between the rows?').first()).toBeVisible()
    await still(page, 'j-newer', w)
    await expect(thing(page).getByRole('button', { name: 'Straw' })).toBeEnabled()
    await thing(page).getByRole('button', { name: 'Straw' }).click()
    await expect(at(page, 'one-card-did')).toContainText('Chose Straw')
    await expect.poll(async () => (await rows()).find((t) => t.title === ROWS)!.messages.map((m) => m.text).join('\n')).toMatch(/The boy[^]*Straw/)

    // An answer that comes on the card he is on is said over it, and seen before anything there takes a press.
    const pots = await nodeOpens(request, l.id, { title: 'The pots', text: `The pots are clean.\n\n${LONG}`, state: 'answered' })
    await go('The pots')
    await framesDrawn(page, 8)
    await expect(at(page, 'one-card-fresh')).toHaveCount(0)
    // An answer that goes on under its key says so, and no more once its end is in sight.
    await expect(at(page, 'one-card-below')).toContainText('More below')
    await still(page, 'k-goes-on', w)
    { const foot = (await thing(page).getByRole('button', { name: /^Acknowledge/ }).last().boundingBox())!, view = (await at(page, 'one-card-body').boundingBox())!; expect(view.y + view.height - foot.y - foot.height, 'its key stands at the very foot, no words under it').toBeLessThan(14) }
    await at(page, 'org-threads-card-thread').click(); await go('The pots'); await expect(at(page, 'one-card-below')).toContainText('More below'); await still(page, 'k-goes-on-thread', w)
    await at(page, 'org-threads-card-request').click(); await go('The pots')
    for (let i = 0; i < 12 && await at(page, 'one-card-below').count(); i++) { await at(page, 'one-card-below').click(); await framesDrawn(page, 4) }
    await expect(at(page, 'one-card-below')).toHaveCount(0)
    await at(page, 'one-card-body').evaluate((el) => { el.scrollTop = 0 })
    await nodeSays(request, l.id, pots, { state: 'answered', reply: 'Two of the pots are cracked.' })
    await expect(at(page, 'one-card-fresh')).toContainText('1 new on this')
    await still(page, 'k-news', w)
    await at(page, 'one-card-fresh').click()
    await expect.poll(() => inPane(page, thing(page).getByText('Two of the pots are cracked.').last())).toBe(true)
    await expect(at(page, 'one-card-fresh')).toHaveCount(0)

    // The question stands right under a long answer: its choices never stand in for its words.
    await at(page, 'one-card-body').focus()
    const ramp = await nodeOpens(request, l.id, { title: 'The ramp', text: LONG.split('\n').slice(0, w > 1000 ? 22 : 20).join('\n'), state: 'answered' })
    await nodeSays(request, l.id, ramp, { state: 'needs', reply: 'Is the ramp ready? I suggest to wait.', options: [{ id: 'a', label: 'Wait' }, { id: 'b', label: 'Go now' }], user_kind: 'user_own', user_kind_why: 'The test plays a choice only this person makes.' })
    await go('The ramp')
    await framesDrawn(page, 8)
    for (let i = 0; i < 40; i++) {
      const seen = await page.evaluate(() => { const b = document.querySelector('[data-testid="one-card-body"]')!, v = b.getBoundingClientRect(), opt = b.querySelector('.org-answer-options .btn, .org-answer-options .light-option')!.getBoundingClientRect(), part = b.querySelector('.org-answer-options')!.closest('.org-thread-box-choices')!, q = part.previousElementSibling!.getBoundingClientRect(); return { shown: opt.bottom <= v.bottom + 1, words: Math.min(q.bottom, opt.top) - Math.max(q.top, v.top), over: b.scrollTop + b.clientHeight >= b.scrollHeight - 1 } })
      if (seen.shown) expect(seen.words, `at step ${i}, the choices in sight have their question over them`).toBeGreaterThan(12)
      if (i === 0) await still(page, 'k-ramp', w)
      if (seen.over) break
      await at(page, 'one-card-body').evaluate((el) => { el.scrollBy(0, 20) }); await framesDrawn(page, 2)
    }
    await still(page, 'k-ramp-end', w)

    // Half a sentence on a thread an agent closes.
    const wall = await nodeOpens(request, l.id, { title: 'The wall', text: 'The wall wants paint.', state: 'needs', options: [{ id: 'a', label: 'White' }, { id: 'b', label: 'Green' }], user_kind: 'user_own', user_kind_why: 'The test plays a decision only the user makes' })
    await go('The wall')
    await thing(page).locator('textarea:visible').last().click()
    await page.keyboard.type('Only the left half')
    await still(page, 'k-half', w)
    await at(page, 'one-card-next').click()
    await expect(thing(page)).not.toContainText('The wall wants paint.')
    await nodeSays(request, l.id, wall, { close: 'dropped', close_why: 'It is painted.' })
    await expect(pos(page)).toHaveText('1 / 3')
    await at(page, 'org-threads-view-list').click()
    await at(page, 'org-threads-view-card').click()
    await expect(at(page, 'one-card-left-words')).toContainText('Not sent: \u201cOnly the left half\u201d')
    await still(page, 'l-left', w)
    await at(page, 'one-card-left-open').click()
    await expect(thing(page)).toContainText('The wall')
    await expect(thing(page).locator('textarea:visible').last()).toHaveValue('Only the left half')
    await still(page, 'm-open', w)
  })

  test('a question with a Request of its own keeps its Undo, one an agent adds a line to stays open, and words he left are let go of by no single press', async ({ page, request }) => {
    const l = third.get(w)!
    const go = (words: string) => expect(async () => { if (!(await thing(page).getByText(words).count())) { await page.keyboard.press('ArrowRight'); await framesDrawn(page, 4) } expect(await thing(page).getByText(words).count()).toBeGreaterThan(0) }, `the card with ${words}`).toPass({ timeout: 60_000 })
    await open(page, w, tid(w, 7), l)
    // The older of two questions: his pick there is the last thing he did, and can be taken back.
    await go('Tin or tar paper')
    await thing(page).getByRole('button', { name: 'Tar paper' }).click()
    await expect(at(page, 'one-card-did')).toContainText('Chose Tar paper')
    await expect(at(page, 'one-card-over')).toHaveCount(0)
    await still(page, 'n-older-apart', w)

    // An agent adds a line to the question he is on: it is still his to answer, and the line stands in his sight as it comes.
    await go('The hedge is two metres high.')
    const hedge = ((await (await request.get(`/api/v1/tasks/${l.id}/threads`)).json()) as { threads: Array<{ id: string; title: string }> }).threads.find((t) => t.title === HEDGE)!.id
    await nodeSays(request, l.id, hedge, { reply: 'A bird has its nest in it.' })
    await expect(thing(page).getByText('A bird has its nest in it.')).toBeVisible()
    await expect.poll(() => inPane(page, thing(page).getByText('A bird has its nest in it.'))).toBe(true)
    await framesDrawn(page, 12)
    await expect(at(page, 'one-card-fresh')).toHaveCount(0)
    await expect(at(page, 'one-card-over')).toHaveCount(0)
    await still(page, 'o-line-added', w)

    // Words he left: Discard is taken back by one press, and Open brings them where he can send them.
    await thing(page).locator('textarea:visible').last().click()
    await page.keyboard.type('Wait for the bird')
    await at(page, 'one-card-next').click()
    await expect(thing(page)).not.toContainText('two metres high')
    await nodeSays(request, l.id, hedge, { close: 'dropped', close_why: 'It is cut.' })
    // Said with the next card, so no line comes in under what he reads: the page knows it is closed first.
    await expect(at(page, 'one-card-pos')).toHaveText('1 / 1')
    await at(page, 'org-threads-card-thread').click()
    await expect(at(page, 'one-card-left-words')).toContainText('Wait for the bird')
    await at(page, 'one-card-left-drop').click()
    await expect(at(page, 'one-card-left-words')).toContainText('Discarded')
    await still(page, 'p-discarded', w)
    await at(page, 'one-card-left-undo').click()
    await expect(at(page, 'one-card-left-words')).toContainText('Wait for the bird')
    await at(page, 'one-card-left-open').click()
    await expect(thing(page).locator('textarea:visible').last()).toHaveValue('Wait for the bird')
    await still(page, 'q-opened', w)
    await expect(thing(page).getByRole('button', { name: 'Send' }).last()).toBeVisible()

    // Discarded, and written anew from another window before the next card: the new words are kept.
    await at(page, 'one-card-next').click()
    await at(page, 'one-card-left-drop').click()
    const kept = await page.evaluate((id) => { const k = Object.keys(localStorage).find((x) => x.startsWith(`draft:thread-follow:${id}`) && localStorage.getItem(x) === 'Wait for the bird')!; localStorage.setItem(k, 'Wait for both birds'); return k }, hedge)
    await at(page, 'org-threads-view-list').click()
    await expect(at(page, 'one-card')).toHaveCount(0)
    expect(await page.evaluate((k) => localStorage.getItem(k), kept)).toBe('Wait for both birds')
    await at(page, 'org-threads-view-card').click()

    // He read one part of a thread; the rest of it goes by no press of his: the card stands till he steps on.
    const gate = await nodeOpens(request, l.id, { title: 'The gate', text: 'The gate wants a lock.', state: 'needs', options: [{ id: 'a', label: 'Brass' }, { id: 'b', label: 'Steel' }], user_kind: 'user_own', user_kind_why: 'The test plays a decision only the user makes' })
    await nodeSays(request, l.id, gate, { reply: 'Its hinge was oiled.' })
    await expect(async () => { if (!(await thing(page).getByText('The gate wants a lock.').count())) { await page.keyboard.press('ArrowRight'); await framesDrawn(page, 4) } await expect(thing(page)).toContainText('Its hinge was oiled.', { timeout: 500 }) }).toPass({ timeout: 20_000 })
    // A first press while it is new brings it in sight and no more.
    await expect(async () => { if (!(await at(page, 'one-card-did').getByText('The gate').count())) await thing(page).locator('.org-request-response', { hasText: 'Its hinge was oiled.' }).getByRole('button', { name: 'Acknowledge' }).click({ timeout: 1_000 }); await expect(at(page, 'one-card-did')).toContainText('The gate', { timeout: 1_500 }) }).toPass({ timeout: 20_000 })
    await nodeSays(request, l.id, gate, { close: 'dropped', close_why: 'It has one.' })
    await expect(at(page, 'one-card-over')).toContainText('Closed meanwhile')
    await expect(thing(page)).toContainText('The gate wants a lock.')
    await still(page, 'r-stands', w)
    // He pressed on it with the pointer: its keys are the card's still, once it is out of use.
    await page.keyboard.press('Enter')
    await expect(thing(page)).not.toContainText('The gate wants a lock.')

    // A long one he comes back to twice: the words never show through its choices, and his first choice picked again is a choice.
    await at(page, 'org-threads-card-request').click()
    const text = `What grows on the south wall?\n\n${Array.from({ length: 14 }, (_, n) => `Bed ${n + 1}: every plant in it is alive, and the straw over it stays on until the nights are warm again.`).join('\n\n')}`
    await nodeOpens(request, l.id, { title: 'The south wall', text, state: 'needs', options: [{ id: 'a', label: 'A pear' }, { id: 'b', label: 'A vine' }], user_kind: 'user_own', user_kind_why: 'The test plays a decision only the user makes' })
    const wall = () => thing(page).getByText('What grows on the south wall?')
    await expect(async () => { if (!(await wall().count())) { await page.keyboard.press('ArrowRight'); await framesDrawn(page, 4) } expect(await wall().count()).toBeGreaterThan(0) }).toPass({ timeout: 20_000 })
    for (const [n, label] of ['A pear', 'A vine', 'A pear'].entries()) {
      const pick = options(page).filter({ hasText: label })
      await expect(pick).toBeEnabled()
      await pick.click()
      await expect(at(page, 'one-card-did')).toContainText(`Chose ${label}`)
      await expect(wall()).toHaveCount(0)
      if (n === 2) break
      await at(page, 'one-card-back').last().click()
      await expect(wall()).toBeVisible()
      await framesDrawn(page, 8)
      const ground = await thing(page).locator('.org-thread-box-choices[data-pins]').first().evaluate((el) => ({ at: getComputedStyle(el).position, ground: getComputedStyle(el).backgroundColor }))
      if (ground.at === 'sticky') expect(ground.ground).not.toMatch(/, 0\)$|transparent/)
      if (n === 0) await still(page, 't-back-long', w)
    }
  })

  test('by the keyboard alone: 0 writes, Enter sends or acknowledges, a number picks, and he comes back to the card he was on', async ({ page, request }) => {
    const lead = leads.get(w)!.id, body = at(page, 'one-card-body')
    const ask = (title: string, text: string, labels: string[], kind = 'user_own') => nodeOpens(request, lead, { title, text, state: 'needs', options: labels.map((label, n) => ({ id: `k${n}`, label })), user_kind: kind, user_kind_why: 'The test plays a decision only the user makes' })
    const bench = await ask('The key bench', 'The bench wants a colour.', ['Red paint', 'Blue paint'])
    await ask('The key fair', 'The fair asks for a table.', ['Take a table', 'Take none'], 'outward')
    const gate = await ask('The key gate', 'The gate wants oil.', ['Oil it', 'Leave it'])
    const go = (title: string) => expect(async () => { if (!(await thing(page).getByText(title, { exact: true }).count())) { await page.keyboard.press('ArrowRight'); await framesDrawn(page, 4) } expect(await thing(page).getByText(title, { exact: true }).count()).toBeGreaterThan(0) }, `the card of ${title}`).toPass({ timeout: 60_000 })
    const stateOf = async (title: string) => (await threadsOf(request, w)).find((t) => t.title === title)!
    await open(page, w, bench)
    await expect(body, 'the keys are the card\u2019s from the start').toBeFocused()
    await go('The key bench')
    await expect(thing(page).locator('[data-cap="enter"]'), 'Enter is named on the one key it presses').toHaveCount(1)
    await expect(thing(page).locator('[data-cap="enter"]')).toHaveText('Acknowledge')
    await expect(thing(page).locator('[data-cap="0"]')).toHaveCount(1)
    await expect(thing(page).locator('[data-picks] .org-answer-option-n').first()).toBeVisible()
    await still(page, 'u-keys', w)
    // Enter closes the question and picks nothing; Z takes it back. A fast row of Enters closes that one alone, never the next, which he has not read:
    // there an Enter lights its choices, so no press of his is answered by nothing. Two questions in a row, whichever they are.
    const errors: string[] = [], shown = (id: string) => page.locator(`[data-testid="one-card-list"][data-thing="${id}"]`)
    page.on('pageerror', (e) => errors.push(String(e)))
    await body.evaluate((el) => { new MutationObserver((seen) => { if (seen.some((m) => (m.target as Element).hasAttribute('data-lit'))) document.documentElement.setAttribute('data-was-lit', '') }).observe(el, { subtree: true, attributeFilter: ['data-lit'] }) })
    const asks = async () => ({ id: (await thing(page).getAttribute('data-thing'))!, closes: (await thing(page).locator('[data-testid="org-thread-decision-ack"][data-cap="enter"]').count()) === 1 })
    let first = await asks(), second = first
    await expect(async () => { first = await asks(); await page.keyboard.press('ArrowRight'); await expect(shown(first.id)).toHaveCount(0, { timeout: 2_000 }); second = await asks(); expect([first.closes, second.closes]).toEqual([true, true]) }).toPass({ timeout: 60_000 })
    await page.keyboard.press('ArrowLeft')
    await expect(shown(first.id)).toHaveCount(1)
    await page.keyboard.press('Enter')
    await expect(shown(second.id)).toHaveCount(1)
    for (let i = 0; i < 6; i++) await page.keyboard.press('Enter', { delay: 90 })
    await expect(page.locator('html[data-was-lit]'), 'the next one shows its choices').toHaveCount(1)
    await expect(shown(second.id)).toHaveCount(1)
    await expect(at(page, 'one-card-did')).toContainText('\u00b7 Acknowledged')
    // The one the row showed him closes at his next calm press, once.
    const since = await page.evaluate(() => performance.now())
    await expect.poll(() => page.evaluate((t) => performance.now() - t, since)).toBeGreaterThan(900)
    await page.keyboard.press('Enter')
    await expect(shown(second.id)).toHaveCount(0)
    await page.keyboard.press('z')
    await expect(shown(second.id)).toHaveCount(1)
    await page.keyboard.press('z')
    await expect(shown(first.id)).toHaveCount(1)
    expect(errors).toEqual([])
    await go('The key bench')
    await options(page).first().evaluate((el) => el.closest('.org-answer-options')!.setAttribute('data-lit', ''))
    await still(page, 'u-lit', w)
    await options(page).first().evaluate((el) => el.closest('.org-answer-options')!.removeAttribute('data-lit'))
    // His own words: what he types is words, Esc brings him out with them kept, and no Enter closes the question over them.
    await page.keyboard.press('0')
    const field = thing(page).getByRole('textbox', { name: 'Reply to this decision' }).first()
    await expect(field).toBeFocused()
    await expect(field, 'the key itself is no word of his').toHaveValue('')
    await still(page, 'u-writes', w)
    await page.keyboard.type('Is 1 coat enough')
    await expect(field).toHaveValue('Is 1 coat enough')
    await page.keyboard.press('Escape')
    await expect(body).toBeFocused()
    await expect(field).toHaveValue('Is 1 coat enough')
    // Half words: Enter is named on no key, shows them, and never sends them, at any pace. 0 goes on with them.
    await expect(thing(page).locator('[data-cap="enter"]')).toHaveCount(0)
    for (let i = 0; i < 3; i++) { await page.keyboard.press('Enter'); await expect(thing(page).locator('.reply-composer[data-lit]')).toHaveCount(1); await expect(thing(page).locator('[data-lit]')).toHaveCount(0) }
    await expect(body).toBeFocused()
    expect((await stateOf('The key bench')).state, 'nothing went yet').toBe('needs')
    await still(page, 'u-half', w)
    await page.keyboard.press('0')
    await expect(field).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(at(page, 'one-card-did')).toContainText(/The key bench.*(Sent|Replied)/)
    await expect.poll(async () => (await stateOf('The key bench')).messages.map((m) => m.text).join('\n')).toContain('Is 1 coat enough')
    await expect(body, 'and the keys are the next card\u2019s').toBeFocused()
    // An answer that came after a question, in one box with it: Enter reads that answer, and the question under it is still his at once.
    await go('The key gate')
    await nodeSays(request, lead, gate, { state: 'answered', reply: 'The oil is in the shed.' })
    await expect(thing(page)).toContainText('The oil is in the shed.')
    await framesDrawn(page, 60)
    await expect(thing(page).getByRole('button', { name: 'Acknowledge', exact: true })).toHaveCount(2)
    await page.keyboard.press('Enter')
    await expect(at(page, 'one-card-did')).toContainText('The key gate \u00b7 Acknowledged')
    await expect(thing(page).getByText('The key gate', { exact: true })).toBeVisible()
    await expect(options(page).first(), 'he answered no question').toBeEnabled()
    await expect(thing(page).locator('[data-cap="enter"]')).toHaveText('Acknowledge')
    // An empty Reply that Esc closes gives the keys back too: the number after it is a pick, no word.
    await go('The key gate')
    await thing(page).locator('.reply-open-plain').last().click()
    await expect(body).not.toBeFocused()
    await page.keyboard.press('Escape')
    await expect(body).toBeFocused()
    // One that goes out: one number, and Z within its wait.
    await go('The key fair')
    await page.keyboard.press('1')
    await expect(at(page, 'one-card-goes')).toBeVisible()
    await page.keyboard.press('z')
    await expect(thing(page).getByText('The key fair', { exact: true })).toBeVisible()
    expect((await stateOf('The key fair')).state).toBe('needs')
    // The focus nowhere: the keys act all the same.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await go('The key gate')
    // He comes back to the card he was on: from the List, from another tab, after a reload; and to the first once it is gone.
    const back = async () => { if (!(await thing(page).count())) await at(page, 'org-threads-view-card').click(); await expect(thing(page).getByText('The key gate', { exact: true })).toBeVisible({ timeout: 60_000 }) }
    if (w !== 390) {
      await at(page, 'org-top-task').click()
      await expect(thing(page)).toHaveCount(0)
      await at(page, 'org-top-threads').click()
      await back()
    }
    await page.reload()
    await back()
    await still(page, 'u-back', w)
    await page.keyboard.press('2')
    await expect(at(page, 'one-card-did')).toContainText('Chose Leave it')
    await expect.poll(async () => (await stateOf('The key gate')).state).not.toBe('needs')
  })
  test('a whole thread says what stands unread over its question, his keys are the card\u2019s when he comes back, and one closed a moment ago opens with his words', async ({ page, request }) => {
    const lead = leads.get(w)!.id, body = at(page, 'one-card-body')
    const kind = { user_kind: 'user_own', user_kind_why: 'The test plays a decision only the user makes' }
    const labels = (...all: string[]) => all.map((label, n) => ({ id: `v${n}`, label }))
    const far = await nodeOpens(request, lead, { title: 'The far bed', text: `The far bed is dug over.\n\n${LONG}`, state: 'answered' })
    await nodeSays(request, lead, far, { state: 'needs', reply: 'Something has to grow in it. Which of the two?', options: labels('Clover on the whole of it, sown by hand before the first rain and raked in twice', 'Rye'), ...kind })
    const deep = await nodeOpens(request, lead, { title: 'The deep bed', text: `The deep bed is wet.\n\n${LONG}`, state: 'answered' })
    await nodeSays(request, lead, deep, { state: 'answered', reply: `The deep bed has a drain now.\n\n${LONG}` })
    await nodeSays(request, lead, deep, { state: 'needs', reply: 'What may stand in it?', options: labels('Reeds', 'Willow'), ...kind, user_kind: 'outward' })
    const wide = await nodeOpens(request, lead, { title: 'The wide bed', text: `The wide bed is dry.\n\n${LONG}`, state: 'answered' })
    await nodeSays(request, lead, wide, { state: 'needs', reply: 'May the neighbours have plants of it?', options: labels('Give them', 'Keep them'), ...kind, user_kind: 'outward' })
    const near = await nodeOpens(request, lead, { title: 'The near bed', text: 'The near bed wants a border.', state: 'needs', options: labels('Box', 'Stone'), ...kind })
    const low = await nodeOpens(request, lead, { title: 'The low bed', text: 'The low bed wants a path.', state: 'needs', options: labels('Bark', 'Slate'), ...kind })
    const gone = await nodeOpens(request, lead, { title: 'The side bed', text: 'The side bed is empty.', state: 'needs', options: labels('Beans', 'Peas'), ...kind })
    const go = (title: string) => expect(async () => { if (!(await thing(page).getByText(title, { exact: true }).count())) { await page.keyboard.press('ArrowRight'); await framesDrawn(page, 4) } expect(await thing(page).getByText(title, { exact: true }).count()).toBeGreaterThan(0) }, `the card of ${title}`).toPass({ timeout: 60_000 })
    await open(page, w, far)
    await at(page, 'org-threads-card-thread').click()
    await go('The near bed')
    await go('The far bed')
    // It opens at its question, and says what stands over it; Enter leads there first, and the line goes once he has it before him.
    const above = at(page, 'one-card-above')
    await expect.poll(() => inPane(page, options(page).last())).toBe(true)
    await expect(above).toBeVisible()
    await expect(above).toHaveAttribute('data-cap', 'enter')
    await still(page, 'v-above', w)
    await page.keyboard.press('Enter')
    await expect(above).toHaveCount(0)
    await expect.poll(() => inPane(page, thing(page).getByText('The far bed is dug over.'))).toBe(true)
    expect((await threadsOf(request, w)).find((t) => t.id === far)!.state, 'nothing was answered').toBe('needs')
    await still(page, 'v-above-read', w)
    // Enter pages down from there, and never leads back up to what he has begun.
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await framesDrawn(page, 40)
    await expect(above).toHaveCount(0)
    expect(await inPane(page, thing(page).getByText('The far bed is dug over.'))).toBe(false)

    // Its choices cut at the pane's foot: while one of them is out of sight, that more stand below is said.
    await body.evaluate((el) => { const all = [...el.querySelectorAll('[data-testid="org-answer-option"]')], first = all[0]!.getBoundingClientRect(); (el as HTMLElement).style.maxHeight = `${el.clientHeight / 2}px`; el.scrollTop += first.bottom - el.getBoundingClientRect().bottom + 6 })
    const cut = await body.evaluate((el) => { const end = el.getBoundingClientRect().bottom, all = [...el.querySelectorAll('[data-testid="org-answer-option"]')].map((b) => b.getBoundingClientRect()); return all[0]!.top < end - 32 && all.at(-1)!.bottom > end + 2 })
    if (cut) await expect(at(page, 'one-card-below')).toContainText('Choices below')
    await still(page, 'v-cut', w)
    expect(cut, 'the picture this asks for').toBe(true)
    await body.evaluate((el) => { (el as HTMLElement).style.maxHeight = '' })
    // Another tab of the pane and back by the pointer: a number picks at once.
    await go('The near bed')
    if (w !== 390) { await at(page, 'org-top-task').click(); await expect(thing(page)).toHaveCount(0); await at(page, 'org-top-threads').click() } else { await at(page, 'org-threads-view-list').click(); await at(page, 'org-threads-view-card').click() }
    await expect(thing(page).getByText('The near bed', { exact: true })).toBeVisible({ timeout: 60_000 })
    await expect(body).toBeFocused()
    await page.keyboard.press('2')
    await expect(at(page, 'one-card-did')).toContainText('The near bed \u00b7 Chose Stone')
    // Back on it his pick has its frame.
    await expect.poll(async () => (await threadsOf(request, w)).find((t) => t.id === near)!.messages.map((m) => m.text).join('\n')).toContain('Stone')
    await at(page, 'one-card-did').getByRole('button').last().click()
    const mine = thing(page).locator('[data-chosen]')
    await expect(mine).toBeVisible()
    expect(await mine.evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe('none')
    await still(page, 'v-pick', w)
    // His pick on a question under a long answer he was not shown leaves that one unread, here and on the server, and it comes next.
    await go('The deep bed')
    await expect(above).toBeVisible()
    await page.keyboard.press('1')
    await expect(at(page, 'one-card-did')).toContainText('The deep bed \u00b7 Chose Reeds')
    await expect(thing(page).getByText('The deep bed', { exact: true })).toBeVisible()
    await expect.poll(() => inPane(page, thing(page).getByText('The deep bed is wet.'))).toBe(true)
    expect((await threadsOf(request, w)).find((t) => t.id === deep)!.messages.concat((await threadsOf(request, w)).find((t) => t.id === deep)!.opener ?? []).flatMap((m) => m.replies ?? []).filter((x) => !x.acted).length, 'the answer is unread still').toBeGreaterThan(0)
    await still(page, 'v-left-unread', w)
    // The card stays, and his pick has its way back all the same: it comes in sight, and a number changes it.
    const foot = at(page, 'one-card-did')
    await expect(foot.getByRole('button', { name: 'Back' })).toBeVisible({ timeout: 30_000 })
    await page.keyboard.press('z')
    await expect.poll(() => inPane(page, thing(page).locator('[data-chosen]').first())).toBe(true)
    await expect(thing(page).locator('[data-picks]')).toHaveCount(1)
    await still(page, 'v-back-here', w)
    expect(await thing(page).locator('.thread-stay-field[data-held]').first().evaluate((el) => el.getBoundingClientRect().height - el.querySelector('.reply-composer')!.getBoundingClientRect().height), 'the held field has no empty box under it').toBeLessThan(4)
    // It goes out to people, so the other choice waits as the first did, and its Undo leaves the first one standing. The answer the card stays for is unread as
    // before, though its beginning was in sight, and comes again.
    const unreadOn = async () => (await threadsOf(request, w)).find((t) => t.id === deep)!.messages.concat((await threadsOf(request, w)).find((t) => t.id === deep)!.opener ?? []).flatMap((m) => m.replies ?? []).filter((x) => !x.acted).length
    const unread = await unreadOn()
    await page.keyboard.press('2')
    await expect(foot).toContainText('The deep bed \u00b7 Chose Willow')
    await expect(foot.getByTestId('one-card-goes')).toBeVisible()
    await expect(thing(page).getByText('The deep bed', { exact: true })).toBeVisible()
    await page.keyboard.press('z')
    await expect(foot.getByTestId('one-card-goes')).toHaveCount(0)
    expect((await threadsOf(request, w)).find((t) => t.id === deep)!.messages.map((m) => m.text).join('\n')).toMatch(/Reeds(?![^]*Willow)/)
    expect(await unreadOn()).toBe(unread)
    // Words under a pick he takes back: they are in their field again with no word of a failure, and his keys are the card's.
    await go('The wide bed')
    await thing(page).getByRole('textbox', { name: 'Reply to this decision' }).first().fill('But only the small ones')
    await page.keyboard.press('Escape')
    await page.keyboard.press('1')
    await expect(foot.getByTestId('one-card-goes')).toBeVisible()
    await expect(thing(page).getByText('The wide bed', { exact: true })).toBeVisible()
    await page.keyboard.press('z')
    await expect(thing(page).getByRole('textbox', { name: 'Reply to this decision' }).first()).toHaveValue('But only the small ones')
    await expect(body).toBeFocused()
    await expect(thing(page).getByText(/Not sent/)).toHaveCount(0)
    await still(page, 'v-undone-words', w)
    // A press on the thread's name hands the keys back too: it is no field here.
    await thing(page).getByTestId('org-thread-title').first().click()
    await expect(thing(page).getByRole('textbox', { name: 'Thread title' })).toHaveCount(0)
    await expect(body).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(above).toHaveCount(0)
    await at(page, 'org-threads-card-request').click()
    // Another he answers in words: back on it, its choices are off and the card says why.
    await go('The low bed')
    await thing(page).getByRole('textbox', { name: 'Reply to this decision' }).first().fill('How wide is it?')
    await page.keyboard.press('Enter')
    await expect(at(page, 'one-card-did')).toContainText(/The low bed.*(Sent|Replied)/)
    await expect.poll(async () => (await threadsOf(request, w)).find((t) => t.id === low)!.messages.map((m) => m.text).join('\n')).toContain('How wide is it?')
    await expect(async () => { if (!(await thing(page).getByText('The low bed', { exact: true }).count())) await at(page, 'one-card-did').getByRole('button').last().click(); await expect(thing(page).getByText('The low bed', { exact: true })).toBeVisible({ timeout: 2_000 }) }).toPass({ timeout: 20_000 })
    await expect(at(page, 'one-card-note')).toBeVisible()
    await still(page, 'v-in-words', w)
    // Nothing on the card he came back to changes by itself, as the minute of its grey ends neither.
    const words = async () => (await thing(page).innerText()).replace(/just now|\d+m ago/g, 'then'), stood = await words()
    await expect.poll(() => thing(page).locator('[data-ack-until]').first().evaluate((el) => Date.now() - Number((el as HTMLElement).dataset.ackUntil)), { timeout: 100_000 }).toBeGreaterThan(3_000)
    expect(await words()).toBe(stood)
    await expect(at(page, 'one-card-note')).toBeVisible()
    await expect(options(page).first()).toBeDisabled()
    await still(page, 'v-in-words-later', w)
    await at(page, 'org-threads-card-thread').click()

    // Closed under him as he writes, and opened again at once from the foot: his words, in a field that sends them.
    await go('The side bed')
    await thing(page).getByRole('textbox', { name: 'Reply to this decision' }).first().fill('Leave it empty')
    await nodeSays(request, lead, gone, { close: 'dropped', close_why: 'It is planted.' })
    await expect(at(page, 'one-card-over')).toBeVisible({ timeout: 60_000 })
    await at(page, 'one-card-over').click()
    await at(page, 'one-card-left-open').last().click()
    await expect(thing(page).getByText('The side bed', { exact: true })).toBeVisible()
    const left = thing(page).getByRole('textbox').filter({ hasText: 'Leave it empty' })
    await expect(left).toBeVisible()
    await expect(thing(page).locator('[data-ack-stay]'), 'drawn as it is now, not as the list still holds it').toHaveCount(0)
    await expect(thing(page).getByTestId('org-thread-reopen')).toBeVisible()
    await expect(thing(page).getByRole('button', { name: 'Send' }), 'one field, and its key').toHaveCount(1)
    await expect(thing(page).getByRole('button', { name: 'Send' })).toBeEnabled()
    await still(page, 'v-left', w)
    await left.focus()
    await page.keyboard.press('Enter')
    await expect.poll(async () => (await threadsOf(request, w)).find((t) => t.id === gone)?.messages.map((m) => m.text).join('\n') ?? '').toContain('Leave it empty')
  })
  test('he comes back to a card for what he chose there and a number changes it, an older question never hides under the names, and an Undo is no failure', async ({ page, request }) => {
    const l = fourth.get(w)!, foot = at(page, 'one-card-did'), kind = { user_kind: 'outward', user_kind_why: 'The test plays a mail to the neighbours' }
    const labels = (...all: string[]) => all.map((label, n) => ({ id: `w${n}`, label, detail: `The nursery has ${label.toLowerCase()} on Friday`, ...(n === 0 ? { recommended: true } : {}) }))
    type Row = { id: string; opener?: { text: string; replies?: Array<{ acted?: unknown }> }; messages: Array<{ text: string; replies?: Array<{ acted?: unknown }> }> }
    const row = async (id: string) => ((await (await request.get(`/api/v1/tasks/${l.id}/threads`)).json()) as { threads: Row[] }).threads.find((t) => t.id === id)!
    const words = async (id: string) => (await row(id)).messages.map((m) => m.text).join('\n')
    const unread = async (id: string) => { const t = await row(id); return t.messages.concat((t.opener as never) ?? []).flatMap((m) => m.replies ?? []).filter((x) => !x.acted).length }
    const made = async (title: string, ...of: string[]) => {
      const id = await nodeOpens(request, l.id, { title, text: `${title} is long.\n\n${LONG}`, state: 'answered' })
      await nodeSays(request, l.id, id, { state: 'needs', reply: `What goes along ${title}?`, options: labels(...of), ...kind })
      return id
    }
    const north = await made('The north path', 'Thyme', 'Mint'), south = await made('The south path', 'Sage', 'Chives')
    const ends = await nodeOpens(request, l.id, { title: 'The east path', text: 'The east path ends at the wall.', state: 'needs', options: labels('Open the wall', 'Leave the wall'), ...kind })
    const name = (title: string) => thing(page).getByText(title, { exact: true })
    const go = (title: string) => expect(async () => { if (!(await name(title).count())) { await page.keyboard.press('ArrowRight'); await framesDrawn(page, 4) } expect(await name(title).count()).toBeGreaterThan(0) }, `the card of ${title}`).toPass({ timeout: 60_000 })
    await open(page, w, tid(w, 6), l)
    await at(page, 'org-threads-card-thread').click()

    // The newer of two answered: the older one, far above and with nothing unread over it, comes in sight.
    await go(STAKES)
    await thing(page).getByRole('button', { name: 'It may not' }).scrollIntoViewIfNeeded()
    await thing(page).getByRole('button', { name: 'It may not' }).click()
    await expect(foot).toContainText('Chose It may not')
    const clear = async (el: Locator) => { const a = (await el.boundingBox())!, head = (await thing(page).locator('.org-request-title:visible').first().boundingBox())!, b = (await at(page, 'one-card-body').boundingBox())!; return a.y >= head.y + head.height - 1 && a.y + a.height <= b.y + b.height + 1 }
    await expect.poll(() => clear(thing(page).getByRole('button', { name: 'Oak' }))).toBe(true)
    await still(page, 'w-older', w)
    // A number in the moment after his press on another question was meant for that one.
    await framesDrawn(page, 60)
    await page.keyboard.press('2')
    await expect(foot).toContainText('Chose Ash')

    // Two questions of one Request, both answered and gone: back on it at once both picks stand marked, and another one is named for what he chose.
    await go(PAILS)
    // A press in the moment a card comes was meant for the one before, and is none of this one's.
    await framesDrawn(page, 60)
    await options(page).filter({ hasText: 'The small one' }).click()
    await expect(foot).toContainText('Chose The small one')
    await options(page).filter({ hasText: 'Zinc' }).click()
    await expect(name(PAILS)).toHaveCount(0)
    await expect(foot).toContainText(`${PAILS} \u00b7 Chose Zinc`)
    await expect(foot.getByRole('button', { name: 'Undo' }), 'it went: there is only the way back to it').toHaveCount(0)
    await expect.poll(() => words(tid(w, 5))).toContain('Zinc')
    await page.keyboard.press('z')
    await expect(name(PAILS)).toBeVisible()
    await expect(thing(page).locator('[data-chosen]')).toHaveCount(2)
    await still(page, 'w-both', w)
    await options(page).or(thing(page).locator('.org-answer-options button')).filter({ hasText: 'The deep one' }).first().click()
    await expect(name(PAILS)).toHaveCount(0)
    await expect(foot).toContainText(`${PAILS} \u00b7 Chose The deep one`)
    await expect.poll(() => words(tid(w, 5))).toContain('The deep one')

    // An Undo, and the answer over the question acknowledged after it: no word of a failure.
    await go('The south path')
    await page.keyboard.press('1')
    await expect(foot.getByTestId('one-card-goes')).toBeVisible()
    await page.keyboard.press('z')
    await expect(foot.getByTestId('one-card-goes')).toHaveCount(0)
    await expect(async () => { if (await unread(south)) await page.keyboard.press('Enter'); await framesDrawn(page, 30); expect(await unread(south)).toBeLessThan(2) }).toPass({ timeout: 60_000 })
    await framesDrawn(page, 30)
    await expect(thing(page).getByText(/Not sent/)).toHaveCount(0)
    await still(page, 'w-undone', w)

    // He picked, the card stayed for its answer, he stepped on: back on it he sees his pick, and a number changes it.
    await go('The north path')
    await page.keyboard.press('1')
    await expect(foot).toContainText('Chose Thyme')
    await expect(foot.getByRole('button', { name: 'Back' }).last()).toBeVisible({ timeout: 30_000 })
    await expect(foot.getByTestId('one-card-goes')).toHaveCount(0, { timeout: 30_000 })
    await page.keyboard.press('ArrowRight')
    await expect(name('The north path')).toHaveCount(0)
    await page.keyboard.press('z')
    await expect(name('The north path')).toBeVisible()
    await expect.poll(() => clear(thing(page).locator('[data-chosen]').first())).toBe(true)
    await expect(thing(page).locator('[data-picks]')).toHaveCount(1)
    await expect(foot).toContainText('The north path \u00b7 Chose Thyme')
    await still(page, 'w-back', w)
    await page.keyboard.press('2')
    await expect(foot).toContainText('The north path \u00b7 Chose Mint')
    await expect.poll(() => words(north), { timeout: 30_000 }).toContain('Mint')
    await expect(thing(page).getByText(/Not sent/)).toHaveCount(0)

    // One Request: a pick with words of his beside it went; another pick there is a choice of its own, said, undone by its own Undo, and sent.
    await at(page, 'org-threads-card-request').click()
    await go('The east path')
    await thing(page).getByRole('textbox', { name: 'Reply to this decision' }).first().fill('But only at noon')
    await page.keyboard.press('Escape')
    await page.keyboard.press('1')
    await expect(foot).toContainText('The east path \u00b7 Chose Open the wall')
    await expect.poll(() => words(ends), { timeout: 30_000 }).toContain('Open the wall')
    const back = () => expect(async () => { if (!(await name('The east path').count())) await foot.locator('.one-card-did-one').filter({ hasText: 'The east path' }).getByRole('button').last().click({ timeout: 1_000 }); await expect(name('The east path')).toBeVisible({ timeout: 2_000 }) }).toPass({ timeout: 30_000 })
    await back()
    await page.keyboard.press('2')
    await expect(foot).toContainText('The east path \u00b7 Chose Leave the wall')
    await expect(foot.getByTestId('one-card-goes')).toBeVisible()
    await still(page, 'w-waits', w)
    await expect.poll(() => words(ends), { timeout: 30_000 }).toContain('Leave the wall')
  })
  test('two questions of one thread: the card goes by no press but his, each keeps its pick and its Undo, and none is left unseen', async ({ page, request }) => {
    test.setTimeout(400_000)
    const l = fourth.get(w)!, foot = at(page, 'one-card-did'), body = at(page, 'one-card-body'), k = w === 390 ? 'b' : 'a'
    const said = async (x: string) => ((await (await request.get(`/api/v1/tasks/${l.id}/threads`)).json()) as { threads: Array<{ id: string; messages: Array<{ text: string }> }> }).threads.find((t) => t.id === `th-0d${k}${x}00000000`)!.messages.map((m) => m.text).join('\n')
    const name = (x: string) => thing(page).getByText(`Pail ${x}`, { exact: true })
    const go = async (el: Locator) => { await expect(async () => { if (!(await el.count())) { await page.keyboard.press('ArrowRight'); await framesDrawn(page, 4) } expect(await el.count()).toBeGreaterThan(0) }).toPass({ timeout: 60_000 }); await framesDrawn(page, 60) }
    const option = (label: string) => thing(page).locator('.org-answer-options button').filter({ hasText: label }).last()
    const chosen = (label: string) => expect(option(label)).toHaveAttribute('data-chosen', 'true')
    await open(page, w, tid(w, 4), l)
    // Two answers he has not read, one Request over the other: every key is for the upper one, whatever it is made of.
    await at(page, 'org-threads-card-thread').click()
    await body.focus()
    await go(thing(page).getByText(CROCKS, { exact: true }))
    const top = await thing(page).getByText('They are washed.').evaluate((el) => { const box = el.closest('.org-request, li')!; return { enter: !!box.querySelector('[data-cap="enter"]'), words: !!box.querySelector('[data-cap="0"]') } })
    expect(top).toEqual({ enter: true, words: true })
    await still(page, 'x-top', w)

    // His question in sight and an answer he has not read under it: that is said, and Enter goes there first.
    await go(thing(page).getByText(GATE, { exact: true }))
    await expect.poll(() => inPane(page, option('Blue paint'))).toBe(true)
    await expect(at(page, 'one-card-below')).toHaveText(/More below/)
    await still(page, 'x-under', w)
    await page.keyboard.press('Enter')
    await expect.poll(() => inPane(page, thing(page).getByText('The hinge is new.'))).toBe(true)
    await expect(thing(page).getByText('Acknowledged')).toHaveCount(0)

    // A Request with thirty one handled messages: one line for all of them in both ways, so the question is what he sees with no scroll, and his press on the line shows them.
    await body.focus()
    await go(thing(page).getByText(MESH, { exact: true }))
    await expect(thing(page).getByText(/Frame \d+ is measured|Bed 12:/)).toHaveCount(0)
    await expect.poll(() => inPane(page, option('Fine mesh'))).toBe(true)
    await still(page, 'x-folds-thread', w)
    await at(page, 'org-threads-card-request').click()
    await body.focus()
    await go(thing(page).getByText(MESH, { exact: true }))
    await expect(thing(page).getByText('Acknowledged').first()).toBeVisible()
    await expect(thing(page).getByText(/Frame \d+ is measured|Bed 12:/)).toHaveCount(0)
    expect(await body.evaluate((el) => el.scrollHeight - el.clientHeight), 'nothing to scroll').toBeLessThanOrEqual(0)
    await expect.poll(() => inPane(page, option('Fine mesh'))).toBe(true)
    await still(page, 'x-folds', w)
    await thing(page).getByText('Acknowledged').first().click()
    await expect(thing(page).getByText('Frame 30 is measured.')).toHaveCount(1)
    await thing(page).getByText('Acknowledged').first().click()

    for (const [way, [older, taken, both], apart] of [['thread', ['1', '2', '3'], 'a'], ['request', ['4', '5', '6'], null]] as const) {
      // The switch of the ways stands where "Unread above" is said while something is.
      await body.focus()
      if (way === 'request') await go(name(older))
      await at(page, `org-threads-card-${way}`).click()
      await body.focus()
      // The older first, which waits its seconds, then the newer: back on it at once, the card stays as the older one goes out.
      await go(name(older))
      await option('Zinc').click()
      await expect(foot.getByTestId('one-card-goes')).toBeVisible()
      await option('The small one').click()
      await expect(name(older)).toHaveCount(0)
      await page.keyboard.press('z')
      await expect(name(older)).toBeVisible()
      await expect.poll(() => said(older), { timeout: 40_000 }).toMatch(/Zinc[^]*The small one/)
      await framesDrawn(page, 60)
      await expect(name(older), 'he pressed nothing').toBeVisible()
      await chosen('Zinc')
      await chosen('The small one')
      await expect(at(page, 'one-card-note')).toHaveCount(0)

      // The newer, then the older, which he takes back: it asks him again, on this card and when he comes round to it.
      await go(name(taken))
      await option('The small one').click()
      await expect(foot).toContainText('Chose The small one')
      await expect.poll(() => said(taken), { timeout: 40_000 }).toContain('The small one')
      // The other one is his still: the numbers are its options'.
      await expect.poll(() => option('Zinc').evaluate((b) => b.closest('.org-answer-options')!.hasAttribute('data-picks'))).toBe(true)
      // Not as the second of two quick presses, which answers nothing.
      await framesDrawn(page, 60)
      await page.keyboard.press('1')
      await expect(name(taken)).toHaveCount(0)
      await page.keyboard.press('z')
      await expect(name(taken)).toBeVisible()
      await expect(option('Zinc')).toBeEnabled()
      await expect(option('Zinc')).not.toHaveAttribute('data-chosen', 'true')
      await still(page, `x-${way}-taken-back`, w)
      await page.keyboard.press('ArrowRight')
      await expect(name(taken)).toHaveCount(0)
      await go(name(taken))
      await expect(option('Zinc')).toBeEnabled()
      expect(await said(taken)).not.toContain('Zinc')

      // Both went: back on it each has its pick, and another pick of either waits under its own name, with its Undo, and arrives.
      await go(name(both))
      await option('Zinc').click()
      await expect(foot.getByTestId('one-card-goes')).toBeVisible()
      await option('The small one').click()
      await expect.poll(() => said(both), { timeout: 40_000 }).toMatch(/Zinc[^]*The small one/)
      await expect(foot.getByTestId('one-card-goes')).toHaveCount(0, { timeout: 20_000 })
      await foot.locator('.one-card-did-one').last().getByRole('button').click()
      await expect(name(both)).toBeVisible()
      await framesDrawn(page, 60)
      await chosen('Zinc')
      await chosen('The small one')
      await still(page, `x-${way}-both`, w)
      await option('The deep one').click()
      await expect(foot).toContainText('Chose The deep one')
      await expect(foot.getByRole('button', { name: 'Undo' })).toHaveCount(1)
      await expect.poll(() => said(both), { timeout: 40_000 }).toContain('The deep one')

      // An unread answer over the older question: Enter reads it, and the card stays with that question in sight.
      if (!apart) continue
      await go(name(apart))
      await option('The small one').click()
      await expect(foot).toContainText(`Pail ${apart} \u00b7 Chose The small one`)
      await expect(async () => { const did = async () => /Acknowledged/.test((await foot.textContent())!); if (!(await did())) await page.keyboard.press('Enter'); await framesDrawn(page, 20); expect(await did()).toBe(true) }).toPass({ timeout: 60_000 })
      await framesDrawn(page, 60)
      await expect(name(apart)).toBeVisible()
      await expect.poll(() => inPane(page, option('Zinc'))).toBe(true)
      await expect(option('Zinc')).toBeEnabled()
      await still(page, 'x-left', w)
      await page.keyboard.press('2')
      await expect(foot).toContainText(`Pail ${apart} \u00b7 Chose Wood`)
      await expect(foot.getByTestId('one-card-goes')).toHaveCount(0, { timeout: 40_000 })
    }

    // Back on a card with thirty one handled messages: what he picked there stands, in sight, to change; the rest is in its line, as it was.
    const long = thing(page).getByText(MESH, { exact: true }), first = thing(page).locator('.org-answer-options button').first(), whole = thing(page).locator('.org-request-response')
    await body.focus()
    await go(long)
    const before = await whole.count()
    await first.click()
    await expect(long).toHaveCount(0)
    await expect(foot.getByRole('button', { name: 'Back' })).toBeVisible({ timeout: 40_000 })
    await foot.getByRole('button', { name: 'Back' }).click()
    await expect(long).toBeVisible()
    await framesDrawn(page, 60)
    await still(page, 'x-back', w)
    expect(await whole.count(), 'nothing handled before stands open').toBeLessThanOrEqual(before)
    await expect(first).toHaveAttribute('data-chosen', 'true')
    await expect.poll(() => inPane(page, first)).toBe(true)
  })
})
