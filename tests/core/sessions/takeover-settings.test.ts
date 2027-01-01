/**
 * What a moved or switched session takes over from the one it replaces
 * (src/core/sessions/takeover-settings.ts). TAKEOVER must name every field of SessionRecord: a new
 * one fails here until someone says whether it goes along, so a setting is never left behind silently.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { acpModelChanged, carriedRow, carriedRowInto, keptSettings, TAKEOVER } from '../../../src/core/sessions/takeover-settings.js'
import { sessionStartPhase } from '../../../src/core/phase.js'
import type { EngineSwitchState, SessionRecord } from '../../../src/core/types.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')

function sessionRecordFields(): string[] {
  const src = fs.readFileSync(path.join(ROOT, 'src/core/types.ts'), 'utf8')
  const start = src.indexOf('export interface SessionRecord {')
  const body = src.slice(start, src.indexOf('\n}', start))
  return [...body.matchAll(/^ {2}([A-Za-z_][A-Za-z0-9_]*)\??:/gm)].map((m) => m[1]!)
}
const fieldsOf = (kind: string) => Object.entries(TAKEOVER).filter(([, v]) => v === kind).map(([k]) => k).sort()

const move = { id: 'es-1', move: true, to: { host: 'cloud', engine: 'codex' } } as unknown as EngineSwitchState
const pin = (id: string) => ({ msgId: id, label: id, role: 'assistant' as const, pinnedAt: '2026-12-01T00:00:00Z' }) as never
const comment = (id: string, o: Record<string, unknown> = {}) => ({ id, msgId: 'm', role: 'assistant', quote: { exact: 'x' }, text: 'x', comment: id, createdAt: '2026-12-01T00:00:00Z', ...o }) as never

describe('every field of a session says whether a move takes it', () => {
  it('TAKEOVER names each field of SessionRecord, and nothing else', () => {
    const fields = sessionRecordFields()
    expect(fields.length).toBeGreaterThan(100)
    expect(Object.keys(TAKEOVER).sort()).toEqual([...fields].sort())
  })

  it('each field said to go along on the row is written by carriedRow', () => {
    const full = {
      output_mode: 'rich', human_note: 'mine', pinnedMessages: [pin('a')], passageComments: [comment('c')], threadAnchors: [{ msgId: 'a' }], threadMeta: [{ rootId: 'a' }],
    } as unknown as SessionRecord
    expect(Object.keys(carriedRow(full, { sameTranscript: true })).sort()).toEqual([...fieldsOf('row'), ...fieldsOf('fork')].sort())
    expect(Object.keys(carriedRow(full)).sort()).toEqual(fieldsOf('row'))
  })
})

describe('the settings a move starts the new session with', () => {
  it('an ACP engine keeps the model someone picked, with its effort, under either name of the control', async () => {
    for (const key of ['reasoning_effort', 'thought_level']) {
      const kept = await keptSettings({ engine: 'codex', acpModel: 'gpt-x', acpConfig: { model: 'gpt-x', [key]: 'high' } } as never, move, 'codex', 'cloud')
      expect(kept.model, key).toBe('gpt-x[high]')
    }
    expect((await keptSettings({ engine: 'pi', acpModel: 'm1', acpConfig: { model: 'm1' } } as never, move, 'pi', 'cloud')).model).toBe('m1')
  })

  it('an ACP session nobody picked a model for takes the new host\'s default, and a change is said', async () => {
    expect((await keptSettings({ engine: 'codex', acpModel: 'gpt-x' } as never, move, 'codex', 'cloud')).model).toBeUndefined()
    expect(await acpModelChanged({ acpModel: 'gpt-x' }, { acpModel: 'gpt-y', engine: 'codex' })).toMatch(/gpt-x before the move and runs on gpt-y/)
    expect(await acpModelChanged({ acpModel: 'openai.gpt-x[high]' }, { acpModel: 'gpt-x', engine: 'codex' })).toBeUndefined()
  })

  it('the default model of its subagents goes along, and a model held for one turn does not', async () => {
    const claude = { ...move, to: { host: 'cloud', engine: 'claude' } } as EngineSwitchState
    expect((await keptSettings({ cliModel: 'opus', subagentModel: 'opus' } as never, claude, 'claude', 'cloud')).subagentModel).toBe('opus')
    const kept = await keptSettings({ cliModel: 'opus', modelTemporary: { from: 'sonnet' } } as never, claude, 'claude', 'cloud')
    expect(kept.model).toBe('sonnet')
  })

  it('a model the new host does not offer is said', async () => {
    const claude = { ...move, to: { host: 'cloud', engine: 'claude' } } as EngineSwitchState
    const kept = await keptSettings({ cliModel: 'not a model at all' } as never, claude, 'claude', 'cloud')
    expect(kept.model).toBeUndefined()
    expect(kept.left).toContain('not a model at all')
  })
})

describe('what a person left on the row', () => {
  it('as text only the comments still to be sent go along; a fork takes them all', () => {
    const old = { passageComments: [comment('open'), comment('sent', { sentAt: 'x' }), comment('gone', { removedAt: 'x' })] } as unknown as SessionRecord
    expect(carriedRow(old).passageComments?.map((c) => c.id)).toEqual(['open'])
    expect(carriedRow(old, { sameTranscript: true }).passageComments).toHaveLength(3)
  })

  it('a switch back: the row left has the newest word when it was given the earlier one\'s, else both are joined', () => {
    const into = { pinnedMessages: [pin('a')], output_mode: 'rich' } as unknown as SessionRecord
    const old = { pinnedMessages: [pin('b')] } as unknown as SessionRecord
    expect(carriedRowInto(old, into, true).pinnedMessages?.map((p) => p.msgId)).toEqual(['b'])
    expect(carriedRowInto(old, into, false).pinnedMessages?.map((p) => p.msgId)).toEqual(['a', 'b'])
    // A pin taken off since stays off.
    expect(carriedRowInto({} as SessionRecord, into, true).pinnedMessages).toEqual([])
  })
})

describe('a start with nothing to say puts no task to work', () => {
  it('idle leaves a task that is finished, waits or is the person\'s turn as it is; every other start is work', () => {
    expect(sessionStartPhase('COMPLETE', true)).toBeNull()
    expect(sessionStartPhase('COMPLETE', false)).toBe('IN_PROGRESS')
    expect(sessionStartPhase('NEED_ACTION', true)).toBeNull()
    expect(sessionStartPhase('NEED_ACTION', false)).toBe('IN_PROGRESS')
    expect(sessionStartPhase('WAITING', true)).toBeNull()
    expect(sessionStartPhase('TODO', true)).toBe('IN_PROGRESS')
    expect(sessionStartPhase(undefined, true)).toBe('IN_PROGRESS')
  })

  it('every place a session start writes its task\'s phase asks sessionStartPhase', () => {
    for (const [f, n] of [['src/providers/claude-code-session.ts', 3], ['src/core/session-channel/leader-tasks.ts', 1]] as const) {
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8')
      expect([...src.matchAll(/sessionStartPhase\(/g)].length, f).toBe(n)
    }
  })
})

describe('the model id a start hands its engine', () => {
  it('an ACP engine\'s ids are its own; Claude\'s stay checked for a command line', async () => {
    const { launchModel } = await import('../../../src/core/sessions/task-launch-plan.js');
    for (const id of ['vendor@model-1', '["provider","model/with space"]', 'openai/gpt-x:high']) expect(launchModel(id, 'codex')).toBe(id);
    expect(launchModel('bad\nmodel', 'codex')).toBeUndefined();
    expect(launchModel('opus; rm -rf x', 'claude')).toBeUndefined();
  });
});
