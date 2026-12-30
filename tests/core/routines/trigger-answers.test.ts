/**
 * The noisy-trigger brake (src/core/routines/trigger-answers.ts, trigger-ack-streak.ts): which turns
 * record an answer, how the streak counts, when the next fire says so. A trigger whose fires are
 * repeatedly answered with the agent-ack line alone is too noisy, so the session must be told.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const recordFireAnswer = vi.fn(async () => 'recorded')
vi.mock('../../../src/web/routes/cron.js', () => ({ getCronService: () => ({ recordFireAnswer }) }))

import { EventNames, type BusEvent } from '../../../src/core/event-bus.js'
import {
  ACK_STREAK_LINE, ackRun, ackStreak, ackStreakDue, ackStreakNoteText, fireWasNoted, isChangeCall, LOOK_OPS, noteFireRow,
  onTriggerAnswerEvent, _clearTriggerAnswersForTest, _setReadonlyOpsForTest, _setStreamBufferForTest,
} from '../../../src/core/routines/trigger-answers.js'
import { fireAnswerRefusal, withFireAnswer } from '../../../src/core/cron/trigger-audit.js'
import type { TriggerAuditEntry } from '../../../src/core/cron/types.js'
import { listOps } from '../../../src/ops/index.js'

const READONLY = listOps().filter((op) => op.tags.readonly).map((op) => op.name)

type Took = { lines: (string[] | undefined)[]; startsWithLine: boolean; tools: { name: string; input?: Record<string, unknown> }[]; text?: string }
const turns = new Map<string, Took>()
const ev = (name: string, data: Record<string, unknown>) => ({ name, data } as unknown as BusEvent)
/** A turn that took `lines` (each a line's rows) and called `tools`, ended on `text`. */
const turn = (sessionId: string, lines: (string[] | undefined)[], text: string, more: Record<string, unknown> = {}, tools: Took['tools'] = [], startsWithLine = true, said = text) => {
  turns.set(sessionId, { lines, startsWithLine, tools, text: said })
  return onTriggerAnswerEvent(ev(EventNames.SESSION_RESULT, { sessionId, result: text, ...more }))
}
const ACK = '<walnut-turn status="agent-ack"/>'
const fired = (answer?: 'ack' | 'words', seq = 1, more: Partial<TriggerAuditEntry> = {}): TriggerAuditEntry => ({ atMs: seq, outcome: 'fired', seq, ...(answer ? { answer } : {}), ...more })

beforeEach(() => {
  _clearTriggerAnswersForTest(); recordFireAnswer.mockClear(); turns.clear()
  _setStreamBufferForTest({ turnTookAndDid: (sid) => turns.get(sid) })
  _setReadonlyOpsForTest(READONLY)
})
afterEach(() => { _clearTriggerAnswersForTest(); _setStreamBufferForTest(null) })

