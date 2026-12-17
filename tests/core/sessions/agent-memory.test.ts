/**
 * An agent's own MEMORY.md (src/core/sessions/agent-memory.ts): the size rules, the turn-end ask
 * through the real runTriage (only the CLI faked), the route's write guard, and that no task
 * list carries it.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-agent-memory'))

// The calling session's task, as the session registry would answer for a live session.
const ownCallers = new Map<string, string>()
vi.mock('../../../src/core/sessions/session-send-core.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../../src/core/sessions/session-send-core.js')>()
  return {
    ...orig,
    resolveCaller: async (sid: string | undefined) => {
      const taskId = sid ? ownCallers.get(sid) : undefined
      return taskId ? { kind: 'session', record: { taskId } } : orig.resolveCaller(sid)
    },
  }
})

import express from 'express'
import request from 'supertest'
import { changeNodeMemory, readNodeMemory } from '../../../src/core/artifacts/node-memory.js'
import { memoryCopyOf, notesDirOf } from '../../../src/core/artifacts/paths.js'
import { KEPT_HEADING } from '../../../src/core/sessions/agent-memory-keep.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import { sessionRunner } from '../../../src/providers/claude-code-session.js'
import { addTask, getTask, queryTasksSlimPage, updateTaskRaw } from '../../../src/core/task-manager.js'
import { runTriage, __resetTriageRateLimiter } from '../../../src/core/session-hooks/builtins.js'
import type { OnTurnCompletePayload } from '../../../src/core/session-hooks/types.js'
import type { Task } from '../../../src/core/types.js'
import {
  AGENT_MEMORY_ELSEWHERE, AGENT_MEMORY_IS, AGENT_MEMORY_MAX_CHARS, AGENT_MEMORY_SOFT_CHARS, AgentMemoryTooLongError, agentMemoryAfterCompaction,
  agentMemoryPrompt, agentMemorySizes, agentMemoryWriterName, agentMemoryWriterNote, applyAgentMemoryAnswer, fitAgentMemory, keepsAgentMemory,
  LEFT_OUT_FILE, LEFT_OUT_POINTER, readAgentMemoryField, splitAgentMemory, TRIM_MAX_CHARS,
} from '../../../src/core/sessions/agent-memory.js'
import { taskView } from '../../../src/ops/task-execution.js'
import { agentMemoryV1Router } from '../../../src/web/routes/agent-memory-v1.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'

const NOW = '2026-10-27T09:00:00.000Z'
/** A replace that left lines out: they went to left-out.md, and the file names it in its last line (agent-memory.ts). */
const withPointer = (text: string): string => `${text}\n${LEFT_OUT_POINTER}`
/**
 * A test's fresh MEMORY.md: the file removed first, so the write takes no line of the one before off disk (a write
 * with no place for a line keeps it in left-out.md and names it, node-memory.ts changeNodeMemory).
 */
const freshMemory = async (id: string, text: string): Promise<void> => {
  await fs.rm(memoryCopyOf(id), { force: true })
  await changeNodeMemory(id, () => ({ text, at: NOW }))
}

