/**
 * A host replica reads the user's profile from its daemon's copy of the Mac's USER.md
 * (replica/host-copy-reads.ts hostCopyUserDoc), never its own data dir, which holds none.
 * 2026-12-10: a standing rule saved on the Mac reached no session its host judged: the host
 * worked out their instruction notices with no profile at all, so it never saw a change.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { createMockConstants } from '../../helpers/mock-constants.js'
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-user-profile-host-copy'))
vi.mock('../../../src/core/server-role.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/server-role.js')>()),
  isHostReplicaProgram: () => true,
}))
process.env.WALNUT_FLEET_PROMPT_REFRESH = '0'
import { WALNUT_HOME, USER_FILE } from '../../../src/constants.js'
import { addTask } from '../../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { buildSessionContext } from '../../../src/core/sessions/session-context.js'
import { instructionNoticeForSession } from '../../../src/core/sessions/instruction-notice.js'
import { _resetUserProfileForTesting, currentUserProfile, refreshUserProfile } from '../../../src/core/sessions/user-profile-context.js'
import { _resetHostCopyUserDocForTesting, installHostCopyReads } from '../../../src/replica/host-copy-reads.js'
import { resetCache } from '../../../src/core/session-message-queue.js'

const PREAMBLE = '---\nname: User Profile\ndescription: Who the user is.\n---\n'
const KEPT = `## Habits\n\n${Array.from({ length: 12 }, (_, i) => `- Habit ${i + 1}, the same in every version of the file.`).join('\n')}`
const RULE = '- Send each Walnut pain or improvement idea to the Walnut lead.'
const DISK_ONLY = '- A line only this host\'s own data dir holds.'

/** The daemon's copy, as the follower link's `replica.read` / `replica.list {kind:'memory'}` answer it. */
let copy: { content: string; updatedAt: string } | null = null
/** Whether a manifest of the memory kind has arrived on this host. */
let held = true
let reads = 0
function install(): void {
  installHostCopyReads(async (cmd, params) => {
    reads += 1
    if (params.kind !== 'memory') return { ok: false, error: 'unexpected' }
    if (cmd === 'replica.read') {
      if (!copy || params.key !== 'user') return { ok: false, errorKind: 'not_found', error: 'not found' }
      const body = JSON.stringify({ path: 'USER.md', ...copy })
      return { ok: true, k: 'user', h: String(body.length) + copy.updatedAt, body }
    }
    if (cmd === 'replica.list') return { ok: true, entries: [], asOf: held ? '2026-12-10T22:00:00.000Z' : null, manifestHash: 'm' }
    return { ok: false, error: 'unexpected' }
  })
}

beforeEach(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  await fs.rm(USER_FILE, { force: true })
  resetCache()
  copy = null
  held = true
  reads = 0
  _resetHostCopyUserDocForTesting()
  install()
  _resetUserProfileForTesting()
})

describe('a host replica\'s user profile', () => {
  it('is the copy\'s USER.md, not a file in its own data dir', async () => {
    await fs.mkdir((await import('node:path')).dirname(USER_FILE), { recursive: true })
    await fs.writeFile(USER_FILE, `${PREAMBLE}\n## Stray\n\n${DISK_ONLY}\n`)
    copy = { content: `${PREAMBLE}\n## Standing rules\n\n${RULE}\n`, updatedAt: '2026-12-10T22:21:15.354Z' }
    const p = await refreshUserProfile()
    expect(reads).toBeGreaterThan(0)
    expect(p.text).toContain(RULE)
    expect(p.text).not.toContain(DISK_ONLY)
    expect(p.savedAt).toBe('2026-12-10T22:21:15.354Z')
  })

  it('keeps the last copy while there is none to read yet, or it cannot be read', async () => {
    copy = { content: `${PREAMBLE}\n## Standing rules\n\n${RULE}\n`, updatedAt: '2026-12-10T22:21:15.354Z' }
    await refreshUserProfile()
    copy = null
    held = false
    expect((await refreshUserProfile()).text).toContain(RULE)
    installHostCopyReads(null)
    expect((await refreshUserProfile()).text).toContain(RULE)
    expect(currentUserProfile().text).toContain(RULE)
  })

  it('holds none once the copy is here without USER.md: a profile deleted on the Mac is not kept', async () => {
    copy = { content: `${PREAMBLE}\n## Standing rules\n\n${RULE}\n`, updatedAt: '2026-12-10T22:21:15.354Z' }
    await refreshUserProfile()
    copy = null
    const p = await refreshUserProfile()
    expect(p.exists).toBe(false)
    expect(p.text).toBe('')
  })

  it('a session it judges hears a rule the Mac saved after it started', async () => {
    copy = { content: `${PREAMBLE}\n${KEPT}\n`, updatedAt: '2026-12-10T20:00:00.000Z' }
    await refreshUserProfile()
    const { task } = await addTask({ title: 'Worker', project: 'marina' })
    const sid = randomUUID()
    await createSessionRecord(sid, task.id, task.project, WALNUT_HOME)
    await updateSessionRecord(sid, { appliedAppendSystemPrompt: (await buildSessionContext(task.id)).systemPrompt })
    expect(await instructionNoticeForSession(sid)).toBeNull()
    copy = { content: `${PREAMBLE}\n## Standing rules\n\n${RULE}\n\n${KEPT}\n`, updatedAt: '2026-12-10T22:21:15.354Z' }
    const notice = (await instructionNoticeForSession(sid))!.text
    expect(notice).toMatch(/\nNew:\n(?:[^\n]+\n)*- Send each Walnut pain or improvement idea to the Walnut lead\./)
    expect(notice).not.toContain('Habit 3,')
  })
})
