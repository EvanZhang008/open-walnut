/**
 * A paragraph right after a paragraph is spaced in a topic bubble and in the pop-out's asked box
 * exactly as the bare `p + p` rules spaced it, now that the rules read `p.md-para + p` (the class from
 * AgentText `paragraphClass`; tests/web/css-has-invalidation-ratchet.test.ts says why a bare `p + p`
 * is refused). Random markdown, through the real UI on the fixture server:
 *   - a topic: forty messages, each one to six blocks (paragraphs, tight and loose lists, nested
 *     list paragraphs, quotes, headings, code, tables, rules, Unicode, and paragraphs written as HTML:
 *     alone, in pairs, split by a block element, inside a quote and a list item), seeded and logged;
 *   - the pop-out: four Needs you tasks whose session's last reply is such a text (the mock CLI's
 *     clean turn answers with exactly it), each row opened in turn; the asked lines above it are one
 *     line each, so the pairs are in the reply.
 * Every <p> right after a <p> holds the old rule's top margin: 8 px in a topic, 4 px in the pop-out.
 * In a topic every other <p> has none and none holds a bottom margin (the bubble's `p { margin: 0 }`);
 * the pop-out's other paragraphs keep the margins its other rules give, which this does not restate.
 * Every <p> of both boxes carries md-para (the sanitizer adds it, markdown.ts withParagraphClass):
 * the unit tests' DOM runs no sanitizer, so this is where the shapes written as HTML are held.
 * One known exception is asserted as it is (QUIRKS_TABLE below): a <p> the page's own parse makes
 * after the sanitizer has no class, and the paragraph after it is not spaced.
 * Each test logs a digest of every paragraph's place and margins in its box, so a run on the build
 * before the change and one after read the same pixels.
 * The fixture is shared, so this file makes its own project, tasks and topic and removes them.
 */
import { createHash } from 'node:crypto'
import { expect, test, type APIRequestContext, type Locator } from '@playwright/test'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { discoverBrowserFixture } from './codex-test-audit'
import { openApp, setReport } from './agent-text-entry-helpers'

const REPLY_END = 'End of the reply.'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`
const PROJECT = `Para pairs ${STAMP}`
const SEED = Number(process.env.PARA_SEED ?? 20261222)
const made: string[] = []
const topics: string[] = []
// The topics API answers only while the experiment is on: a switch the server acts on, held.
let releaseServer: RestoreServerFlags | null = null

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)
test.use({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 })

/** mulberry32: the same seed draws the same texts in both engines and both builds. */
function random(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const WORDS = ['alpha', 'branch', 'cedar', 'delta', 'ember', 'field', 'grove', 'island', 'juniper', 'kettle', 'lantern', 'meadow']
function texts(count: number, seed: number): string[] {
  const r = random(seed)
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!
  const line = () => Array.from({ length: 3 + Math.floor(r() * 8) }, () => pick(WORDS)).join(' ') + '.'
  const blocks: Array<() => string> = [
    () => line(),
    () => `${line()}\n${line()}`,
    () => `- ${line()}\n- ${line()}`,
    () => `- ${line()}\n\n- ${line()}\n\n  ${line()}`,
    () => `1. ${line()}\n2. ${line()}`,
    () => `> ${line()}\n>\n> ${line()}`,
    () => `### ${pick(WORDS)} ${pick(WORDS)}`,
    () => '```\n' + line() + '\n```',
    () => `| a | b |\n|---|---|\n| ${pick(WORDS)} | ${pick(WORDS)} |`,
    () => '---',
    // Paragraphs written as HTML: alone, a pair, a block element splitting a paragraph, inside a
    // quote and a list item.
    () => `<p>${line()}</p>`,
    () => `<p>${line()}</p><p>${line()}</p>`,
    () => `${line()} <div>${line()}</div> ${line()}`,
    () => `<blockquote><p>${line()}</p><p>${line()}</p></blockquote>`,
    () => `<ul><li><p>${line()}</p><p>${line()}</p></li></ul>`,
    // Unicode test data (CJK, an emoji), written as escapes.
    () => `\u4f60\u597d ${pick(WORDS)} \u{1F600}`,
  ]
  return Array.from({ length: count }, () => Array.from({ length: 1 + Math.floor(r() * 6) }, () => pick(blocks)()).join('\n\n'))
}

