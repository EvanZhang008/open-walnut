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
const net = vi.hoisted(() => ({ steps: [] as string[], endFails: false, syncError: '', joins: false, during: null as null | (() => Promise<void>) }))
vi.mock('../../../src/core/net/net-invites.js', () => ({ endInvite: async (id: string) => { net.steps.push(`end ${id}`); if (net.endFails) throw new Error('no answer'); return 'ended' } }))
vi.mock('../../../src/core/net/net-mac.js', () => ({
  // A machine that joined a moment ago gets its row from the sync.
  syncNet: async () => { net.steps.push('sync'); if (net.joins) (doc.now.hosts as Record<string, unknown>)['pod-a'] = { transport: 'net', endpoint: 'e1' }; return net.syncError ? { error: net.syncError } : {} },
  removeMachine: async (n: string) => { net.steps.push(`remove ${n}`); await net.during?.(); delete (doc.now.hosts as Record<string, unknown>)[n] },
}))
vi.mock('../../../src/core/config-manager.js', async (orig) => ({ ...await orig<object>(), getConfig: async () => doc.now }))
const link = vi.hoisted(() => ({ has: [] as string[], needs: [] as string[] }))
vi.mock('../../../src/providers/daemon-connection.js', async (orig) => ({ ...await orig<object>(), getConnectedDaemonConnection: (h: string) => (h === 'pod-a' ? { capabilitiesKnown: true, hasCapability: (c: string) => link.has.includes(c), noteCapabilityNeed: (c: string) => { link.needs.push(c) } } : null) }))
vi.mock('../../../src/core/hosts/host-script.js', () => ({ runScriptOnHost: async () => ({ code: 0, stdout: 'make all\n', stderr: '' }) }))
const { freePodName, unlistPodInPlugins, markPodRow, setPodRowOn, whatRunsIn } = await import('../../../src/core/pods/host.js')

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

describe('what runs in it', () => {
  it('is asked, and a pod too old to say by itself that it is idle is updated for it', async () => {
    expect(await whatRunsIn('pod-a')).toEqual(['make all'])
    expect(link.needs).toEqual(['pod-quiet-v1'])
    link.has = ['pod-quiet-v1']
    await whatRunsIn('pod-a')
    expect(await whatRunsIn('pod-off')).toEqual(['make all'])
    expect(link.needs).toHaveLength(1)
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
  it('a mark already there is not written again', async () => {
    doc.now = { hosts: { ctl: { pod: { backend: 'one', controller: true } } } }
    await markPodRow('ctl', { backend: 'one', controller: true })
    expect(doc.writes).toBe(0)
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

describe('its profile, as its host is removed', () => {
  it('is gone though a background job wrote it while the row was going; a pod opening again meanwhile keeps its own', async () => {
    const { describePod, expectPod, removePodHost } = await import('../../../src/core/pods/host.js')
    const { readHostProfile, updateHostProfile } = await import('../../../src/core/hosts/host-profile.js')
    const name = `pod-late-${process.pid}`
    try {
      doc.now = { hosts: { [name]: { enabled: true } } }
      net.during = async () => { await updateHostProfile(name, (p) => { p.learned = { summary: 'x', sessionCount: 1, at: 'x' } }) }
      await removePodHost(name)
      expect((await readHostProfile(name)).learned).toBeUndefined()
      doc.now = { hosts: { [name]: { enabled: true } } }
      net.during = async () => { expectPod(name, { backend: 'one', task: 'a' }); await describePod(name) }
      await removePodHost(name)
      expect((await readHostProfile(name)).probed).toMatchObject({ arch: 'x64' })
    } finally { net.during = null; await removePodHost(name) }
  })
})

describe('its name, before another cluster opens a pod of the same name', () => {
  const soon = { id: 'i1', until: Date.now() + 600_000 }, past = { id: 'i0', until: 1 }
  beforeEach(() => { doc.now = { hosts: {} }; Object.assign(net, { steps: [], endFails: false, syncError: '', joins: false }) })
  it('is free once its invites are ended and a machine that had just joined is out', async () => {
    net.joins = true
    await freePodName('pod-a', [past, soon], false)
    expect(net.steps).toEqual(['end i1', 'sync', 'remove pod-a'])
    expect(doc.now.hosts).toEqual({})
  })
  it('is not free while a pod that may still be there could join under it', async () => {
    net.endFails = true
    await expect(freePodName('pod-a', [soon], false)).rejects.toThrow('no answer')
    Object.assign(net, { endFails: false, syncError: 'the companion is away' })
    await expect(freePodName('pod-a', [soon], false)).rejects.toThrow('the companion is away')
  })
  it('is free when the pod is known to be deleted, though its invite could not be ended', async () => {
    net.endFails = true
    await freePodName('pod-a', [soon], true)
  })
  it('asks nothing of the network when no invite was ever made', async () => {
    await freePodName('pod-a', [], false)
    expect(net.steps).toEqual([])
  })
})
