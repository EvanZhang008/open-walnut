/**
 * The rules of the companion as its own machine's Walnut server (src/core/leader/companion-own-server.ts)
 * and the reads it answers there (src/replica/companion-own-reads.ts). The walk of every op over a real
 * server is tests/e2e/companion-own-machine-ops-e2e.test.ts.
 */
import { describe, expect, it, vi } from 'vitest'
import type { NextFunction, Request, Response } from 'express'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-companion-own-server'))

import { answersAsOwnServer, isOwnServerOp, linkFailed, needsPrimaryOf, withoutKept, wroteNothing } from '../../../src/core/leader/companion-own-server.js'
import { ownMachineReadNeeds, ownMachineReads, ownMachineWriteTaken, type OwnMachineNeed } from '../../../src/replica/companion-own-reads.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import { runOnce } from '../../../src/ops/op-calls.js'
import { recordApplied } from '../../../src/core/offline-merge/ledger.js'
import { newCallId } from '../../../src/lib/op-call-id.js'
import { AWAY_OP_DECISIONS } from '../../../src/replica/away-op-decisions.js'

describe('what the companion takes for its own machine', () => {
  it('is every op a host answers itself, read from that table and from no list of its own', () => {
    for (const [op, d] of Object.entries(AWAY_OP_DECISIONS)) expect({ op, takes: isOwnServerOp(op) }).toEqual({ op, takes: d.answer === 'host' })
  })

  it('no server but the companion answers as one', async () => {
    expect(await answersAsOwnServer('__cloudbox__')).toBe(false)
    expect(await answersAsOwnServer('devbox')).toBe(false)
  })

  it('a refusal for want of the primary took nothing; any other outcome is the answer', () => {
    expect(needsPrimaryOf({ ok: false, code: 'needs_leader', message: 'This box keeps no copy of your memory yet; your Mac answers this.' })).toBe('This box keeps no copy of your memory yet; your Mac answers this.')
    // A failed link says nothing of a write, which may have gone out before it failed; a read did nothing, and is told what it needs.
    const failed = { ok: false, code: 'bridge_offline', message: 'No live bridge to the primary box.' }
    expect(needsPrimaryOf(failed)).toBeNull()
    expect(linkFailed(failed)).toBe(true)
    expect(needsPrimaryOf({ ...failed, notSent: true })).toMatch(/needs your Mac/)
    expect(needsPrimaryOf(failed, true)).toMatch(/needs your Mac/)
    expect(needsPrimaryOf(failed, true)).not.toMatch(/bridge/)
    expect(needsPrimaryOf({ ok: false, code: 'not_supported_cloud', message: 'Walnut API error (not_supported_cloud): Boards are written on the primary box' })).toMatch(/needs your Mac.*\(Boards are written/)
    for (const r of [{ ok: true }, { ok: false, code: 'not_found', message: 'x' }, { ok: false, message: 'x' }, { ok: false, code: 'needs_leader', message: 'x', lost: true }]) expect(needsPrimaryOf(r)).toBeNull()
  })
})

describe('whether a refused write wrote nothing', () => {
  const LEADER = { hostKey: 'local', home: WALNUT_HOME }
  const call = async (writes: string[], applied: string[] = [], outcome: 'applied' | 'refused' = 'applied') => {
    const id = newCallId()
    for (const w of applied) recordApplied({ ...LEADER, opId: `${id}-${w}` }, { outcome, source: 'http' })
    await runOnce(id, 'api', {}, undefined, async () => ({ ok: false, message: 'needs the Mac', retry: true }), Date.now, () => writes.map((w) => `${id}-${w}`))
    return wroteNothing(id)
  }

  it('is known of a call held under its id whose first write was refused, and of no other', async () => {
    expect(await call(['a'])).toBe(true)
    expect(await call([])).toBe(true)
    expect(await call(['a'], ['a'], 'refused')).toBe(true)
    // Its one write landed and a read after it was refused; it came to a second write; no id; an id nobody holds.
    expect(await call(['a'], ['a'])).toBe(false)
    expect(await call(['a', 'b'])).toBe(false)
    expect(await wroteNothing(undefined)).toBe(false)
    expect(await wroteNothing(newCallId())).toBe(false)
  })
})

describe('a task kept off the machine', () => {
  const kept = { tasks: new Set(['mquiet01-aaaa']), sessions: new Set(['11111111-2222-4333-8444-555555555555']) }

  it('its rows leave every list and every count, and the answer says nothing of it', () => {
    const answer = { count: 3, page: { total: 9 }, tasks: [{ id: 'mgarden1-bbbb', subtasks: [{ id: 'mquiet01-aaaa', title: 'Quiet' }] }, { id: 'mquiet01-aaaa' }, { id: 'mbeds001-cccc', note: 'see /tasks/mquiet01-aaaa' }] }
    const told = withoutKept(answer, kept)!
    // The very answer of a store that holds no such task: a search tells nobody that a hidden one has the word.
    expect(told).toEqual({ count: 1, page: { total: 9 }, tasks: [{ id: 'mgarden1-bbbb', subtasks: [] }] })
    expect(withoutKept({ results: [{ taskId: 'mquiet01-aaaa', snippet: 'tulips' }], queryTokens: ['tulips'] }, kept)).toEqual({ results: [], queryTokens: ['tulips'] })
  })

  it('an answer that is about it is not given at all, a session of it too', () => {
    expect(withoutKept({ content: 'Session 11111111-2222-4333-8444-555555555555 said so' }, kept)).toBeNull()
    expect(withoutKept({ byTask: { 'mquiet01-aaaa': 1 } }, kept)).toBeNull()
  })

  it('with nothing kept the answer is the very same', () => {
    const answer = { tasks: [{ id: 'mquiet01-aaaa' }] }
    expect(withoutKept(answer, { tasks: new Set(), sessions: new Set() })).toBe(answer)
  })
})

describe('the reads answered from the copies', () => {
  it('a path no row names is the primary\'s; the v1 and the web path of one route need the same', () => {
    for (const p of ['/tasks', '/v1/tasks', '/tasks/']) expect(ownMachineReadNeeds(p)).toEqual(['tasks'])
    expect(ownMachineReadNeeds('/v1/human-inbox/lt-1/body')).toEqual(['inbox'])
    // A list shows what it can; one session by its id, or all of a task's, needs every row.
    expect(ownMachineReadNeeds('/v1/sessions')).toEqual(['sessions'])
    for (const p of ['/v1/sessions/abc', '/v1/sessions/abc/transcript']) expect(ownMachineReadNeeds(p)).toEqual(['session-rows'])
    expect(ownMachineReadNeeds('/v1/tasks/mgarden1/sessions')).toEqual(['tasks', 'session-rows'])
    // The bare path of these is the companion's own: its sessions, its routines, its hosts.
    for (const p of ['/sessions', '/sessions/abc', '/routines', '/hosts', '/hosts/status', '/human-inbox', '/me', '/v1/sessions/recent', '/v1/hosts/pick']) expect({ p, needs: ownMachineReadNeeds(p) }).toEqual({ p, needs: null })
    for (const p of ['/config', '/me/open', '/browser/status', '/topics', '/tasks/meta/tag-display', '/tasks/mgarden1/agent-skills', '/devices', '/projects/Acme/unknown']) expect({ p, needs: ownMachineReadNeeds(p) }).toEqual({ p, needs: null })
  })

  it('a write is taken where another host\'s own server takes it, but for a session or a device of this companion\'s own', () => {
    for (const [m, p] of [['PATCH', '/api/v1/tasks/mgarden1'], ['PUT', '/api/focus/tasks/mgarden1/tier'], ['POST', '/api/v1/tasks/mgarden1/complete'], ['PUT', '/api/notes-v2/content/garden/beds.md'], ['POST', '/api/v1/tasks/mgarden1/start']] as const) expect({ p, taken: ownMachineWriteTaken(m, p) }).toEqual({ p, taken: true })
    for (const [m, p] of [['PUT', '/api/config'], ['POST', '/api/v1/sessions'], ['POST', '/api/devices'], ['DELETE', '/api/devices/phone'], ['DELETE', '/api/Devices/phone'], ['POST', '/api/V1/Sessions'], ['POST', '/api/sessions/quick-start'], ['DELETE', '/api/v1/tasks/mgarden1'], ['POST', '/api/plugins/seeds/run'], ['POST', '/api/anything/new']] as const) expect({ p, taken: ownMachineWriteTaken(m, p) }).toEqual({ p, taken: false })
  })

  async function ask(method: string, path: string, held: OwnMachineNeed[], mine = true): Promise<number | 'route'> {
    return new Promise((resolve, reject) => {
      let status = 200
      const res = { status: (n: number) => { status = n; return res }, set: () => res, json: () => resolve(status) }
      const mw = ownMachineReads({ from: async () => mine, held: async (n) => held.includes(n) })
      mw({ method, path } as Request, res as unknown as Response, ((err?: unknown) => (err ? reject(err as Error) : resolve('route'))) as NextFunction)
    })
  }

  it('reaches its route only with every copy it needs held; nobody else\'s read is looked at', async () => {
    expect(await ask('GET', '/v1/tasks/mgarden1/sessions', ['tasks', 'session-rows'])).toBe('route')
    expect(await ask('GET', '/v1/tasks/mgarden1/sessions', ['tasks', 'sessions'])).toBe(503)
    expect(await ask('GET', '/browser/status', ['tasks', 'sessions', 'config'])).toBe(503)
    expect(await ask('GET', '/browser/status', [], false)).toBe('route')
    // A write goes where another host's would (replica/route-table.ts), never to this companion's own settings; the one POST that only reads is judged as a read.
    expect(await ask('POST', '/v1/tasks', [])).toBe('route')
    expect(await ask('PUT', '/config', [])).toBe(503)
    expect(await ask('PUT', '/config', [], false)).toBe('route')
    expect(await ask('POST', '/tasks/start-check', ['tasks'])).toBe(503)
  })
})