describe('the run', () => {
  it('counts the newest fires answered with the ack line alone, and stops at words or an unknown answer', () => {
    expect(ackStreak(undefined)).toBe(0)
    expect(ackStreak([fired('ack'), fired('ack'), fired('words'), fired('ack')])).toBe(2)
    // Quiet checks between fires do not break it; an unanswered older fire does.
    expect(ackStreak([fired('ack'), { atMs: 0, outcome: 'quiet' }, fired('ack')])).toBe(2)
    expect(ackStreak([fired('ack'), fired(), fired('ack'), fired('ack')])).toBe(1)
    // Fires still in their turn at the top are passed over, however many.
    expect(ackStreak([fired(), fired(), fired('ack'), fired('ack')])).toBe(2)
    // Only fires since the trigger last changed count: a check fixed as asked starts over.
    expect(ackStreak([fired('ack', 9), fired('ack', 8), fired('ack', 7), fired('ack', 6)], 8)).toBe(2)
  })

  it('is due at three, once per run, and the fire that said so may still be in its turn', () => {
    const three = [fired('ack', 3), fired('ack', 2), fired('ack', 1)]
    expect(ackStreakDue(ackRun(three))).toBe(true)
    expect(ackStreakDue(ackRun(three.slice(1)))).toBe(false)
    // The fourth carried the line: answered, or still in its turn, the fifth does not say it again.
    expect(ackStreakDue(ackRun([fired('ack', 4, { ackNote: true }), ...three]))).toBe(false)
    expect(ackStreakDue(ackRun([fired(undefined, 4), ...three], { noted: fireWasNoted('mx-1') }))).toBe(true)
    noteFireRow('qm-trigger-f4', 'mx-1', { seq: 4 }, true)
    expect(ackStreakDue(ackRun([fired(undefined, 4), ...three], { noted: fireWasNoted('mx-1') }))).toBe(false)
    expect(ackStreakDue(ackRun([fired(undefined, 4), ...three], { noted: fireWasNoted('mx-2') }))).toBe(true)
    // A streak that jumped past three (two fires answered at once) is still due.
    expect(ackStreakDue(ackRun([fired('ack', 5), fired('ack', 4), ...three]))).toBe(true)
    // Words start a new run, which says so again at three.
    const again = [fired('ack', 9), fired('ack', 8), fired('ack', 7), fired('words', 6), fired('ack', 5, { ackNote: true }), ...three]
    expect(ackStreakDue(ackRun(again))).toBe(true)
    // A run that fills the 10-row log says so again once the fire that said it leaves the log.
    const full = Array.from({ length: 10 }, (_, i) => fired('ack', 20 - i))
    expect(ackStreakDue(ackRun(full))).toBe(true)
    expect(ackStreakDue(ackRun(full.map((e, i) => (i === 9 ? { ...e, ackNote: true } : e))))).toBe(false)
    expect(ackStreakNoteText(3, 'mx-1')).toContain('the last 3 fires of this trigger (mx-1) each ended on the agent-ack line alone with nothing changed')
    expect(ACK_STREAK_LINE).toBe(3)
  })
})

