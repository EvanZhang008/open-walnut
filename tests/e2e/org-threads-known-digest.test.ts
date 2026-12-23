/**
 * The web's Threads poll on a real server (`?known=<digest>`, src/web/routes/threads-known-digest.ts;
 * 2026-12-15: a busy node's 3.8 MB list read 70 times in ten minutes after a wake, each time whole).
 *
 *   1. a read without `known` is byte for byte the answer it always was, and the opt-in answer is
 *      that same text with `digest` (its length and 64-bit hash, answerDigest) put first;
 *   2. `known` of the answer's own digest answers `{ unchanged: true, digest }` and nothing else;
 *   3. any change of the stored threads changes the digest, so the poll gets the whole new answer;
 *   4. an error answer is the same with or without `known`.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-org-threads-known-digest'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { writeThreadsFor } from '../../src/core/org/threads-store.js'
import { answerDigest } from '../../src/web/routes/threads-known-digest.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

let base = ''
let leadId = ''
const HOUR = 3600_000
const T0 = Date.now()
const iso = (msAgo: number) => new Date(T0 - msAgo).toISOString()
const sha = (text: string) => answerDigest(text)

/** `n` threads of invented requests, each with `perThread` messages and answers of about 1 KB. */
function fixture(n: number, perThread: number): OrgThread[] {
  return Array.from({ length: n }, (_, i) => {
    const id = `th-${String(i).padStart(6, '0')}`
    const messages = Array.from({ length: perThread }, (_, j) => ({
      id: `tm-${String(i).padStart(6, '0')}${String(j).padStart(2, '0')}`,
      at: iso((perThread - j) * HOUR + i * 1000),
      text: `Please look at the orchard report part ${j} of thread ${i}. `.repeat(8),
      via: 'chat',
      answer: { text: `Checked part ${j}: the counts match, the apples are sorted. `.repeat(16), at: iso((perThread - j) * HOUR - 60_000) },
    }))
    return {
      id, title: `Orchard request ${i}`, titled: true, state: i % 3 === 0 ? 'answered' : 'working',
      messages, createdAt: iso(48 * HOUR), updatedAt: iso(HOUR + i * 1000),
      ...(i % 5 === 4 ? { closed: { how: 'acked', at: iso(HOUR / 2), by: 'human' } } : {}),
    } as unknown as OrgThread
  })
}

const file = () => path.join(WALNUT_HOME, 'org', 'threads', `${leadId}.json`)
async function store(threads: OrgThread[]): Promise<void> {
  await fs.mkdir(path.dirname(file()), { recursive: true })
  await fs.writeFile(file(), JSON.stringify({ version: 1, taskId: leadId, threads }))
}
async function read(query = '', task = leadId): Promise<{ status: number; text: string; bytes: number }> {
  const res = await fetch(`${base}/api/v1/tasks/${task}/threads${query}`)
  const buf = Buffer.from(await res.arrayBuffer())
  return { status: res.status, text: buf.toString('utf8'), bytes: buf.length }
}
/** Two reads in a row, until they agree: an answer still being worked out in the background (a stored answer read from a chat) settles first. */
async function settled(query = ''): Promise<string> {
  let last = (await read(query)).text
  for (let i = 0; i < 10; i++) {
    const next = (await read(query)).text
    if (next === last) return next
    last = next
  }
  throw new Error('the threads answer never settled')
}

beforeAll(async () => {
  leadId = (await ensureProjectLead('Orchard')).id
  await store(fixture(300, 6))
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}, 60_000)

afterAll(async () => { await stopServer() })

