/**
 * The Brief's rules, checked by Walnut (src/core/sessions/brief-rules.ts): every line names its
 * task, and Main's lines name the VP too. The fixture is an invented VP Brief
 * that breaks them.
 */
import { describe, it, expect } from 'vitest'
import type { Task } from '../../../src/core/types.js'
import { briefIssues, briefVpLines, formatBriefIssues, completeBriefRefs } from '../../../src/core/sessions/brief-rules.js'
import { briefRules, briefSectionLines } from '../../../src/core/sessions/brief.js'

const t = (over: Partial<Task>): Task => ({ title: 'x', phase: 'IN_PROGRESS', ...over } as Task)
const main = t({ id: 'main', title: 'Main', org_role: 'main', project: 'Ask Walnut' })
const vp = t({ id: 'vp1', title: 'Lighthouse lead', org_role: 'lead', project: 'Lighthouse', created_at: '2026-10-01T00:00:00Z' })
const vp2 = t({ id: 'vp2', title: 'Garden lead', org_role: 'lead', project: 'Garden', created_at: '2026-10-01T00:00:00Z' })
const docSync = t({ id: 'w1', title: 'Docs sync push', project: 'Lighthouse', parent_task_id: 'vp1' })
const fence = t({ id: 'w2', title: 'Fix the fence', project: 'Garden', parent_task_id: 'vp2' })
const all = [main, vp, vp2, docSync, fence]
const ref = (x: Task) => `<task-ref id="${x.id}" label="${x.title}"/>`

describe('a VP Brief', () => {
  it('flags needs-you lines with no task, and nothing else about them', () => {
    const text = [
      '**Needs you:**',
      '- The docs sync can be pushed, one word from you is enough.',
      '- Still waiting on your pick: the table design, what the review doc covers first, whether to post the sandbox change, the two chat threads.',
      `- ${ref(docSync)}: the receiver change is vague.`,
    ].join('\n')
    const issues = briefIssues(text, vp, all)
    expect(issues.map((i) => i.kind)).toEqual(['no_task', 'no_task'])
    // How many things a line holds is its writer's to judge: with its task, no line is flagged.
    expect(briefIssues(`- ${ref(docSync)}: pick: the table design; the review doc; the sandbox change; the chat threads.`, vp, all)).toEqual([])
    // Labels, rules and Walnut's own line for an empty section are not items.
    expect(briefIssues(['**Needs you**', '**Work**', '---', '## Work', 'Work:', '- None', '- \u65e0'].join('\n'), vp, all)).toEqual([])
    // A VP's line needs only the task: no VP check below Main.
    expect(briefIssues(`- ${ref(docSync)}: approve the push of the docs sync to the shared repo.`, vp, all)).toEqual([])
  })
})

describe("Main's Brief", () => {
  it('needs the VP beside a worker, not beside a VP or its own work', () => {
    const issues = briefIssues([
      `- ${ref(docSync)}: approve the docs sync push.`,
      `- ${ref(fence)} ${ref(vp2)}: the fence waits on a supplier pick.`,
      `- ${ref(vp)}: the Lighthouse team is on track.`,
      `- ${ref(main)}: I keep the weekly digest.`,
    ].join('\n'), main, all)
    expect(issues).toEqual([{ kind: 'no_vp', line: `- ${ref(docSync)}: approve the docs sync push.`, vp: { id: 'vp1', title: 'Lighthouse lead' } }])
    expect(formatBriefIssues(issues)[0]).toContain('add <task-ref id="vp1" label="Lighthouse lead"/> after the task')
  })

  it('is told its VPs, and the VP beside each worker in its lists', () => {
    expect(briefVpLines(main, all)).toEqual([`- ${ref(vp)} leads Lighthouse`, `- ${ref(vp2)} leads Garden`])
    expect(briefVpLines(vp, all)).toEqual([])
    // Main's own worker in a VP's project, and a VP.
    const mine = { ...fence, parent_task_id: 'main', user_status: { state: 'working', now: 'building the fence' } } as Task
    const lead = { ...vp, user_status: { state: 'waiting', waitingOn: 'a supplier' } } as Task
    const lists = briefSectionLines(main, [main, lead, vp2, docSync, mine])
    expect(lists.working).toContain(`- ${ref(fence)} (VP ${ref(vp2)}): building the fence`)
    expect(lists.waiting).toContain(`- ${ref(vp)}: waits on a supplier`)
    const prompt = briefRules({ hadBrief: true, main: true, vps: briefVpLines(main, all), issues: ['- names no task: x'] })
    expect(prompt).toContain('names two tasks: first the <task-ref id="..." label="..."/> of the task doing the work, then the <task-ref/> of the VP who leads it')
    expect(prompt).toContain(`Your VPs:\n- ${ref(vp)} leads Lighthouse`)
    expect(prompt).toContain('Walnut found these lines of your Brief breaking the rules')
    expect(prompt).toContain('One thing per line')
    expect(prompt).toContain('which document, repo or release')
  })

  it('never asks for a VP whose lead is complete', () => {
    const doneVp = { ...vp, phase: 'COMPLETE' } as Task
    expect(briefIssues(`- ${ref(docSync)}: approve the docs sync push.`, main, [main, doneVp, docSync])).toEqual([])
    expect(briefVpLines(main, [main, doneVp])).toEqual([])
  })
})

describe('an issue an older version stored', () => {
  it('of a kind no longer checked is left out, not misread', () => {
    const old = [{ kind: 'several_things', line: 'x', detail: 'y' }] as unknown as Parameters<typeof formatBriefIssues>[0]
    expect(formatBriefIssues(old)).toEqual([])
  })
})

describe('completeBriefRefs', () => {
  const tasks = [{ id: '0000a001-0000-4000-8000-000000000001' }, { id: 'aaaa0002-0002' }, { id: 'abc123-1111' }, { id: 'abc123-2222' }]
  // A ref that holds only the head of a task id must be completed, or its pill shows no live status.
  it('writes out a ref named by the head of one task id, and leaves the rest as written', () => {
    const brief = { text: '- <task-ref id="0000a001" label="Seeds & Beds"/> <task-ref id="aaaa0002-0002" label="Walnut lead"/>: pick a layout.\n- <task-ref id="abc123" label="Two share this head"/>: x\n- <task-ref id="nope99" label="None"/>: y\n- <task-ref id="0000" label="Too short"/>: z', at: '2026-01-01T00:00:00Z' }
    const out = completeBriefRefs(brief, tasks)
    expect(out.text).toContain('id="0000a001-0000-4000-8000-000000000001" label="Seeds & Beds"')
    expect(out.text).toContain('id="aaaa0002-0002"')
    expect(out.text).toContain('id="abc123" label="Two share this head"')
    expect(out.text).toContain('id="nope99"')
    expect(out.text).toContain('id="0000" label="Too short"')
    expect(out.at).toBe(brief.at)
    // Nothing to complete: the same object.
    const whole = { text: '- <task-ref id="aaaa0002-0002" label="Walnut lead"/>: ok', at: 'x' }
    expect(completeBriefRefs(whole, tasks)).toBe(whole)
  })
})
