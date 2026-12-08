/**
 * An open the far side never answered says whether the link itself was quiet.
 * 2026-12-08 01:51Z: three hand-overs to a host took 11 to 19 s with "no answer from the follower
 * within 10s" and the logs could not tell a stalled transport from a silent far side. The words now
 * carry how long ago anything arrived on the link (daemon-connection.ts streamEndpoint wires it).
 */
import { describe, it, expect } from 'vitest'
import { createStreamEndpoint, heardNote, StreamOpenTimeoutError } from '../../src/lib/link-stream.js'

const open = (heardAgoMs?: () => number | null) =>
  createStreamEndpoint({ send: () => {}, openTimeoutMs: 20, ...(heardAgoMs ? { heardAgoMs } : {}) })
    .open('follower', { purpose: 'session-call' }).catch((e: unknown) => e)

describe('a stream open that timed out names the link', () => {
  it('says the link heard nothing when it had been quiet for seconds', async () => {
    const err = await open(() => 12_400)
    expect(err).toBeInstanceOf(StreamOpenTimeoutError)
    expect((err as Error).message).toBe('no answer from the follower within 0s; the link had heard nothing for 12s')
    expect((err as StreamOpenTimeoutError).heardAgoMs).toBe(12_400)
  })

  it('says the link was still hearing frames when the far side alone was silent', async () => {
    const err = await open(() => 400)
    expect((err as Error).message).toBe('no answer from the follower within 0s; the link was still hearing frames (last 0s ago)')
  })

  it('keeps its old words when the endpoint cannot tell, or the probe throws', async () => {
    expect(((await open()) as Error).message).toBe('no answer from the follower within 0s')
    expect(((await open(() => null)) as Error).message).toBe('no answer from the follower within 0s')
    expect(((await open(() => { throw new Error('probe broke') })) as Error).message).toBe('no answer from the follower within 0s')
    expect(heardNote(null)).toBe('')
  })

  it('keeps the prefix callers match on', async () => {
    expect(/^no answer from the /.test(((await open(() => 9000)) as Error).message)).toBe(true)
  })
})