describe('the answer of a fire\'s own turn', () => {
  it('a turn of fires records ack or words on each of them, with whether it carried the line', async () => {
    noteFireRow('qm-trigger-fa', 'mx-1', { epoch: 'e1', seq: 3 }, true)
    await turn('s1', [['qm-trigger-fa']], ACK)
    expect(recordFireAnswer).toHaveBeenCalledWith('mx-1', expect.objectContaining({ epoch: 'e1', seq: 3 }), 'ack', true)
    noteFireRow('qm-trigger-fb', 'mx-1', { epoch: 'e1', seq: 5 })
    await turn('s1', [['qm-trigger-fb']], 'Bed b01 is at 72%: told Alice.')
    expect(recordFireAnswer).toHaveBeenLastCalledWith('mx-1', expect.objectContaining({ seq: 5 }), 'words', false)
    // Two fires (one trigger, or two) taken by one turn: each gets the answer.
    recordFireAnswer.mockClear()
    noteFireRow('qm-trigger-fc', 'mx-1', { seq: 6 }); noteFireRow('qm-trigger-fd', 'mx-1', { seq: 7 }); noteFireRow('qm-trigger-fe', 'mx-2', { seq: 1 })
    await turn('s2', [['qm-trigger-fc'], ['qm-trigger-fd', 'qm-trigger-fe']], ACK)
    expect(recordFireAnswer.mock.calls.map((c) => [c[0], (c[1] as { seq: number }).seq, c[2]])).toEqual([['mx-1', 6, 'ack'], ['mx-1', 7, 'ack'], ['mx-2', 1, 'ack']])
    // A second result for the same turn records nothing more.
    await turn('s2', [['qm-trigger-fc']], ACK)
    expect(recordFireAnswer).toHaveBeenCalledTimes(3)
  })

  it('a turn that ended on the ack line after changing something answered in words', async () => {
    const calls: [string, Record<string, unknown>?][] = [
      ['Edit'], ['mcp__walnut__task_send'], ['mcp__walnut__trigger_update'], ['Bash', { command: 'walnut tools call task_send \'{}\'' }],
      ['Bash', { command: 'git commit -m x' }],
    ]
    for (const [i, [name, input]] of calls.entries()) {
      noteFireRow(`qm-trigger-c${i}`, 'mx-1', { seq: 10 + i })
      await turn('s3', [[`qm-trigger-c${i}`]], ACK, {}, [{ name: 'Read' }, { name, ...(input ? { input } : {}) }])
      expect(recordFireAnswer, name).toHaveBeenLastCalledWith('mx-1', expect.objectContaining({ seq: 10 + i }), 'words', false)
    }
    // Reads and analysis commands change nothing: they are what the check should have run.
    for (const [name, input] of [['Read'], ['Grep'], ['Bash', { command: 'python3 count_seeds.py --beds new' }], ['mcp__walnut__task_get'],
      ['mcp__walnut__host_exec'], ['mcp__walnut__trigger_list'], ['mcp__walnut__api', { method: 'GET' }], ['Bash', { command: "walnut tools call task_list '{}'" }]] as const) {
      expect(isChangeCall(name, input as Record<string, unknown> | undefined), name).toBe(false)
    }
    // Every untagged op of the registry writes, and any other server's tool is unknown, so a change.
    for (const [name, input] of [['mcp__walnut__org_send'], ['mcp__walnut__task_update_bulk'], ['mcp__walnut__message_send_now'], ['mcp__walnut__browser'],
      ['mcp__walnut__api', { method: 'POST' }], ['mcp__slack__post_message'], ['Bash', { command: "walnut tools call org_send '{}'" }]] as const) {
      expect(isChangeCall(name, input as Record<string, unknown> | undefined), name).toBe(true)
    }
    // Words to anyone before the ack line answered the fire in words.
    noteFireRow('qm-trigger-w', 'mx-1', { seq: 30 })
    await turn('s3', [['qm-trigger-w']], ACK, {}, [], true, `Bed b01 is too dry.\n${ACK}`)
    expect(recordFireAnswer).toHaveBeenLastCalledWith('mx-1', expect.objectContaining({ seq: 30 }), 'words', false)
  })

  // The class guard of the look list: each name is a registry op the registry does not call readonly.
  it('every look op is in the registry and not tagged readonly', () => {
    const all = new Map(listOps().map((op) => [op.name, op]))
    for (const name of LOOK_OPS) {
      expect(all.has(name), `${name} left the registry: drop it from LOOK_OPS`).toBe(true)
      expect(all.get(name)!.tags.readonly, `${name} is tagged readonly now: drop it from LOOK_OPS`).not.toBe(true)
    }
  })

  it('a turn that also took anything else, began before its lines, failed, or is not over records nothing', async () => {
    noteFireRow('qm-trigger-fa', 'mx-1', { seq: 1 })
    await turn('s4', [['qm-trigger-fa'], ['person-row']], ACK)
    await turn('s5', [['person-row'], ['qm-trigger-fa']], ACK)
    await turn('s6', [['qm-trigger-fa'], undefined], ACK)
    await turn('s7', [['qm-trigger-fa']], ACK, {}, [], false)
    await turn('s8', [], ACK)
    await turn('s9', [['qm-trigger-fa']], ACK, { isError: true })
    await turn('s9', [['qm-trigger-fa']], ACK, { backgroundActive: true })
    await turn('s9', [['qm-trigger-fa']], ACK, { teamActive: true })
    await onTriggerAnswerEvent({ ...ev(EventNames.SESSION_RESULT, { sessionId: 's9', result: ACK }), late: true } as BusEvent)
    expect(recordFireAnswer).not.toHaveBeenCalled()
    // Its end, once it comes, records it.
    await turn('s9', [['qm-trigger-fa']], ACK)
    expect(recordFireAnswer).toHaveBeenCalledTimes(1)
  })

  it('the History row takes an answer once, on the fire it names', () => {
    const list = [fired(undefined, 2), { atMs: 1, outcome: 'fired' as const, seq: 1, epoch: 'e' }]
    expect(fireAnswerRefusal(list, { seq: 1, epoch: 'e' })).toBeNull()
    expect(withFireAnswer(list, { seq: 1, epoch: 'e' }, 'ack', true)[1]).toMatchObject({ seq: 1, answer: 'ack', ackNote: true })
    expect(fireAnswerRefusal(list, { seq: 1 })).toBe('no-row')
    expect(fireAnswerRefusal([fired('words', 3)], { seq: 3 })).toBe('answered')
    expect(withFireAnswer([fired('words', 3)], { seq: 3 }, 'ack')[0]).toMatchObject({ answer: 'words' })
    expect(fireAnswerRefusal(undefined, { seq: 3 })).toBe('no-row')
  })
})