describe('the MEMORY.md rules', () => {
  const next = (cur: string, content: string, mode: 'append' | 'replace') => fitAgentMemory(cur, content, mode, NOW).text

  it('append adds one dated entry; replace sets the whole file', () => {
    expect(next('', 'Call the supplier Friday', 'append')).toBe('- 2026-10-27: Call the supplier Friday')
    expect(next('- 2026-10-26: one\n', '- two', 'append')).toBe('- 2026-10-26: one\n- 2026-10-27: two')
    expect(next('old', '  # Mine\n- a  ', 'replace')).toBe(withPointer('# Mine\n- a'))
    expect(fitAgentMemory('old', '  # Mine\n- a  ', 'replace', NOW).leftOut).toEqual(['old'])
    // A rewrite that keeps every line word for word leaves nothing out and names no file.
    expect(next('- a\n- b', '- b\n- a', 'replace')).toBe('- b\n- a')
  })

  it('refuses a file past the limit whole, never cuts it', () => {
    const big = 'x'.repeat(AGENT_MEMORY_MAX_CHARS - 5)
    expect(() => next(big, 'one more entry', 'append')).toThrow(AgentMemoryTooLongError)
    expect(() => next('', 'y'.repeat(AGENT_MEMORY_MAX_CHARS + 1), 'replace')).toThrow(/Nothing was written/)
    expect(next('', 'y'.repeat(AGENT_MEMORY_MAX_CHARS), 'replace')).toHaveLength(AGENT_MEMORY_MAX_CHARS)
  })

  // 2026-12-11: the limit is what a compaction reads back (a lead's 17,575-character file came back as its first 6,000).
  it('the limit is the read-back length, the soft point below it, and the refusal says what to do', () => {
    expect(AGENT_MEMORY_MAX_CHARS).toBe(6_000)
    expect(AGENT_MEMORY_SOFT_CHARS).toBeLessThan(AGENT_MEMORY_MAX_CHARS)
    const whole = 'w'.repeat(AGENT_MEMORY_MAX_CHARS)
    expect(agentMemoryAfterCompaction({ title: 'x' }, { text: whole, at: NOW }).endsWith(`\n${whole}`)).toBe(true)
    const err = new AgentMemoryTooLongError(AGENT_MEMORY_MAX_CHARS + 1)
    expect(err.message).toContain(`over its ${AGENT_MEMORY_MAX_CHARS}-character limit: your own text has ${AGENT_MEMORY_MAX_CHARS + 1} characters; keep your own under ${AGENT_MEMORY_MAX_CHARS}.`)
    expect(err.message).toContain(`rewrite the whole file with mode replace as ${AGENT_MEMORY_IS}; ${AGENT_MEMORY_ELSEWHERE}.`)
    // With kept lines, the refusal names what they hold of the file (at most half), not every kept line.
    const kept = new AgentMemoryTooLongError(3_500, 4_000)
    expect(kept.kept).toBe(AGENT_MEMORY_MAX_CHARS / 2)
    expect(kept.chars).toBe(3_500 + AGENT_MEMORY_MAX_CHARS / 2)
    expect(kept.message).toContain(`your own text has 3500 characters, the lines Walnut keeps (another's, the user's words) take ${AGENT_MEMORY_MAX_CHARS / 2}; keep your own under ${AGENT_MEMORY_MAX_CHARS / 2}`)
  })

  it('a file an older Walnut let grow past the limit takes no entry; a rewrite under the limit lands', () => {
    const old = 'o'.repeat(AGENT_MEMORY_MAX_CHARS + 2_000)
    expect(() => next(old, 'one more', 'append')).toThrow(AgentMemoryTooLongError)
    expect(applyAgentMemoryAnswer({ text: old, at: NOW }, { mode: 'append', content: 'x' }, undefined, NOW))
      .toMatchObject({ outcome: 'refused', memory: { text: withPointer(old), left_out: ['x'] } })
    expect(applyAgentMemoryAnswer({ text: old, at: NOW }, { mode: 'replace', content: '# Overview\n- two parts' }, NOW, NOW))
      .toMatchObject({ outcome: 'written', memory: { text: withPointer('# Overview\n- two parts'), left_out: [old] } })
  })

  it('writes only for an explicit append: or replace:, never for a stray answer', () => {
    expect(readAgentMemoryField(null)).toBeNull()
    for (const keep of ['', 'unchanged', 'Unchanged.', '**unchanged**', '`unchanged`', 'unchanged (nothing new)', 'No change.', 'none',
      '# Mine\n- a', 'append', 'replace:', '<the whole file, rewritten>']) {
      expect(readAgentMemoryField(keep), keep).toBeNull()
    }
    expect(readAgentMemoryField('append: Ask about the fence on Monday')).toEqual({ mode: 'append', content: 'Ask about the fence on Monday' })
    expect(readAgentMemoryField('**append:** Ask Monday')).toEqual({ mode: 'append', content: 'Ask Monday' })
    expect(readAgentMemoryField('append - Ask Monday')).toBeNull()
    expect(readAgentMemoryField('append-only items: x')).toBeNull()
    expect(readAgentMemoryField('replace:\n# Mine\n- a\n- b')).toEqual({ mode: 'replace', content: '# Mine\n- a\n- b' })
    // A file that starts with a task reference keeps it.
    const ref = '<task-ref id="t1" label="Fence"/> waits on paint'
    expect(readAgentMemoryField(`replace:\n${ref}`)).toEqual({ mode: 'replace', content: ref })
  })

  it('splits the report at its last AGENT_MEMORY label, so label-like lines stay in the file', () => {
    const report = 'STATUS: succeeded\nFOR_USER_NEXT: carry on.\n**AGENT_MEMORY:** replace:\n# Garden\nSTATUS: review pending\nGOAL\nLINKS: https://example.com/x'
    const { head, field } = splitAgentMemory(report)
    expect(head).toBe('STATUS: succeeded\nFOR_USER_NEXT: carry on.')
    expect(readAgentMemoryField(field)).toEqual({ mode: 'replace', content: '# Garden\nSTATUS: review pending\nGOAL\nLINKS: https://example.com/x' })
    expect(splitAgentMemory('STATUS: ok')).toEqual({ head: 'STATUS: ok', field: null })
    // The label alone on its line, with no colon, still cuts the report.
    const bare = splitAgentMemory('STATUS: ok\nAGENT_MEMORY\nreplace:\n- a\nLINKS: http://y')
    expect(bare.head).toBe('STATUS: ok')
    expect(readAgentMemoryField(bare.field)).toEqual({ mode: 'replace', content: '- a\nLINKS: http://y' })
  })

  it('skips a rewrite of a file that changed since the ask, keeps an entry, and records a refusal', () => {
    const cur = { text: '- a', at: '2026-10-27T08:00:00.000Z' }
    expect(applyAgentMemoryAnswer(cur, { mode: 'replace', content: 'x' }, '2026-10-26T08:00:00.000Z', NOW)).toEqual({ memory: null, outcome: 'stale' })
    expect(applyAgentMemoryAnswer(cur, { mode: 'replace', content: 'x' }, cur.at, NOW))
      .toEqual({ memory: { text: withPointer('x'), at: NOW, dropped: { at: NOW, items: [], kept: 0, left: 1 }, left_out: ['- a'] }, outcome: 'written' })
    expect(applyAgentMemoryAnswer(cur, { mode: 'append', content: 'b' }, undefined, NOW).memory?.text).toBe('- a\n- 2026-10-27: b')
    expect(applyAgentMemoryAnswer(undefined, { mode: 'replace', content: 'first' }, undefined, NOW).memory?.text).toBe('first')
    const refused = applyAgentMemoryAnswer(cur, { mode: 'replace', content: 'r'.repeat(AGENT_MEMORY_MAX_CHARS + 1) }, cur.at, NOW)
    // The size it would have had is the writer's own: the line naming left-out.md counts in no size.
    // Nothing written, and none of the answer's lines lost: those the file does not hold go to left-out.md, which the file names.
    expect(refused).toEqual({ memory: { ...cur, text: withPointer('- a'), refused: { at: NOW, chars: AGENT_MEMORY_MAX_CHARS + 1 }, left_out: ['r'.repeat(AGENT_MEMORY_MAX_CHARS + 1)] }, outcome: 'refused' })
    // An empty file stays empty: it gains no line of Walnut's alone.
    expect(applyAgentMemoryAnswer(undefined, { mode: 'replace', content: 'r'.repeat(AGENT_MEMORY_MAX_CHARS + 1) }, undefined, NOW).memory)
      .toMatchObject({ text: '', left_out: ['r'.repeat(AGENT_MEMORY_MAX_CHARS + 1)] })
    // An answer holding only lines the file has leaves the file as it was.
    const same = applyAgentMemoryAnswer({ text: `- a\n${'s'.repeat(AGENT_MEMORY_MAX_CHARS)}`, at: cur.at }, { mode: 'replace', content: `- a\n${'s'.repeat(AGENT_MEMORY_MAX_CHARS)}\n- a` }, cur.at, NOW)
    expect(same.outcome).toBe('refused')
    expect(same.memory).not.toHaveProperty('left_out')
    expect(same.memory?.text).toBe(`- a\n${'s'.repeat(AGENT_MEMORY_MAX_CHARS)}`)
    // A later good write drops the refusal.
    expect(applyAgentMemoryAnswer(refused.memory!, { mode: 'append', content: 'c' }, cur.at, NOW).memory).not.toHaveProperty('refused')
    // The answer is the task's own write: an entry keeps the record of another's write (its time
    // too), a whole rewrite clears it, a refused one keeps it.
    const stamped = { ...cur, by: 'task:w1' as const, by_name: 'the task "W"', by_at: cur.at }
    expect(applyAgentMemoryAnswer(stamped, { mode: 'append', content: 'd' }, undefined, NOW).memory)
      .toMatchObject({ at: NOW, by: 'task:w1', by_name: 'the task "W"', by_at: cur.at })
    const rewritten = applyAgentMemoryAnswer(stamped, { mode: 'replace', content: 'all mine' }, cur.at, NOW).memory!
    expect(rewritten).toEqual({ text: withPointer('all mine'), at: NOW, dropped: { at: NOW, items: [], kept: 0, left: 1 }, left_out: ['- a'] })
    expect(applyAgentMemoryAnswer(stamped, { mode: 'replace', content: 'r'.repeat(AGENT_MEMORY_MAX_CHARS + 1) }, cur.at, NOW).memory)
      .toMatchObject({ by: 'task:w1', by_name: 'the task "W"', by_at: cur.at, refused: { at: NOW } })
  })

  it('Main, a lead and a leader keep one; a plain worker does not', () => {
    expect(keepsAgentMemory({ org_role: 'main' } as Task, false)).toBe(true)
    expect(keepsAgentMemory({ org_role: 'lead' } as Task, false)).toBe(true)
    expect(keepsAgentMemory({} as Task, true)).toBe(true)
    expect(keepsAgentMemory({} as Task, false)).toBe(false)
  })

  it('the ask shows the file, names it apart from the global MEMORY.md, and asks to compress past the soft size', () => {
    const small = agentMemoryPrompt({ text: '- 2026-10-26: one', at: NOW }, 'Garden "lead"')
    expect(small).toContain("MEMORY.md (of \"Garden 'lead'\"")
    expect(small).toContain("not Walnut's global MEMORY.md")
    expect(small).toContain(`: ${AGENT_MEMORY_IS}; ${AGENT_MEMORY_ELSEWHERE}.\n`)
    expect(small).toContain(`<own_memory chars="17" limit="${AGENT_MEMORY_MAX_CHARS}">\n- 2026-10-26: one\n</own_memory>`)
    expect(small).not.toContain('rewritten shorter')
    expect(small).toContain('"AGENT_MEMORY: replace:" followed by the whole file')
    expect(small).toMatch(/\nAGENT_MEMORY:$/)
    expect(agentMemoryPrompt(undefined, 'x')).toContain('It is empty.')
    const over = agentMemoryPrompt({ text: 'z'.repeat(AGENT_MEMORY_SOFT_CHARS + 1), at: NOW }, 'x')
    expect(over).toContain('answer with replace and the whole file rewritten shorter')
    expect(over).not.toContain('no entry can be added')
    // Past the limit (a file an older Walnut let grow): only a rewrite under it lands.
    const past = agentMemoryPrompt({ text: 'z'.repeat(AGENT_MEMORY_MAX_CHARS + 1), at: NOW }, 'x')
    expect(past).toContain(`It is over the ${AGENT_MEMORY_MAX_CHARS}-character limit (an older Walnut allowed more), so no entry can be added: your own text has ${AGENT_MEMORY_MAX_CHARS + 1} characters; keep your own under ${AGENT_MEMORY_MAX_CHARS}. Answer with replace`)
    const refused = agentMemoryPrompt({ text: '- a', at: NOW, refused: { at: NOW, chars: 6_500, kept: 1_000 } }, 'x')
    expect(refused).toContain('Your last answer (6500 characters) was NOT written: your own text has 5500 characters, the lines Walnut keeps (another\'s, the user\'s words) take 1000; keep your own under 5000.')
    expect(over).toContain(`past ${AGENT_MEMORY_MAX_CHARS} characters is not written at all`)
  })

  // 2026-12-13: a lead whose kept lines held 2,734 of its 6,000 saw only chars="5409" limit="6000" and had 6 rewrites refused.
  it('the ask names the room its own text has once kept lines take some, and an answer within it lands', () => {
    const kept = Array.from({ length: 12 }, (_, i) => `- 2026-12-${String(1 + i).padStart(2, '0')} (by the Garden VP): the lagoon gate ${i} stays closed on Sundays, said by the owner of the acme dock`).join('\n')
    const ownLines = Array.from({ length: 10 }, (_, i) => `- Part ${i}: the dock survey is half done and the acme crew owns the rest.`).join('\n')
    const text = `${ownLines}\n${kept}`
    const s = agentMemorySizes(text)
    expect(s.kept).toBeGreaterThan(0)
    const room = AGENT_MEMORY_MAX_CHARS - s.kept
    const ask = agentMemoryPrompt({ text, at: NOW }, 'Garden lead')
    expect(ask).toContain(`</own_memory>\nIts room: your own text has ${s.own} characters, the lines Walnut keeps (another's, the user's words) take ${s.kept}; keep your own under ${room}.\nA file past`)
    // The number it says is the one the write is judged by: own text at the room lands, one character more does not.
    const grow = (n: number) => `${ownLines}\n- ${'w'.repeat(n - s.own - 3)}\n${kept}`
    expect(agentMemorySizes(grow(room)).own).toBe(room)
    expect(() => fitAgentMemory(text, grow(room), 'replace', NOW)).not.toThrow()
    expect(() => fitAgentMemory(text, grow(room + 1), 'replace', NOW)).toThrow(AgentMemoryTooLongError)
    // Past the limit only by kept lines, the over line says the sizes, once; after a refusal its line says the room, once.
    const pastByKept = `${ownLines}\n${Array.from({ length: 70 }, (_, i) => `- 2026-11-${String(1 + (i % 28)).padStart(2, '0')} (by the Garden VP): the lagoon gate ${i} stays closed on Sundays, said by the acme dock`).join('\n')}`
    expect(agentMemorySizes(pastByKept).chars).toBeGreaterThan(AGENT_MEMORY_MAX_CHARS)
    const overAsk = agentMemoryPrompt({ text: pastByKept, at: NOW }, 'x')
    expect(overAsk).toContain('over the 6000-character limit only by the lines Walnut keeps')
    expect(overAsk.split('keep your own under')).toHaveLength(2)
    const afterRefusal = agentMemoryPrompt({ text, at: NOW, refused: { at: NOW, chars: 6_500, kept: 2_000 } }, 'x')
    expect(afterRefusal).not.toContain('Its room:')
    expect(afterRefusal.split('keep your own under')).toHaveLength(2)
    // No kept lines: no room line (the limit is the room), and the plain file says nothing new.
    expect(agentMemoryPrompt({ text: ownLines, at: NOW }, 'x')).not.toContain('Its room:')
  })

  it('is read back whole after a compaction, and nothing is said when it is empty', () => {
    expect(agentMemoryAfterCompaction({ title: 'Garden lead' }, { text: '- a', at: NOW }))
      .toBe(`Your own MEMORY.md (for "Garden lead", yours only, not Walnut's global MEMORY.md): ${AGENT_MEMORY_IS}; agent_memory_write changes it.\n- a`)
    expect(agentMemoryAfterCompaction({ title: 'x' })).toBe('')
    // A file written under the old 20,000 limit: its first 6,000, flagged; the file itself is not cut.
    const lines = Array.from({ length: 400 }, (_, i) => `- line ${String(i).padStart(3, '0')} of the old file`).join('\n')
    expect(lines.length).toBeGreaterThan(AGENT_MEMORY_MAX_CHARS)
    const long = agentMemoryAfterCompaction({ title: 'x' }, { text: lines, at: NOW })
    const shown = long.slice(long.indexOf('- line 000'), long.indexOf('\n… ('))
    expect(shown.length).toBeLessThanOrEqual(AGENT_MEMORY_MAX_CHARS)
    expect(lines.startsWith(`${shown}\n`)).toBe(true)
    expect(long).toContain(`… (${lines.length - shown.length} more characters; agent_memory_read reads the whole file)`)
    expect(long).toContain(`It is ${lines.length} characters, over its ${AGENT_MEMORY_MAX_CHARS}-character limit: your own text has ${lines.length} characters; keep your own under ${AGENT_MEMORY_MAX_CHARS}. Rewrite it now with agent_memory_write mode replace (${AGENT_MEMORY_ELSEWHERE}); until then every entry added to it is refused.`)
    expect(agentMemoryAfterCompaction({ title: 'x' }, { text: '  ', at: NOW })).toBe('')
  })
})

