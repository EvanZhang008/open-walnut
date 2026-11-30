/**
 * The code gap on the server's read side (src/web/routes/plugin-runs-on-route.ts codeMissingOn): an
 * installed plugin's pick is refused for a machine whose replica said it does not hold the plugin's
 * code, and only then; a built-in plugin, an older replica that says nothing and a machine with no
 * report are never refused for it. The pick route asks it before anything is written (tests/e2e/plugin-jobs-routes.test.ts). Fake data only.
 */
import { describe, expect, it, vi } from 'vitest'
import { codeMissingRefusal } from '../../src/core/plugins/backend-placement.js'

const views: unknown[] = []
vi.mock('../../src/core/host-server/index.js', () => ({ peekHostServerViews: () => views }))
vi.mock('../../src/core/integration-registry.js', () => ({ registry: {} }))
vi.mock('../../src/core/integration-loader.js', () => ({ pluginBackendHandoverStrict: (_r: unknown, id: string) => id === 'acme-relay' }))

const replica = (hostKey: string, server: unknown) => ({ hostKey, phase: 'running', program: 'replica', lastReportAt: Date.now(), server })

describe('codeMissingOn', () => {
  it('true only for an installed plugin whose machine said it does not hold the code', async () => {
    const { codeMissingOn } = await import('../../src/web/routes/plugin-runs-on-route.js')
    views.length = 0
    views.push(replica('home-mac', { installedPlugins: [] }), replica('home-pc', { installedPlugins: ['acme-relay'] }), replica('old', { pluginBackends: {} }))
    expect(await codeMissingOn('acme-relay', 'home-mac')).toBe(true)
    expect(await codeMissingOn('acme-relay', 'home-pc')).toBe(false)
    // An older replica that does not say, and a machine with no view: unknown, so the pick is accepted as before.
    expect(await codeMissingOn('acme-relay', 'old')).toBe(false)
    expect(await codeMissingOn('acme-relay', 'nowhere')).toBe(false)
    // A built-in plugin ships in every build: it is never refused for its code.
    expect(await codeMissingOn('calendar', 'home-mac')).toBe(false)
  })
})

describe('the refusal', () => {
  it('names the machine, says nothing was copied and nothing was stopped', () => {
    expect(codeMissingRefusal('Acme Relay', 'Home Mac')).toBe('Acme Relay cannot run on Home Mac. Its code is not on Home Mac. Nothing was copied, and nothing was stopped.')
  })
})