/** Every <p> under the boxes: its margins against the old rule's, and its place in its box. */
async function readParagraphs(boxes: Locator, pairGap: string, othersBare: boolean): Promise<{ count: number; wrong: string[]; unclassed: string[]; digest: string; places: string[] }> {
  const rows = await boxes.evaluateAll((els, gap) => els.flatMap((box, b) => Array.from(box.querySelectorAll('p')).map((p, i) => {
    const cs = getComputedStyle(p)
    const pair = p.previousElementSibling?.tagName === 'P'
    const want = pair ? gap : '0px'
    const top = Math.round(p.getBoundingClientRect().top - box.getBoundingClientRect().top)
    return { at: `${b}.${i}`, classed: p.classList.contains('md-para'), html: p.outerHTML.slice(0, 80), pair, top: cs.marginTop, bottom: cs.marginBottom, want, place: `${b}.${i}:${top}/${Math.round(box.getBoundingClientRect().height)}` }
  })), pairGap)
  const wrong = rows.filter((x) => (x.pair || othersBare) && (x.top !== x.want || (othersBare && x.bottom !== '0px')))
    .map((x) => `${x.at} top ${x.top} (old rule ${x.want}) bottom ${x.bottom}`)
  const places = rows.map((x) => `${x.place}:${x.top}:${x.bottom}${x.pair ? ':pair' : ''}`)
  const unclassed = rows.filter((x) => !x.classed).map((x) => `${x.at} ${x.html}`)
  return { count: rows.length, wrong, unclassed, digest: createHash('sha256').update(places.join('\n')).digest('hex').slice(0, 16), places }
}

async function post<T>(request: APIRequestContext, url: string, data: unknown): Promise<T> {
  const res = await request.post(url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('These checks write tasks and topics: run them on a test server, never production')
  releaseServer = await holdServerFlags(request, (await discoverBrowserFixture(TEST_PORT)).walnutHome, { topics: true })
})

test.afterAll(async ({ request }) => {
  for (const id of topics) await request.post(`/api/topics/${id}/close`, { data: {} }).catch(() => undefined)
  await releaseServer?.(request)
  for (const id of [...made].reverse()) await request.delete(`/api/tasks/${id}?force=true`).catch(() => undefined)
})

