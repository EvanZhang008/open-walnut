/**
 * What a thread and a task hold, and who made each (routes/artifacts-v1.ts): the maker comes from the
 * record alone, a link is listed once, and one a person adds stays where they added it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-artifacts-v1'))

import fs from 'node:fs/promises'
import { WALNUT_HOME } from '../../../src/constants.js'
import { startServer, stopServer } from '../../../src/web/server.js'
import { addTask, getTask, setTaskSyncHold, updateTask } from '../../../src/core/task-manager.js'
import { taskArtifacts } from '../../../src/core/artifacts-read.js'
import { mergeThreads } from '../../../src/core/org/threads-model.js'
import { readThreads } from '../../../src/core/org/threads-store.js'
import { addLinkTags, linksForSearch } from '../../../src/core/link-tags-apply.js'

let base = ''
let lead = ''
let maker = ''
let other = ''
let thread = ''
const CR = 'https://reviews.example.dev/reviews/CR-1042'
const TICKET = 'https://tickets.example.dev/browse/BED-118'

const get = async (q: string) => { const r = await fetch(`${base}/api/v1/artifacts?${q}`); return { status: r.status, body: await r.json() as any } }
const post = async (b: unknown) => { const r = await fetch(`${base}/api/v1/artifacts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, body: await r.json() as any } }

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  await fs.writeFile(`${WALNUT_HOME}/config.yaml`, 'version: 1\nexperimental:\n  threads: true\n  threads_search: true\n  artifacts_shown: true\n')
  const server = await startServer({ port: 0, dev: true })
  const at = server.address()
  base = `http://localhost:${typeof at === 'object' && at ? at.port : 0}`
  lead = (await addTask({ title: 'Garden work', category: 'garden' })).task.id
  maker = (await addTask({ title: 'One print per click', category: 'garden', parent_task_id: lead })).task.id
  other = (await addTask({ title: 'Water the herb bed', category: 'garden' })).task.id
  await updateTask(lead, { threads_on: true } as never)
  await addLinkTags(maker, [`cr:${CR}`], 'test', undefined, { made: true, madeAt: '2026-01-02T03:04:05.000Z' })
  await addLinkTags(other, [`cr:${CR}`], 'test')
  const opened = await (await fetch(`${base}/api/v1/tasks/${lead}/threads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'The seed list prints twice', text: 'A double click prints the seed list twice' }) })).json() as any
  thread = opened.thread?.id
  expect(thread, JSON.stringify(opened)).toMatch(/^th-/)
  const joined = await fetch(`${base}/api/v1/tasks/${lead}/threads/${thread}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ add_tasks: [maker] }) })
  expect(joined.status, await joined.clone().text()).toBe(200)
}, 60_000)

afterAll(async () => { await stopServer(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

describe('artifacts', () => {
  it('lists on a thread what its task made, with the maker from the record', async () => {
    const { status, body } = await get(`node=${lead}`)
    expect(status).toBe(200)
    expect(body.threads[thread]).toEqual([expect.objectContaining({ target: CR, group: 'review', name: 'CR-1042', how: 'made', by: { id: maker, title: 'One print per click' }, at: '2026-01-02T03:04:05.000Z' })])
  })

  it('names the maker on a task that only holds the link', async () => {
    const { body } = await get(`task=${other}`)
    expect(body.artifacts).toEqual([expect.objectContaining({ target: CR, how: 'made', by: { id: maker, title: 'One print per click' } })])
  })

  it('keeps a link a person puts on a thread once, on the thread, and takes it off again', async () => {
    expect((await post({ node: lead, thread, add: 'a plain word' })).status).toBe(400)
    const added = await post({ node: lead, thread, add: TICKET })
    expect(added.body).toMatchObject({ changed: true })
    expect(added.body.artifacts.map((a: any) => [a.name, a.group, a.own ?? false])).toEqual([['CR-1042', 'review', false], ['BED-118', 'ticket', true]])
    expect((await post({ node: lead, thread, add: TICKET })).body).toMatchObject({ changed: false })
    expect((await post({ node: lead, thread, remove: TICKET })).body.artifacts).toHaveLength(1)
  })

  it('takes any file a person names, on a task, and refuses to take off what the task made', async () => {
    const added = await post({ task: maker, add: '/work/garden/retry-design.html' })
    expect(added.body.artifacts).toContainEqual(expect.objectContaining({ target: '/work/garden/retry-design.html', group: 'doc', how: 'linked', who: 'user' }))
    const kept = await post({ task: maker, remove: CR })
    expect([kept.status, kept.body.error.code]).toEqual([409, 'made_here'])
    expect((await post({ task: maker, remove: '/work/garden/retry-design.html' })).body.artifacts).toHaveLength(1)
  })

  it('offers to take off only what the write can, and a link that is on the record alone goes with it', async () => {
    const doc = 'https://docs.example.dev/guides/composting'
    await post({ task: other, add: doc })
    // A session's own list drops it: it stays on record.
    await updateTask(other, { remove_link_tags: (await getTask(other)).tags!.filter((t: string) => t.endsWith(doc)) } as never)
    const rows = (await get(`task=${other}`)).body.artifacts
    expect(rows.find((r: any) => r.target === CR)).toMatchObject({ off: true })
    expect(rows.find((r: any) => r.target === doc)).toMatchObject({ off: true })
    expect((await get(`task=${maker}`)).body.artifacts.find((r: any) => r.target === CR)).not.toHaveProperty('off')
    expect((await post({ task: other, remove: doc })).body.artifacts.map((r: any) => r.target)).toEqual([CR])
    // On a thread, what a task of it made has no such key.
    const [first] = (await get(`node=${lead}&thread=${thread}`)).body.artifacts
    expect(first).toMatchObject({ target: CR })
    expect(first).not.toHaveProperty('off')
  })

  it('refuses a link too long to keep whole, and stores nothing', async () => {
    const said = await post({ task: other, add: `https://docs.example.dev/${'a'.repeat(200)}` })
    expect([said.status, said.body.error.code]).toEqual([400, 'too_long'])
    expect((await get(`task=${other}`)).body.artifacts).toHaveLength(1)
  })

  it('finds by a search a review that only a thread holds', async () => {
    await post({ node: lead, thread, add: 'https://reviews.example.dev/reviews/CR-2001' })
    await vi.waitFor(async () => {
      expect((await linksForSearch('CR-2001', undefined)).links).toEqual([expect.objectContaining({ target: 'https://reviews.example.dev/reviews/CR-2001', made_by: null, threads: [expect.objectContaining({ id: thread, node: lead })] })])
    }, { timeout: 20_000, interval: 100 })
    await post({ node: lead, thread, remove: 'https://reviews.example.dev/reviews/CR-2001' })
    expect((await linksForSearch('CR-2001', undefined)).links).toEqual([])
  }, 30_000)

  it('names the thread of a task on a list that is neither its own nor its lead\'s', async () => {
    const far = (await addTask({ title: 'Greenhouse', category: 'garden' })).task.id
    await updateTask(far, { threads_on: true } as never)
    const send = (method: string, path: string, b: unknown) => fetch(`${base}/api/v1/tasks/${far}/threads${path}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) })
    const id = (await (await send('POST', '', { title: 'Bean poles', text: 'The bean poles lean' })).json() as any).thread.id
    await send('PATCH', `/${id}`, { add_tasks: [maker] })
    await vi.waitFor(async () => expect((await taskArtifacts(maker, undefined))!.threads.map((t) => t.id).sort()).toEqual([id, thread].sort()), { timeout: 20_000, interval: 100 })
    expect((await send('PATCH', `/${id}`, { drop_tasks: [maker] })).status).toBe(200)
    expect((await taskArtifacts(maker, undefined))!.threads.map((t) => t.id)).toEqual([thread])
  }, 30_000)

  it('keeps a link a person put on a thread as it is merged into another', async () => {
    const open = async (title: string) => (await (await fetch(`${base}/api/v1/tasks/${lead}/threads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title, text: title }) })).json() as any).thread.id as string
    const gone = await open('Map of the herb bed')
    const kept = await open('Map of the garden')
    await post({ node: lead, thread: gone, add: TICKET })
    const merged = mergeThreads(await readThreads(lead), gone, kept, 'agent', new Date().toISOString(), { sameDecision: true })
    expect(merged.thread.artifacts).toEqual([expect.objectContaining({ ref: TICKET, by: 'user' })])
  })

  // Who a thread is kept from is one rule's to say (core/org/thread-kept-from.ts): a task kept off an outside service reads like any other.
  it('names the thread of a task kept off an outside service to an agent that asks for the maker', async () => {
    expect((await taskArtifacts(maker, undefined))!.threads).toEqual([expect.objectContaining({ id: thread, node: lead })])
    expect((await taskArtifacts(maker, other))!.threads).toHaveLength(1)
    await setTaskSyncHold(lead, { state: 'private', by: 'words', target: 'tracker', at: '2026-01-02T00:00:00.000Z' } as never)
    expect((await getTask(lead)).sync_hold?.state).toBe('private')
    expect((await taskArtifacts(maker, other))!.threads).toHaveLength(1)
    expect((await linksForSearch(CR, other)).links?.[0]?.threads).toHaveLength(1)
    expect((await linksForSearch(CR, undefined)).links?.[0]?.threads).toHaveLength(1)
  })
})
