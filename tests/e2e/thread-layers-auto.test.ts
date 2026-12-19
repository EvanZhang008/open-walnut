/**
 * Walnut puts threads of one matter under one parent by itself, on a real server (experiment
 * threads_layers_auto; core/org/thread-layers-auto.ts, its rules thread-layers-auto-rules.ts):
 *
 *   1. a new thread goes under the open thread it came out of (read 1, after it is filed), recorded
 *      as Walnut's (`by` agent, `via` walnut), and the list carries its parent;
 *   2. the read of the threads he already has groups three of five, and marks what it judged;
 *   3. his Take out is final: neither read places that thread again;
 *   4. off: nothing is read and nothing is written, byte for byte;
 *   5. off, the list draws Walnut's placements as their own threads (no `parent`), the stored ones
 *      untouched; on again, they are under their parent again; a session's placement either way.
 * The threads are the node's (its session's thread_create): Walnut never places a thread holding his words.
 * Only the Claude CLI is mocked; the model is stubbed at the thread check's one read seam.
 * Invented garden and kitchen data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-layers-auto'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { setAuditReadOverride } from '../../src/core/org/thread-audit-call.js'
import { groupAllNodes } from '../../src/core/org/thread-layers-auto.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

const SID = '77777777-6666-4777-8888-0000000a7a05'
let base = ''
let leadId = ''
const calls: Array<{ read: string; input: string }> = []

async function api(method: string, p: string, body?: unknown): Promise<{ status: number; json: any; text: string }> {
  const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  const text = await res.text()
  let json: any = null
  try { json = JSON.parse(text) } catch { /* not JSON */ }
  return { status: res.status, json, text }
}
const threadsPath = () => `/api/v1/tasks/${leadId}/threads`
const list = async (): Promise<OrgThread[]> => (await api('GET', threadsPath())).json.threads
const byTitle = async (title: string) => (await list()).find((t) => t.title === title)
/**
 * A thread the node's session opens (thread_create): only the node's words on it. Walnut's reads never
 * place a thread holding his words (thread-agent-files.ts holdsHisWords), so the threads here are the node's.
 */
async function ask(title: string): Promise<OrgThread> {
  const res = await fetch(`${base}${threadsPath()}/open`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID }, body: JSON.stringify({ title, text: `${title}: a job on the list.`, state: 'answered', reply: `${title} is on the job list; nothing is needed from you yet.` }) })
  const json = await res.json() as { thread: OrgThread }
  expect(res.status, JSON.stringify(json)).toBe(201)
  return json.thread
}
const setFlags = async (flags: Record<string, boolean>) => expect((await api('PUT', '/api/config', { experimental: flags })).status).toBe(200)
const stored = () => fs.readFile(path.join(WALNUT_HOME, 'org', 'threads', `${leadId}.json`), 'utf8')
async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 5_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (ok(v) || Date.now() > end) return v
    await new Promise((r) => setTimeout(r, 25))
  }
}
const settle = () => new Promise((r) => setTimeout(r, 300))

