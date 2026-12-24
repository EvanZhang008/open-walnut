/**
 * The user's own words reach a running session within minutes of its last instruction notice
 * (instruction-held.ts USER_WORDS_GAP_MS), while Walnut's own wording keeps the long gap
 * (NOTICE_GAP_MS). 2026-12-10: a standing rule the user gave was saved to USER.md at 22:21; a lead
 * told last at 21:21 would have heard it at 00:21, and a worker that another notice reached 38 s
 * after the save, at 01:21.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createMockConstants } from '../../helpers/mock-constants.js'
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-user-words-gap'))
process.env.WALNUT_FLEET_PROMPT_REFRESH = '0'
import { WALNUT_HOME, USER_FILE } from '../../../src/constants.js'
import { addTask, getTask } from '../../../src/core/task-manager.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { buildSessionContext } from '../../../src/core/sessions/session-context.js'
import { NOTICE_GAP_MS, USER_WORDS_GAP_MS, instructionNoticeForHost } from '../../../src/core/sessions/instruction-notice.js'
import { BLOCK_HOLDS_USER_WORDS, noticeGapFor } from '../../../src/core/sessions/instruction-held.js'
import { BLOCK_KIND_IDS } from '../../../src/core/sessions/instruction-diff.js'
import { refreshUserProfile } from '../../../src/core/sessions/user-profile-context.js'
import { enqueueMessage, markProcessing, removeProcessed, resetCache } from '../../../src/core/session-message-queue.js'
import { editOrgNode } from '../../../src/core/org/org-node-edit.js'
import { TEAM_CHARTER_WORKER } from '../../../src/core/team-charter.js'

const PREAMBLE = '---\nname: User Profile\ndescription: Who the user is.\n---\n'
const doc = (...parts: string[]) => `${PREAMBLE}\n${parts.join('\n\n')}\n`
const KEPT = `## Habits\n\n${Array.from({ length: 12 }, (_, i) => `- Habit ${i + 1}, the same in every version of the file.`).join('\n')}`
const NEW_RULE = '- Label each seed packet with the month it was sown.'
const FORWARD = TEAM_CHARTER_WORKER.split('\n').find((l) => l.startsWith("- A message of the user's that belongs to another task"))!
const NOTICE = 'Walnut changed your default instructions'

let savedAt = Date.parse('2026-12-10T08:00:00.000Z')
async function writeUser(text: string) {
  await fs.mkdir(path.dirname(USER_FILE), { recursive: true })
  await fs.writeFile(USER_FILE, text)
  savedAt += 1_000
  await fs.utimes(USER_FILE, new Date(savedAt), new Date(savedAt))
  await refreshUserProfile()
}

beforeEach(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  await fs.rm(USER_FILE, { force: true })
  resetCache()
  await refreshUserProfile()
})

/** A lead spawned on the current profile but before FORWARD joined its rules: its first line is told FORWARD, which starts the gap. */
async function seedTold(own?: string) {
  await writeUser(doc(KEPT))
  const { task } = await addTask({ title: 'Lead', project: 'marina', org_role: 'lead' })
  if (own) await editOrgNode(task.id, { instructions: own })
  const sid = randomUUID()
  await createSessionRecord(sid, task.id, task.project, WALNUT_HOME)
  const current = (await buildSessionContext(task.id)).systemPrompt
  await updateSessionRecord(sid, { appliedAppendSystemPrompt: current.split('\n').filter((l) => l.trim() !== FORWARD.trim()).join('\n') })
  expect(await line(sid, 'First')).toContain(FORWARD)
  return { sid, task }
}
async function line(sid: string, text: string): Promise<string> {
  await enqueueMessage(sid, text)
  const batch = await markProcessing(sid)
  await removeProcessed(sid, batch.map((r) => r.id))
  return batch.map((r) => r.message).join('\n\n')
}
/** The last notice reached the session `ms` earlier than it did. */
async function shiftTold(sid: string, ms: number) {
  const noted = (await getSessionByClaudeId(sid))!.taskRoutingNoted!
  await updateSessionRecord(sid, { taskRoutingNoted: { ...noted, toldAt: new Date(Date.parse(noted.toldAt!) - ms).toISOString() } })
}

