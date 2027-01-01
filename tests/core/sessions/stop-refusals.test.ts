/**
 * A host that refuses a stop answers it: the stop fails with the host's reason at that answer, the
 * session takes messages as before, and nothing asks again (src/core/sessions/stop-refusals.ts).
 *
 * 2026-12-22: a person terminated a session on a dev host; the host answered `not_owned:
 * not_this_server`; the page said "Stop pending host confirmation" and the next message failed with
 * "Session stop is awaiting host confirmation" for six minutes, while the session ran on.
 *
 * The first test reads the stop command's own source, so an answer added there without a place in
 * the table fails here by name.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-stop-refusals'))

import { STOP_ERRORS, STOP_REFUSALS, STOP_REFUSED_LEAVES, stopRefusalOf } from '../../../src/core/sessions/stop-refusals.js'
import { SessionStopCoordinator, type SessionStopDeps } from '../../../src/core/sessions/session-stop.js'
import type { SessionRecord } from '../../../src/core/types.js'
import { log } from '../../../src/logging/index.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const STOP_FILES = ['src/providers/daemon-session-stop.ts', 'src/providers/daemon-session-owner.ts', 'src/providers/engine-direct.ts']

interface Answers { refusals: Set<string>; errors: Set<string>; unread: string[] }

/** Every refusal and every error the stop command's source can answer. */
function answersIn(file: string, text: string): Answers {
  const src = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const out: Answers = { refusals: new Set(), errors: new Set(), unread: [] }
  const consts = new Map<string, ts.Expression>()
  const walk = (n: ts.Node, visit: (n: ts.Node) => void): void => { visit(n); n.forEachChild((c) => walk(c, visit)) }
  walk(src, (n) => { if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) consts.set(n.name.text, n.initializer) })
  /** The strings an expression can be; null for one only known at run time. */
  const strings = (e: ts.Expression): Array<string | null> => {
    if (ts.isStringLiteralLike(e)) return [e.text]
    if (ts.isTemplateExpression(e)) return [e.head.text]
    if (ts.isConditionalExpression(e)) return [...strings(e.whenTrue), ...strings(e.whenFalse)]
    if (ts.isParenthesizedExpression(e)) return strings(e.expression)
    if (ts.isIdentifier(e) && consts.has(e.text)) return strings(consts.get(e.text)!)
    return [null]
  }
  const at = (n: ts.Node): string => `${file}:${src.getLineAndCharacterOfPosition(n.getStart()).line + 1}`
  walk(src, (n) => {
    if (ts.isObjectLiteralExpression(n)) {
      const prop = (name: string): ts.Expression | null => {
        for (const p of n.properties) {
          if (ts.isPropertyAssignment(p) && p.name.getText() === name) return p.initializer
          if (ts.isShorthandPropertyAssignment(p) && p.name.text === name) return p.name
        }
        return null
      }
      // An engine's stop hands its error on as a value (engine-direct.ts): `{ ok: false, error: 'stop: ...' }`.
      const failed = prop('ok')?.kind === ts.SyntaxKind.FalseKeyword ? prop('error') : null
      if (failed) for (const s of strings(failed)) if (s?.startsWith('stop: ')) out.errors.add(s)
      // The other answers of that file are a delivery's.
      if (file.endsWith('/engine-direct.ts')) return
      const reason = prop('reason')
      const done = prop('stopped')?.kind === ts.SyntaxKind.TrueKeyword || prop('noop')?.kind === ts.SyntaxKind.TrueKeyword
      if (!reason || done) return
      const reasons = strings(reason)
      // A log line's `reason: cmd.reason`: the asker's own word, no answer.
      if (reason.getText() === 'cmd.reason' || reason.kind === ts.SyntaxKind.StringKeyword) return
      const detail = prop('detail')
      for (const r of reasons) for (const d of detail ? strings(detail) : ['']) {
        if (r === null) out.unread.push(at(n))
        // Free text (a protection's source, a bad field): the reason alone must be in the table.
        else out.refusals.add(d ? `${r}/${d}` : r)
      }
      return
    }
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
      const text = n.expression.text === 'sendError' ? n.arguments[2] : n.expression.text === 'reply' ? n.arguments[0] : undefined
      if (!text) return
      // `stop: ${...}` with nothing of its own is the system's error only: words of ours in there would be asked again for good.
      if (ts.isTemplateExpression(text) && text.head.text === 'stop: ' && !text.templateSpans.every((s) => /^(String\(error\)|\(error as Error\)\.message)$/.test(s.expression.getText()))) out.unread.push(at(n))
      // `sendError(ws, id, error, extra)` hands on what `reply(...)` was given, read where it was given.
      for (const s of strings(text)) if (s !== null) out.errors.add(s); else if (text.getText() !== 'error') out.unread.push(at(n))
    }
  })
  return out
}