// The class guard: every place that builds a fire's message for a session either carries the
// streak's line or is listed with why it cannot, and the one that delivers notes the fire's row.
describe('every trigger message a session gets goes through the brake', () => {
  it('each buildTriggerMessage call is wrapped by withAckStreakNote or listed here', async () => {
    const fs = await import('node:fs')
    const { execFileSync } = await import('node:child_process')
    const hits = execFileSync('git', ['grep', '-n', 'buildTriggerMessage(', '--', 'src'], { encoding: 'utf8' }).trim().split('\n')
      .filter((l) => !l.startsWith('src/providers/trigger-envelope-core.ts:') && !/^\S+:\d+:\s*(export|\*|\/\/)/.test(l))
    const EXEMPT: Record<string, string> = {
      // Audit text of a fire a host already delivered with its own envelope: the session never reads this copy.
      "src/core/routines/trigger-events.ts:        : buildTriggerMessage(job, fresh, promptOf(job), { deliveredAtMs: h.atMs });": 'host-delivered copy',
      // The two forms of one fire: whoever asks for them (fireTextOf, below) wraps both.
      "src/core/routines/trigger-fire-text.ts:    full: buildTriggerMessage(job, fires, prompt, opts),": 'inside fireTextOf',
      "src/core/routines/trigger-fire-text.ts:    repeat: line.length < prompt.trim().length ? buildTriggerMessage(job, fires, line, opts) : null,": 'inside fireTextOf',
      // A host's own delivery while no server claims the fire: it holds no fire log.
      "src/providers/daemon-trigger-runs.ts:        : buildTriggerMessage({ name: entry.def.name }, batch.fires, spec.prompt, { deliveredAtMs: now })": 'built on a host',
    }
    const forms = execFileSync('git', ['grep', '-n', 'fireTextOf(', '--', 'src'], { encoding: 'utf8' }).trim().split('\n')
      .filter((l) => !/^\S+:\d+:\s*(export|\*|\/\/)/.test(l))
    expect(forms.length).toBeGreaterThan(0)
    const bare = (l: string): boolean => !/await withAckStreakNote\(job, (?:buildTriggerMessage|fireTextOf)\(/.test(l)
    const unlisted = [...hits, ...forms].map((l) => l.replace(/:\d+:/, ':')).filter((l) => bare(l) && !(l in EXEMPT))
    expect(unlisted, 'a new place builds a trigger message for a session: wrap it with withAckStreakNote (trigger-events.ts) or list why it cannot').toEqual([])
    const events = fs.readFileSync('src/core/routines/trigger-events.ts', 'utf8')
    expect(events).toContain('if (fire && fresh[0]) noteFireRow(messageId, job.id, fresh[0], fire.noted);')
    expect(events).toContain('noteFireRow(h.messageId, job.id, fresh[0])')
    // Walnut's own words go inside the envelope's body.
    expect(events).toContain('addToEnvelopeBody(text, note)')
  })
})