describe('the user\'s own words wait only a short gap', () => {
  it('a new rule in USER.md waits USER_WORDS_GAP_MS after the last notice, not NOTICE_GAP_MS', async () => {
    const { sid } = await seedTold()
    await writeUser(doc(`## Standing rules\n\n${NEW_RULE}`, KEPT))
    // Right after the last notice: one burst of saves still goes as one notice.
    expect(await line(sid, 'Right after')).toBe('Right after')
    await shiftTold(sid, USER_WORDS_GAP_MS + 60_000)
    const out = await line(sid, 'Minutes later')
    expect(out.split(NOTICE).length - 1).toBe(1)
    expect(out).toContain(NEW_RULE)
    expect(await line(sid, 'Next')).toBe('Next')
  })

  const AGENT = { by: 'agent', byName: 'the Main' } as const

  it('a role\'s instructions an agent wrote on its own still wait NOTICE_GAP_MS', async () => {
    const { sid, task } = await seedTold()
    await editOrgNode(task.id, { instructions: 'Ship weekly.' }, AGENT)
    await shiftTold(sid, USER_WORDS_GAP_MS + 60_000)
    expect(await line(sid, 'Minutes later')).toBe('Minutes later')
    await shiftTold(sid, NOTICE_GAP_MS)
    expect(await line(sid, 'Hours later')).toContain('Ship weekly.')
  })

  it('a role\'s instructions the user wrote, or asked an agent to write, go minutes after the last notice', async () => {
    for (const [edit, writer] of [[{}, undefined], [{ overrideUser: true }, AGENT]] as const) {
      const { sid, task } = await seedTold('Water the ferns.')
      await editOrgNode(task.id, { instructions: 'Water the ferns.\nShip weekly.', ...edit }, writer)
      expect(await line(sid, 'Right after')).toBe('Right after')
      await shiftTold(sid, USER_WORDS_GAP_MS + 60_000)
      expect(await line(sid, 'Minutes later')).toContain('Ship weekly.')
    }
  })

  it('the user\'s first own instructions go at once: Walnut\'s default leaves with its rule on what needs their yes', async () => {
    const { sid, task } = await seedTold()
    await editOrgNode(task.id, { instructions: 'Ship weekly.' })
    expect(await line(sid, 'Right after')).toContain('Ship weekly.')
  })

  it('takes along what was waiting for the long gap', async () => {
    const { sid, task } = await seedTold()
    await editOrgNode(task.id, { instructions: 'Ship weekly.' }, AGENT)
    await writeUser(doc(`## Standing rules\n\n${NEW_RULE}`, KEPT))
    await shiftTold(sid, USER_WORDS_GAP_MS + 60_000)
    const out = await line(sid, 'Minutes later')
    expect(out.split(NOTICE).length - 1).toBe(1)
    expect(out).toContain(NEW_RULE)
    expect(out).toContain('Ship weekly.')
  })

  it('a session on another host hears it on the same clock (the host slice)', async () => {
    const { sid, task } = await seedTold()
    await writeUser(doc(`## Standing rules\n\n${NEW_RULE}`, KEPT))
    const rec = { ...(await getSessionByClaudeId(sid))!, process_status: 'running' as const }
    const t = (await getTask(task.id))!
    expect(instructionNoticeForHost(rec, t)).toBeNull()
    expect(instructionNoticeForHost(rec, t, Date.now() + USER_WORDS_GAP_MS + 60_000)?.policy).toContain(NEW_RULE)
  })
})

describe('every kind of versioned block says whether it holds the user\'s own words', () => {
  it('names each kind, so a new kind cannot fall into a gap by accident', () => {
    for (const id of BLOCK_KIND_IDS) expect(typeof BLOCK_HOLDS_USER_WORDS[id], id).toBe('boolean')
    expect(Object.keys(BLOCK_HOLDS_USER_WORDS).sort()).toEqual([...BLOCK_KIND_IDS].sort())
  })

  it('the short gap for a notice that changes one of them, the long one otherwise', () => {
    expect(noticeGapFor(['user-profile'])).toBe(USER_WORDS_GAP_MS)
    expect(noticeGapFor(['task-threads', 'reply-language'])).toBe(USER_WORDS_GAP_MS)
    // Walnut's default of a role (no words of its own), an agent's, the user's, and his on an agent's hand.
    expect(noticeGapFor(['core-instructions#0'])).toBe(NOTICE_GAP_MS)
    expect(noticeGapFor(['core-instructions'], { by: 'task:abc' })).toBe(NOTICE_GAP_MS)
    expect(noticeGapFor(['core-instructions'], { by: 'human' })).toBe(USER_WORDS_GAP_MS)
    expect(noticeGapFor(['core-instructions'], { by: 'agent', for_user: true })).toBe(USER_WORDS_GAP_MS)
    // The user's role instructions do not hurry a change of Walnut's own.
    expect(noticeGapFor(['task-threads'], { by: 'human' })).toBe(NOTICE_GAP_MS)
    expect(noticeGapFor([])).toBe(NOTICE_GAP_MS)
  })
})