// A known exception, asserted as it is: the sanitizer parses in quirks mode (no doctype), where a
// <table> stays inside an open <p>; the page parses the render again in standards mode, where the
// table closes the <p> and the stray </p> after it becomes an empty <p> that the sanitizer never
// saw, so it has no class. The paragraph after that empty <p> loses the 8 px the bare `p + p` gave
// it. Broken markup, in two small boxes, 8 px: accepted, with no rule of its own. When a fix lands
// this goes red, and the expectation moves to 8px.
const QUIRKS_TABLE = 'intro <table><tr><td>x</td></tr></table> after\n\n<p>next</p>'
test('known exception: a table inside a paragraph leaves the next paragraph unspaced', async ({ page, request }) => {
  const member = (await post<{ task: { id: string } }>(request, '/api/tasks', { title: `Para quirks member ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  made.push(member)
  const { topic } = await post<{ topic: { id: string } }>(request, '/api/topics', { title: `Para quirks ${STAMP}`, members: [{ kind: 'task', taskId: member }], text: QUIRKS_TABLE })
  topics.push(topic.id)
  await isolateUiPrefs(page)
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`.org-list [data-testid="org-topic"][data-topic-id="${topic.id}"]`).click()
  const chat = page.getByTestId('topic-chat')
  await expect(chat).toHaveAttribute('data-topic-id', topic.id)
  const box = chat.locator('.topic-msg-bubble .markdown-body')
  await expect(box).toHaveCount(1, { timeout: 30_000 })
  await expect(box).toContainText('next')
  const ps = await box.evaluate((el) => Array.from(el.querySelectorAll('p')).map((p) => ({ text: p.textContent ?? '', classed: p.classList.contains('md-para'), top: getComputedStyle(p).marginTop })))
  console.log(`PARA-QUIRKS ${JSON.stringify(ps)}`)
  const last = ps[ps.length - 1]
  expect(last?.text, 'the last <p> is the one written after the table').toBe('next')
  expect(ps[ps.length - 2], 'the page made an empty <p> the sanitizer never saw').toEqual({ text: '', classed: false, top: '0px' })
  expect(last?.top, 'known exception: the old rule gave 8px; a fix moves this to 8px').toBe('0px')
})

test('a topic bubble spaces each paragraph after a paragraph as the old rule did', async ({ page, request }) => {
  const member = (await post<{ task: { id: string } }>(request, '/api/tasks', { title: `Para member ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  made.push(member)
  const words = texts(40, SEED)
  const { topic } = await post<{ topic: { id: string } }>(request, '/api/topics', { title: `Para pairs ${STAMP}`, members: [{ kind: 'task', taskId: member }], text: words[0] })
  topics.push(topic.id)
  for (const text of words.slice(1)) await post(request, `/api/topics/${topic.id}/messages`, { text })
  await isolateUiPrefs(page)
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`.org-list [data-testid="org-topic"][data-topic-id="${topic.id}"]`).click()
  const chat = page.getByTestId('topic-chat')
  await expect(chat).toHaveAttribute('data-topic-id', topic.id)
  const boxes = chat.locator('.topic-msg-bubble .markdown-body')
  await expect(boxes).toHaveCount(words.length, { timeout: 30_000 })
  const read = await readParagraphs(boxes, '8px', true)
  console.log(`PARA-PAIRS topics ${JSON.stringify({ seed: SEED, messages: words.length, paragraphs: read.count, digest: read.digest, pairs: read.places.filter((p) => p.endsWith(':pair')).length, unclassed: read.unclassed.length })}`)
  expect(read.count, 'the texts hold paragraphs').toBeGreaterThan(60)
  expect(read.places.filter((p) => p.endsWith(':pair')).length, 'the texts hold pairs').toBeGreaterThan(20)
  expect(read.wrong, 'every paragraph holds the old rule').toEqual([])
  expect(read.unclassed, 'every <p> of the box carries md-para, the ones written as HTML and split off too').toEqual([])
})

/** A task whose session's last reply is `reply` word for word (the mock CLI's clean turn), stopped after it. */
async function taskWithCleanReply(request: APIRequestContext, title: string, reply: string): Promise<string> {
  const id = (await post<{ task: { id: string } }>(request, '/api/tasks', { title, project: PROJECT, source: 'local' })).task.id
  made.push(id)
  const dirs = (await (await request.get('/api/sessions/working-dirs')).json()) as { dirs: Array<{ cwd: string }> }
  const cwd = dirs.dirs.find((d) => /\/ps-fixture\/projects\/walnut$/.test(d.cwd))?.cwd
  expect(cwd, 'ps-fixture/projects/walnut seed').toBeTruthy()
  const { sessionId: sid } = await post<{ sessionId: string }>(request, '/api/sessions/quick-start', { cwd, message: `snapshot-clean-turn:${reply}`, taskId: id })
  await expect.poll(async () => {
    const res = await request.get(`/api/sessions/${sid}/history`)
    if (!res.ok()) return ''
    const body = (await res.json()) as { messages?: Array<{ role: string; text?: string }> }
    return (body.messages ?? []).filter((m) => m.role === 'assistant').map((m) => m.text ?? '').join('\n')
  }, { timeout: 90_000 }).toContain(REPLY_END)
  await request.post(`/api/sessions/${sid}/interrupt`).catch(() => {})
  await request.post(`/api/sessions/${sid}/terminate`).catch(() => {})
  await expect.poll(async () => ((await (await request.get(`/api/sessions/${sid}`)).json().catch(() => ({}))) as { session?: { process_status?: string } }).session?.process_status, { timeout: 30_000 })
    .not.toBe('running')
  return id
}

test('the pop-out\'s asked box spaces each paragraph after a paragraph as the old rule did', async ({ page, request, context }) => {
  // Each reply opens with two paragraphs, so every box holds a pair; its end is how the turn is read as done.
  const asks = texts(4, SEED + 1).map((t, i) => `Reply ${i} opens here.\n\nIts second paragraph.\n\n${t}\n\n${REPLY_END}`)
  const ids: string[] = []
  for (const [i, reply] of asks.entries()) {
    const id = await taskWithCleanReply(request, `Para ask ${i} ${STAMP}`, reply)
    ids.push(id)
    await setReport(request, id, { state: 'needs', ask: `Read reply ${i}` }, (s) => s.state === 'needs')
  }
  await openApp(page)
  const popout = await context.newPage()
  await isolateUiPrefs(popout)
  await openApp(popout, `${new URL(page.url()).origin}/popout?view=ext-tasks`, popout.getByTestId('ext-tasks'))
  await expect(popout.getByTestId('ext-tasks')).toHaveAttribute('data-lists', 'fresh', { timeout: 30_000 })
  const places: string[] = []
  let count = 0
  const wrong: string[] = []
  const unclassed: string[] = []
  for (const id of ids) {
    const row = popout.locator(`[data-testid="ext-task"][data-task-id="${id}"]`)
    await expect(row).toBeVisible({ timeout: 30_000 })
    await row.locator('.ext-task-head').click()
    await expect(row).toHaveClass(/is-open/)
    // The reply is read after the row opens (its last message): its end is there before the read.
    await expect(row.getByTestId('ext-task-asked').locator('.ext-task-last')).toContainText(REPLY_END, { timeout: 30_000 })
    const boxes = row.getByTestId('ext-task-asked').locator('.ext-task-said')
    const read = await readParagraphs(boxes, '4px', false)
    count += read.count
    wrong.push(...read.wrong.map((w) => `${id} ${w}`))
    unclassed.push(...read.unclassed.map((w) => `${id} ${w}`))
    places.push(...read.places.map((p) => `${ids.indexOf(id)}/${p}`))
    await row.locator('.ext-task-head').click()
    await expect(row).not.toHaveClass(/is-open/)
  }
  const digest = createHash('sha256').update(places.join('\n')).digest('hex').slice(0, 16)
  console.log(`PARA-PAIRS popout ${JSON.stringify({ seed: SEED + 1, asks: asks.length, paragraphs: count, digest, pairs: places.filter((p) => p.endsWith(':pair')).length, unclassed: unclassed.length })}`)
  expect(count, 'the replies hold paragraphs').toBeGreaterThan(asks.length * 3)
  expect(places.filter((p) => p.endsWith(':pair')).length, 'the replies hold pairs').toBeGreaterThanOrEqual(asks.length)
  expect(wrong, 'every paragraph holds the old rule').toEqual([])
  expect(unclassed, 'every <p> of the box carries md-para, the ones written as HTML and split off too').toEqual([])
})