describe('the Threads poll with `known`', () => {
  it('leaves a read without it as it was, and the opt-in answer is that text with its digest first', async () => {
    const old = await settled()
    const parsed = JSON.parse(old) as Record<string, unknown>
    // The plain answer never carries either field.
    expect(parsed).not.toHaveProperty('digest')
    expect(parsed).not.toHaveProperty('unchanged')
    expect((parsed.threads as unknown[]).length).toBe(300)

    const first = await read('?known=')
    expect(first.status).toBe(200)
    expect(first.text).toBe(`{"digest":"${sha(old)}",${old.slice(1)}`)
    // And a read without `known` after it is still the old text (nothing stuck to the response path).
    expect((await read()).text).toBe(old)
  })

  it('answers unchanged only for the digest of the very bytes, with the other query parts too', async () => {
    const old = await settled()
    const d = sha(old)
    const same = await read(`?known=${d}`)
    expect(same.text).toBe(`{"unchanged":true,"digest":"${d}"}`)
    // A digest of something else gets the whole answer.
    expect((await read(`?known=${d.slice(0, -2)}xx`)).text).toBe(`{"digest":"${d}",${old.slice(1)}`)
    // `open=1` is another answer, with a digest of its own.
    const open = await settled('?open=1')
    expect(sha(open)).not.toBe(d)
    expect((await read(`?open=1&known=${d}`)).text).toBe(`{"digest":"${sha(open)}",${open.slice(1)}`)
    expect((await read(`?open=1&known=${sha(open)}`)).text).toBe(`{"unchanged":true,"digest":"${sha(open)}"}`)
  })

  it('any change of a stored thread changes the digest: the poll gets the whole new answer', async () => {
    const old = await settled()
    const d = sha(old)
    // One character of one answer deep in the list, written as Walnut writes threads.
    const edit = (t: OrgThread): OrgThread => (t.id !== 'th-000217' ? t : {
      ...t, messages: t.messages.map((m, j) => (j !== 3 ? m : { ...m, answer: { ...m.answer!, text: `${m.answer!.text.slice(0, -1)}!` } })),
    })
    await writeThreadsFor(leadId, (cur) => ({ file: { ...cur, threads: cur.threads.map(edit) }, out: undefined }))
    const now = await settled()
    expect(now).not.toBe(old)
    const poll = await read(`?known=${d}`)
    expect(poll.text).toBe(`{"digest":"${sha(now)}",${now.slice(1)}`)
    expect((await read(`?known=${sha(now)}`)).text).toBe(`{"unchanged":true,"digest":"${sha(now)}"}`)
  })

  it('with `delta=1` a changed thread comes alone, as the whole read draws it, and the held list with it is the whole list', async () => {
    type Answer = { digest: string; base?: string; order?: string[]; unchanged?: boolean; threads: Array<{ id: string; title: string }>; shown_count: number }
    await settled()
    const first = JSON.parse((await read('?known=&delta=1')).text) as Answer
    expect(first.order).toBeUndefined()
    expect(JSON.parse((await read(`?known=${first.digest}&delta=1`)).text)).toEqual({ unchanged: true, digest: first.digest })
    await writeThreadsFor(leadId, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === 'th-000101' ? { ...t, title: 'Orchard moved' } : t)) }, out: undefined }))
    const whole = JSON.parse(await settled()) as Answer
    const poll = await read(`?known=${first.digest}&delta=1`)
    const next = JSON.parse(poll.text) as Answer
    expect(next.base).toBe(first.digest)
    expect(next.threads.map((t) => t.id)).toContain('th-000101')
    expect(next.threads.length).toBeLessThan(10)
    expect(poll.bytes).toBeLessThan(150_000)
    const by = new Map([...first.threads, ...next.threads].map((t) => [t.id, t] as const))
    expect(next.order!.map((id) => by.get(id))).toEqual(whole.threads)
    expect(next.shown_count).toBe(whole.shown_count)
  })

  it('an error answer is the same with or without `known`', async () => {
    const plain = await read('', 'no-such-task')
    const opted = await read('?known=abc', 'no-such-task')
    expect(plain.status).toBeGreaterThanOrEqual(400)
    expect(opted.status).toBe(plain.status)
    expect(opted.text).toBe(plain.text)
  })

  it('a poll with nothing new carries a few dozen bytes instead of the whole list', async () => {
    const old = await settled()
    // The digest's own cost on this answer, beside the stringify every read already pays.
    const body = JSON.parse(old) as unknown
    const time = (fn: () => unknown) => { const t = performance.now(); for (let i = 0; i < 5; i++) fn(); return (performance.now() - t) / 5 }
    const hashMs = time(() => answerDigest(old))
    const shaMs = time(() => createHash('sha256').update(old, 'utf8').digest('base64url'))
    const stringifyMs = time(() => JSON.stringify(body))
    const d = sha(old)
    const poll = await read(`?known=${d}`)
    // eslint-disable-next-line no-console
    console.log(`[threads-known-digest] 300 threads: whole answer ${Buffer.byteLength(old)} B (gzip ${gzipSync(old).length} B), unchanged poll ${poll.bytes} B; digest ${hashMs.toFixed(1)} ms (sha256 would be ${shaMs.toFixed(1)} ms), JSON.stringify ${stringifyMs.toFixed(1)} ms`)
    expect(Buffer.byteLength(old)).toBeGreaterThan(1_000_000)
    expect(poll.bytes).toBeLessThan(100)
  })
})
