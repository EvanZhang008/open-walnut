/** When a pod's copy is made and what goes up: only a part that changed, never for a test pod or a backend with no bucket. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const w = vi.hoisted(() => ({ caps: ['save'] as string[], runs: [] as string[], urls: [] as string[], build: 'dir=/h/.walnut-save.1\ntalk=aaa 10\nwork=bbb 20\n' }))
vi.mock('../../../src/core/pods/status.js', () => ({ polledStatus: async () => ({ capabilities: w.caps }) }))
vi.mock('../../../src/core/pods/client.js', () => ({ podsClient: () => ({ saveUrl: async (_p: string, r: { op: string; part: string }) => { w.urls.push(`${r.op} ${r.part}`); return { url: `https://s/${r.part}?sig`, expiresAt: '' } } }) }))
const { saveCopy, setBucketRunForTest } = await import('../../../src/core/pods/bucket.js')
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
  it('one asked while a save runs is made after it, with what is there then', async () => {
    const first = saveCopy(B, 'pod-a', undefined)
    await vi.waitFor(() => expect(w.runs).toContain('build'))
    const [a, b] = await Promise.all([first, saveCopy(B, 'pod-a', undefined)])
    expect(w.runs.filter((r) => r === 'build')).toHaveLength(2)
    expect(a!.talk).toBe(b!.talk)
  })
})
