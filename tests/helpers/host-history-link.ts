/**
 * Both ends of a host's history reads in one test process: the leader's history route, and the
 * host's own routes (createHostSessionRoutes) joined by a caller that carries each call as JSON
 * with `linkMs` each way. The test file mocks the session tracker so that a read run under
 * `onHost` sees the host's own record (it names no host: it is that host).
 *
 * Every call is recorded (`sent`): what was asked, when, what the host answered (`kind`: same,
 * delta, full, ...) and how many bytes crossed back.
 */
import os from 'node:os'
import path from 'node:path'
import type { AsyncLocalStorage } from 'node:async_hooks'
import { createHostSessionRoutes } from '../../src/core/session-channel/host-routes.js'
import { StartBundles } from '../../src/core/session-channel/host-port.js'

export interface SentCall { sid: string; member: string; args: unknown[]; read?: { known?: string }; at: number; kind?: string; bytes?: number; answeredAt?: number }

export interface HostHistoryLink {
  /** Every call on the link, in the order asked. */
  sent: SentCall[]
  /** Host reads of the history (a page's next part and a cancel are parts of one read). */
  asks(): SentCall[]
  /** The leader's caller (setHostHistoryCaller). */
  call(host: string, body: { sid?: string; member: string; args: unknown[]; read?: { known?: string } }): Promise<unknown>
  /** Answers on their way back wait until the returned function is called. */
  holdAnswers(): () => void
  /** The next `n` host reads fail on the link (a drop under them). */
  failNext(n: number): void
  /** Until `n` host reads were asked (on the link, held or not). */
  untilAsked(n?: number): Promise<void>
  /** Forget what was sent and let answers through again. */
  reset(): void
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export function hostHistoryLink(o: { onHost: AsyncLocalStorage<true>; linkMs: number; name: string }): HostHistoryLink {
  const hostRoutes = createHostSessionRoutes({
    enabled: async () => true, runner: async () => ({}) as never, bundles: new StartBundles(), channel: () => null,
    emit: () => {}, enqueue: async () => {}, spillDir: path.join(os.tmpdir(), `${o.name}-prompts`),
    owns: async () => true,
  })
  const sent: SentCall[] = []
  let answersHeld: Promise<void> = Promise.resolve()
  let failReads = 0
  const asks = () => sent.filter((s) => s.member !== 'readNextPage' && s.member !== 'cancelRead')
  return {
    sent,
    asks,
    async call(_host, body) {
      const entry: SentCall = { sid: String(body.sid ?? ''), member: body.member, args: body.args, ...(body.read ? { read: body.read } : {}), at: Date.now() }
      sent.push(entry)
      await sleep(o.linkMs)
      const r = await o.onHost.run(true, () => hostRoutes.call('POST', '/host-api/sessions/call', JSON.parse(JSON.stringify(body))))
      await sleep(o.linkMs)
      await answersHeld
      entry.answeredAt = Date.now()
      if (failReads > 0 && body.member !== 'readNextPage' && body.member !== 'cancelRead') { failReads--; entry.kind = 'failed'; throw new Error('connection lost') }
      const wire = JSON.stringify(r.body)
      entry.bytes = wire.length
      const a = JSON.parse(wire) as { ok: boolean; value?: { k?: string }; error?: string }
      entry.kind = a.value?.k
      if (a.ok !== true) throw new Error(`${body.member}: ${a.error ?? 'refused'}`)
      return a.value
    },
    holdAnswers() {
      let release!: () => void
      answersHeld = new Promise<void>((r) => { release = r })
      return release
    },
    failNext(n) { failReads = n },
    async untilAsked(n = 1) {
      const until = Date.now() + 10_000
      while (asks().length < n) {
        if (Date.now() > until) throw new Error(`${asks().length} host read(s) asked after 10 s, not ${n}`)
        await sleep(5)
      }
    },
    reset() {
      sent.length = 0
      answersHeld = Promise.resolve()
      failReads = 0
    },
  }
}
