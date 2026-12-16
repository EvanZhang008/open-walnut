/**
 * A session record recovered on a host replica is this host's own row (host = its key, judge 'host').
 *
 * 2026-12-16 review: once recovery read this machine by the host's own key it reached
 * importSessionRecord on a replica, which stamped no host: the row would read as the Mac's there
 * (readHostOf '__local__', rowOwnedHere false), and the own-row writer refuses such a row. The
 * import now takes the same born-judge rule as createSessionRecord, and recovery names this host.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../../helpers/mock-local-daemon-reader.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-recovery-replica', { CLOUD_MODE: false }))
vi.mock('../../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { CLAUDE_HOME, WALNUT_HOME } from '../../../src/constants.js'
import { _resetServerRoleForTesting } from '../../../src/core/server-role.js'
import * as sessionDb from '../../../src/core/session-db.js'
import * as tracker from '../../../src/core/session-tracker.js'
import { recoverSessionRecordFromJsonl, _resetSessionRecordRecoveryForTesting } from '../../../src/core/sessions/session-record-recovery.js'
import { rowOwnedHere } from '../../../src/core/sessions/session-row-owner.js'
import { encodeProjectPath } from '../../../src/core/session-file-reader.js'

const KEY = 'devbox'
const CWD = '/srv/fixture/marina'
const SID = '5d2f0c1e-0000-4000-8000-0000000000aa'

const line = (o: Record<string, unknown>) => JSON.stringify(o) + '\n'
const transcript = line({ type: 'user', uuid: 'u-1', timestamp: '2026-12-16T01:00:00.000Z', cwd: CWD, message: { role: 'user', content: 'Check the fixture build' } })
  + line({ type: 'assistant', uuid: 'a-1', timestamp: '2026-12-16T01:00:05.000Z', message: { role: 'assistant', id: 'm1', content: [{ type: 'text', text: 'x'.repeat(300) }] } })

beforeAll(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.rm(CLAUDE_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  for (const k of ['WALNUT_ROLE', 'WALNUT_PLACEMENT', 'WALNUT_HOST_SERVER']) delete process.env[k]
  _resetServerRoleForTesting()
  // The leader's copy arrives first, with nothing of this session.
  sessionDb.applySessionCopy({ rows: [{ claudeSessionId: 'leader-row', taskId: '', project: 'p', process_status: 'idle', mode: 'default', startedAt: 'x', lastActiveAt: 'x', messageCount: 0 } as never] })
  sessionDb.closeDb()
  tracker._resetSessionTrackerForTesting()
  process.env.WALNUT_ROLE = 'replica'
  process.env.WALNUT_HOST_KEY = KEY
  _resetServerRoleForTesting()
  sessionDb.allowOwnRowWrites(KEY)
  const dir = path.join(CLAUDE_HOME, 'projects', encodeProjectPath(CWD))
  await fsp.mkdir(dir, { recursive: true })
  await fsp.writeFile(path.join(dir, `${SID}.jsonl`), transcript)
})

afterAll(async () => {
  sessionDb.allowOwnRowWrites(null)
  sessionDb.closeDb()
  tracker._resetSessionTrackerForTesting()
  _resetSessionRecordRecoveryForTesting()
  for (const k of ['WALNUT_ROLE', 'WALNUT_HOST_KEY']) delete process.env[k]
  _resetServerRoleForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  await fsp.rm(CLAUDE_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('session record recovery on a host replica', () => {
  it('stores the recovered row as this host\'s own', async () => {
    const record = await recoverSessionRecordFromJsonl(SID)
    expect(record).not.toBeNull()
    const stored = await tracker.getSessionByClaudeId(SID)
    expect(stored).toMatchObject({ claudeSessionId: SID, host: KEY, judge: 'host', cwd: CWD })
    expect(rowOwnedHere(stored!, KEY)).toBe(true)
  })
})