const inTable = (key: string): boolean => key in STOP_REFUSALS || key.split('/')[0]! in STOP_REFUSALS

describe('every answer of the stop command is in the table', () => {
  const found = STOP_FILES.map((f) => answersIn(f, readFileSync(path.join(ROOT, f), 'utf8')))
  const refusals = new Set(found.flatMap((f) => [...f.refusals]))
  const errors = new Set(found.flatMap((f) => [...f.errors]))

  it('reads the real answers from the source', () => {
    expect(found.flatMap((f) => f.unread)).toEqual([])
    for (const known of ['not_owned/not_this_server', 'not_owned/other_walnut', 'not_owned/not_journaled', 'cron_supervised', 'recent_output', 'not_running']) {
      expect(refusals, `${known} not found: the reader no longer reads the source`).toContain(known)
    }
    expect(errors).toContain('stop: process identity changed; no further signals sent')
    expect(errors).toContain('stop: process did not exit after SIGTERM; automatic recovery remains disabled')
  })

  it('names every refusal (add a new one to STOP_REFUSALS with words a person can read)', () => {
    expect([...refusals].filter((r) => !inTable(r))).toEqual([])
  })

  it('says of every error whether it is asked again (add a new one to STOP_ERRORS)', () => {
    expect([...errors].filter((e) => !(e in STOP_ERRORS))).toEqual([])
  })

  it('has no entry the source no longer answers', () => {
    const live = (key: string): boolean => refusals.has(key) || [...refusals].some((r) => r.startsWith(`${key}/`))
    expect(Object.keys(STOP_REFUSALS).filter((k) => !live(k))).toEqual([])
    expect(Object.keys(STOP_ERRORS).filter((e) => !errors.has(e))).toEqual([])
  })

  it('catches a new answer that is not in the table', () => {
    const planted = answersIn('planted.ts', `
      function stop() {
        if (a) return { reason: 'not_owned', detail: b ? 'lease_expired' : 'other_walnut' }
        if (c) return sendOk(ws, id, { stopped: false, reason: 'frozen' })
        return sendError(ws, id, 'stop: disk is full')
      }`)
    expect([...planted.refusals].filter((r) => !inTable(r))).toEqual(['not_owned/lease_expired', 'frozen'])
    expect([...planted.errors].filter((e) => !(e in STOP_ERRORS))).toEqual(['stop: disk is full'])
  })

  it('never skips an answer it cannot read', () => {
    const planted = answersIn('planted.ts', `
      if (a) return { stopped: false, reason: REASONS.frozen }
      if (b) return sendError(ws, id, whyNot(sid))
      reply(\`stop: \${why}\`)`)
    expect(planted.unread).toEqual(['planted.ts:2', 'planted.ts:3', 'planted.ts:4'])
  })
})

// ── What a person sees after each answer ──

const SID = 'sid-refused'

function harness(reply: Record<string, unknown>, over: Partial<SessionRecord> = {}) {
  let record = { claudeSessionId: SID, host: 'devbox', process_status: 'running', ...over } as SessionRecord
  const scheduled: number[] = []
  const fns: Array<() => void> = []
  const send = vi.fn(async () => ask.reply)
  const unpark = vi.fn(async () => {})
  const ask = { reply }
  const deps: SessionStopDeps = {
    get: async () => record,
    save: async (_sid, updates) => (record = { ...record, ...updates } as SessionRecord),
    confirm: async (_sid, request) => (record = { ...record, stopRequest: request } as SessionRecord),
    pending: async () => [record],
    park: async () => ['qm-waiting'],
    unpark,
    connection: async () => ({ connected: true, hasCapability: () => true, send }),
    changed: () => {},
    schedule: (fn, ms) => { scheduled.push(ms); fns.push(fn); return () => {} },
  }
  return { stops: new SessionStopCoordinator(deps), ask, send, unpark, scheduled, fns, record: () => record }
}

beforeEach(() => { vi.spyOn(log.session, 'warn').mockImplementation((() => {}) as never) })
afterEach(() => { vi.restoreAllMocks() })

