/**
 * A phone message sent after a stop that this host took while its server was away (daemon-bridge-relays.ts). The
 * server is back and has not heard of that stop yet: the message names one it does not know, which reads as a
 * message from before the latest stop, and it would refuse it for good. It is kept by its sender instead.
 */
import { expect, it } from 'vitest'
import { createDaemonBridgeRelays } from '../../src/providers/daemon-bridge-relays.js'

type Ws = { name: string }
const SID = '40000000-0000-4000-8000-0000000000c4'

it('a message that names a stop the server has not taken is given back as not stored; once it took it, the message goes up', () => {
  let pending: string | undefined = 'stop-2'
  const up: string[] = []; const back: Array<Record<string, unknown> | undefined> = []
  const r = createDaemonBridgeRelays<Ws>({
    gatewayClientHomes: new WeakMap<Ws, string>(), pickTrustedClient: () => ({ client: { name: 'server' }, quiet: 0, quietForMs: null }),
    noPrimaryError: () => 'no primary', answersForOtherWalnut: () => false, bridgeHomeOf: () => '', bridgeLinkFor: () => null, wsId: () => 1,
    stopNotTaken: (sid: string) => (sid === SID ? pending : undefined),
    setTimeout: (() => ({})) as unknown as typeof globalThis.setTimeout, clearTimeout: () => {}, logMsg: () => {}, sendOk: () => {},
    sendError: (_ws: Ws, _id: number, _error: string, data?: Record<string, unknown>) => { back.push(data) },
    sendEvent: (_ws: Ws, _ev: string, data: Record<string, unknown>) => { up.push(String(data.messageId)) }, sendFrame: () => {},
  } as never)
  const say = (messageId: string, stopFence: string | null) => r.cmdMessageRelay({ name: 'bridge' }, 1, { sessionId: SID, message: 'count the lamps', messageId, stopFence })
  say('qm-mobile-after', 'stop-2')
  expect([up, back]).toEqual([[], [{ errorKind: 'not_stored' }]])
  // One from before it, or that knows of none, is the server's to judge, as before.
  say('qm-mobile-before', 'stop-1'); say('qm-mobile-none', null)
  pending = undefined
  say('qm-mobile-after', 'stop-2')
  expect([up, back.length]).toEqual([['qm-mobile-before', 'qm-mobile-none', 'qm-mobile-after'], 1])
})
