/** A pod's working copy when a link goes under it: what is thrown for another try, and what goes on without the newest commits. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { markLinkFailure } from '../../../src/providers/link-failure.js'

const w = vi.hoisted(() => ({ podLinked: true, ran: [] as Array<{ host: string; args: string[] }>, relay: null as null | ((o: { signal?: AbortSignal }) => Promise<unknown>), pick: null as null | (() => void), relayed: 0 }))
vi.mock('../../../src/providers/daemon-connection.js', () => ({ isDaemonConnected: () => w.podLinked }))
vi.mock('../../../src/core/sessions/task-dir-place.js', () => ({ ensureTaskDirOnHost: async () => ({ path: '/t', host: 'pod-a' }), taskDirForHost: async () => '/t' }))
vi.mock('../../../src/core/pods/shared-file.js', () => ({ relayShared: async () => false }))
vi.mock('../../../src/core/transfer/daemon-transfer-client.js', () => ({ relayFile: async (_f: string, _p: string, _h: string, _t: string, o: { signal?: AbortSignal }) => { w.relayed++; return w.relay?.(o) } }))
vi.mock('../../../src/core/hosts/host-script.js', () => ({ runScriptOnHost: async (host: string, i: { script: string; args: string[] }) => {
  w.ran.push({ host, args: i.args })
  const ok = (stdout: string) => ({ code: 0, stdout, stderr: '', timedOut: false, truncated: false })
  if (i.script.includes('pack-objects')) { w.pick?.(); return ok('sha=abc\npack=/home/w/.walnut-pod-pack.x/base.pack\n') }
  if (i.script.includes('cwd=')) return ok(`cwd=/t/marina\nsha=${i.args[2] || 'theirs'}\n`)
  if (i.script.includes('wc -c')) return ok(i.args.map((p) => `10\t${p}`).join('\n'))
  return ok('')
} }))
const { bringFiles, makeCopy } = await import('../../../src/core/pods/host.js')

let n = 0
const ask = (o: object = {}) => ({ pod: 'pod-a', taskId: 'a', repo: { name: 'marina', url: 'u' }, from: { host: 'devbox', cwd: `/src/${n}` }, ...o })
const lost = () => { throw markLinkFailure(new Error('lost'), 'lost') }
beforeEach(() => { n++; Object.assign(w, { podLinked: true, ran: [], relay: null, pick: null, relayed: 0 }) })

describe('a pod\'s copy', () => {
  it('has the source\'s newest commit', async () => { expect(await makeCopy(ask())).toEqual({ cwd: '/t/marina', sha: 'abc' }) })
  it('with the pod\'s own link gone, says so for another try, never that the source did not answer', async () => {
    w.relay = async () => { w.podLinked = false; lost() }
    await expect(makeCopy(ask())).rejects.toThrow('lost')
    w.relay = null; w.podLinked = true
    expect((await makeCopy(ask())).sha).toBe('abc')
  })
  it('with the source away just after this machine was, is tried again; away while this machine was here, starts from the remote\'s main', async () => {
    w.pick = lost
    await expect(makeCopy(ask({ sourceBack: () => true }))).rejects.toThrow('lost')
    expect(await makeCopy(ask({ sourceBack: () => false }))).toMatchObject({ sha: 'theirs', note: expect.stringContaining('the remote\'s main') })
  })
  it('with no time left for the commits, goes on from the remote\'s main and asks no other source', async () => {
    const stop = new AbortController()
    w.relay = async (o) => { stop.abort(new Error('too long')); throw o.signal!.reason }
    const r = await makeCopy(ask({ repo: { name: 'marina', url: 'u', source: { host: 'other', path: '/s', ref: 'main' } }, signal: stop.signal, sourceBack: () => true }))
    expect(r).toMatchObject({ sha: 'theirs', note: expect.stringContaining('could not be read') })
    expect(w.relayed).toBe(1); expect(w.ran.some((x) => x.host === 'other')).toBe(false)
  })
})

describe('the files a task names', () => {
  it('those that did not come are named; a link gone under one is thrown for another try', async () => {
    let i = 0
    w.relay = async () => { if (++i === 2) throw new Error('no room') }
    const files = { pod: 'pod-a', taskId: 'a', from: 'devbox', paths: ['/a', '/b', '/c'] }
    expect(await bringFiles(files)).toMatchObject({ brought: [{ from: '/a' }, { from: '/c' }], missing: ['/b'] })
    expect((await bringFiles({ ...files, signal: AbortSignal.abort() })).missing).toEqual(['/a', '/b', '/c'])
    w.relay = async () => { w.podLinked = false; lost() }
    await expect(bringFiles(files)).rejects.toThrow('lost')
  })
})