const REFUSED: Array<[string, Record<string, unknown>]> = [
  ...Object.keys(STOP_REFUSALS).map((key): [string, Record<string, unknown>] => {
    const [reason, detail] = key.split('/')
    return [key, { ok: true, stopped: false, reason, ...(detail ? { detail } : {}) }]
  }),
  ['a reason of a newer host', { ok: true, stopped: false, reason: 'lease_expired', detail: 'two owners' }],
  ...Object.entries(STOP_ERRORS).filter(([, v]) => v === 'refused').map(([error]): [string, Record<string, unknown>] => [error, { ok: false, error }]),
  ['an identity no later ask can prove', { ok: false, error: 'stop: process identity is unknown; refusing to signal', code: 'IDENTITY_UNKNOWN' }],
]

describe('a refused stop holds nothing', () => {
  it.each(REFUSED)('%s: fails at once with the reason, and the next message goes', async (_name, reply) => {
    const h = harness(reply)
    const request = await h.stops.request(SID)
    expect(request).toMatchObject({ state: 'failed', refused: true })
    expect(request.error).toMatch(/^Not stopped: /)
    expect(request.error).toContain(STOP_REFUSED_LEAVES)
    expect(h.record().process_status).toBe('running')
    expect(h.scheduled, 'a refusal is not asked again').toEqual([])
    expect(h.unpark).toHaveBeenCalledWith(SID, request.requestedAt, request.id, { ids: ['qm-waiting'], from: null })
    const sent = vi.fn(async () => 'delivered')
    await expect(h.stops.dispatch(SID, await h.stops.fence(SID), sent)).resolves.toBe('delivered')
    // The person may ask again: a new stop, sent to the host.
    const again = await h.stops.request(SID)
    expect(again.id).not.toBe(request.id)
    expect(h.send).toHaveBeenCalledTimes(2)
  })

  it.each(Object.entries(STOP_ERRORS).filter(([, v]) => v === 'again').map(([e]) => [e]))('%s: may still finish, so it stays pending and is sent again', async (error) => {
    const h = harness({ ok: false, error })
    const request = await h.stops.request(SID)
    expect(request).toMatchObject({ state: 'pending' })
    expect(request.refused).toBeUndefined()
    expect(h.scheduled).toHaveLength(1)
    await expect(h.stops.fence(SID)).rejects.toThrow('awaiting host confirmation')
  })

  it('a refusal on a later ask puts back the rows the first ask took out of the line', async () => {
    const h = harness({ ok: false, error: 'stop: process liveness is unknown; refusing to signal' })
    const request = await h.stops.request(SID)
    expect(h.unpark).not.toHaveBeenCalled()
    h.ask.reply = { ok: true, stopped: false, reason: 'not_owned', detail: 'not_this_server' }
    h.fns[0]!()
    await vi.waitFor(() => expect(h.record().stopRequest).toMatchObject({ id: request.id, state: 'failed', refused: true }))
    expect(h.unpark).toHaveBeenCalledWith(SID, request.requestedAt, request.id, { ids: ['qm-waiting', 'qm-waiting'], from: null })
  })

  it('an identity refusal says recovery is off, as the host turned it off before it met it', () => {
    expect(stopRefusalOf({ ok: false, error: 'stop: process identity is unknown; refusing to signal', code: 'IDENTITY_UNKNOWN' })).toContain('Automatic recovery of its scheduled jobs is now off')
  })

  it('a session lost long ago and back since: a refusal puts its rows back too', async () => {
    const h = harness({ ok: true, stopped: false, reason: 'not_owned', detail: 'other_walnut' }, {
      hostLost: { at: '2026-12-01T00:00:00.000Z', host: 'devbox', why: 'no route', endedAt: '2026-12-01T01:00:00.000Z' },
    })
    await h.stops.request(SID)
    expect(h.unpark).toHaveBeenCalledTimes(1)
  })

  it('a lost session whose host comes back and says no: the stop ends, what was set aside stays aside', async () => {
    const h = harness({ ok: true, stopped: false, reason: 'not_owned', detail: 'other_walnut' }, {
      hostLost: { at: '2026-12-22T00:00:00.000Z', host: 'devbox', why: 'no route' },
      stopRequest: { id: 'stop-1', requestedAt: '2026-12-22T00:00:00.000Z', state: 'pending' },
    })
    await h.stops.flush('devbox')
    expect(h.record().stopRequest).toMatchObject({ id: 'stop-1', state: 'failed', refused: true })
    expect(h.unpark).not.toHaveBeenCalled()
  })

  it('a stop that worked, and an answer with no reason, are no refusals', () => {
    expect(stopRefusalOf({ ok: true, stopped: true })).toBeNull()
    expect(stopRefusalOf({ ok: true, stopped: true, noop: true, reason: 'not_running' })).toBeNull()
    expect(stopRefusalOf({ ok: true, stopped: false })).toBeNull()
    expect(stopRefusalOf({ ok: false, error: 'timeout' })).toBeNull()
  })
})
