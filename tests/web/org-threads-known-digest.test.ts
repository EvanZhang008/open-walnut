/**
 * The page's read of a node's Threads list sends the digest of the answer it holds (`known`,
 * src/web/routes/threads-known-digest.ts) and uses that answer again when the server says nothing
 * changed: the same array, never downloaded or parsed again (2026-12-15: a 3.8 MB list read 70
 * times in ten minutes after a wake). And every read of that list on the page goes through it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'

const api = vi.hoisted(() => ({
  calls: [] as Array<{ path: string; params?: Record<string, string> }>,
  answers: [] as unknown[],
}))
vi.mock('@/api/client', () => ({
  apiGet: async (p: string, params?: Record<string, string>) => {
    api.calls.push({ path: p, params })
    if (!api.answers.length) throw new Error('no answer queued')
    return api.answers.shift()
  },
  apiPatch: async () => ({}),
  apiPost: async () => ({}),
}))

const { fetchOrgThreads, forgetHeldThreads } = await import('../../web/src/api/org-threads')

const list = (...ids: string[]) => ids.map((id) => ({ id, title: id, state: 'working', messages: [] }) as unknown as OrgThread)
const knownSent = () => api.calls.map((c) => c.params?.known)

beforeEach(() => { api.calls = []; api.answers = []; forgetHeldThreads() })

describe('reading a node\'s Threads with the digest held', () => {
  it('asks with an empty `known` first, then the digest it holds, and keeps the same array on unchanged', async () => {
    const a = list('th-a00001', 'th-a00002')
    api.answers.push({ task_id: 'n1', threads: a, digest: 'd1' }, { unchanged: true, digest: 'd1' }, { unchanged: true, digest: 'd1' })
    expect(await fetchOrgThreads('n1')).toBe(a)
    expect(await fetchOrgThreads('n1')).toBe(a)
    expect(await fetchOrgThreads('n1')).toBe(a)
    expect(knownSent()).toEqual(['', 'd1', 'd1'])
    expect(api.calls.every((c) => c.path === '/api/v1/tasks/n1/threads')).toBe(true)
  })

  it('takes a changed answer whole and holds its digest from then on', async () => {
    const a = list('th-a00001'); const b = list('th-a00001', 'th-b00001')
    api.answers.push({ threads: a, digest: 'd1' }, { threads: b, digest: 'd2' }, { unchanged: true, digest: 'd2' })
    expect(await fetchOrgThreads('n1')).toBe(a)
    expect(await fetchOrgThreads('n1')).toBe(b)
    expect(await fetchOrgThreads('n1')).toBe(b)
    expect(knownSent()).toEqual(['', 'd1', 'd2'])
  })

  it('holds one answer per node: another node never gets this one\'s list', async () => {
    const a = list('th-a00001'); const c = list('th-c00001')
    api.answers.push({ threads: a, digest: 'd1' }, { threads: c, digest: 'd9' }, { unchanged: true, digest: 'd1' })
    expect(await fetchOrgThreads('n1')).toBe(a)
    expect(await fetchOrgThreads('n2')).toBe(c)
    expect(await fetchOrgThreads('n1')).toBe(a)
    expect(knownSent()).toEqual(['', '', 'd1'])
  })

  it('reads whole after the held answers are forgotten, and when unchanged names a digest it does not hold', async () => {
    const a = list('th-a00001'); const b = list('th-b00001')
    api.answers.push({ threads: a, digest: 'd1' })
    await fetchOrgThreads('n1')
    forgetHeldThreads('n1')
    api.answers.push({ threads: a, digest: 'd1' })
    expect(await fetchOrgThreads('n1')).toBe(a)
    // A server that says unchanged for another digest: never the held list, one whole read instead.
    api.answers.push({ unchanged: true, digest: 'zz' }, { threads: b, digest: 'd3' })
    expect(await fetchOrgThreads('n1')).toBe(b)
    expect(knownSent()).toEqual(['', '', 'd1', ''])
  })

  it('an older server (no digest) is read whole every time, as before', async () => {
    const a = list('th-a00001'); const b = list('th-a00001')
    api.answers.push({ threads: a }, { threads: b })
    expect(await fetchOrgThreads('n1')).toBe(a)
    expect(await fetchOrgThreads('n1')).toBe(b)
    expect(knownSent()).toEqual(['', ''])
  })

  it('a node used again moves to the newest place: the oldest unused one is the one dropped', async () => {
    const lists = Array.from({ length: 41 }, (_, i) => list(`th-n${String(i).padStart(5, '0')}`))
    api.answers.push({ threads: lists[0], digest: 'd0' })
    await fetchOrgThreads('n0')
    for (let i = 1; i < 40; i++) { api.answers.push({ threads: lists[i], digest: `d${i}` }); await fetchOrgThreads(`n${i}`) }
    // n0 is the oldest; used again (unchanged) it is the newest, so the 41st node drops n1.
    api.answers.push({ unchanged: true, digest: 'd0' })
    expect(await fetchOrgThreads('n0')).toBe(lists[0])
    api.answers.push({ threads: lists[40], digest: 'd40' })
    await fetchOrgThreads('n40')
    api.calls = []
    api.answers.push({ unchanged: true, digest: 'd0' }, { threads: lists[1], digest: 'd1' })
    expect(await fetchOrgThreads('n0')).toBe(lists[0])
    await fetchOrgThreads('n1')
    expect(knownSent()).toEqual(['d0', ''])
  })

  it('a failed read keeps the held answer for the next one', async () => {
    const a = list('th-a00001')
    api.answers.push({ threads: a, digest: 'd1' })
    await fetchOrgThreads('n1')
    await expect(fetchOrgThreads('n1')).rejects.toThrow('no answer queued')
    api.answers.push({ unchanged: true, digest: 'd1' })
    expect(await fetchOrgThreads('n1')).toBe(a)
  })
})

describe('every read of a node\'s Threads list goes through fetchOrgThreads', () => {
  const webSrc = path.join(__dirname, '../../web/src')
  const files: string[] = []
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)) files.push(p)
    }
  }
  walk(webSrc)
  // The list route's path: `.../threads` ending there (a quote, a backtick, `?`), not `/threads/<id>`.
  const LIST_PATH = /\/threads(?=[`'"?])/g

  it('names the list route only in api/org-threads.ts', () => {
    const naming = files.filter((f) => (fs.readFileSync(f, 'utf8').match(LIST_PATH) ?? []).length > 0).map((f) => path.relative(webSrc, f))
    expect(naming).toEqual(['api/org-threads.ts'])
  })

  it('reads it in api/org-threads.ts only inside fetchOrgThreads, with `known`', () => {
    const src = fs.readFileSync(path.join(webSrc, 'api/org-threads.ts'), 'utf8')
    // The one list GET: `base(taskId)` with nothing after it in the path.
    // Every GET of the list path, however its URL is written: base(x) alone, or a template that is
    // base(x) with a query after it.
    const gets = [...src.matchAll(/apiGet(?:<[^>]*>)?\(\s*(?:base\([^)]*\)\s*[,)]|`\$\{base\([^)]*\)\}(?:`|\?))/g)]
    expect(gets).toHaveLength(1)
    expect('apiGet<X>(`${base(taskId)}?known=${d}`)').toMatch(/apiGet(?:<[^>]*>)?\(\s*(?:base\([^)]*\)\s*[,)]|`\$\{base\([^)]*\)\}(?:`|\?))/)
    expect('apiGet<X>(`${base(taskId)}/${id}`)').not.toMatch(/apiGet(?:<[^>]*>)?\(\s*(?:base\([^)]*\)\s*[,)]|`\$\{base\([^)]*\)\}(?:`|\?))/)
    const fn = src.slice(src.indexOf('export async function fetchOrgThreads('))
    expect(fn.slice(0, fn.indexOf('\n}\n'))).toMatch(/apiGet<[^>]*>\(base\(taskId\), \{ known, delta: '1', each: '1' \}/)
  })
})