const LEAD_SID = 'memory-lead-session'
const WORKER_SID = 'memory-worker-session'

function fakeSession(sid: string, answer: string) {
  const fake = { sessionId: sid, askSideQuestion: vi.fn(async () => answer), detach: () => {}, kill: () => {}, get active() { return false } }
  ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.set(sid, fake)
  return fake
}

const payload = (sid: string, task: Task): OnTurnCompletePayload => ({
  sessionId: sid, taskId: task.id, task,
  session: { provider: 'claude-code', cwd: '/tmp/x' } as OnTurnCompletePayload['session'],
  result: 'done', totalCost: 0, duration: 1, turnIndex: 1,
} as OnTurnCompletePayload)

const REPORT = (brief: string | null, memory: string) => [
  'EXEC_SUMMARY: The garden work goes on.', 'WORK_LOG: unchanged', 'RECAP: Checked the teams.',
  'PHASE_SIGNAL: conversational(user-asked-question)', 'STATUS: succeeded',
  'FOR_USER_STATE: waiting', 'FOR_USER_WAITING_ON: task: its teams', 'FOR_USER_NOW: Two teams work.', 'FOR_USER_NEXT: They carry on.',
  ...(brief === null ? [] : ['FOR_USER_BRIEF:', brief]),
  `AGENT_MEMORY: ${memory}`,
].join('\n')

