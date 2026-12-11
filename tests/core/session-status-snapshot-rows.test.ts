/**
 * getSessionStatusSnapshots (GET /api/sessions/status, the web list's refresh) reads only what a
 * status snapshot needs: the status columns and the few payload fields among them, never a whole
 * row. A busy session's row carries tens of KB of bookkeeping (2026-12-11: the 100 most recent rows
 * on the Mac came to 2.5 MB), and the list asked for 100 of them 17 times in the two minutes after
 * one wake.
 *
 * The snapshot must equal the one built from the whole record, for every field and payload shape.
 * toSessionStatusSnapshot is typed by STATUS_SNAPSHOT_FIELDS, so the type check refuses a read of
 * another field; the ratchet below also reads the builders' source for the same mistake.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-status-snapshot-rows'))

import { WALNUT_HOME } from '../../src/constants.js'
import { STATUS_SNAPSHOT_FIELDS, closeDb, getDb, rowToSession } from '../../src/core/session-db.js'
import {
  _resetSessionTrackerForTesting, createSessionRecord, getSessionByClaudeId, getSessionStatusSnapshots,
  toSessionStatusSnapshot, updateSessionRecord,
} from '../../src/core/session-tracker.js'
import { setSqliteCallObserver } from '../../src/lib/sqlite.js'

beforeEach(async () => {
  closeDb()
  _resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
})

const BOOKKEEPING = { version: 'v1', promptHash: 'h', lines: Array.from({ length: 2000 }, (_, i) => `line-${i}`) }

describe('session status snapshots', () => {
  it('equal the snapshot of the whole record, for a plain row and one with every status field set', async () => {
    await createSessionRecord('plain', '', 'p', '/w')
    await createSessionRecord('busy', 'task-1', 'p', '/w')
    await updateSessionRecord('busy', {
      process_status: 'running', activity: 'Running Bash', mode: 'plan', planCompleted: true, archived: true,
      errorMessage: 'it failed', provider: 'cli', engine: 'codex',
      pendingPermission: { requestId: 'r1', toolName: 'Bash' },
      // Bookkeeping the snapshot never reads: it must not reach JS.
      taskRoutingNoted: BOOKKEEPING,
    } as never)
    const snapshots = await getSessionStatusSnapshots(['plain', 'busy', 'missing'])
    expect(Object.keys(snapshots).sort()).toEqual(['busy', 'plain'])
    for (const id of ['plain', 'busy']) {
      const whole = await getSessionByClaudeId(id)
      expect(snapshots[id]).toEqual(toSessionStatusSnapshot(whole!))
    }
    expect(snapshots.busy).toMatchObject({ engine: 'codex', pendingPermissionTool: 'Bash', archived: true, planCompleted: true, mode: 'plan' })
  })

  it('equal it for every payload shape a row can hold', async () => {
    await createSessionRecord('e', '', 'p', '/w')
    const shapes = [null, '', 'not json', '[]', '7', '{"engine":null}', '{"engine":"nope"}', '{"pendingPermission":false}',
      '{"pendingPermission":{"requestId":"r","toolName":null}}', '{"engine":"codex","appliedAppendSystemPrompt":"text","profile":{"systemPrompt":"p"}}']
    for (const shape of shapes) {
      getDb()!.prepare('UPDATE sessions SET payload = ? WHERE claude_session_id = ?').run(shape, 'e')
      const whole = rowToSession(getDb()!.prepare('SELECT * FROM sessions WHERE claude_session_id = ?').get('e') as Record<string, unknown>)
      expect((await getSessionStatusSnapshots(['e'])).e, String(shape)).toEqual(toSessionStatusSnapshot(whole))
    }
  })

  it('read no whole row and no bookkeeping text', async () => {
    await createSessionRecord('busy', '', 'p', '/w')
    await updateSessionRecord('busy', { taskRoutingNoted: BOOKKEEPING } as never)
    const sqls: string[] = []
    setSqliteCallObserver({ begin: () => null, end: (source) => { sqls.push(source.replace(/\s+/g, ' ').trim()) } })
    try { await getSessionStatusSnapshots(['busy']) } finally { setSqliteCallObserver(null) }
    expect(sqls.filter((s) => /FROM sessions/.test(s))).toHaveLength(1)
    expect(sqls.filter((s) => s.startsWith('SELECT * FROM sessions'))).toEqual([])
  })

  it('STATUS_SNAPSHOT_FIELDS names every record field the snapshot builders read', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../src/core/session-tracker.ts'), 'utf8')
    const read = new Set<string>()
    for (const name of ['canonicalStatusProjection', 'normalizedStatusRevision', 'normalizedStatusUpdatedAt', 'toSessionStatusSnapshot']) {
      const start = src.indexOf(`function ${name}(`)
      expect(start, name).toBeGreaterThan(-1)
      const body = src.slice(start, src.indexOf('\n}\n', start))
      for (const m of body.matchAll(/\brecord\.(\w+)/g)) read.add(m[1])
    }
    expect(read.size).toBeGreaterThan(10)
    expect([...read].filter((f) => !(STATUS_SNAPSHOT_FIELDS as readonly string[]).includes(f))).toEqual([])
  })
})
