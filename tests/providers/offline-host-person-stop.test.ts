/**
 * A session a person stopped takes nothing on its host either (src/providers/offline-host-core.ts
 * heldForPerson, src/core/sessions/person-stop.ts): a host writes same-host messages into a session, and
 * resumes a stopped one, without asking the leader's queue, so the rule stands there too. The message is
 * left to the leader, whose queue holds it. Real files in a temp dir; the CLI write is a recorder.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { createOfflineHost, type HostSlice, type OfflineHostDeps } from '../../src/providers/offline-host-core.js'
import { createEnvelopeKit } from '../../src/core/peers/envelope-kit.js'
import { createSendRules } from '../../src/core/sessions/send-rules.js'

const HOME = '/fixture/walnut-home'
const A = 'aaaaaaaa-1111-4111-8111-111111111111'
const B = 'bbbbbbbb-2222-4222-8222-222222222222'
let dir = ''
let journal: { close(): void } | undefined

function hostWith(personStop: string | undefined) {
  const delivered: string[] = []
  const deps: OfflineHostDeps = {
    fs, path, dir, now: () => Date.parse('2026-12-27T12:00:00Z'), randomHex: (n) => randomBytes(n).toString('hex'),
    keyOf: (v) => createHash('sha1').update(v).digest('hex').slice(0, 12), kit: createEnvelopeKit(), rules: createSendRules(),
    log: () => {}, isLive: () => true, turnActive: () => false, pendingPrompt: () => null, streamOffset: () => undefined,
    deliver: async (_sid, text) => { delivered.push(text); return { ok: true } },
    onJournal: () => {}, serverAnswers: () => true,
  }
  const host = createOfflineHost(deps)
  journal = host.journal
  const slice = (stop: string | undefined): HostSlice => ({
    v: 1, home: HOME, hash: `h-${stop}`, asOf: Date.parse('2026-12-27T10:00:00Z'), host: 'devbox',
    sessions: [{ sid: A, taskId: 'mtaskaaa-0001', title: 'Leader' }, { sid: B, taskId: 'mtaskbbb-0002', title: 'Worker', ...(stop ? { personStop: stop } : {}) }],
    tasks: [
      { id: 'mtaskaaa-0001', title: 'Leader', phase: 'IN_PROGRESS', project: 'Acme' },
      { id: 'mtaskbbb-0002', title: 'Worker', phase: 'IN_PROGRESS', project: 'Acme', parent_task_id: 'mtaskaaa-0001' },
    ],
    requests: [],
  })
  host.configure(slice(personStop))
  const send = (text: string) => host.handleLocal(HOME, A, 'tools.call', { name: 'task_send', args: { to: 'mtaskbbb-0002', text } })
  return { delivered, send, configure: (stop: string | undefined) => host.configure(slice(stop)) }
}

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'person-stop-host-')) })
afterEach(() => { journal?.close(); fs.rmSync(dir, { recursive: true, force: true }) })

describe('a same-host message into a session a person stopped', () => {
  it('is left to the leader (whose queue holds it), nothing written into the CLI', async () => {
    const h = hostWith('stop-1')
    expect(await h.send('Carry on')).toBeNull()
    expect(h.delivered).toEqual([])
  })

  it('goes in once the stop is over, and into a session nobody stopped', async () => {
    const h = hostWith('stop-1')
    await h.send('Carry on')
    h.configure(undefined)
    expect((await h.send('Carry on now'))?.ok).toBe(true)
    expect(h.delivered).toHaveLength(1)
  })
})
