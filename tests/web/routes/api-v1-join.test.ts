/**
 * Whose turn a message may be sent into (api-v1-join.ts openJoin, offerJoin). A joined message is sent
 * and kept under the turn's own source, so only a turn the person started opens: his words in a turn a
 * session, a script or a test run started would be recorded as an agent's (2026-12-25). The primary asks
 * here for a replica's join too (offerJoinToRunningTurn), and a null there answers `turn_active`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-apiv1-join'))
vi.mock('../../../src/core/chat-history.js', () => ({ addUserMessage: vi.fn(async () => undefined) }))

import { closeJoin, offerJoin, openJoin, PERSON_TURN_SOURCE } from '../../../src/web/routes/api-v1-join.js'

const offer = vi.fn((_text: string, _id: string, written: () => void) => { written(); return Promise.resolve() })

function turnOf(source: string): void {
  openJoin({
    agentId: 'general', conversationId: 'conv-1', turnId: 'turn-1', laneSessionId: 'lane-1',
    joiner: { offer } as unknown as Parameters<typeof openJoin>[0]['joiner'], rows: [], source,
  })
}
const join = () => offerJoin('general', 'conv-1', 'turn-1', 'and check the logs', 'qm-1')

afterEach(() => { closeJoin('conv-1', 'turn-1'); offer.mockClear() })

describe('whose turn takes a joined message', () => {
  it('a turn the person started takes it', async () => {
    turnOf(PERSON_TURN_SOURCE)
    const taken = join()
    expect(taken).toMatchObject({ turnId: 'turn-1', laneSessionId: 'lane-1', joined: true })
    await taken!.sent
    expect(offer).toHaveBeenCalledTimes(1)
  })

  it.each(['api-agent', 'test-run', 'browser-automation', 'automation:nightly', 'cloud-fallback'])('a turn of %s takes none', (source) => {
    turnOf(source)
    expect(join()).toBeNull()
    expect(offer).not.toHaveBeenCalled()
  })

  it('a turn that ended takes none', () => {
    turnOf(PERSON_TURN_SOURCE)
    closeJoin('conv-1', 'turn-1')
    expect(join()).toBeNull()
  })
})
