/**
 * What a session added to a task's note, or to its MEMORY.md folder, while the server is away is held here
 * for the server. The next read of that task, by this host or by the companion for it, says so: it read
 * back as the old text, with no word that a piece was waiting (offline-host-core.ts withHeldCalls).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanupJournalDirs, gatewayCall, JHOME, journalHost, journalTmpDir, jslice, SID_A, TASK_A } from '../helpers/offline-journal-harness.js'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'

afterEach(() => cleanupJournalDirs())

const TASK = TASK_A
const OTHER = 'mtaskfar-0009'

function world() {
  const h = journalHost(journalTmpDir(), { now: Date.parse('2026-12-20T12:00:00Z') }, { drains: [...MAC_DRAINS] })
  h.host.configure(jslice())
  const hold = (name: string, args: Record<string, unknown>) => {
    const r = h.host.holdWrite(JHOME, SID_A, 'tools.call', { name, args })
    expect(r).toMatchObject({ ok: true, result: { held: true, op: name } })
  }
  const there = (name: string, answer: Record<string, unknown>) => h.host.withHeldHere(JHOME, { name, args: {} }, answer)
  return { host: h.host, hold, there }
}

describe('a read of a task with a call held here that changes what it shows', () => {
  it('says that an addition to the note waits, on the copy here and on the companion\'s answer', async () => {
    const { host, hold, there } = world()
    const before = await gatewayCall(host, SID_A, 'task_get', { id: TASK })
    expect(before).toMatchObject({ ok: true })
    expect((before as { result: object }).result).not.toHaveProperty('not_in_this_answer')
    hold('task_note_write', { id: TASK, content: 'Brass screws.', mode: 'append' })
    hold('task_note_write', { id: TASK, content: 'Pine boards.', mode: 'append' })
    const words = expect.stringMatching(new RegExp(`${TASK}: an addition to the note \\(2 times\\).*do not write it again`))
    expect(await gatewayCall(host, SID_A, 'task_get', { id: TASK })).toMatchObject({ ok: true, result: { not_in_this_answer: words } })
    expect(there('task_get', { id: TASK, note: '' })).toMatchObject({ note: '', not_in_this_answer: words })
    expect(there('task_get_bulk', { tasks: [{ id: OTHER }, { id: TASK }] })).toMatchObject({ not_in_this_answer: words })
    // Another task, and a read that shows none of it, are as they were.
    const far = { id: OTHER, note: '' }
    expect(there('task_get', far)).toBe(far)
    const list = { tasks: [{ id: TASK, title: 'x' }] }
    expect(there('project_list', list)).toBe(list)
  })

  it('says it of the caller\'s own MEMORY.md folder, named or not', () => {
    const { hold, there } = world()
    hold('agent_memory_write', { content: '- Quince comes in May.', file: 'fruit.md' })
    expect(there('agent_memory_read', { task_id: TASK, memory: null })).toMatchObject({ not_in_this_answer: expect.stringContaining(`${TASK}: a change of its MEMORY.md folder`) })
    const other = { task_id: OTHER, memory: null }
    expect(there('agent_memory_read', other)).toBe(other)
  })
})
