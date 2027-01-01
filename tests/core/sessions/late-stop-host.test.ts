/**
 * A press of Stop whose answer was lost, and new work given to the session from the phone before this
 * server reached the host again: the real coordinator (core/sessions/session-stop.ts) over the real stop
 * command of a host (tests/helpers/stop-host.ts). However often it was pressed before, and whether this
 * server was started again meanwhile, that work goes on; a press made after it ends it.
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionStopCoordinator, STOP_UNCLEAR, type SessionStopConnection } from '../../../src/core/sessions/session-stop.js'
import type { SessionRecord } from '../../../src/core/types.js'
import { NEW_PID, OLD_PID, SID, stopHost } from '../../helpers/stop-host.js'

const PERSON = { by: 'human', why: 'asked' } as const
const MIN = 60_000

let dir: string
/** This server's clock and the host's alike move on by `ms`. */
const later = (ms: number) => { vi.setSystemTime(Date.now() + ms) }
beforeEach(async () => { vi.useFakeTimers({ toFake: ['Date'] }); dir = await fs.mkdtemp(path.join(os.tmpdir(), 'walnut-late-stop-')) })
afterEach(async () => { vi.useRealTimers(); vi.restoreAllMocks(); await fs.rm(dir, { recursive: true, force: true }) })

async function machines() {
  const h = await stopHost(dir, true)
  h.runs(OLD_PID, { spawnTs: Date.now() - 10 * MIN })
  let row = { claudeSessionId: SID, taskId: 'orchard', process_status: 'running', pid: OLD_PID, host: 'devbox' } as SessionRecord
  const write = (u: Partial<SessionRecord>) => { row = JSON.parse(JSON.stringify({ ...row, ...u })) as SessionRecord; return structuredClone(row) }
  const link = { up: true, loseAnswer: false, hideStart: false }
  const sent: string[] = []
  const conn: SessionStopConnection = {
    connected: true,
    send: async (_command, args) => {
      if (!link.up) throw new Error('timed out after 10000 ms')
      sent.push(args.stopRequestId as string)
      const reply = { ...await h.stop(args.stopRequestId as string) }
      if (link.hideStart) delete reply.startedMsAgo
      if (link.loseAnswer) { Object.assign(link, { loseAnswer: false, up: false }); throw new Error('tunnel closed') }
      return reply
    },
  }
  const server = () => new SessionStopCoordinator({
    get: async () => structuredClone(row), save: async (_sid, u) => write(u),
    confirm: async (_sid, request, since) => row.stopRequest?.id === request.id && row.stopRequest.state === 'pending'
      ? write({ stopRequest: request, ...(since ?? (request.state === 'confirmed' ? { process_status: 'stopped' as const, pid: undefined } : {})) }) : null,
    pending: async () => (row.stopRequest?.state === 'pending' ? [structuredClone(row)] : []),
    park: async () => {}, connection: async () => conn, changed: () => {}, schedule: () => () => {},
  })
  return { h, link, sent, server, row: () => row, startsNew: () => h.runs(NEW_PID, { spawnTs: Date.now() }) }
}

/** `presses` of Stop: the first ends the old process, its answer lost; the others find no host. */
async function pressed(presses: number) {
  const m = await machines()
  let stops = m.server()
  m.link.loseAnswer = true
  for (let i = 0; i < presses; i++) { await stops.request(SID, PERSON); later(5_000) }
  expect(m.h.alive.has(OLD_PID)).toBe(false)
  expect(m.row().stopRequest?.state).toBe('pending')
  return { ...m, stops, restart: () => { stops = m.server(); return stops } }
}

describe('new work given after every press', () => {
  it.each([[1, false], [2, false], [3, false], [1, true], [2, true]])('%i press(es) before it, this server started again meanwhile: %s', async (presses, restarted) => {
    const m = await pressed(presses)
    later(10 * MIN)
    m.startsNew()
    later(10 * MIN)
    const stops = restarted ? m.restart() : m.stops
    m.link.up = true
    await stops.flush('devbox')
    expect(m.h.alive.has(NEW_PID)).toBe(true)
    expect(new Set(m.sent).size).toBe(1)
    expect(m.row()).toMatchObject({ process_status: 'running', pid: NEW_PID, stopRequest: { state: 'confirmed' } })
  })

  it('works on also when the second press\'s own stop lost its answer', async () => {
    const m = await pressed(1)
    later(MIN)
    m.startsNew()
    later(MIN)
    m.link.up = true
    // The press reaches the host: what works is stopped under a new id, and that answer is lost.
    const real = m.h.stop
    let n = 0
    m.h.stop = async (id, more) => { const r = await real(id, more); if (++n === 2) m.link.loseAnswer = true; return r }
    await m.stops.request(SID, PERSON)
    expect(m.h.alive.has(NEW_PID)).toBe(false)
    expect(m.row().stopRequest?.state).toBe('pending')
    later(MIN)
    const third = NEW_PID + 1
    m.h.runs(third, { spawnTs: Date.now() })
    later(MIN)
    m.link.up = true
    await m.restart().flush('devbox')
    expect(m.h.alive.has(third)).toBe(true)
    expect(m.row()).toMatchObject({ process_status: 'running', pid: third, stopRequest: { state: 'confirmed' } })
  })
})

describe('a press after the new work', () => {
  it.each([[false], [true]])('ends it once the host answers, this server started again meanwhile: %s', async (restarted) => {
    const m = await pressed(2)
    later(MIN)
    m.startsNew()
    later(MIN)
    await m.stops.request(SID, PERSON)
    expect(m.h.alive.has(NEW_PID)).toBe(true)
    later(MIN)
    m.link.up = true
    await (restarted ? m.restart() : m.stops).flush('devbox')
    expect(m.h.alive.has(NEW_PID)).toBe(false)
    expect(m.row()).toMatchObject({ process_status: 'stopped', stopRequest: { state: 'confirmed', ...PERSON } })
  })

  it('ends it at once while the host answers, however close the two were', async () => {
    const m = await pressed(1)
    m.startsNew()
    m.link.up = true
    expect(await m.stops.request(SID, PERSON)).toMatchObject({ state: 'confirmed' })
    expect(m.h.alive.has(NEW_PID)).toBe(false)
  })

  it.each([
    ['a second apart', false, 1_000],
    ['the host does not say since when it runs', true, 10 * MIN],
  ])('is never said to be done while which came first cannot be told (%s): the work goes on, the stop reads as not done', async (_name, hideStart, apart) => {
    const m = await pressed(1)
    later(MIN)
    m.startsNew()
    later(apart)
    await m.stops.request(SID, PERSON)
    later(MIN)
    Object.assign(m.link, { up: true, hideStart })
    await m.stops.flush('devbox')
    expect(m.h.alive.has(NEW_PID)).toBe(true)
    expect(m.row()).toMatchObject({ process_status: 'running', pid: NEW_PID, stopRequest: { state: 'failed', error: STOP_UNCLEAR, ...PERSON } })
    // Said again, it is about what works now.
    expect(await m.stops.request(SID, PERSON)).toMatchObject({ state: 'confirmed' })
    expect(m.h.alive.has(NEW_PID)).toBe(false)
  })
})

it('a plain double click is one stop: one signal, and the second press finds nothing at work', async () => {
  const m = await machines()
  const stops = m.server()
  await Promise.all([stops.request(SID, PERSON), stops.request(SID, PERSON)])
  expect(m.h.signals.filter(([, signal]) => signal === 'SIGINT')).toHaveLength(1)
  expect(m.row()).toMatchObject({ process_status: 'stopped', stopRequest: { state: 'confirmed' } })
})
