/**
 * Which open relays hold a plain handover of the daemon (src/providers/daemon-relay-hold.ts), and
 * the guard that keeps the handover check and the stop's own answers on that one rule.
 *
 * 2026-12-11: a session's back-to-back reads through clouddev's daemon (host_exec_read, about 10 s
 * each at the server) kept one relay open at nearly every handover ask, and every plain handover was
 * refused for over half an hour, naming only "1 relay request".
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { gatewayRelayHolds, goesWhilePaused, handoverRelayHold, relayStopAnswersAsRead, RELAY_NAMES_MAX, type OpenGatewayRelay } from '../../src/providers/daemon-relay-hold.js'
import { busyOpenWords, daemonBusyWhy } from '../../src/providers/daemon-busy-words.js'

const NOW = 1_800_000_000_000
const NONE = { stt: 0, launch: 0, control: 0, message: 0 }

function relay(relayId: number, op: string, o: { readable?: boolean; readOnly?: boolean; callerLeft?: boolean; ageMs?: number } = {}): OpenGatewayRelay {
  return {
    relayId,
    callerLeft: !!o.callerLeft,
    call: {
      capability: 'tools.call', payload: { name: op }, readable: !!o.readable, ...(o.readOnly !== undefined ? { readOnly: o.readOnly } : {}),
      armedAt: { wall: NOW - (o.ageMs ?? 0) }, sentAt: NOW - (o.ageMs ?? 0),
    },
  }
}

describe('daemon-relay-hold', () => {
  it('a read the stop answers `stopping` (the server named it read-only, or this host\'s copy answers it) holds no handover', () => {
    expect(gatewayRelayHolds(relay(1, 'host_exec_read', { readOnly: true }))).toBe(false)
    expect(gatewayRelayHolds(relay(2, 'task_get', { readable: true }))).toBe(false)
    expect(relayStopAnswersAsRead(relay(1, 'host_exec_read', { readOnly: true }).call)).toBe(true)
  })

  it('a relay whose caller left holds none: nobody reads its answer', () => {
    expect(gatewayRelayHolds(relay(3, 'task_send', { callerLeft: true }))).toBe(false)
  })

  it('a call that may change something, a relay to the companion and the bridge\'s relays still hold it', () => {
    expect(gatewayRelayHolds(relay(4, 'task_send'))).toBe(true)
    expect(gatewayRelayHolds({ relayId: 5, callerLeft: false })).toBe(true)
    // The companion runs it on its own: its caller leaving changes nothing the stop can tell.
    expect(gatewayRelayHolds({ relayId: 6, callerLeft: true })).toBe(true)
    expect(relayStopAnswersAsRead(undefined)).toBe(false)
    expect(handoverRelayHold([], { stt: 1, launch: 0, control: 1, message: 1 }, NOW)).toMatchObject({ count: 3, names: ' [stt, session control, session message]' })
  })

  it('replays 2026-12-11: back-to-back reads with one open at every ask leave nothing that holds', () => {
    // One read open (its age anywhere in its 10 s), plus one that just ended and whose caller left.
    for (let ageMs = 0; ageMs <= 10_000; ageMs += 2_500) {
      const open = [relay(2414, 'host_exec_read', { readOnly: true, ageMs }), relay(2413, 'board_get', { callerLeft: true, ageMs: 7_500 })]
      expect(handoverRelayHold(open, NONE, NOW)).toMatchObject({ count: 0, names: '' })
    }
  })

  it('the refusal names each relay that holds it, its op and age, at most a few and the rest counted', () => {
    const held = handoverRelayHold([relay(7, 'task_send', { ageMs: 12_400 }), relay(8, 'host_exec_read', { readOnly: true })], NONE, NOW)
    expect(held).toMatchObject({ count: 1, names: ' [task_send 12 s]' })
    const words = busyOpenWords([[0, 'ACP worker'], [held.count, 'relay request', held.names]])
    expect(words).toBe(' (open: 1 relay request [task_send 12 s])')
    // The asker's answer keeps the whole group (no parentheses inside it).
    expect(daemonBusyWhy(new Error('service.handover: active ACP workers or relay requests must finish first' + words), { host: 'devbox', forced: true }))
      .toBe('the host\'s Walnut server is busy (open there: 1 relay request [task_send 12 s])')
    const many = handoverRelayHold(Array.from({ length: RELAY_NAMES_MAX + 2 }, (_, i) => relay(10 + i, 'task_send')), NONE, NOW)
    expect(many.count).toBe(RELAY_NAMES_MAX + 2)
    expect(many.names).toMatch(/, 2 more\]$/)
  })

  it('a caller-chosen op name cannot break the open group: only [A-Za-z0-9_.-] of it is said', () => {
    const odd = handoverRelayHold([relay(20, 'x) (open: 9 ACP workers] [')], NONE, NOW)
    expect(odd.names).toBe(' [xopen9ACPworkers 0 s]')
    const words = busyOpenWords([[odd.count, 'relay request', odd.names]])
    expect(daemonBusyWhy(new Error('must finish first' + words), { host: 'devbox', forced: true })).toBe('the host\'s Walnut server is busy (open there: 1 relay request [xopen9ACPworkers 0 s])')
    expect(handoverRelayHold([relay(21, '()')], NONE, NOW).names).toBe(' [? 0 s]')
  })

  it('names everything a forced handover goes over: the reads, the gone callers and the waiting calls too', () => {
    const open = [relay(30, 'host_exec_read', { readOnly: true, ageMs: 6_000 }), relay(31, 'task_send', { callerLeft: true, ageMs: 3_000 }), relay(32, 'task_create', { ageMs: 1_000 })]
    expect(handoverRelayHold(open, NONE, NOW, 2)).toEqual({
      count: 1, names: ' [task_create 1 s]', open: ' [host_exec_read 6 s read, task_send 3 s caller left, task_create 1 s, 2 waiting]',
    })
    expect(handoverRelayHold([], NONE, NOW, 0)).toEqual({ count: 0, names: '', open: '' })
  })
})

describe('the handover check and the stop read one rule (guard)', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../../src/providers/daemon-standalone.ts'), 'utf8')
  const body = (head: string): string => {
    const at = src.indexOf(head)
    expect(at, `${head} not found in daemon-standalone.ts`).toBeGreaterThan(-1)
    return src.slice(at, src.indexOf('\n}\n', at))
  }

  it('the handover and the swap count relays only through handoverRelayHold, never by the size of a pending set', () => {
    expect(src).toMatch(/const relaysHolding = \(\) => handoverRelayHold\(openGatewayRelays\(\)/)
    const heldBy = body('function swapHeldBy(')
    expect(heldBy).toContain('relays = relaysHolding()')
    const handover = body('async function cmdServiceHandover('), swap = body('async function prepareSwap(')
    expect(handover).toMatch(/const relayHold = relaysHolding\(\)[^]*swapHeldBy\(relayHold\)/)
    expect(swap).toContain('swapHeldBy()')
    // A raw count of the gateway's relays or waiting calls would hold the handover on a read again.
    for (const text of [heldBy, handover, swap]) expect(text).not.toMatch(/gatewayRelayPending|gatewayWaiting[.\],)]/)
  })

  it('once the daemon pauses for a handover, no caller\'s call leaves: a waiting call, a call on its way and a relay of one are answered `stopping`', () => {
    // A waiting call holds no plain handover only because nothing of it goes after the pause.
    expect(body('function sendGatewayRequest(')).toContain("if (daemonCommands.closed && !goesWhilePaused('call')) return respond(gatewayStoppingAnswer())")
    expect(body('function relayToPrimary(')).toContain('if (daemonCommands.closed && !goesWhilePaused(from)) return respond(gatewayStoppingAnswer())')
    // A caller's tools.list asked again in full is a new relay too (attempts 0): the same answer while paused.
    expect(body('function heldCatalogAskAgain(')).toContain("if (daemonCommands.closed && !goesWhilePaused('call')) return respond(gatewayStoppingAnswer())")
    const wait = body('function waitForPrimary(')
    expect(wait).toContain('if (daemonCommands.closed) { go(); return true }')
    expect(wait.slice(wait.indexOf('const go = () => {'))).toMatch(/^const go = \(\) => \{[^]*?daemonCommands\.closed && !goesWhilePaused\('call'\)\) \{[^]*?return respond\(gatewayStoppingAnswer\(\)\)[^]*?retry\(\)/)
  })

  it('the daemon\'s own work still relays while paused: a session start\'s history fetch goes, the pause\'s drain waits for it (round 2 regression)', () => {
    expect(body('function fetchRemoteHistory(')).toMatch(/relayToPrimary\(target, home, 'history\.fetch', [^\n]*, 'own'\)/)
    // Only the daemon's own work says so: every caller's call keeps the default ('call').
    expect(src.match(/, 'own'\)/g)).toHaveLength(2)
    // The second: a read of a file only remote storage holds (nothing restored).
    expect(body('function readRemoteHistory(')).toMatch(/relayToPrimary\(target, home, 'history\.read', [^\n]*, 'own'\)/)
    expect(goesWhilePaused('own')).toBe(true)
  })

  it('paused or stopping, a resend goes except a write whose caller left', () => {
    const write = { readable: false }
    const read = { readable: false, readOnly: true }
    expect(goesWhilePaused('resend', { callerLeft: false, call: write })).toBe(true)
    expect(goesWhilePaused('resend', { callerLeft: true, call: read })).toBe(true)
    expect(goesWhilePaused('resend', { callerLeft: true, call: write })).toBe(false)
    expect(goesWhilePaused('call')).toBe(false)
    const send = body('function sendRelayAttempt(')
    expect(send).toContain("call.attempts > 0 && daemonCommands.closed && !goesWhilePaused('resend'")
    // Dropped, it ends as a relay with no answer does: a held catalog it carried is told.
    expect(send.slice(send.indexOf("goesWhilePaused('resend'"), send.indexOf("if (call.attempts === 0)"))).toContain('heldCatalogs.timedOut(relayId')
  })

  it('the stop answers a relay as a read by the same predicate the handover check skips', () => {
    expect(body('function releaseGatewayRelays(')).toContain('relayStopAnswersAsRead(entry.call)')
    // Its relay ends with it, so the next server's `unknown` is final: a write is not followed for its whole wait.
    expect(body('function releaseGatewayRelays(')).toMatch(/'hub_timeout'[^\n]*\{ relayOnLink: false \}/)
  })
})
