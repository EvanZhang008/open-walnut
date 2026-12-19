/**
 * The `team-guidance` message hint (hint-registry.ts, core/org/reflection/team-guidance-hint.ts): the
 * lines a node's reflection wrote reach the sessions it manages when they start, after a compaction
 * and when the lines change, never every turn; a session whose manager has none hears nothing.
 * Which node manages a task is team.ts managerOf: a VP's projects' tasks, the CEO's VPs and the
 * tasks no VP leads.
 */
import { describe, expect, it } from 'vitest'
import type { SessionHintState, Task } from '../../../src/core/types.js'
import { effectiveHints, findHint } from '../../../src/core/hints/hint-registry.js'
import { advanceHintState, hintTargetOf, planHints } from '../../../src/core/hints/hint-send.js'
import { guidanceRoomLeft, quotedLinesCut, quotedRoomLeft, teamGuidanceChangeText, teamGuidanceIdentity, teamGuidanceText, type TeamGuidanceState } from '../../../src/core/org/reflection/team-guidance-hint.js'
import { GUIDANCE_LINE_MAX, GUIDANCE_LINES_MAX, GUIDANCE_QUOTED_ROOM, GUIDANCE_TEXT_ROOM, quotesSomeone } from '../../../src/core/org/reflection/guidance-budget.js'
import { managerOf } from '../../../src/core/org/reflection/team.js'

type Rec = { claudeSessionId: string; output_mode: 'markdown'; hintState?: SessionHintState; lastCompactUuid?: string }
const task = (t: Partial<Task>): Task => ({ id: 'x', title: 'X', phase: 'IN_PROGRESS', status: 'in_progress', project: 'Marina', ...t }) as Task
const WORKER = task({ id: 'w' })
const guidance = (lines: string[]): TeamGuidanceState => ({ node: 'Marina VP', lines, file: '/tmp/artifacts/nodes/vp/guidance.md' })

function send(rec: Rec, g: TeamGuidanceState | null, opts: { afterCompaction?: boolean } = {}): string[] {
  const config = { session: {} } as never
  const plan = planHints({ hints: effectiveHints(config), target: hintTargetOf(rec.claudeSessionId, WORKER), record: rec, config, teamGuidance: g, ...(opts.afterCompaction ? { afterCompaction: true } : {}) })
  rec.hintState = advanceHintState(rec.hintState, rec, plan.told, { now: Date.now(), ...(opts.afterCompaction ? { byHook: true, count: false } : {}) })
  return plan.carried.filter((h) => h.kind === 'team-guidance').map((h) => h.text)
}