let lead: Task
let leader: Task
let worker: Task
let main: Task

function createApp() {
  const app = express()
  app.use(express.json())
  app.use('/api/v1', agentMemoryV1Router)
  app.use(errorHandler)
  return app
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  lead = (await addTask({ title: 'Garden lead', project: 'Garden' })).task
  await updateTaskRaw(lead.id, { org_role: 'lead', phase: 'IN_PROGRESS' } as never)
  lead = await getTask(lead.id)
  leader = (await addTask({ title: 'Fence team', project: 'Garden' })).task
  worker = (await addTask({ title: 'Fix the fence', project: 'Garden' })).task
  await updateTaskRaw(worker.id, { parent_task_id: leader.id } as never)
  main = (await addTask({ title: 'Main', project: 'Garden' })).task
  await updateTaskRaw(main.id, { org_role: 'main', phase: 'IN_PROGRESS' } as never)
})

afterAll(async () => {
  const map = (sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions
  map.delete(LEAD_SID)
  map.delete(WORKER_SID)
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

beforeEach(() => __resetTriageRateLimiter())

describe('MEMORY.md in the turn-end self-report', () => {
  it('asks a lead for its memory with no Brief (it writes that itself); a stray Brief field is neither stored nor memory', async () => {
    const before = (await getTask(lead.id)).brief
    const fake = fakeSession(LEAD_SID, REPORT('**Needs you:** nothing.', 'append: The fence supplier answers by Friday.'))
    await runTriage(payload(LEAD_SID, lead))
    const prompt = fake.askSideQuestion.mock.calls[0]![0] as string
    expect(prompt).not.toContain('FOR_USER_BRIEF')
    expect(prompt).toContain('AGENT_MEMORY:')
    const stored = await getTask(lead.id)
    expect(stored.brief).toEqual(before)
    expect((await readNodeMemory(lead.id))?.text).toMatch(/^- \d{4}-\d{2}-\d{2}: The fence supplier answers by Friday\.$/)
  })

  it('shows the stored file next time and keeps it on "unchanged"', async () => {
    const before = (await readNodeMemory(lead.id))!
    const fake = fakeSession(LEAD_SID, REPORT('unchanged', 'unchanged'))
    await runTriage(payload(LEAD_SID, await getTask(lead.id)))
    expect(fake.askSideQuestion.mock.calls[0]![0] as string).toContain('The fence supplier answers by Friday.\n</own_memory>')
    expect((await readNodeMemory(lead.id))!).toEqual(before)
  })

  it('an answer past the limit writes nothing, and the next ask says it was not written', async () => {
    const before = (await readNodeMemory(lead.id))!
    fakeSession(LEAD_SID, REPORT('unchanged', `replace:\n${'q'.repeat(AGENT_MEMORY_MAX_CHARS + 10)}`))
    await runTriage(payload(LEAD_SID, await getTask(lead.id)))
    const after = (await readNodeMemory(lead.id))!
    // Nothing of it written but the line naming left-out.md, which now holds its line.
    expect(after.text).toBe(withPointer(before.text.replace(`\n${LEFT_OUT_POINTER}`, '')))
    expect(await fs.readFile(path.join(notesDirOf(lead.id), LEFT_OUT_FILE), 'utf-8')).toContain('q'.repeat(AGENT_MEMORY_MAX_CHARS + 10))
    // The writer's own size: the line naming left-out.md, which the rewrite would have added, counts in none.
    const chars = AGENT_MEMORY_MAX_CHARS + 10
    expect(after.refused?.chars).toBe(chars)
    __resetTriageRateLimiter()
    const fake = fakeSession(LEAD_SID, REPORT('unchanged', 'unchanged'))
    await runTriage(payload(LEAD_SID, await getTask(lead.id)))
    expect(fake.askSideQuestion.mock.calls[0]![0] as string).toContain(`Your last answer (${chars} characters) was NOT written`)
    // Said once: the "unchanged" answer lets it go.
    expect((await readNodeMemory(lead.id))!).toEqual({ text: after.text, at: before.at })
    __resetTriageRateLimiter()
    const again = fakeSession(LEAD_SID, REPORT('unchanged', 'unchanged'))
    await runTriage(payload(LEAD_SID, await getTask(lead.id)))
    expect(again.askSideQuestion.mock.calls[0]![0] as string).not.toContain('was NOT written')
  })

  it('a rewrite with label-like lines is stored whole and feeds no other field', async () => {
    const file = '# Garden\nSTATUS: review pending\nLINKS: https://example.com/fence\n- ask about paint'
    fakeSession(LEAD_SID, REPORT('unchanged', `replace:\n${file}`))
    await runTriage(payload(LEAD_SID, await getTask(lead.id)))
    const after = await getTask(lead.id)
    expect((await readNodeMemory(lead.id))?.text).toBe(withPointer(file))
    expect(await readNodeMemory(lead.id)).not.toHaveProperty('refused')
    expect(JSON.stringify(after.ext ?? {})).not.toContain('example.com/fence')
    expect(after.status_report?.next).toBe('They carry on.')
  })

  it('a stray "**unchanged**" keeps the file', async () => {
    const before = (await readNodeMemory(lead.id))!
    fakeSession(LEAD_SID, REPORT('unchanged', '**unchanged** (nothing new)'))
    await runTriage(payload(LEAD_SID, await getTask(lead.id)))
    // The text stays; what the last rewrite left out was said in this ask, so it is let go.
    const { dropped: _d, ...rest } = before
    expect((await readNodeMemory(lead.id))!).toEqual(rest)
  })

  it('asks Main too', async () => {
    const fake = fakeSession(LEAD_SID, REPORT('**Needs you:** nothing.', 'append: Raise the budget next week.'))
    await runTriage(payload(LEAD_SID, await getTask(main.id)))
    expect(fake.askSideQuestion.mock.calls[0]![0] as string).toContain('AGENT_MEMORY:')
    expect((await readNodeMemory(main.id))!?.text).toContain('Raise the budget next week.')
  })

  it('asks a leader with an open subtask, with no Brief', async () => {
    const fake = fakeSession(WORKER_SID, REPORT(null, 'append: Check the fence paint.'))
    await runTriage(payload(WORKER_SID, await getTask(leader.id)))
    const prompt = fake.askSideQuestion.mock.calls[0]![0] as string
    expect(prompt).not.toContain('FOR_USER_BRIEF')
    expect(prompt).toContain('AGENT_MEMORY:')
    expect((await readNodeMemory(leader.id))!?.text).toContain('Check the fence paint.')
  })

  it('never asks a plain worker', async () => {
    const fake = fakeSession(WORKER_SID, REPORT(null, 'append: should not be stored'))
    await runTriage(payload(WORKER_SID, await getTask(worker.id)))
    expect(fake.askSideQuestion.mock.calls[0]![0] as string).not.toContain('AGENT_MEMORY')
    expect((await readNodeMemory(worker.id))!).toBeUndefined()
  })
})

describe('the MEMORY.md route and the task lists', () => {
  it('reads it with its size and limits', async () => {
    const res = await request(createApp()).get(`/api/v1/tasks/${lead.id}/agent-memory`)
    expect(res.status).toBe(200)
    // soft_limit is what a client shows the size against (the shipped phone app): the limit itself; tighten_at the soft point.
    expect(res.body).toMatchObject({ task_id: lead.id, title: 'Garden lead', soft_limit: AGENT_MEMORY_MAX_CHARS, limit: AGENT_MEMORY_MAX_CHARS, tighten_at: AGENT_MEMORY_SOFT_CHARS })
    expect(res.body.chars).toBe(agentMemorySizes(res.body.memory.text).chars)
  })

  it('a person writes it; past the limit is 413 and nothing changes', async () => {
    const app = createApp()
    const put = await request(app).put(`/api/v1/tasks/${lead.id}/agent-memory`).send({ content: '# Garden\n- one', mode: 'replace' })
    expect(put.status).toBe(200)
    expect((await readNodeMemory(lead.id))!?.text).toBe(withPointer('# Garden\n- one'))
    const big = await request(app).put(`/api/v1/tasks/${lead.id}/agent-memory`).send({ content: 'w'.repeat(AGENT_MEMORY_MAX_CHARS + 1) })
    expect(big.status).toBe(413)
    expect(big.body.error?.code ?? big.body.code).toBe('agent_memory_too_long')
    expect((await readNodeMemory(lead.id))!?.text).toBe(withPointer('# Garden\n- one'))
  })

  it('a file written under the old limit still reads whole; an entry is refused, a rewrite under the limit lands', async () => {
    const app = createApp()
    const old = `# Garden\n${'- an entry kept from the old limit\n'.repeat(400)}`.trimEnd()
    expect(old.length).toBeGreaterThan(AGENT_MEMORY_MAX_CHARS)
    await freshMemory(lead.id, old)
    const read = await request(app).get(`/api/v1/tasks/${lead.id}/agent-memory`)
    expect(read.body).toMatchObject({ chars: old.length, limit: AGENT_MEMORY_MAX_CHARS, memory: { text: old } })
    const entry = await request(app).put(`/api/v1/tasks/${lead.id}/agent-memory`).send({ content: 'one more' })
    expect(entry.status).toBe(413)
    // Its own text (no line Walnut keeps) is far past its room: named in characters, with the room.
    // A person's entry (no caller session) carries its writer's tag.
    const own = old.length + 1 + '- YYYY-MM-DD (by the user): one more'.length
    expect(entry.body.error?.message ?? entry.body.message).toContain(`would be ${own} characters, over its ${AGENT_MEMORY_MAX_CHARS}-character limit (an older Walnut allowed more): your own text has ${own} characters; keep your own under ${AGENT_MEMORY_MAX_CHARS}.`)
    expect(entry.body).toMatchObject({ own_chars: own, kept_chars: 0, own_room: AGENT_MEMORY_MAX_CHARS })
    expect((await readNodeMemory(lead.id))!.text).toBe(old)
    const rewrite = await request(app).put(`/api/v1/tasks/${lead.id}/agent-memory`).send({ content: '# Garden\n- one', mode: 'replace' })
    expect(rewrite.status).toBe(200)
    expect((await readNodeMemory(lead.id))!.text).toBe(withPointer('# Garden\n- one'))
    // Every line the rewrite left out is on disk, word for word, and the answer says how many.
    expect(rewrite.body.left_out).toBe(400)
    expect(await fs.readFile(path.join(notesDirOf(lead.id), LEFT_OUT_FILE), 'utf-8')).toContain(old.split('\n').slice(1).join('\n'))
  })

  // 2026-12-14: one lead's 9 refused turn-end rewrites in a day each held that turn's news, on no disk but a stream.
  // 2026-12-17 audit: 18 turn-end rewrites in a day came out a few hundred characters past their room and were
  // refused whole, the turn's every change with them. A turn-end answer a little past its room lands, its last own
  // lines moved word for word to left-out.md and named in the next ask; a tool write is still refused (it can retry).
  it('a turn-end rewrite a little past its room lands with its last own lines in left-out.md, named in the next ask', async () => {
    const saved = await fs.readFile(memoryCopyOf(lead.id), 'utf-8')
    try {
    await freshMemory(lead.id, '# Garden\n- the lagoon survey is half done')
    const body = Array.from({ length: 60 }, (_, i) => `- bed ${i}: the acme crew turned it on day ${i}, logged its temperature and moisture in the weekly sheet.`)
    const words = '- Paint (12-03): "keep the blue paint on the north gate"'
    const answer = ['# Garden', words, ...body].join('\n')
    const own = agentMemorySizes(answer).own
    expect(own).toBeGreaterThan(AGENT_MEMORY_MAX_CHARS - agentMemorySizes(answer).kept)
    expect(own - (AGENT_MEMORY_MAX_CHARS - agentMemorySizes(answer).kept)).toBeLessThan(TRIM_MAX_CHARS)
    // The tool's write is refused whole, as before.
    expect(() => fitAgentMemory('# Garden', answer, 'replace', NOW)).toThrow(AgentMemoryTooLongError)
    let outcome = ''
    const later = '2026-10-28T10:00:00.000Z'
    await changeNodeMemory(lead.id, (current) => { const r = applyAgentMemoryAnswer(current, { mode: 'replace', content: answer }, current?.at, later); outcome = r.outcome; return r.memory })
    expect(outcome).toBe('written')
    const after = (await readNodeMemory(lead.id))!
    const sizes = agentMemorySizes(after.text)
    expect(sizes.chars).toBeLessThanOrEqual(AGENT_MEMORY_MAX_CHARS)
    // His words and the head stay; the last lines went, in order, word for word to left-out.md.
    expect(after.text).toContain(words)
    expect(after.text).toContain(body[0]!)
    expect(after.text).not.toContain(body[59]!)
    const gone = body.filter((l) => !after.text.includes(l))
    expect(gone.length).toBeGreaterThan(0)
    expect(body.slice(body.length - gone.length)).toEqual(gone)
    const kept = await fs.readFile(path.join(notesDirOf(lead.id), LEFT_OUT_FILE), 'utf-8')
    expect(kept).toContain(gone.join('\n'))
    expect(after.dropped).toMatchObject({ at: later, trimmed: gone.map((l) => l.replace(/^- /, '')) })
    // The next ask says Walnut took them for room, lists them apart, and says an append of one would not fit.
    const ask = agentMemoryPrompt(after, 'Garden lead')
    expect(ask).toContain('was past its room, so Walnut wrote it with these last lines of your own text taken out')
    expect(ask).toContain('an append of it would not fit')
    for (const l of gone) expect(ask).toContain(l)
    // Never in the list an append puts back: the file is at its room, so that append would be refused.
    const appendList = ask.split('goes back now, with append:')[1]?.split('\n\n')[0] ?? ''
    for (const l of gone) expect(appendList).not.toContain(l)
    } finally {
      await fs.writeFile(memoryCopyOf(lead.id), saved)
    }
  })

  it('a refused turn-end rewrite keeps the file as it was and its new lines word for word in left-out.md', async () => {
    // The tests after it read on from the file the one before left: it is put back as it was at the end.
    const saved = await fs.readFile(memoryCopyOf(lead.id), 'utf-8')
    const old = '# Garden\n- the lagoon survey is half done'
    await freshMemory(lead.id, old)
    const fresh = '- the acme crew finished the dock on 12-14'
    const answer = `# Garden\n${fresh}\n${'- '.padEnd(AGENT_MEMORY_MAX_CHARS, 'q')}`
    let outcome = ''
    const later = '2026-10-28T09:00:00.000Z'
    await changeNodeMemory(lead.id, (current) => { const r = applyAgentMemoryAnswer(current, { mode: 'replace', content: answer }, current?.at, later); outcome = r.outcome; return r.memory })
    expect(outcome).toBe('refused')
    const after = (await readNodeMemory(lead.id))!
    expect(after.text).toBe(withPointer(old))
    // The file keeps the time of its last write (the next rewrite's stale check reads it); the lines go under the refusal's.
    expect(after).toMatchObject({ at: NOW, refused: { at: later } })
    const kept = await fs.readFile(path.join(notesDirOf(lead.id), LEFT_OUT_FILE), 'utf-8')
    expect(kept).toContain(`## Left out ${later} (move `)
    expect(kept).toContain(`${fresh}\n${'- '.padEnd(AGENT_MEMORY_MAX_CHARS, 'q')}`)
    expect(kept).not.toContain('# Garden\n- the acme')
    // The next ask says it was not written and where its lines are.
    expect(agentMemoryPrompt(after, 'Garden lead')).toContain(`Its lines the file does not hold are kept word for word in ${LEFT_OUT_FILE}`)
    await fs.writeFile(memoryCopyOf(lead.id), saved)
  })

  it('its own session writes it; append is the default; parallel appends keep both', async () => {
    ownCallers.set('lead-own-sid', lead.id)
    const app = createApp()
    const [a, b] = await Promise.all([
      request(app).put(`/api/v1/tasks/${lead.id}/agent-memory`).set('x-walnut-caller-sid', 'lead-own-sid').send({ content: 'first' }),
      request(app).put(`/api/v1/tasks/${lead.id}/agent-memory`).set('x-walnut-caller-sid', 'lead-own-sid').send({ content: 'second' }),
    ])
    expect([a.status, b.status]).toEqual([200, 200])
    const text = (await readNodeMemory(lead.id))!.text
    expect(text.startsWith('# Garden\n- one\n')).toBe(true)
    expect(text).toMatch(/: first(\n|$)/)
    expect(text).toMatch(/: second(\n|$)/)
    await freshMemory(lead.id, '# Garden\n- one')
  })

  // 2026-10-27, the user: "all human action can be done by agent also". A person writes any
  // task's MEMORY.md, so another task's session may too; the write is logged with who wrote it.
  it("another task's session writes it too, logged with its session and task", async () => {
    const { log } = await import('../../../src/logging/index.js')
    const info = vi.spyOn(log.task, 'info')
    ownCallers.set('worker-own-sid', worker.id)
    const res = await request(createApp()).put(`/api/v1/tasks/${lead.id}/agent-memory`)
      .set('x-walnut-caller-sid', 'worker-own-sid').send({ content: 'Fence paint arrives Friday' })
    expect(res.status).toBe(200)
    const written = (await readNodeMemory(lead.id))!
    // Its entry says whose it is: a rewrite never drops it silently (agent-memory-keep.ts).
    expect(written.text).toMatch(/^# Garden\n- one\n- \d{4}-\d{2}-\d{2} \(by the task "Fix the fence"\): Fence paint arrives Friday$/)
    expect(info).toHaveBeenCalledWith("agent memory written by another task's session", {
      taskId: lead.id, mode: 'append', callerSid: 'worker-own-sid', callerTaskId: worker.id, chars: res.body.chars,
    })
    // The writer is on the file, so the owner reading it back (the ask, a compaction) is told whose it was.
    expect(written).toMatchObject({ by: `task:${worker.id}`, by_name: 'the task "Fix the fence"' })
    expect(res.body.memory).toMatchObject({ by: `task:${worker.id}`, by_name: 'the task "Fix the fence"' })
    const note = `Last written by the task "Fix the fence" at ${written.at}.`
    expect(agentMemoryPrompt(written, 'Garden lead')).toContain(`</own_memory>\n${note}`)
    expect(agentMemoryAfterCompaction({ title: 'Garden lead' }, written)).toContain(`agent_memory_write changes it.\n${note}\n# Garden`)
    // Its own session's write clears the writer and logs no such line.
    info.mockClear()
    ownCallers.set('lead-own-sid', lead.id)
    const own = await request(createApp()).put(`/api/v1/tasks/${lead.id}/agent-memory`)
      .set('x-walnut-caller-sid', 'lead-own-sid').send({ content: '# Garden\n- one', mode: 'replace', confirm_drop: true })
    expect(own.status).toBe(200)
    expect(info.mock.calls.filter(([msg]) => String(msg).includes('another task'))).toEqual([])
    const cleared = (await readNodeMemory(lead.id))!
    expect(cleared).not.toHaveProperty('by')
    expect(cleared).not.toHaveProperty('by_name')
    expect(agentMemoryPrompt(cleared, 'Garden lead')).not.toContain('Last written by')
    // A person's write is recorded as the user's, with no name.
    const person = await request(createApp()).put(`/api/v1/tasks/${lead.id}/agent-memory`).send({ content: '# Garden\n- one', mode: 'replace' })
    expect(person.status).toBe(200)
    const byPerson = (await readNodeMemory(lead.id))!
    expect(byPerson.by).toBe('human')
    expect(byPerson).not.toHaveProperty('by_name')
    expect(agentMemoryWriterNote(byPerson)).toBe(`Last written by the user at ${byPerson.at}.`)
    info.mockRestore()
    await freshMemory(lead.id, '# Garden\n- one')
  })

  // 2026-10-27 review: the owner appends at every turn end, so an append must not erase the
  // record of a worker's write; only the owner rewriting the whole file does.
  it("the owner's turn-end entry keeps a worker's record; the owner replacing the file clears it", async () => {
    ownCallers.set('worker-own-sid', worker.id)
    ownCallers.set('lead-own-sid', lead.id)
    const put = await request(createApp()).put(`/api/v1/tasks/${lead.id}/agent-memory`)
      .set('x-walnut-caller-sid', 'worker-own-sid').send({ content: 'Paint is blue, not green' })
    expect(put.status).toBe(200)
    const byWorker = (await readNodeMemory(lead.id))!
    expect(byWorker).toMatchObject({ by: `task:${worker.id}`, by_name: 'the task "Fix the fence"', by_at: byWorker.at })
    const note = `Last written by the task "Fix the fence" at ${byWorker.at}.`

    // The lead's own turn end appends an entry: the worker's record and its time stay.
    __resetTriageRateLimiter()
    const fake = fakeSession(LEAD_SID, REPORT('unchanged', 'append: Order the blue paint.'))
    await runTriage(payload(LEAD_SID, await getTask(lead.id)))
    expect(fake.askSideQuestion.mock.calls[0]![0] as string).toContain(`</own_memory>\n${note}`)
    const afterAppend = (await readNodeMemory(lead.id))!
    expect(afterAppend.text).toMatch(/Paint is blue, not green\n- \d{4}-\d{2}-\d{2}: Order the blue paint\.$/)
    expect(afterAppend).toMatchObject({ by: `task:${worker.id}`, by_name: 'the task "Fix the fence"', by_at: byWorker.at })
    expect(agentMemoryAfterCompaction({ title: 'Garden lead' }, afterAppend)).toContain(note)
    // Its own PUT append keeps it too.
    await request(createApp()).put(`/api/v1/tasks/${lead.id}/agent-memory`).set('x-walnut-caller-sid', 'lead-own-sid').send({ content: 'one more' })
    expect(agentMemoryWriterNote((await readNodeMemory(lead.id))!)).toBe(note)

    // The lead replaces the whole file: every line is its own now, and the note is gone.
    const replaced = await request(createApp()).put(`/api/v1/tasks/${lead.id}/agent-memory`)
      .set('x-walnut-caller-sid', 'lead-own-sid').send({ content: '# Garden\n- one', mode: 'replace', confirm_drop: true })
    expect(replaced.status).toBe(200)
    const mine = (await readNodeMemory(lead.id))!
    // Its own lines only now; what it left out is said back once, in its next ask.
    const { dropped: left, ...rest } = mine
    expect(rest).toEqual({ text: withPointer('# Garden\n- one'), at: mine.at })
    expect(left?.items.join('\n')).toContain('Order the blue paint')
    expect(agentMemoryAfterCompaction({ title: 'Garden lead' }, mine)).not.toContain('Last written by')
    expect(agentMemoryPrompt(mine, 'Garden lead')).not.toContain('Last written by')
    await freshMemory(lead.id, '# Garden\n- one')
  })

  // 2026-11-29, the org reflection: compacting MEMORY.md dropped rules other agents had given the VP, silently.
  it('a rewrite keeps another\'s line and his words unless confirmed, and says back every sentence it left out', async () => {
    ownCallers.set('worker-own-sid', worker.id)
    ownCallers.set('lead-own-sid', lead.id)
    const app = createApp()
    const own = (body: Record<string, unknown>) => request(app).put(`/api/v1/tasks/${lead.id}/agent-memory`).set('x-walnut-caller-sid', 'lead-own-sid').send(body)
    const start = '# Garden\n- Reports that ask nothing of him get a plain acknowledgement, never a chat line.\n- His words: "never water the roses at noon".\n- The fence supplier answers by Friday.'
    await own({ mode: 'replace', content: start, confirm_drop: true })
    await request(app).put(`/api/v1/tasks/${lead.id}/agent-memory`).set('x-walnut-caller-sid', 'worker-own-sid').send({ content: 'One audit is one message: the final report.' })
    const shorter = '# Garden\n- The fence supplier answers by Friday.'
    const res = await own({ mode: 'replace', content: shorter })
    expect(res.status).toBe(200)
    // Written, with the two guarded lines kept at its end.
    const kept = (await readNodeMemory(lead.id))!
    expect(kept.text.startsWith(`${shorter}\n\n${KEPT_HEADING}\n`)).toBe(true)
    expect(kept.text).toContain('- His words: "never water the roses at noon".')
    expect(kept.text).toMatch(/- \d{4}-\d{2}-\d{2} \(by the task "Fix the fence"\): One audit is one message: the final report\.\n- Walnut keeps every line[^\n]+$/)
    expect(res.body.kept).toHaveLength(2)
    expect(res.body.dropped).toEqual(['Reports that ask nothing of him get a plain acknowledgement, never a chat line.'])
    // The next ask says it too, and that the file holds marked lines.
    expect(kept.dropped).toMatchObject({ kept: 2 })
    const ask = agentMemoryPrompt(kept, 'Garden lead')
    expect(ask).toContain('A rewrite keeps lines marked "(by ...)"')
    expect(ask).toContain('- Reports that ask nothing of him get a plain acknowledgement, never a chat line.')
    // Another's append leaves that note in place.
    await request(app).put(`/api/v1/tasks/${lead.id}/agent-memory`).set('x-walnut-caller-sid', 'worker-own-sid').send({ content: 'Paint is blue.' })
    expect((await readNodeMemory(lead.id))!.dropped).toMatchObject({ kept: 2 })
    // Confirmed: the guarded lines go, each named back.
    const ok = await own({ mode: 'replace', content: shorter, confirm_drop: true })
    expect(ok.status).toBe(200)
    expect((await readNodeMemory(lead.id))!.text).toBe(withPointer(shorter))
    expect(ok.body.dropped.join('\n')).toContain('never water the roses at noon')
    expect(ok.body.dropped.join('\n')).toContain('One audit is one message')
    expect(ok.body).not.toHaveProperty('kept')
    await freshMemory(lead.id, '# Garden\n- one')
  })

  it('a turn-end rewrite keeps the guarded lines it dropped, and the next ask names what else it left out, once', async () => {
    ownCallers.set('worker-own-sid', worker.id)
    ownCallers.set('lead-own-sid', lead.id)
    await request(createApp()).put(`/api/v1/tasks/${lead.id}/agent-memory`).set('x-walnut-caller-sid', 'worker-own-sid').send({ content: 'One audit is one message: the final report.' })
    await request(createApp()).put(`/api/v1/tasks/${lead.id}/agent-memory`).set('x-walnut-caller-sid', 'lead-own-sid')
      .send({ content: 'Reports that ask nothing of him get a plain acknowledgement, never a chat line.' })
    __resetTriageRateLimiter()
    fakeSession(LEAD_SID, REPORT('unchanged', 'replace:\n# Garden\n- one'))
    await runTriage(payload(LEAD_SID, await getTask(lead.id)))
    const after = (await readNodeMemory(lead.id))!
    expect(after.text).toMatch(/^# Garden\n- one\n\n## Kept: [^\n]+\n- \d{4}-\d{2}-\d{2} \(by the task "Fix the fence"\): One audit is one message: the final report\.\n- Walnut keeps every line[^\n]+$/)
    expect(after.dropped).toMatchObject({ kept: 1, items: ['Reports that ask nothing of him get a plain acknowledgement, never a chat line.'] })
    __resetTriageRateLimiter()
    const fake = fakeSession(LEAD_SID, REPORT('unchanged', 'unchanged'))
    await runTriage(payload(LEAD_SID, await getTask(lead.id)))
    const ask = fake.askSideQuestion.mock.calls[0]![0] as string
    expect(ask).toContain('Your last rewrite')
    expect(ask).toContain('- Reports that ask nothing of him get a plain acknowledgement, never a chat line.')
    expect(ask).toContain('It also dropped 1 line another session or the user wrote')
    // And, once, where the lines it left out went, and where a standing rule among them belongs.
    expect(ask).toMatch(/The \d+ lines? it left out (is|are) kept word for word in left-out\.md \(agent_memory_read \{"file":"left-out\.md"\}\); a standing rule among them belongs in ORG rules/)
    // Said once: the "unchanged" answer lets it go.
    expect((await readNodeMemory(lead.id))!).not.toHaveProperty('dropped')
    await freshMemory(lead.id, '# Garden\n- one')
  })

  it('names a writer as the user reads it, whitespace collapsed, at most 60 characters', () => {
    expect(agentMemoryWriterName({ title: 'Main', org_role: 'main' } as Task)).toBe('the CEO')
    expect(agentMemoryWriterName({ title: 'Growth lead', org_role: 'lead', org_name: '  Growth \n team ' } as Task)).toBe('the Growth team VP')
    expect(agentMemoryWriterName({ title: 'Fix   the\tfence' } as Task)).toBe('the task "Fix the fence"')
    const long = agentMemoryWriterName({ title: 'w'.repeat(200) } as Task)
    expect(long.length).toBe(60)
    expect(long).toMatch(/^the task "w+\u2026"$/)
    expect(agentMemoryWriterName(undefined)).toBe('an agent')
  })

  it('a completed task keeps its file (409), so the write never announces the completion again', async () => {
    const done = (await addTask({ title: 'Done lead', project: 'Garden' })).task
    await updateTaskRaw(done.id, { org_role: 'lead', phase: 'COMPLETE' } as never)
    const res = await request(createApp()).put(`/api/v1/tasks/${done.id}/agent-memory`).send({ content: 'late' })
    expect(res.status).toBe(409)
    expect((await readNodeMemory(done.id))!).toBeUndefined()
  })

  it('task_get does not show it', async () => {
    const view = taskView(await getTask(lead.id) as unknown as Record<string, unknown>)
    expect(view).not.toHaveProperty('agent_memory')
  })

  it('no task list carries it, slim or minimal', async () => {
    for (const minimal of [false, true]) {
      const page = await queryTasksSlimPage({}, { minimal })
      const row = page.tasks.find((t) => t.id === lead.id) as Record<string, unknown> | undefined
      expect(row).toBeDefined()
      expect(row).not.toHaveProperty('agent_memory')
    }
    expect((await readNodeMemory(lead.id))!?.text).toBe('# Garden\n- one')
  })
})

// 2026-11-12: a node's memory folder (memory-folder.ts) holds the rest of the prompt blocks a cap
// moved there and the node's own longer notes, read and written through the same route family.
describe('the memory folder routes', () => {
  it('a note is written, listed beside what Walnut moved, read back, and removed; Walnut\'s names are refused', async () => {
    const app = createApp()
    const { writeOverflows } = await import('../../../src/core/sessions/memory-folder.js')
    await writeOverflows(lead.id, 'context', [{ id: 'fleet', file: 'fleet.0123abcd.md', title: 'Your machines', part: 'context', text: 'The rest.', chars: 9 }])
    const put = await request(app).put(`/api/v1/tasks/${lead.id}/memory-files/fence-plan.md`).send({ content: '# Fence\n- paint Friday' })
    expect(put.status).toBe(200)
    expect(put.body).toMatchObject({ name: 'fence-plan.md', removed: false, count: 1 })
    const list = await request(app).get(`/api/v1/tasks/${lead.id}/memory-files`)
    expect(list.body.files.map((f: { name: string; walnut: boolean }) => [f.name, f.walnut])).toEqual([['fence-plan.md', false], ['fleet.0123abcd.md', true], ['left-out.md', true]])
    const read = await request(app).get(`/api/v1/tasks/${lead.id}/memory-files/fleet.0123abcd.md`)
    expect(read.status).toBe(200)
    expect(read.body.text).toContain('The rest.')
    const refused = await request(app).put(`/api/v1/tasks/${lead.id}/memory-files/fleet.md`).send({ content: 'mine' })
    expect(refused.status).toBe(409)
    // The lines its rewrites left out are Walnut's too: a node never writes or removes them.
    for (const content of ['mine', '']) {
      expect((await request(app).put(`/api/v1/tasks/${lead.id}/memory-files/${LEFT_OUT_FILE}`).send({ content })).status).toBe(409)
    }
    const bad = await request(app).get(`/api/v1/tasks/${lead.id}/memory-files/..%2Fsecret.md`)
    expect(bad.status).toBe(400)
    expect((await request(app).put(`/api/v1/tasks/${lead.id}/memory-files/fence-plan.md`).send({ content: '' })).body.removed).toBe(true)
    expect((await request(app).get(`/api/v1/tasks/${lead.id}/memory-files/fence-plan.md`)).status).toBe(404)
  })
})
