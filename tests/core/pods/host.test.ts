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
  it('a mark already there is not written again', async () => {
    doc.now = { hosts: { ctl: { pod: { backend: 'one', controller: true } } } }
    await markPodRow('ctl', { backend: 'one', controller: true })
    expect(doc.writes).toBe(0)
  })
})
