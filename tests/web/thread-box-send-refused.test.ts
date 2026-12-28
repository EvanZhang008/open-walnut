/**
 * A Follow up from one box of a thread card (threads_box_input) goes only to a server that says it
 * takes a box (/api/config sendCapabilities, web/src/utils/server-sends.ts), never by whether the
 * tab runs the server's own build: after a web deploy a shown tab keeps its old bundle for a while,
 * and its boxes must keep working. A refusal whose reason the page knows says it on the box's "Not
 * sent" line (thread-follow-up-send.ts FollowUpRefused): the server lacks the capability, or the
 * companion's 409 host_updating in its own words. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiGet = vi.fn()
vi.mock('@/api/client', () => ({ apiGet: (...a: unknown[]) => apiGet(...a) }))
const { FollowUpRefused, threadFollowUp } = await import('../../web/src/components/org/thread-follow-up-send')
const { SERVER_UPDATING, THREAD_BOX_CAP, _forgetServerSends, serverSays } = await import('../../web/src/utils/server-sends')
const { THREAD_BOX_CAP: SERVER_CAP, boxHopRefusal } = await import('../../src/core/org/box-ref')

const BOX = { re: 'tm-0a1b2c3d4e5f', at: '2026-12-07T09:01:00.000Z' }
type Opts = { threadId?: string; threadBox?: unknown; onRefused?: (reason: string) => void }

beforeEach(() => { _forgetServerSends(); apiGet.mockReset() })
afterEach(() => _forgetServerSends())

describe('a box send asks whether the server takes a box, never which build it is', () => {
  it('one name for the capability, on the server and the page', () => {
    expect(THREAD_BOX_CAP).toBe(SERVER_CAP)
  })
  it('a server that says thread-box-v1 gets the box, whatever build the tab runs', async () => {
    apiGet.mockResolvedValue({ sendCapabilities: ['thread-box-v1'], webAssets: { bundle: 'another-build' } })
    const send = vi.fn(async (_s: string, _t: string, _i?: unknown, _o?: Opts) => true)
    expect(await threadFollowUp(send, 'sess-garden')('th-0a1b2c3d4e5f', 'How deep?', undefined, BOX)).toBe(true)
    expect(send.mock.calls[0]![3]).toMatchObject({ threadId: 'th-0a1b2c3d4e5f', threadBox: BOX })
  })
  it('a server that does not say it (an older one): refused with why, nothing sent', async () => {
    apiGet.mockResolvedValueOnce({ webAssets: { bundle: 'b' } })
    expect(await serverSays(THREAD_BOX_CAP)).toBe(false)
    const send = vi.fn(async () => true)
    const sent = threadFollowUp(send, 'sess-garden')('th-0a1b2c3d4e5f', 'How deep?', undefined, BOX)
    await expect(sent).rejects.toBeInstanceOf(FollowUpRefused)
    await expect(sent).rejects.toThrow(SERVER_UPDATING)
    expect(send).not.toHaveBeenCalled()
  })
  // 2026-12-28: Walnut was down, and a reply from a box came back as "Try again in a minute."
  it('a server not asked since it came back: the send is kept at once, and asks before each try (kept-writes.test.ts)', async () => {
    const send = vi.fn(async () => true)
    expect(await threadFollowUp(send, 'sess-garden')('th-0a1b2c3d4e5f', 'How deep?', undefined, BOX)).toBe(true)
    expect(send).toHaveBeenCalled()
    expect(apiGet).not.toHaveBeenCalled()
  })
  it('a card-level Follow up (no box) never asks and never waits on it', async () => {
    const send = vi.fn(async () => true)
    expect(await threadFollowUp(send, 'sess-garden')('th-0a1b2c3d4e5f', 'And the basil?')).toBe(true)
    expect(apiGet).not.toHaveBeenCalled()
  })
})

describe('the "Not sent" line says why when the page knows it', () => {
  it('the companion\'s 409 host_updating: its own words reach the line', async () => {
    apiGet.mockResolvedValue({ sendCapabilities: ['thread-box-v1'] })
    const why = boxHopRefusal('Garden box')
    expect(why).toBe('Not sent: Garden box is updating Walnut. Try again in a minute.')
    const send = vi.fn(async (_s: string, _t: string, _i?: unknown, o?: Opts) => { o?.onRefused?.(why); return false })
    await expect(threadFollowUp(send, 'sess-garden')('th-0a1b2c3d4e5f', 'How deep?', undefined, BOX)).rejects.toThrow(why)
  })
  it('a failure with no reason of its kind (a dropped link): false, the line\'s plain words', async () => {
    apiGet.mockResolvedValue({ sendCapabilities: ['thread-box-v1'] })
    const send = vi.fn(async (_s: string, _t: string, _i?: unknown, o?: Opts) => { o?.onRefused?.('Connection refused.'); return false })
    expect(await threadFollowUp(send, 'sess-garden')('th-0a1b2c3d4e5f', 'How deep?', undefined, BOX)).toBe(false)
  })
})

// Review round 2 (item 5): after his words from a box, the focus goes to his new box's field only.
describe('the field that takes the focus after a send from a box', () => {
  it('his new question\'s box once drawn; before it is drawn none, never the other box\'s field', async () => {
    const { fieldAfterWords } = await import('../../web/src/components/org/ack-stay-focus')
    const before = new Set(['tm-aaaaaaaaaaa1', 'tm-bbbbbbbbbbb2'])
    const key = (f: string) => f
    // A greyed: only B is live, the new box not drawn yet (a slow answer): nothing, never B.
    expect(fieldAfterWords(['tm-bbbbbbbbbbb2'], key, before, 'tm-aaaaaaaaaaa1')).toBeNull()
    // Drawn (first with the page's own id, then the server's): that one.
    expect(fieldAfterWords(['tm-bbbbbbbbbbb2', 'local-1796600000000'], key, before, 'tm-aaaaaaaaaaa1')).toBe('local-1796600000000')
    expect(fieldAfterWords(['tm-bbbbbbbbbbb2', 'tm-ccccccccccc3'], key, before, 'tm-aaaaaaaaaaa1')).toBe('tm-ccccccccccc3')
    // His words joined the waiting question of the box he typed in (no new box): it keeps the focus.
    expect(fieldAfterWords(['tm-bbbbbbbbbbb2', 'tm-aaaaaaaaaaa1'], key, before, 'tm-aaaaaaaaaaa1')).toBe('tm-aaaaaaaaaaa1')
    // His words from A joined his question still waiting in B (A greyed, no new box): B, the box they went into (2026-12-13).
    expect(fieldAfterWords(['tm-bbbbbbbbbbb2'], key, before, 'tm-aaaaaaaaaaa1', (f) => f === 'tm-bbbbbbbbbbb2')).toBe('tm-bbbbbbbbbbb2')
  })
})
