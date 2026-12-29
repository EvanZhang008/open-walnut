/**
 * The Threads list is not sent again when nothing in it changed (`?known=<digest>`,
 * src/web/routes/threads-known-digest.ts and web/src/api/org-threads.ts fetchOrgThreads; 2026-12-15:
 * a busy node's 3.8 MB list read 70 times in ten minutes after a wake, each time whole).
 *
 *  1. The lead's Threads open on /org (real clicks); the first read asks `known=` and gets the whole list.
 *  2. A task the thread lists changes (a read starts, nothing in the list changed): the poll sends
 *     the digest it holds and is answered `{ unchanged: true }`; the card stays as drawn.
 *  3. The thread's title changes: the next read gets the whole new list and the card shows the new title.
 * The fixture is shared: this file makes its own project and tasks and removes them.
 */
import { expect, test, type APIRequestContext, type Response } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Digest team ${STAMP}`
const made: string[] = []
const ids = { lead: '', leadSid: '', worker: '', thread: '' }

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`

async function send<T>(request: APIRequestContext, method: 'post' | 'patch', url: string, data: unknown, sid?: string): Promise<T> {
  const res = await request[method](url, { data, ...(sid ? { headers: { 'x-walnut-caller-sid': sid } } : {}) })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

async function removeTask(request: APIRequestContext, id: string): Promise<void> {
  const task = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
  if (task?.session_id) await request.post(`/api/v1/sessions/${task.session_id}/terminate`, { data: { force: true } })
  for (let i = 0; i < 10; i++) {
    const res = await request.delete(`/api/tasks/${id}?force=true`)
    if (res.ok() || res.status() === 404) return
    await new Promise((r) => setTimeout(r, 500))
  }
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(150_000)
  // A project with two or more teams gets a lead (org_contact).
  for (const title of [`Sort the apples ${STAMP}`, `Count the pears ${STAMP}`]) {
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project: PROJECT, source: 'local' })).task.id)
  }
  ids.worker = made[0]
  ids.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: ids.lead })
  await expect.poll(async () => (ids.leadSid = (await (await request.get(`/api/tasks/${ids.lead}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  const opened = await send<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${ids.lead}/threads/open`, { title: `The apples ${STAMP}`, text: 'The apples need sorting by size.', reply: 'The apples need sorting by size.', from: 'node', state: 'answered' }, ids.leadSid)
  ids.thread = opened.thread.id
  await send(request, 'patch', `/api/v1/tasks/${ids.lead}/threads/${ids.thread}`, { state: 'working', add_tasks: [ids.worker] }, ids.leadSid)
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

interface Read { known: string | null; unchanged: boolean; digest?: string; bytes: number; titles: string[] }

test('a read with nothing new is answered unchanged; a changed thread comes and shows', async ({ page, request }) => {
  const listPath = `/api/v1/tasks/${ids.lead}/threads`
  const reads: Read[] = []
  const pending: Promise<void>[] = []
  page.on('response', (r: Response) => {
    const url = new URL(r.url())
    if (r.request().method() !== 'GET' || url.pathname !== listPath || r.status() !== 200) return
    pending.push(r.body().then((buf) => {
      const body = JSON.parse(buf.toString('utf8')) as { unchanged?: boolean; digest?: string; threads?: Array<{ title: string }> }
      reads.push({ known: url.searchParams.get('known'), unchanged: body.unchanged === true, digest: body.digest, bytes: buf.length, titles: (body.threads ?? []).map((t) => t.title) })
    }).catch(() => undefined))
  })

  await isolateUiPrefs(page)
  // The thread is in progress: its line starts open, so its card shows.
  await page.addInitScript(() => { localStorage.setItem('open-walnut-view:org.threads.showInProgress', 'true') })
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(PROJECT)}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', rowKey(PROJECT))
  await expect(detail.getByTestId('org-top')).toHaveAttribute('data-view', 'threads')
  const card = detail.locator(`[data-testid="org-thread"][data-thread-id="${ids.thread}"]`)
  await expect(card.getByTestId('org-thread-title')).toHaveText(`The apples ${STAMP}`, { timeout: 30_000 })

  // 1. The first read asked for a digest and got the whole list.
  await expect.poll(async () => { await Promise.all(pending); return reads.length }, { timeout: 15_000 }).toBeGreaterThan(0)
  expect(reads[0]).toMatchObject({ known: '', unchanged: false })
  expect(reads[0].digest).toMatch(/^d\d+\.[0-9A-Za-z_-]+~\d+\.[0-9A-Za-z_-]+$/)
  expect(reads[0].titles).toContain(`The apples ${STAMP}`)
  const held = reads[reads.length - 1].digest

  // 2. A task the thread lists changes: the page reads the lead's Threads again, and nothing in them changed.
  const before = reads.length
  await send(request, 'patch', `/api/tasks/${ids.worker}`, { priority: 'important' })
  await expect.poll(async () => { await Promise.all(pending); return reads.slice(before).some((r) => r.unchanged) }, { timeout: 20_000 }).toBe(true)
  const same = reads.slice(before).find((r) => r.unchanged)!
  expect(same.known).toBe(held)
  expect(same.digest).toBe(held)
  expect(same.bytes).toBeLessThan(100)
  await expect(card.getByTestId('org-thread-title')).toHaveText(`The apples ${STAMP}`)

  // 3. The thread's title changes: the next read brings that thread, drawn.
  const beforeEdit = reads.length
  await send(request, 'patch', `/api/v1/tasks/${ids.lead}/threads/${ids.thread}`, { title: `The apples sorted ${STAMP}` }, ids.leadSid)
  await expect(card.getByTestId('org-thread-title')).toHaveText(`The apples sorted ${STAMP}`, { timeout: 20_000 })
  await Promise.all(pending)
  const changed = reads.slice(beforeEdit).find((r) => !r.unchanged)
  expect(changed?.known).toBe(held)
  expect(changed?.digest).not.toBe(held)
  expect(changed?.titles).toContain(`The apples sorted ${STAMP}`)
  test.info().annotations.push({ type: 'bytes', description: `whole ${reads[0].bytes} B, unchanged ${same.bytes} B` })
})
