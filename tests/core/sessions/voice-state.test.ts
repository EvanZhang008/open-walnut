/**
 * What a voice message to Main carries (src/core/sessions/voice-state.ts, the `voice-state` hint): the team's
 * three lists as they stand now. Only a voice message, only to Main, only with the experiment on; whole the
 * first time, then only the lists that moved; at most 15 tasks a list, and a bound in bytes.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-voice-state'))
const store = vi.hoisted(() => ({ tasks: [] as unknown[] }))
vi.mock('../../../src/core/task-manager.js', () => ({
  taskStoreSnapshot: async () => store.tasks,
  listTasksByIds: async (ids: string[]) => store.tasks.filter((t) => ids.includes((t as { id: string }).id)),
  listTasks: async () => store.tasks,
}))
vi.mock('../../../src/core/org/reflection/team-guidance-hint.js', () => ({ teamGuidanceFor: async () => null }))

import type { Config, SessionHintState, Task } from '../../../src/core/types.js'
import { effectiveHints } from '../../../src/core/hints/hint-registry.js'
import { advanceHintState, planHints, prepareHintedSend } from '../../../src/core/hints/hint-send.js'
import { VOICE_STATE_MAX_BYTES, voiceStateFor, voiceStateIdentity, voiceStateOf, voiceStateText } from '../../../src/core/sessions/voice-state.js'

const KIND = 'voice-state'
const SID = 'main-session-1'
const T0 = Date.parse('2026-12-29T10:00:00Z')

const main = { id: 'main', title: 'Main', phase: 'WAITING', status: 'in_progress', org_role: 'main', project: '' } as unknown as Task
const vp = { id: 'vp', title: 'Orchard VP', phase: 'WAITING', status: 'in_progress', org_role: 'lead', project: 'Orchard', parent_task_id: 'main', user_status: { state: 'working', now: 'leading' } } as unknown as Task
const task = (id: string, title: string, s: Record<string, unknown>): Task => ({
  id, title, phase: s.state === 'needs' ? 'NEED_ACTION' : s.state === 'working' ? 'IN_PROGRESS' : 'WAITING',
  status: 'in_progress', project: 'Orchard', parent_task_id: 'vp', user_status: s,
}) as unknown as Task
const needs = (n: number, title = `Pick the paint for gate ${n}`, ask = `Is green fine for gate ${n}?`) => task(`n${n}`, title, { state: 'needs', source: 'session', ask })
const working = (n: number, now = `sanding gate ${n}`) => task(`w${n}`, `Sand gate ${n}`, { state: 'working', now, reportBy: 'self' })
const waiting = (n: number) => task(`q${n}`, `Hang gate ${n}`, { state: 'waiting', kind: 'task', waitingOn: `the hinges of gate ${n}` })
const many = <T>(count: number, one: (n: number) => T): T[] => Array.from({ length: count }, (_, i) => one(i + 1))
const textOf = (tasks: Task[]) => voiceStateText(voiceStateOf(main, [main, vp, ...tasks]))

describe('the lists', () => {
  it('say what needs the user, what is worked on and what waits, each task with its id', () => {
    const text = textOf([needs(1), working(1), waiting(1)])
    expect(text).toContain('Needs the user (1):\n- Pick the paint for gate 1 [n1]: Is green fine for gate 1?')
    expect(text).toMatch(/Working \(\d\):[\s\S]*- Sand gate 1 \[w1\]: last said: sanding gate 1/)
    expect(text).toMatch(/Waiting \(\d\):[\s\S]*- Hang gate 1 \[q1\]: the hinges of gate 1/)
  })

  it('words that are no thing waited for read as they stand', () => {
    const text = textOf([task('q1', 'Sort the photos', { state: 'waiting', kind: 'not-started', waitingOn: 'Marked in progress; no session runs it' })])
    expect(text).toContain('[q1]: Marked in progress; no session runs it')
  })

  it('what a session said is not told as what it does now; what Walnut or someone else wrote is as it is', () => {
    const own = task('w1', 'Count the bowls', { state: 'working', now: 'Stopped, nothing counted yet', reportBy: 'self' })
    const walnut = task('w2', 'Fire the kiln', { state: 'working', now: 'Its build runs' })
    const lead = task('w3', 'Glaze the cups', { state: 'working', now: 'glazing, says its lead', reportBy: 'task:vp' })
    const text = textOf([own, walnut, lead])
    expect(text).toContain('[w1]: last said: Stopped, nothing counted yet')
    expect(text).toContain('[w2]: Its build runs')
    expect(text).toContain('[w3]: glazing, says its lead')
  })

  it('an empty list says so', () => {
    expect(textOf([working(1)])).toContain('Needs the user: nothing.')
  })

  it('hold at most 15 tasks each and count the rest', () => {
    const text = textOf([...many(20, (n) => task(`n${n}`, `Gate ${n}`, { state: 'needs', source: 'session', ask: 'Ok?' }))])
    expect(text).toContain('Needs the user (20):')
    expect(text.match(/^- Gate \d+ \[n\d+\]/gm)).toHaveLength(15)
    expect(text).toContain('- and 5 more')
  })

  it('stay under the bound with long titles in a script of three bytes a letter, and still count every task', () => {
    const long = '\u67f1\u5b50'.repeat(80)
    const state = voiceStateOf(main, [main, vp, ...many(20, (n) => needs(n, long, long)), ...many(20, (n) => working(n, long)), ...many(20, waiting)])
    const lists = state.map((l) => l.text).join('\n')
    expect(Buffer.byteLength(lists)).toBeLessThanOrEqual(VOICE_STATE_MAX_BYTES)
    const shown = state[0]!.text.match(/\[n\d+\]/g)!.length
    expect(shown).toBeGreaterThan(0)
    expect(state[0]!.text).toContain(`- and ${20 - shown} more`)
  })

  it('hold 15 tasks each with titles of 20 letters and words in a script of three bytes a letter', () => {
    const cjk = (letters: number, n: number) => `${'\u67f1\u5b50'.repeat(letters / 2 - 1)}${String(n).padStart(2, '0')}`
    const id = (n: number) => `gatetask-${1000 + n}`
    const row = (n: number, s: Record<string, unknown>) => ({ ...task(id(n), cjk(20, n), s), id: id(n) }) as Task
    for (const said of [20, 60]) {
      const words = '\u7a91\u7089'.repeat(said / 2)
      const state = voiceStateOf(main, [main,
        ...many(15, (n) => ({ ...row(n, { state: 'needs', source: 'session', ask: words }), parent_task_id: 'main' }) as Task),
        ...many(15, (n) => ({ ...row(100 + n, { state: 'working', now: words, reportBy: 'self' }), parent_task_id: 'main' }) as Task),
        ...many(15, (n) => ({ ...row(200 + n, { state: 'waiting', kind: 'outside', waitingOn: words }), parent_task_id: 'main' }) as Task)])
      console.log(`voice-state bytes, 15 titles of 20 letters, words of ${said}: ${state.map((l) => `${l.key} ${Buffer.byteLength(l.text)}`).join(', ')}`)
      for (const l of state) {
        expect(l.count).toBe(15)
        expect(l.text.match(/\[gatetask-\d+\]: /g), l.key).toHaveLength(15)
        expect(l.text).not.toContain('more')
      }
    }
  })

  it('a made-up team of ordinary size: its bytes, first time and after one task moved', () => {
    const team = [...many(3, needs), ...many(5, (n) => working(n)), ...many(4, waiting)]
    const before = voiceStateOf(main, [main, vp, ...team])
    const after = voiceStateOf(main, [main, vp, ...team.filter((t) => t.id !== 'n3')])
    const first = Buffer.byteLength(voiceStateText(before))
    const moved = Buffer.byteLength(voiceStateText(after, voiceStateIdentity(before)))
    console.log(`voice-state bytes: first ${first}, one list moved ${moved}, bound ${VOICE_STATE_MAX_BYTES}`)
    expect(first).toBeLessThan(1_600)
    expect(moved).toBeLessThan(500)
  })
})

describe('sent once', () => {
  const config = { session: { output_mode: 'markdown' } } as Pick<Config, 'session'>
  type Rec = { claudeSessionId: string; hintState?: SessionHintState; lastCompactUuid?: string }
  let at = T0
  const say = (rec: Rec, tasks: Task[] | null): string | undefined => {
    const plan = planHints({
      hints: effectiveHints(config), target: { sessionId: rec.claudeSessionId, role: 'main' }, record: rec, config,
      ...(tasks ? { voiceState: voiceStateOf(main, [main, vp, ...tasks]) } : {}),
    })
    rec.hintState = advanceHintState(rec.hintState, rec, plan.told, { now: (at += 1000) })
    return plan.carried.find((h) => h.kind === KIND)?.text
  }

  it('whole the first time, not again while nothing moved, then only the list that moved', () => {
    const rec: Rec = { claudeSessionId: SID }
    const team = [needs(1), needs(2), working(1), waiting(1)]
    expect(say(rec, team)).toContain('Working (')
    expect(say(rec, team)).toBeUndefined()
    // A typed message in between carries none, and forgets nothing.
    expect(say(rec, null)).toBeUndefined()
    expect(say(rec, team)).toBeUndefined()
    const moved = say(rec, team.slice(1))!
    expect(moved).toContain('Needs the user (1, was 2):')
    expect(moved).toContain('[n2]')
    expect(moved).not.toContain('Working')
    expect(moved).not.toContain('Waiting')
    expect(say(rec, team.slice(1))).toBeUndefined()
    // The last one of a list goes, and comes back.
    expect(say(rec, team.slice(2))).toContain('Needs the user: nothing (was 1).')
    expect(say(rec, team.slice(1))).toContain('Needs the user (1, was 0):')
    // Another task in place of one: as many as before.
    expect(say(rec, [needs(3), ...team.slice(2)])).toContain('Needs the user (1):')
  })

  it('whole again after a compaction', () => {
    const rec: Rec = { claudeSessionId: SID }
    const team = [needs(1), working(1)]
    say(rec, team)
    rec.lastCompactUuid = 'c1'
    const text = say(rec, team)
    expect(text).toContain('Needs the user (1):')
    expect(text).toContain('Working (')
    expect(say(rec, team)).toBeUndefined()
  })
})

describe('who gets it', () => {
  const on = { session: { output_mode: 'markdown' }, experimental: { voice_central: true } } as unknown as Config
  const carried = async (over: { taskId?: string; voice?: boolean; sentBy?: 'person' | 'agent'; config?: Config } = {}) => {
    const config = over.config ?? on
    const { saveConfig } = await import('../../../src/core/config-manager.js')
    await saveConfig(config)
    const prepared = await prepareHintedSend(SID, { claudeSessionId: SID, taskId: over.taskId ?? 'main' } as never, 'what needs me?', {
      config, sentBy: over.sentBy ?? 'person', threads: false, ...(over.voice === false ? {} : { requested: { 'voice-reply': {} } }),
    })
    return prepared.enqueueText.includes(`Walnut (${KIND})`)
  }
  afterEach(() => { store.tasks = [] })

  it('a voice message of the person to Main, with the experiment on', async () => {
    store.tasks = [main, vp, needs(1)]
    expect(await carried()).toBe(true)
    expect(await carried({ voice: false })).toBe(false)
    expect(await carried({ taskId: 'n1' })).toBe(false)
    expect(await carried({ taskId: 'vp' })).toBe(false)
    expect(await carried({ sentBy: 'agent' })).toBe(false)
    expect(await carried({ config: { session: { output_mode: 'markdown' } } as unknown as Config })).toBe(false)
  })

  it('nothing for another task, whatever asks', async () => {
    store.tasks = [main, vp, needs(1)]
    expect(await voiceStateFor(vp)).toBeNull()
    expect(await voiceStateFor(undefined)).toBeNull()
  })
})
