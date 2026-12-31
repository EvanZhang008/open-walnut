/** When a pod's copy is made and what goes up: only a part that changed, never for a test pod or a backend with no bucket. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const w = vi.hoisted(() => ({ caps: ['save'] as string[], at: '2030-01-01T00:05:00.000Z', began: '2030-01-01T00:04:00.000Z', runs: [] as string[], urls: [] as string[], build: 'dir=/h/.walnut-save.1\ntalk=aaa 10\nwork=bbb 20\n' }))
vi.mock('../../../src/core/pods/status.js', () => ({ polledStatus: async () => ({ capabilities: w.caps, at: w.began }) }))
vi.mock('../../../src/core/pods/client.js', () => ({ podsClient: () => ({ saveUrl: async (_p: string, r: { op: string; part: string }) => { w.urls.push(`${r.op} ${r.part}`); return { url: `https://s/${r.part}?sig`, expiresAt: '', at: w.at } } }) }))
const { newerOf, saveCopy, setBucketRunForTest } = await import('../../../src/core/pods/bucket.js')
const B = { id: 'one', host: 'ctl' }

beforeEach(() => {
  Object.assign(w, { caps: ['save'], runs: [], urls: [], build: 'dir=/h/.walnut-save.1\ntalk=aaa 10\nwork=bbb 20\n' })
  setBucketRunForTest(async (_h, script, args) => { w.runs.push(script.includes('mktemp -d "$H/.walnut-save') ? 'build' : script.includes('curl') ? `put ${args[0]}` : 'drop'); return script.includes('mktemp -d "$H/.walnut-save') ? w.build : '' })
})

describe('saveCopy', () => {
  it('uploads both parts the first time, only the part that changed after, and leaves no folder behind', async () => {
    expect(await saveCopy(B, 'pod-a', undefined)).toMatchObject({ talk: 'aaa', work: 'bbb' })
    expect(w.runs).toEqual(['build', 'put /h/.walnut-save.1/talk.tgz', 'put /h/.walnut-save.1/work.tgz', 'drop'])
    w.runs = []; w.urls = []
    expect(await saveCopy(B, 'pod-a', { at: 'T', talk: 'old', work: 'bbb' })).toMatchObject({ talk: 'aaa', work: 'bbb' })
    expect(w.urls).toEqual(['put talk'])
  })
  it('makes none for a test pod or a backend whose controller has no bucket', async () => {
    expect(await saveCopy(B, 'pod-test-1', undefined)).toBeNull()
    w.caps = []
    expect(await saveCopy(B, 'pod-a', undefined)).toBeNull()
    expect(w.runs).toEqual([])
  })
  it('a part that could not be packed keeps the copy before, says so, and does not hold the other back', async () => {
    w.build = 'dir=/h/.walnut-save.2\ntalk=ccc 10\nbadwork=it is 5000 MB, more than is copied\n'
    expect(await saveCopy(B, 'pod-a', { at: 'T', talk: 'old', work: 'bbb' })).toMatchObject({ talk: 'ccc', work: 'bbb', failed: 'its work: it is 5000 MB, more than is copied' })
    expect(w.urls).toEqual(['put talk'])
  })
  it('keeps when its content last changed, by the controller\'s clock, not when it was last looked at', async () => {
    const first = await saveCopy(B, 'pod-a', undefined)
    const times = { changed_at: '2030-01-01T00:04:00.000Z', packed_at: '2030-01-01T00:05:00.000Z' }
    expect(first).toMatchObject(times)
    w.at = w.began = '2030-01-01T00:09:00.000Z'
    expect(await saveCopy(B, 'pod-a', first!)).toMatchObject(times)
    w.build = 'dir=/h/.walnut-save.1\ntalk=ccc 10\nwork=bbb 20\n'
    expect(await saveCopy(B, 'pod-a', first!)).toMatchObject({ changed_at: w.began, packed_at: w.at })
  })
  it('one asked while a save runs is made after it, with what is there then', async () => {
    const first = saveCopy(B, 'pod-a', undefined)
    await vi.waitFor(() => expect(w.runs).toContain('build'))
    const [a, b] = await Promise.all([first, saveCopy(B, 'pod-a', undefined)])
    expect(w.runs.filter((r) => r === 'build')).toHaveLength(2)
    expect(a!.talk).toBe(b!.talk)
  })
})

describe('newerOf', () => {
  const [T1, T2] = ['2030-01-01T00:00:00Z', '2030-01-01T00:05:00Z']
  const copy = { at: T2, talk: 'a', work: 'b', changed_at: T2, packed_at: T2 }
  it.each([
    ['no copy', T1, undefined, 'snapshot'],
    ['a snapshot begun after the copy last changed', T2, { ...copy, changed_at: T1, packed_at: T1 }, 'snapshot'],
    ['a snapshot begun after a copy with no time was made', T2, { at: T1, talk: 'a', work: 'b' }, 'snapshot'],
    ['a whole copy that changed later', T1, copy, 'copy'],
    ['a snapshot begun while the copy was packed', '2030-01-01T00:03:00Z', { ...copy, changed_at: T1 }, 'unknown'],
    ['a snapshot with no time', undefined, copy, 'unknown'],
    ['a later copy with no time of its own', T1, { at: T2, talk: 'a', work: 'b' }, 'unknown'],
    ['a later copy that a part is missing of', T1, { ...copy, work: undefined }, 'unknown'],
    ['a later copy whose last part failed', T1, { ...copy, failed: 'its work: disk full' }, 'unknown'],
  ] as const)('%s', (_n, savedAt, c, want) => { expect(newerOf(savedAt, c)).toBe(want) })
})
