/** The name words use for a machine comes from the runner (its label), else the key (review round 4, Sol 3). */
import { afterEach, describe, expect, it } from 'vitest'
import { pluginBackendHostLabel, pluginBackendTooOldOn, setPluginBackendAnswers } from '../../../src/core/plugins/backend-elsewhere.js'

afterEach(() => setPluginBackendAnswers(null))

describe('words that name a machine', () => {
  it('uses the runner\'s label, and the key when there is no runner or no label', () => {
    expect(pluginBackendHostLabel('home-pc')).toBe('home-pc')
    setPluginBackendAnswers({ elsewhere: () => null, heldOn: () => null, labelOf: (k) => (k === 'k-8f3a' ? 'Home PC' : k), tooOldOn: (id) => (id === 'acme' ? 'k-8f3a' : null) })
    expect(pluginBackendHostLabel('k-8f3a')).toBe('Home PC')
    expect(pluginBackendHostLabel('other')).toBe('other')
    expect(pluginBackendTooOldOn('acme')).toBe('k-8f3a')
    expect(pluginBackendTooOldOn('mail')).toBeNull()
  })
})
