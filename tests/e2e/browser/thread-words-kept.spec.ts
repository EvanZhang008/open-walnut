/**
 * Nothing the node wrote is lost and each answer is under the message of his it answers
 * (src/core/org/thread-requests-replies.ts, 2026-12-23), used as he uses it: two updates of a session a
 * moment apart are both in the thread; two messages typed in the card's field in a row, the second while
 * the first is worked on, share a number, and each holds its own answer; a decision asked again in other
 * words asks him once. The mock CLI answers. Made-up garden data. WORDS_KEPT_SHOTS=<dir> keeps the stills.
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { cardSel, openCard, openLead, PROD, preparePage } from './thread-leave-stay-helpers'
import { getOp } from '../../../src/ops/index.js'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Words kept ${STAMP}`
const SHOTS = process.env.WORDS_KEPT_SHOTS ?? ''
const FLAGS = [...PROD, 'threads_requests', 'threads_conversation_status', 'threads_explicit_open', 'reply_turn_threads']
const DUG = 'Bed 3 is dug over and the grit is mixed in, ready for bulbs.'
const HOSE = 'The hose at the greenhouse leaks at its joint; I ordered a washer.'
const TULIPS = 'Forty tulips fit in bed 3, planted 15 cm deep and a hand apart.'
const FROST = 'The first frost is due on Friday, so the bulbs go in before then.'
const ASK = 'The washer is too small. A larger washer, or a new hose for forty?'
const AGAIN = 'The shop has no larger washer. Tape the joint, or buy the new hose?'
const says = (text: string, latest: string) => `stream-partial-say:${Buffer.from(['<walnut-card open="{thread}"/>', text, `<walnut-card thread="{thread}" state="answered" latest="${latest}"/>`].join('\n')).toString('base64url')}`
interface Stored { id: string; state: string; opener?: { replies?: Reply[] }; messages: Array<{ id: string; text: string; req?: number; replies?: Reply[] }> }
interface Reply { name: string; kind: string; text: string; missed?: string[]; replaces?: string; acted?: { how: string } }
let lead = ''
let thread = ''
let sid = ''
let gate = ''
const made: string[] = []
let release: RestoreServerFlags | undefined

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

const stored = async (request: APIRequestContext) => ((await (await request.get(`/api/v1/tasks/${lead}/threads`)).json()) as { threads: Stored[] }).threads.find((t) => t.id === thread)!
const texts = (t: Stored) => [...(t.opener?.replies ?? []), ...t.messages.flatMap((m) => m.replies ?? [])].map((r) => r.text)
async function op(request: APIRequestContext, name: string, args: Record<string, unknown>): Promise<unknown> {
  const call = async (method: string, path: string, data?: unknown) => {
    const res = await request.fetch(`/api/v1${path}`, { method, ...(data === undefined ? {} : { data }), headers: { 'x-walnut-caller-sid': sid, 'x-walnut-op-id': `oc-${randomUUID()}` } })
    expect(res.ok(), `${method} ${path}: ${await res.text()}`).toBe(true)
    return res.json()
  }
  return getOp(name)!.handler(args as never, call as never)
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { fixtureRoot, walnutHome } = await discoverBrowserFixture(TEST_PORT)
  release = await holdServerFlags(request, walnutHome, { ...Object.fromEntries(FLAGS.map((f) => [f, true])), threads_card_check: false, threads_card_whole: false, threads_card_full: false, threads_layers_auto: false })
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Dig the beds ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead)
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: lead })
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${lead}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  const out = await op(request, 'thread_create', { task: lead, title: 'Bed 3', from: 'node', state: 'answered', text: 'Bed 3 is next on the list.' }) as { thread: { id: string } }
  thread = out.thread.id
  gate = `${fixtureRoot}/words-kept-gate-${STAMP}`
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true })
})

test.afterAll(async ({ request }) => {
  await release?.(request)
  for (const id of [...made].reverse()) await removeTask(request, id)
})

const still = async (page: Page, name: string) => { if (SHOTS) await page.locator(cardSel(thread)).screenshot({ path: `${SHOTS}/${name}.png` }) }

test('two updates a moment apart are both in the thread', async ({ request }) => {
  await op(request, 'thread_update', { task: lead, id: thread, state: 'answered', reply: DUG })
  await op(request, 'thread_update', { task: lead, id: thread, state: 'answered', reply: HOSE })
  const all = texts(await stored(request))
  expect(all).toContain(DUG)
  expect(all).toContain(HOSE)
})

test('two messages typed in a row share a number, and each holds its own answer', async ({ page, request }) => {
  await preparePage(page, { width: 1440, height: 900, theme: 'light' }, FLAGS)
  await openLead(page, PROJECT, thread)
  const card = await openCard(page, thread)
  await still(page, 'two-updates')
  const type = async (words: string) => {
    const field = card.locator('[data-testid="org-thread-follow-input"], [data-testid="org-thread-box-follow-input"]').last()
    await field.fill(words)
    await field.press('Enter')
    await expect.poll(async () => (await stored(request)).messages.some((m) => m.text === words), { timeout: 30_000 }).toBe(true)
  }
  // The first answer stops half way at the gate until the second message is on the card.
  const first = `${says(`${TULIPS}[[gate]]`, 'Forty tulips')} gate:${gate}`
  const second = says(FROST, 'Before Friday')
  await type(first)
  await type(second)
  fs.writeFileSync(gate, 'open')
  await expect.poll(async () => texts(await stored(request)).filter((x) => x.includes(TULIPS) || x.includes(FROST)).length, { timeout: 90_000 }).toBeGreaterThanOrEqual(2)
  const t = await stored(request)
  const [a, b] = [first, second].map((w) => t.messages.find((m) => m.text === w)!)
  if (SHOTS) fs.writeFileSync(`${SHOTS}/stored.json`, JSON.stringify(t, null, 1))
  expect(b!.req, 'one number').toBe(a!.req)
  expect((a!.replies ?? []).map((r) => r.text).join()).toContain(TULIPS)
  expect((b!.replies ?? []).map((r) => r.text).join()).toContain(FROST)
  expect((a!.replies ?? []).map((r) => r.text).join()).not.toContain(FROST)
  await expect(card).toContainText(FROST)
  await still(page, 'two-answers')
})

test('a decision asked again in other words asks once, the old asking kept', async ({ page, request }) => {
  const ask = (words: string, options: string[], again: Record<string, unknown> = {}) => op(request, 'thread_update', { task: lead, id: thread, state: 'needs', ask: words, reply: words, user_kind: 'user_own', user_kind_why: 'It is his own garden.', options: options.map((label, i) => ({ label, description: `I do that today: ${label}.`, ...(i ? {} : { recommended: true }) })), ...again })
  await ask(ASK, ['Larger washer', 'New hose'])
  await ask(AGAIN, ['Tape the joint', 'New hose'], { decision: 'same' })
  const asks = (await stored(request)).messages.flatMap((m) => m.replies ?? []).filter((r) => r.kind === 'ask')
  expect(asks.map((r) => [r.text, !!r.acted])).toEqual([[ASK, true], [AGAIN, false]])
  await preparePage(page, { width: 1440, height: 900, theme: 'light' }, FLAGS)
  await openLead(page, PROJECT, thread)
  const card = await openCard(page, thread)
  // Asked once: the decision's own box says it, and nothing else he sees on the card. The line under the card's field holds
  // the same words unseen ("Answers: ...", hidden till he types there): its room, always kept since 2026-12-24 (ac4ce2a838).
  const again = card.getByText('The shop has no larger washer')
  await expect(again.filter({ visible: true })).toHaveCount(1)
  await expect(card.locator('[data-testid="org-thread-entry"][data-kind="decision"]').getByText(AGAIN)).toBeVisible()
  const unseen = again.filter({ visible: false })
  await expect(unseen).toHaveCount(1)
  await expect(unseen).toHaveAttribute('data-testid', 'org-thread-field-target')
  await expect(unseen).toHaveAttribute('aria-hidden', 'true')
  await expect(card.getByText('The washer is too small')).toHaveCount(0)
  await still(page, 'asked-again')
})
