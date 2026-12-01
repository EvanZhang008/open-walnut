/**
 * A host's link failing while this server stops is told as the stop, never as the host away
 * (src/core/hosts/host-exec-target.ts hostAwayError). 2026-11-30: at each deploy, every read of a
 * clouddev job in flight came back "Walnut lost clouddev while it answered" (503 host_offline),
 * 34 in a morning, though clouddev was up; told as `server_restarting`, the caller's daemon holds
 * a read for the next server (gateway-core.ts relayWaitsOutServerStop).
 *
 * The ratchet below keeps it one rule: every host_offline of src/core/hosts is made by
 * hostAwayError, so a new link failure cannot answer "host away" during a stop.
 */
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { markServerStopping, resetServerStopping, noteServerStopReason } from '../../../src/core/server-stopping.js'
import { hostAwayError, HostExecError } from '../../../src/core/hosts/host-exec-target.js'
import { ask } from '../../../src/core/hosts/host-exec.js'
import { linkFailureAnswerOf } from '../../../src/core/hosts/link-answer.js'

afterEach(() => resetServerStopping())

describe('hostAwayError', () => {
  it('is host_offline while the server runs, with its data', () => {
    const e = hostAwayError('Walnut lost clouddev while it answered (connection closed).', { nothingSent: true })
    expect(e).toBeInstanceOf(HostExecError)
    expect(e).toMatchObject({ status: 503, code: 'host_offline', data: { nothingSent: true } })
    expect(e.message).toBe('Walnut lost clouddev while it answered (connection closed).')
  })

  it('is server_restarting once the server began its stop, naming the deploy and keeping the cause', () => {
    markServerStopping()
    noteServerStopReason('deploy')
    const e = hostAwayError('Walnut lost clouddev while it answered (connection closed).', { callId: 'mc-1', mayHaveStarted: true })
    expect(e).toMatchObject({ status: 503, code: 'server_restarting', data: { callId: 'mc-1', mayHaveStarted: true } })
    expect(e.message).toContain('The Walnut server is restarting (a deploy)')
    expect(e.message).toContain('this says nothing about the host (Walnut lost clouddev while it answered (connection closed))')
    // A call that may have run is never told to ask again (its caller says to read it first).
    expect(e.message).not.toMatch(/ask again/i)
    expect(hostAwayError('Walnut cannot reach clouddev right now (no link). Nothing was sent there.', { nothingSent: true }).message).toMatch(/Nothing was sent to the host: ask again/)
  })

  it('ask(): a send that fails during the stop answers server_restarting, before it host_offline', async () => {
    const conn = { send: async () => { throw new Error('connection closed') } } as unknown as Parameters<typeof ask>[0]
    await expect(ask(conn, 'clouddev-test-host', 'exec.read', {}, 1_000)).rejects.toMatchObject({ code: 'host_offline' })
    markServerStopping()
    await expect(ask(conn, 'clouddev-test-host', 'exec.read', {}, 1_000)).rejects.toMatchObject({ code: 'server_restarting', status: 503 })
  })
})

describe('every host_offline of src/core/hosts is made by hostAwayError', () => {
  // The deadline refusals ("nothing ran, try again") are no lost link: the stop does not cause them.
  const DEADLINE_REFUSAL = /There was not time to start|answered too slowly/
  // A constructor's whole argument list, over lines, with calls nested two deep in it.
  const CTOR = /new HostExecError\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/g
  it('no other constructor names host_offline', () => {
    const dir = path.resolve(__dirname, '../../../src/core/hosts')
    const offenders: string[] = []
    let seen = 0
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.ts'))) {
      if (f === 'host-exec-target.ts') continue
      const src = fs.readFileSync(path.join(dir, f), 'utf8')
      for (const m of src.matchAll(CTOR)) {
        seen++
        if (m[0].includes("'host_offline'") && !DEADLINE_REFUSAL.test(m[0])) offenders.push(`${f}:${src.slice(0, m.index).split('\n').length}`)
      }
    }
    expect(seen, 'the pattern still finds the constructors').toBeGreaterThan(20)
    expect(offenders, 'use hostAwayError(message, data) so a stop is told as the stop').toEqual([])
  })

  it('the pattern catches a constructor written over several lines', () => {
    const src = "throw new HostExecError(\n  `Walnut lost ${await hostName(host)} (${String(err)})`,\n  503,\n  'host_offline',\n)"
    expect([...src.matchAll(CTOR)].map((m) => m[0].includes("'host_offline'"))).toEqual([true])
  })
})

describe('linkFailureAnswerOf during a stop', () => {
  it('says the host is not connected while the server runs', () => {
    expect(linkFailureAnswerOf('no-link').message).toMatch(/^The host is not connected right now/)
    expect(linkFailureAnswerOf('lost', 'POST')).toMatchObject({ status: 504, code: 'host_no_answer' })
  })

  it('says the server is restarting once it began its stop, with the same status and code', () => {
    markServerStopping()
    for (const [kind, method] of [['no-link', 'GET'], ['lost', 'GET'], ['no-answer', 'GET'], ['lost', 'POST']] as const) {
      const before = (() => { resetServerStopping(); return linkFailureAnswerOf(kind, method) })()
      markServerStopping()
      const a = linkFailureAnswerOf(kind, method)
      expect({ status: a.status, code: a.code }).toEqual({ status: before.status, code: before.code })
      expect(a.message).toMatch(/Walnut server is restarting/)
      expect(a.message).not.toMatch(/host is not connected|connection to the host dropped|host did not answer/)
    }
  })
})
