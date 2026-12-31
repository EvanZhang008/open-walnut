/**
 * The Brief's fixed shape (src/core/sessions/brief-structure.ts). Until 2026-10-30 a VP's Brief
 * could be one flat list with Walnut's footers under it, which did not separate the work under way
 * from what needs the user and what does not. The Brief is only the letter the AI writes, with no
 * footers. Every stored Brief has three sections, Needs you, Working, Waiting,
 * each task's line under the section of its own live status; the Brief view shows that letter only.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { BRIEF_SECTIONS, USER_STATES, shownState } from '../../../src/core/user-status.js'
import { briefSectionOf, emptySectionLine, headingSection, structureBrief } from '../../../src/core/sessions/brief-structure.js'
import { briefSectionLines } from '../../../src/core/sessions/brief.js'
import type { Task } from '../../../src/core/types.js'

const NOW = Date.parse('2026-10-30T12:00:00Z')
const ref = (id: string, label = id) => `<task-ref id="${id}" label="${label}"/>`
const t = (id: string, over: Partial<Task> = {}): Task =>
  ({ id, title: `T ${id}`, phase: 'IN_PROGRESS', project: 'Garden', parent_task_id: 'lead', ...over }) as Task
const lead = t('lead', { org_role: 'lead', parent_task_id: undefined })

describe('the three sections', () => {
  it('cover every open user status, so a new status cannot fall outside the Brief', () => {
    const covered = new Set(BRIEF_SECTIONS.map((s) => s.state))
    for (const state of USER_STATES) {
      if (state === 'done') continue
      // Drawn where the user reads it: To read under Needs you (shownState).
      expect(covered.has(shownState(state) as never), `user status "${state}" has no Brief section`).toBe(true)
    }
    // The user's three sections; a task with only something to read is under Needs you (2026-11-03).
    expect(BRIEF_SECTIONS.map((s) => s.heading)).toEqual(['Needs you', 'Working', 'Waiting'])
  })

  it('puts a task to read under Needs you, and a heading that is none of the three stays a line of its own', () => {
    const done = t('rd', { phase: 'NEED_ACTION', user_status: { state: 'read', toRead: 'result', waitingOn: 'The result is ready' } })
    const text = structureBrief('### Needs you\n- None\n### Working\n- None\n### Waiting\n- <task-ref id="rd">x</task-ref> finished', lead.id, [done]).text
    expect(text).toMatch(/### Needs you\n- <task-ref id="rd">/)
    expect(text).not.toContain('To read')
    const older = structureBrief('### Needs you\n- None\n### To read\n- <task-ref id="rd">x</task-ref> finished\n### Working\n- None\n### Waiting\n- None', lead.id, [done]).text
    expect(older).toMatch(/### Needs you\n### To read\n- <task-ref id="rd">/)
  })

  it('put a task by its own live status; done has none', () => {
    expect(briefSectionOf(t('a', { user_status: { state: 'needs', ask: 'x' } }))).toBe('needs')
    expect(briefSectionOf(t('b', { user_status: { state: 'working' } }))).toBe('working')
    expect(briefSectionOf(t('c', { phase: 'WAITING', user_status: { state: 'waiting' } }))).toBe('waiting')
    expect(briefSectionOf(t('e', { phase: 'COMPLETE', status: 'done' }))).toBeNull()
    // No derived status yet: the phase, as an older Walnut meant it.
    expect(briefSectionOf(t('f', { phase: 'NEED_ACTION' }))).toBe('needs')
  })

  it('read a heading by the very words the writer is given, and only a heading', () => {
    expect(headingSection('### Needs you')).toBe('needs')
    expect(headingSection('**needs you：**')).toBe('needs')
    // Other words, in any language, name no section: no list of them is ever complete.
    for (const h of ['## In progress', '## Snoozed', '**需要你：**', '## En cours']) expect(headingSection(h), h).toBeNull()
    expect(headingSection('Waiting:')).toBe('waiting')
    // The heading Walnut itself gave that section before: a Brief stored under it still opens.
    expect(headingSection('### Waiting / snoozed')).toBe('waiting')
    expect(headingSection('### Needs you (2)')).toBe('needs')
    expect(headingSection('- Needs you to pick a supplier')).toBeNull()
    expect(headingSection('**Needs you to pick a supplier**')).toBeNull()
    expect(headingSection(`### ${ref('a')}`)).toBeNull()
  })
})

describe('structureBrief', () => {
  // The Walnut VP's Brief of 2026-10-30, one flat list (neutral ids and words).
  const tasks = [
    lead,
    t('setup', { user_status: { state: 'needs', ask: 'Ten minutes on the Mac' } }),
    t('panel', { user_status: { state: 'working' } }),
    t('release', { phase: 'WAITING', user_status: { state: 'waiting', waitingOn: 'the release date' } }),
    t('review', { user_status: { state: 'waiting', waitingOn: 'the store review' } }),
    t('done', { phase: 'COMPLETE', status: 'done' }),
  ]
  const flat = [
    `- ${ref('panel')} 正在做你选的设计 1。`,
    `- ${ref('setup')} 等你有空花约 10 分钟。`,
    `- ${ref('release')} 0.6.22 预计 11-01 发布。`,
    `- ${ref('review')} 还在审核中。`,
  ].join('\n')

  it('gives a flat Brief its three sections, each line under its task\'s live status', () => {
    const out = structureBrief(flat, 'lead', tasks)
    expect(out.added).toEqual(['needs', 'working', 'waiting'])
    expect(out.text).toBe([
      '### Needs you', flat.split('\n')[1], '',
      '### Working', flat.split('\n')[0], '',
      '### Waiting', flat.split('\n')[2], flat.split('\n')[3],
    ].join('\n'))
  })

  it('moves a line written under the wrong section, and is a no-op on a right Brief', () => {
    const wrong = `### Needs you\n- ${ref('review')}: in review.\n\n### Working\n- ${ref('setup')}: ten minutes.\n\n### Waiting\n- None`
    const out = structureBrief(wrong, 'lead', tasks)
    expect(out.moved).toBe(2)
    expect(out.text).toBe(`### Needs you\n- ${ref('setup')}: ten minutes.\n\n### Working\n- None\n\n### Waiting\n- ${ref('review')}: in review.`)
    const again = structureBrief(out.text, 'lead', tasks)
    expect(again).toEqual({ text: out.text, moved: 0, added: [] })
  })

  it('keeps the owner\'s own lines, finished work and lines with no task where they were written', () => {
    const text = `## Needs you\n- 没有\n## Working\n- ${ref('lead')}: I plan the week.\n- ${ref('done')}: shipped.\n- A note with no task.`
    const out = structureBrief(text, 'lead', tasks, { language: 'Simplified Chinese (简体中文)' })
    expect(out.text).toBe(`### Needs you\n- 没有\n\n### Working\n- ${ref('lead')}: I plan the week.\n- ${ref('done')}: shipped.\n- A note with no task.\n\n### Waiting\n- 无`)
    expect(emptySectionLine('English')).toBe('- None')
  })

  it('a heading of its own words is a line of the writer\'s: nothing is dropped, each task in its section', () => {
    const { text } = structureBrief(`## 进行中\n- ${ref('panel')}: building.\n- A note with no task.`, 'lead', tasks)
    expect(text).toContain('## 进行中')
    expect(text).toContain('- A note with no task.')
    expect(text).toMatch(/### Working\n- <task-ref id="panel"/)
  })

  it('reads a bold label at the head of a line as its section', () => {
    expect(structureBrief(`**Needs you:** nothing right now.\n**Working：** ${ref('panel')}: building.\n- 等供应商报价`, 'lead', tasks).text)
      .toBe(`### Needs you\n- nothing right now.\n\n### Working\n- ${ref('panel')}: building.\n- 等供应商报价\n\n### Waiting\n- 无`)
  })

  it('makes a task\'s bare line a list item', () => {
    expect(structureBrief(`${ref('panel')} building.\n${ref('setup')} ten minutes.`, 'lead', tasks).text)
      .toBe(`### Needs you\n- ${ref('setup')} ten minutes.\n\n### Working\n- ${ref('panel')} building.\n\n### Waiting\n- None`)
  })

  it('never drops a line of the writer\'s, and a sub-item goes with its item', () => {
    const text = `### Working\n- ${ref('review')}: 等供应商报价\n  对方还没有回复邮件\n  - none of the reviewers answered yet\n- ${ref('panel')}: building.`
    expect(structureBrief(text, 'lead', tasks).text).toBe(
      `### Needs you\n- 无\n\n### Working\n- ${ref('panel')}: building.\n\n### Waiting\n- ${ref('review')}: 等供应商报价\n  对方还没有回复邮件\n  - none of the reviewers answered yet`)
    // A bold word that is not a label (no colon) stays the writer's.
    expect(structureBrief(`- **Snoozed** until Monday: ${ref('review')}`, 'lead', tasks).text)
      .toContain(`- **Snoozed** until Monday: ${ref('review')}`)
    // A label alone on a bullet line opens its section.
    expect(structureBrief(`- **Needs you:**\n- ${ref('setup')}: ten minutes.`, 'lead', tasks).text)
      .toBe(`### Needs you\n- ${ref('setup')}: ten minutes.\n\n### Working\n- None\n\n### Waiting\n- None`)
  })

  it('makes a sub-item with its own task an item of its section, and never reads an indented line as a heading', () => {
    // Its own task waits while its item works: an item of Waiting, never indented (a code block
    // there) or nested under another item.
    const text = `### Working\n- ${ref('panel')}: building.\n  Working:\n    - ${ref('review')}: its review`
    expect(structureBrief(text, 'lead', tasks).text).toBe(
      `### Needs you\n- None\n\n### Working\n- ${ref('panel')}: building.\n  Working:\n\n### Waiting\n- ${ref('review')}: its review`)
    // One going to its item's own section stays nested under it.
    expect(structureBrief(`- ${ref('panel')}: building.\n  - ${ref('panel', 'again')}: the tests`, 'lead', tasks).text)
      .toContain(`### Working\n- ${ref('panel')}: building.\n  - ${ref('panel', 'again')}: the tests\n`)
    // A numbered sub-item keeps its number; a bare one becomes a bullet.
    expect(structureBrief(`- ${ref('panel')}: building.\n   2. ${ref('setup')}: ten minutes.\n   ${ref('review')} in review`, 'lead', tasks).text).toBe(
      `### Needs you\n2. ${ref('setup')}: ten minutes.\n\n### Working\n- ${ref('panel')}: building.\n\n### Waiting\n- ${ref('review')} in review`)
  })

  it('carries a wrapped line with its item', () => {
    const text = `- ${ref('setup')}: run the sign-in,\n  then say start.\n- ${ref('panel')}: building.`
    expect(structureBrief(text, 'lead', tasks).text)
      .toBe(`### Needs you\n- ${ref('setup')}: run the sign-in,\n  then say start.\n\n### Working\n- ${ref('panel')}: building.\n\n### Waiting\n- None`)
  })
})

describe('the lists the ask hands the writer', () => {
  it('put the team\'s open work in its sections, with what each does, waits on or left undone', () => {
    const lists = briefSectionLines(lead, [
      lead,
      t('a', { user_status: { state: 'working', now: 'building the bed' }, result_report: { not_done: ['the gate'] } }),
      t('b', { phase: 'WAITING', user_status: { state: 'waiting' } }),
      t('s', { user_status: { state: 'waiting', kind: 'time', waitingOn: 'Snoozed until 2026-11-02', snoozed: { until: '2026-11-02', ask: 'Pick a supplier' } } as never }),
      t('c', { phase: 'WAITING', user_status: { state: 'waiting', waitingOn: 'the supplier', until: '2026-10-30T16:00:00Z' } }),
    ], NOW)
    expect(lists.needs).toEqual([])
    expect(lists.working).toEqual([`- ${ref('a', 'T a')}: building the bed; Partial, not done: the gate`])
    expect(lists.waiting).toContain(`- ${ref('b', 'T b')}: waiting`)
    // Snoozed: under Waiting with its date, the ask it holds back there and never as a Needs you line.
    expect(lists.waiting).toContain(`- ${ref('s', 'T s')}: snoozed until 2026-11-02 (then asks: "Pick a supplier")`)
    expect(lists.waiting).toContain(`- ${ref('c', 'T c')}: waits on the supplier (wakes 2026-10-30T16:00:00Z)`)
  })
})

describe('the Brief view is the letter alone', () => {
  // Every element OrgBrief.tsx draws, by test id. A new one under the letter (a footer, a list of
  // what moved, cards) fails here: what needs the user lives in the Status view.
  // Its head says when it was written, what moved since and a refresh on its way (2026-10-31: a VP's
  // Brief read 3.5 hours old with nothing saying so).
  it('draws only the letter, its head (written, moved, updating) and its empty state', () => {
    const src = fs.readFileSync(path.join(import.meta.dirname, '../../../web/src/components/org/OrgBrief.tsx'), 'utf8')
    const ids = [...src.matchAll(/data-testid="([^"]+)"/g)].map((m) => m[1]).sort()
    expect(ids).toEqual(['org-brief', 'org-brief', 'org-brief-body', 'org-brief-head', 'org-brief-moved', 'org-brief-updating'])
    // The shared EmptyState draws its empty state; no other component is drawn.
    expect(src).not.toMatch(/<(?!EmptyState\s)[A-Z]\w*(?<!Fragment)\s/)
  })
})
