/**
 * A terminal open the daemon never answered, on a link that went silent, is the host away
 * (503 host_offline), not Walnut's error (src/core/hosts/host-terminal.ts terminalOpenFailure).
 * 2026-12-03: clouddev's link went quiet for about 30 s, a terminal:open then timed out with a
 * plain Error and rang the Background errors alarm; the same terminal opened in 0.25 s later.
 */
import { describe, it, expect } from 'vitest'
import { createStreamEndpoint, StreamOpenTimeoutError } from '../../../src/lib/link-stream.js'
import { HostExecError } from '../../../src/core/hosts/host-exec-target.js'
import { terminalOpenFailure } from '../../../src/core/hosts/host-terminal.js'
import { rpcErrorLevel } from '../../../src/web/ws/rpc-error-level.js'

describe('a terminal open the host never answered', () => {
  it('times out with a StreamOpenTimeoutError, its words unchanged', async () => {
    const sent: Record<string, unknown>[] = []
    const ep = createStreamEndpoint({ send: (f) => { sent.push(f) }, openTimeoutMs: 30 })
    const err = await ep.openPty('true', { cols: 80, rows: 24 }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(StreamOpenTimeoutError)
    expect((err as Error).message).toMatch(/^no answer from the terminal on the host within 0s$/)
    expect(sent[0]).toMatchObject({ cmd: 'stream.open', to: 'pty' })
  })

  it('is the host away when the link is silent too: a warn, naming the host', async () => {
    let asked = 0
    const out = await terminalOpenFailure('clouddev', new StreamOpenTimeoutError('no answer from the terminal on the host within 10s'), {
      linkAnswers: async () => { asked++; return false },
    })
    expect(asked).toBe(1)
    expect(out).toBeInstanceOf(HostExecError)
    expect(out).toMatchObject({ status: 503, code: 'host_offline', data: { host: 'clouddev' } })
    expect((out as Error).message).toContain('stopped answering, so the terminal did not open')
    expect(rpcErrorLevel(out)).toBe('warn')
  })

  it('keeps its own error when the link answers: the daemon failed the stream itself', async () => {
    const timeout = new StreamOpenTimeoutError('no answer from the terminal on the host within 10s')
    expect(await terminalOpenFailure('clouddev', timeout, { linkAnswers: async () => true })).toBe(timeout)
    // A probe that fails says nothing about the link: the open's error stands.
    expect(await terminalOpenFailure('clouddev', timeout, { linkAnswers: async () => { throw new Error('probe broke') } })).toBe(timeout)
    expect(rpcErrorLevel(timeout)).toBe('error')
  })

  it('leaves any other failure as it was, without asking the link', async () => {
    const refused = new Error('the daemon refused the terminal: no pty')
    let asked = 0
    expect(await terminalOpenFailure('clouddev', refused, { linkAnswers: async () => { asked++; return false } })).toBe(refused)
    expect(asked).toBe(0)
  })
})
