/** What Walnut's settings keep of a pod as a host: nothing, once it is set up or gone. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const doc = vi.hoisted(() => ({ now: {} as Record<string, unknown>, writes: 0 }))
vi.mock('../../../src/core/config-store.js', () => ({
  modifyConfigDoc: async (m: (d: Record<string, unknown>) => { write: boolean; result: unknown }) => {
    const copy = structuredClone(doc.now)
    const r = m(copy)
    if (r.write) { doc.now = copy; doc.writes++ }
    return r.result
  },
}))
const { unlistPodInPlugins, markPodRow, setPodRowOn } = await import('../../../src/core/pods/host.js')

beforeEach(() => { doc.writes = 0 })

describe('a pod in the plugins\' settings', () => {
  it('its entries go, every other entry and setting stays', async () => {
    doc.now = { plugins: { proxy: { enabled: true, endpoints: [{ name: 'desk', host: 'desk' }, { name: 'pod-a', host: 'pod-a' }, { name: 'url', url: 'http://x' }], names: ['pod-a'] }, other: { enabled: false } } }
    expect(await unlistPodInPlugins('pod-a')).toBe(true)
    expect(doc.now).toEqual({ plugins: { proxy: { enabled: true, endpoints: [{ name: 'desk', host: 'desk' }, { name: 'url', url: 'http://x' }], names: ['pod-a'] }, other: { enabled: false } } })
    expect(await unlistPodInPlugins('pod-a')).toBe(false)
    expect(doc.writes).toBe(1)
  })
})

describe('its row', () => {
  it('only a task\'s own pod is turned off or on, never a controller or a machine of the user\'s', async () => {
    doc.now = { hosts: { 'pod-a': { enabled: true, pod: { backend: 'one', task: 'a' } }, ctl: { enabled: true, pod: { backend: 'one', controller: true } }, desk: { enabled: true } } }
    await setPodRowOn('ctl', false); await setPodRowOn('desk', false)
    expect(doc.writes).toBe(0)
    await setPodRowOn('pod-a', false).catch(() => {})
    expect((doc.now.hosts as Record<string, { enabled: boolean }>)['pod-a'].enabled).toBe(false)
  })
  it('a controller keeps no copy either: what its row leaves unsaid is written once, what it says stays', async () => {
    doc.now = { hosts: { ctl: { pod: { backend: 'one', controller: true } }, own: { keep: { memory: true } } } }
    await markPodRow('ctl', { backend: 'one', controller: true })
    await markPodRow('ctl', { backend: 'one', controller: true })
    expect(doc.writes).toBe(1)
    await markPodRow('own', { backend: 'one', controller: true })
    expect(doc.now.hosts).toMatchObject({
      ctl: { server: { enabled: false }, keep: { notes: false, memory: false, attachments: false } },
      own: { server: { enabled: false }, keep: { notes: false, memory: true, attachments: false } },
    })
  })
  it('a task\'s pod that joined with no mark gets all of it, once: no server of its own, no copy of the user\'s notes', async () => {
    doc.now = { hosts: { 'pod-a': { endpoint: 'e1', enabled: true } } }
    await markPodRow('pod-a', { backend: 'one', task: 'a' }).catch(() => {})
    expect(doc.now).toEqual({ hosts: { 'pod-a': { endpoint: 'e1', enabled: true, pod: { backend: 'one', task: 'a' }, server: { enabled: false }, keep: { notes: false, memory: false, attachments: false } } } })
    await markPodRow('pod-a', { backend: 'one', task: 'a' })
    expect(doc.writes).toBe(1)
  })
})

describe('what a pod is, before it joins', () => {
  it('is on its host profile, so what sets up a new machine as it connects knows its platform; its own answer is kept', async () => {
    const { describePod } = await import('../../../src/core/pods/host.js')
    const { readHostProfile, recordProbedFacts, probeIsStale } = await import('../../../src/core/hosts/host-profile.js')
    const name = `pod-facts-${process.pid}`
    await describePod(name)
    const p = await readHostProfile(name)
    expect(p.probed).toMatchObject({ os: { platform: 'linux' }, arch: 'x64' })
    expect(probeIsStale(p)).toBe(true)
    await recordProbedFacts(name, { ...p.probed!, os: { platform: 'linux', release: '6.1' }, probedAt: new Date().toISOString() }, 'm1')
    await describePod(name)
    expect((await readHostProfile(name)).probed!.os.release).toBe('6.1')
  })
  it('is forgotten with the pod, so one opened again under its name is described anew', async () => {
    const { describePod } = await import('../../../src/core/pods/host.js')
    const { forgetHostProfile, readHostProfile, recordProbedFacts } = await import('../../../src/core/hosts/host-profile.js')
    const name = `pod-gone-${process.pid}`
    await describePod(name)
    await recordProbedFacts(name, { ...(await readHostProfile(name)).probed!, os: { platform: 'linux', release: '6.1' } }, 'm1')
    await forgetHostProfile(name)
    expect((await readHostProfile(name)).probed).toBeUndefined()
    await describePod(name)
    expect((await readHostProfile(name)).probed!.os.release).toBe('')
  })
})