/** The number a read's input gives the thread with this title (its own card format). */
const noOf = (input: string, title: string) => new RegExp(`T(\\d+) \\(opened[^\\n]*\\n  Title: ${title}`).exec(input)?.[1]
/** The new thread's title in a file read's input. */
const newTitle = (input: string) => /NEW \(opened[^\n]*\n {2}Title: (.*)/.exec(input)?.[1] ?? ''

beforeAll(async () => {
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  process.env.WALNUT_LAYERS_AUTO_SETTLE_MS = '10'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  leadId = (await ensureProjectLead('Garden')).id
  await createSessionRecord(SID, leadId, 'Garden', WALNUT_HOME)
  await updateSessionRecord(SID, { process_status: 'stopped' })
  // The model's stand-in: a thread about the raised beds came out of the beds plan; a kitchen tile one out of the tiles.
  setAuditReadOverride('file', async (input) => {
    calls.push({ read: 'file', input })
    const t = newTitle(input)
    const under = /raised beds/i.test(t) ? noOf(input, 'Plan the raised beds for spring') : /tile/i.test(t) ? noOf(input, 'Kitchen tiles') : undefined
    return `{"under":${under ?? 'null'},"why":"stub"}`
  })
  setAuditReadOverride('group', async (input) => {
    calls.push({ read: 'group', input })
    const tiles = ['Kitchen tiles', 'Grout for the kitchen tiles', 'Sealant for the kitchen tiles', 'Kitchen tile spacers'].map((t) => noOf(input, t)).filter(Boolean)
    return `{"groups":[{"threads":[${tiles.join(',')}],"root":${noOf(input, 'Kitchen tiles')},"name":null,"why":"one tiling job"}]}`
  })
})

afterAll(async () => {
  for (const k of ['WALNUT_THREAD_JOIN_SECS', 'WALNUT_LAYERS_AUTO_SETTLE_MS']) delete process.env[k]
  setAuditReadOverride('file', null)
  setAuditReadOverride('group', null)
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('Walnut puts threads of one matter under one parent', () => {
  it('a new thread goes under the open thread it came out of', async () => {
    await setFlags({ threads_layers: true, threads_layers_auto: true })
    const beds = await ask('Plan the raised beds for spring')
    const shed = await ask('Fix the shed door')
    const soil = await ask('Which soil for the raised beds')
    const placed = await until(() => byTitle(soil.title), (t) => !!t?.branchOf)
    expect(placed?.branchOf).toMatchObject({ id: beds.id, by: 'agent', via: 'walnut' })
    expect((placed as OrgThread & { parent?: unknown }).parent).toEqual({ id: beds.id, title: beds.title, named: false })
    expect((await byTitle(shed.title))?.branchOf).toBeUndefined()
    // Each new thread was read once against the ones open before it (the first had none): the model asked
    // twice at once, and a third time only for soil, the candidate both answers agreed on.
    expect(calls.filter((c) => c.read === 'file').map((c) => newTitle(c.input))).toEqual([shed.title, shed.title, soil.title, soil.title, soil.title])
  })

  it('the read of the threads he already has groups three of five, and marks what it judged', async () => {
    await setFlags({ threads_layers: true, threads_layers_auto: false })
    for (const t of ['Kitchen tiles', 'Grout for the kitchen tiles', 'Oven repair', 'Sealant for the kitchen tiles', 'Bike lights']) await ask(t)
    await settle()
    await setFlags({ threads_layers: true, threads_layers_auto: true })
    expect(await groupAllNodes()).toBe(1)
    const all = await list()
    const tiles = all.find((t) => t.title === 'Kitchen tiles')!
    expect(['Grout for the kitchen tiles', 'Sealant for the kitchen tiles'].map((x) => all.find((t) => t.title === x)?.branchOf)).toEqual([
      expect.objectContaining({ id: tiles.id, via: 'walnut' }), expect.objectContaining({ id: tiles.id, via: 'walnut' }),
    ])
    expect(['Kitchen tiles', 'Oven repair', 'Bike lights', 'Fix the shed door'].map((x) => all.find((t) => t.title === x)?.branchOf)).toEqual([undefined, undefined, undefined, undefined])
    expect(all.filter((t) => !t.closed).every((t) => !!t.layersRead)).toBe(true)
    // The same set is not read twice.
    const n = calls.length
    expect(await groupAllNodes()).toBe(0)
    expect(calls.length).toBe(n)
  })

  it('his Take out is final: neither read places it again', async () => {
    const grout = (await byTitle('Grout for the kitchen tiles'))!
    const out = await api('PATCH', `${threadsPath()}/${grout.id}`, { branch_of: '' })
    expect(out.status).toBe(200)
    expect(out.json.thread.branchOf).toBeUndefined()
    expect(out.json.thread.branchRefused?.apart).toEqual(expect.arrayContaining([(await byTitle('Kitchen tiles'))!.id]))
    // A new thread of the matter: read 1 places it, and marks it judged.
    const spacers = await ask('Kitchen tile spacers')
    await until(() => byTitle(spacers.title), (t) => !!t?.branchOf)
    expect((await byTitle(spacers.title))?.layersRead).toBeTruthy()
    // One more thread filed while Walnut's reading was off makes the set new: the group read runs, proposes grout again, and places it nowhere.
    await setFlags({ threads_layers: true, threads_layers_auto: false })
    await ask('Bike bell')
    await settle()
    await setFlags({ threads_layers: true, threads_layers_auto: true })
    const groupsBefore = calls.filter((c) => c.read === 'group').length
    await groupAllNodes()
    expect(calls.filter((c) => c.read === 'group').length).toBeGreaterThan(groupsBefore)
    expect(calls.filter((c) => c.read === 'group').at(-1)!.input).toContain('Grout for the kitchen tiles')
    expect((await byTitle('Grout for the kitchen tiles'))?.branchOf).toBeUndefined()
    expect((await byTitle(spacers.title))?.branchOf?.via).toBe('walnut')
  })

  it('off: nothing is read and nothing is written, byte for byte', async () => {
    await setFlags({ threads_layers: true, threads_layers_auto: false })
    const n = calls.length
    const edging = await ask('Edging for the raised beds')
    await settle()
    const before = { file: await stored(), list: (await api('GET', threadsPath())).text }
    expect(await groupAllNodes()).toBe(0)
    await settle()
    expect(calls.length).toBe(n)
    expect(await stored()).toBe(before.file)
    expect((await api('GET', threadsPath())).text).toBe(before.list)
    const t = (await byTitle(edging.title))!
    expect(t.branchOf).toBeUndefined()
    expect(t.layersRead).toBeUndefined()
  })

  it('5. the list draws Walnut\'s placements only while its switch is on; nothing is rewritten; a session\'s stays', async () => {
    const spacers = (await byTitle('Kitchen tile spacers'))!
    const tiles = (await byTitle('Kitchen tiles'))!
    const oven = (await byTitle('Oven repair'))!
    // A session puts the bike lights under the oven repair: its own placement.
    const bike = (await byTitle('Bike lights'))!
    const said = await api('PATCH', `${threadsPath()}/${bike.id}`, { branch_of: oven.id })
    expect(said.status).toBe(200)
    await setFlags({ threads_layers: true, threads_layers_auto: true })
    const parentOf = async (id: string) => ((await list()).find((t) => t.id === id) as OrgThread & { parent?: { id: string } }).parent?.id
    expect(await parentOf(spacers.id)).toBe(tiles.id)
    await setFlags({ threads_layers: true, threads_layers_auto: false })
    const stored0 = await stored()
    expect(await parentOf(spacers.id)).toBeUndefined()
    expect(await parentOf(bike.id)).toBe(oven.id)
    expect((await list()).find((t) => t.id === spacers.id)?.branchOf?.via).toBe('walnut')
    await setFlags({ threads_layers: true, threads_layers_auto: true })
    expect(await parentOf(spacers.id)).toBe(tiles.id)
    expect(await stored()).toBe(stored0)
  })
})