describe('the team-guidance hint', () => {
  it('is a built-in at start, after a compaction and on change, for every role', () => {
    const h = findHint({ session: {} }, 'team-guidance')!
    expect(h).toMatchObject({ enabled: true, placement: 'after' })
    expect(h.triggers).toEqual(['session_start', 'after_compaction', 'on_change'])
    expect(h.audience.roles).toEqual([])
  })

  it('says the lines once at start, again after a compaction and when they change, never every turn', () => {
    const rec: Rec = { claudeSessionId: 's1', output_mode: 'markdown' }
    const g = guidance(['Open a clean new major version and move the dependents.'])
    const first = send(rec, g)
    expect(first).toHaveLength(1)
    expect(first[0]).toContain('Team guidance from Marina VP')
    expect(first[0]).toContain('- Open a clean new major version and move the dependents.')
    expect(Array.from({ length: 5 }, () => send(rec, g)).flat()).toEqual([])
    // A new line is told with the next message.
    const more = guidance([...g.lines, 'On a real account of the user, try once and stop on a failure.'])
    const changed = send(rec, more)[0]
    expect(changed).toContain('try once and stop')
    expect(send(rec, more)).toEqual([])
    // After a compaction, the hook says it again.
    rec.lastCompactUuid = 'compact-1'
    expect(send(rec, more, { afterCompaction: true })).toHaveLength(1)
  })

  // 2026-11-30: one session read the whole guidance (about 7.5 KB) 14 times between its compactions,
  // once for every line the reflection added or reworded.
  it('a change tells only the lines that changed, and the start of each that left', () => {
    const rec: Rec = { claudeSessionId: 's-change', output_mode: 'markdown' }
    // Lines that all fit: a change names only lines the hint shows (one it leaves out reaches no new session either).
    const base = Array.from({ length: 12 }, (_, i) => `Rule ${i}: ${'a careful sentence about the work '.repeat(3)}`)
    const whole = send(rec, guidance(base))[0]
    const next = [...base.slice(0, 5), 'Rule 5, reworded: check the live state first.', ...base.slice(6), 'A new lesson about deploys.']
    const told = send(rec, guidance(next))[0]
    expect(told).toContain('Team guidance from Marina VP changed')
    expect(told).toContain('- Rule 5, reworded: check the live state first.')
    expect(told).toContain('- A new lesson about deploys.')
    expect(told).toContain(`- ${base[5].slice(0, 60)}...`)
    expect(told).not.toContain(base[0])
    expect(told.length).toBeLessThan(whole.length / 4)
    expect(send(rec, guidance(next))).toEqual([])
    // A line that only left is still told, by its start.
    const fewer = send(rec, guidance(next.slice(1)))[0]
    expect(fewer).toContain(`- ${base[0].slice(0, 60)}...`)
    expect(fewer).not.toContain('New or reworded lines')
    // Most of it changed: the whole text is shorter than a list of changes.
    const other = Array.from({ length: 12 }, (_, i) => `Other ${i}: ${'a different sentence '.repeat(6)}`)
    expect(send(rec, guidance(other))[0]).toContain('lessons its reflection took')
    // After a compaction nothing is held: the whole again.
    rec.lastCompactUuid = 'compact-2'
    expect(send(rec, guidance([...other, 'One more.']), { afterCompaction: true })[0]).toContain('lessons its reflection took')
    expect(teamGuidanceChangeText(guidance(other), teamGuidanceIdentity(guidance(other)))).toBe(teamGuidanceText(guidance(other)))
  })

  it('says nothing when the manager wrote no guidance', () => {
    const rec: Rec = { claudeSessionId: 's2', output_mode: 'markdown' }
    expect(Array.from({ length: 4 }, () => send(rec, null)).flat()).toEqual([])
  })

  // 2026-11-30: 1,800 characters (3,600 before, when one node's 41 lines and 15.6 KB rode every start and
  // compaction): the text never runs past the room, the pointer to the rest included.
  it('keeps within the hint\'s room, pointing at the file for the rest', () => {
    const lines = Array.from({ length: 60 }, (_, i) => `Rule ${i}: ${'a careful sentence about the work '.repeat(3)}`)
    const text = teamGuidanceText(guidance(lines))
    expect(text.length).toBeLessThanOrEqual(GUIDANCE_TEXT_ROOM)
    expect(text).toMatch(/- \.\.\. \d+ more in \/tmp\/artifacts\/nodes\/vp\/guidance\.md$/)
    // A long file path and lines of every length, with and without skills: never past the room.
    const file = '/home/someone/.open-walnut/artifacts/nodes/a-long-node-task-id-0123456789/guidance.md'
    const skills = [{ name: 'one-skill', description: 'what it covers '.repeat(4) }]
    for (const len of [20, 81, GUIDANCE_LINE_MAX, 900]) {
      for (const n of [1, GUIDANCE_LINES_MAX, 41]) {
        const rows = Array.from({ length: n }, (_, i) => `Rule ${i} `.padEnd(len, 'x'))
        for (const sk of [undefined, skills]) expect(teamGuidanceText({ node: 'Marina VP', lines: rows, file, ...(sk ? { skills: sk } : {}) }).length).toBeLessThanOrEqual(GUIDANCE_TEXT_ROOM)
      }
    }
  })

  // The class guard of 2026-11-30: the room, a line's length and the file's line count drifted apart (40 lines
  // of up to 300 characters against a room that showed 6 of them). Tied: a full file of lines half the line max
  // all show in the tightest hint (one that also names org skills), and the room is no larger than a full file
  // of lines at the max could fill.
  it('the room, the line max and the lines max hold together', () => {
    const node = 'A node with a long display name'
    const room = guidanceRoomLeft(node, [])
    expect(GUIDANCE_LINES_MAX * (GUIDANCE_LINE_MAX / 2 + 3)).toBeLessThanOrEqual(room)
    expect(room).toBeLessThanOrEqual(GUIDANCE_LINES_MAX * (GUIDANCE_LINE_MAX + 3))
    const rows = Array.from({ length: GUIDANCE_LINES_MAX }, (_, i) => `Rule ${i} `.padEnd(GUIDANCE_LINE_MAX / 2, 'x'))
    expect(guidanceRoomLeft(node, rows)).toBeGreaterThanOrEqual(0)
    const text = teamGuidanceText({ node, lines: rows, file: '/g.md', skills: [{ name: 'a-skill', description: 'what it covers' }] })
    for (const r of rows) expect(text).toContain(`- ${r}`)
    expect(text).not.toContain('more in /g.md')
  })

  // 2026-12-19, Walnut VP: "引他原话的行不算进 1,800 字的上限", with a room of their own so the hint cannot grow
  // without end. A lead's live file: three lines quoting him took 891 characters, and its last lesson, line 11, reached
  // no session. Test data: made-up lines in the same shape.
  const quoting = (len: number, i: number) => `Rule ${i}, in his words: "${'keep the card short and say the decision first '.repeat(20)}`.slice(0, len - 1) + '"'
  const own = (len: number, i: number) => `Rule ${i}: ${'check the live state before you say it is done '.repeat(20)}`.slice(0, len)

  it('lines quoting him take their own room: a list like the lead\'s shows every line', () => {
    const lines = [quoting(313, 1), quoting(478, 2), own(392, 3), own(202, 4), quoting(100, 5), ...[6, 7, 8, 9, 10, 11].map((i) => own(50, i))]
    expect(lines.filter(quotesSomeone)).toHaveLength(3)
    // Before: the 1,800 characters held all eleven together, and they did not fit.
    expect(lines.reduce((n, l) => n + l.length + 3, 0)).toBeGreaterThan(guidanceRoomLeft('Marina VP', []))
    expect(guidanceRoomLeft('Marina VP', lines)).toBeGreaterThanOrEqual(0)
    expect(quotedRoomLeft(lines)).toBeGreaterThanOrEqual(0)
    for (const sk of [undefined, [{ name: 'a-skill', description: 'what it covers' }]]) {
      const text = teamGuidanceText({ ...guidance(lines), ...(sk ? { skills: sk } : {}) })
      for (const l of lines) expect(text).toContain(`- ${l}`)
      expect(text).not.toContain('more in')
    }
  })

  it('a running session told the lead\'s list cut short hears the whole list once, and a list with no quote nothing new', () => {
    const lines = [quoting(313, 1), quoting(478, 2), own(392, 3), own(202, 4), quoting(100, 5), ...[6, 7, 8, 9, 10, 11].map((i) => own(50, i))]
    // What a session holds from before: the identity was every line of the file, though it was shown three.
    const before = lines.join('\n')
    const g = guidance(lines)
    expect(teamGuidanceIdentity(g)).not.toBe(before)
    const told = teamGuidanceChangeText(g, before)
    expect(told).toContain(`- ${lines[10]}`)
    expect(told).not.toContain('No longer in force')
    // Told once: the next message with the same list says nothing.
    expect(teamGuidanceChangeText(g, teamGuidanceIdentity(g))).toBe(teamGuidanceText(g))
    const rec: Rec = { claudeSessionId: 's-quoted', output_mode: 'markdown' }
    expect(send(rec, g)).toHaveLength(1)
    expect(send(rec, g)).toEqual([])
    // A list with no quoted line that fits keeps the identity it had.
    const plain = [6, 7, 8].map((i) => own(50, i))
    expect(teamGuidanceIdentity(guidance(plain))).toBe(plain.join('\n'))
  })

  it('cuts a quoted line past its room only with the pointer, names it, and never runs past either room', () => {
    const lines = [quoting(400, 1), own(80, 2), quoting(400, 3), quoting(400, 4), own(80, 5), quoting(150, 6)]
    // 403 + 403 fit in 1,200; the third (403 more) does not, the fourth (153 more) still does.
    expect(quotedLinesCut(lines)).toEqual([4])
    const text = teamGuidanceText(guidance(lines))
    expect(text).not.toContain(lines[3]!)
    for (const i of [0, 1, 2, 4, 5]) expect(text).toContain(`- ${lines[i]}`)
    expect(text).toMatch(/- \.\.\. 1 more in \/tmp\/artifacts\/nodes\/vp\/guidance\.md$/)
    // Every mix of lengths, counts and skills: the other lines stay inside the 1,800, the quoted ones inside theirs.
    const file = '/home/someone/.open-walnut/artifacts/nodes/a-long-node-task-id-0123456789/guidance.md'
    for (const len of [20, 81, GUIDANCE_LINE_MAX, 900]) {
      for (const n of [1, GUIDANCE_LINES_MAX, 41]) {
        for (const every of [1, 2, 3]) {
          const rows = Array.from({ length: n }, (_, i) => (i % every === 0 ? quoting(Math.max(len, 40), i) : own(len, i)))
          for (const sk of [undefined, [{ name: 'one-skill', description: 'what it covers '.repeat(4) }]]) {
            const t = teamGuidanceText({ node: 'Marina VP', lines: rows, file, ...(sk ? { skills: sk } : {}) })
            const quoted = t.split('\n').filter((r) => r.startsWith('- ') && quotesSomeone(r))
            expect(quoted.reduce((m, r) => m + r.length + 1, 0)).toBeLessThanOrEqual(GUIDANCE_QUOTED_ROOM)
            expect(t.length - quoted.reduce((m, r) => m + r.length + 1, 0)).toBeLessThanOrEqual(GUIDANCE_TEXT_ROOM)
            // Nothing is left out unsaid: every line of the file shows, or the pointer counts it.
            const shown = rows.filter((r) => t.includes(`- ${r}\n`) || t.endsWith(`- ${r}`)).length
            const more = Number(/- \.\.\. (\d+) more in /.exec(t)?.[1] ?? 0)
            expect(shown + more).toBe(rows.length)
          }
        }
      }
    }
  })

  // Review of the 12-19 diff: each row's line break went uncounted, and at some lengths a list with no quoted line
  // ran past the 1,800 (15 lines of 109 characters: 1,803). Every length and count, with and without skills.
  it('never runs past the room at any line length or count', () => {
    const skills = [{ name: 'one-skill', description: 'what it covers '.repeat(4) }]
    for (let len = 10; len <= 200; len++) {
      for (const n of [1, 5, GUIDANCE_LINES_MAX, 30, 45]) {
        const rows = Array.from({ length: n }, (_, i) => own(len, i))
        for (const sk of [undefined, skills]) {
          const t = teamGuidanceText({ ...guidance(rows), ...(sk ? { skills: sk } : {}) })
          expect(t.length, `${n} lines of ${len}`).toBeLessThanOrEqual(GUIDANCE_TEXT_ROOM)
        }
      }
    }
  })

  it('names the org\'s skills to a worker, beside the guidance or alone, and is told again when one is added', () => {
    const skills = [{ name: 'try-once-on-real-accounts', description: 'Before automating a real account of the user' }]
    const both = teamGuidanceText({ ...guidance(['Keep names true to what they hold.']), skills })
    expect(both).toContain('Team guidance from Marina VP')
    expect(both).toContain('Org skills:')
    expect(both).toContain('- try-once-on-real-accounts: Before automating a real account of the user')
    const alone = teamGuidanceText({ lines: [], skills })
    expect(alone).not.toContain('Team guidance')
    expect(alone.startsWith('Org skills:')).toBe(true)
    const many = Array.from({ length: 40 }, (_, i) => ({ name: `skill-${i}`, description: 'a way of working the org wrote down '.repeat(2) }))
    const full = teamGuidanceText({ ...guidance(Array.from({ length: 60 }, (_, i) => `Rule ${i}: ${'a careful sentence '.repeat(4)}`)), skills: many })
    expect(full.length).toBeLessThanOrEqual(GUIDANCE_TEXT_ROOM)
    expect(full).toMatch(/more in \/tmp\/artifacts\/nodes\/vp\/guidance\.md/)
    expect(full).toMatch(/- \.\.\. \d+ more: agent_skill_read with no name lists them\.$/)
    expect(teamGuidanceIdentity({ lines: [], skills })).not.toBe(teamGuidanceIdentity({ lines: [], skills: [...skills, { name: 'b', description: 'c' }] }))
  })

  it('reads the guidance of the node that manages the task', () => {
    const main = task({ id: 'main', org_role: 'main', project: 'Ask Walnut' })
    const vp = task({ id: 'vp', org_role: 'lead', project: 'Marina' })
    const all = [main, vp, task({ id: 'w', project: 'Marina' }), task({ id: 'loose', project: 'Garden' })]
    expect(managerOf(all[2], all)?.id).toBe('vp')
    // A project no VP leads is no one's team, as the Brief counts it.
    expect(managerOf(all[3], all)).toBeUndefined()
    expect(managerOf(vp, all)?.id).toBe('main')
    expect(managerOf(main, all)).toBeUndefined()
    expect(managerOf(task({ id: 'agent', walnut_agent: true }), all)).toBeUndefined()
    // A task of an incoming-item area reads no lesson taken from outside it (router/same-area.ts).
    expect(managerOf(task({ id: 'in-area', project: 'Marina', router_area_id: 'area-a' }), all)).toBeUndefined()
  })
})
