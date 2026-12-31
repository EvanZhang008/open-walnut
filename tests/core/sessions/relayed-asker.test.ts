/**
 * Whose words a relay's text says they are (src/core/sessions/relayed-asker.ts), in every shape the
 * companion gives it: pictures named in front, the voice hint, a stand-in named beside it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { asRelayedStandIn, relayedByPerson, relayedSourceOf, standInOfWire, standInWire } from '../../../src/core/sessions/relayed-asker.js'
import { frameStartText } from '../../../src/core/sessions/send-frame.js'
import { withImagePaths } from '../../../src/core/sessions/cloud-images.js'
import { applyVoiceReply } from '../../../src/core/sessions/voice-reply.js'
import { withTestRun } from '../../../src/core/test-run.js'

afterEach(() => { vi.unstubAllEnvs() })
const framed = frameStartText('water the beds', { source: 'automation:garden script' })

describe('relayed words', () => {
  it.each([
    ['as they are', (t: string) => t],
    ['with pictures', (t: string) => withImagePaths(t, ['/tmp/bed.png', '/tmp/shed.png'])],
    ['spoken', applyVoiceReply],
    ['spoken, with pictures', (t: string) => withImagePaths(applyVoiceReply(t), ['/tmp/bed.png'])],
  ])('%s: typed ones are his, framed ones never', (_how, shape) => {
    expect(relayedByPerson(shape('water the beds'), undefined)).toBe(true)
    expect(relayedByPerson(shape('water the beds'), true)).toBe(true)
    expect(relayedByPerson(shape(framed), undefined)).toBe(false)
    expect(relayedSourceOf('mobile', shape(framed), undefined)).toBe('api-agent')
  })

  it('a stand-in crosses by name, only while its request is open, and only where the switch is on', async () => {
    expect(standInWire()).toEqual({})
    const wire = withTestRun('garden-check', () => standInWire())
    expect(wire).toEqual({ standIn: { testRun: 'garden-check' } })
    expect(standInOfWire(JSON.parse(JSON.stringify(wire)))).toEqual(wire)
    expect(standInOfWire({ standIn: { testRun: 7, automated: 'sure' } })).toEqual({})
    const his = () => asRelayedStandIn(wire, async () => relayedByPerson('water the beds', true))
    vi.stubEnv('WALNUT_TEST_RUN_MARK', '0')
    expect(await his()).toBe(true)
    vi.stubEnv('WALNUT_TEST_RUN_MARK', '1')
    expect(await his()).toBe(false)
    expect(relayedByPerson('water the beds', true)).toBe(true)
  })
})
