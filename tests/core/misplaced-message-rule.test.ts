/**
 * A message of the user's that belongs to another task (src/core/misplaced-message.ts).
 *
 * 2026-12-01, the org reflection: the user pasted an account's address, password and the utility's name
 * into the main-CI task, answering a question the bill task had open minutes before, and said nothing about
 * a wrong chat. The charter's old line covered only a message he SAID was in the wrong chat, so the task
 * asked him what to do, its VP told it to ignore the message, and the bill task kept asking him. Pinned:
 *  - the rule covers both cases (he says so; the message names another task or answers its open question),
 *    has the receiver find the owner itself, and asks him only when no task fits;
 *  - a secret is never copied into another chat, only where it is;
 *  - every session prompt (worker, subtask, lead, Main, ask) and the operating contract carry it once;
 *  - no source file keeps the old, narrower wording, so no reader holds only that.
 */
import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-misplaced-message'))

import { MISPLACED_MESSAGE_MARKS, MISPLACED_MESSAGE_RULE } from '../../src/core/misplaced-message.js'
import { TEAM_CHARTER } from '../../src/core/team-charter.js'
import { buildSessionContext } from '../../src/core/sessions/session-context.js'
import { renderSelfKnowledgeContract } from '../../src/core/self-knowledge-contract.js'
import type { Task } from '../../src/core/types.js'

const REPO = path.resolve(__dirname, '../..')
const count = (hay: string, needle: string) => hay.split(needle).length - 1

function task(over: Partial<Task>): Task {
  return { id: 'mt-misplaced-1', title: 'Fix the main CI run', project: 'marina', phase: 'IN_PROGRESS', ...over } as Task
}

describe('the rule', () => {
  it('covers a message he says is misplaced and one that only shows it', () => {
    for (const mark of MISPLACED_MESSAGE_MARKS) expect(MISPLACED_MESSAGE_RULE).toContain(mark)
    expect(MISPLACED_MESSAGE_RULE).toMatch(/they say it reached the wrong chat, or it names that task or its subject, or it answers a question that task has open/)
    expect(MISPLACED_MESSAGE_RULE).toMatch(/Find the owner yourself \(search, task_list, open_items\)/)
  })

  it('never copies a secret into another chat', () => {
    expect(MISPLACED_MESSAGE_RULE).toMatch(/A password or other secret is never copied into another chat, whose record keeps it: tell the owner where it is \(your task id and the message time\)/)
    expect(MISPLACED_MESSAGE_RULE).toMatch(/saves it to Walnut Passwords itself/)
  })

  it('is plain ASCII English with no dash punctuation', () => {
    expect(MISPLACED_MESSAGE_RULE).toMatch(/^[\x20-\x7e]+$/)
    expect(MISPLACED_MESSAGE_RULE).not.toMatch(/ - /)
  })
})

describe('every reader carries it', () => {
  it('the charter, once', () => {
    expect(count(TEAM_CHARTER, MISPLACED_MESSAGE_RULE)).toBe(1)
  })

  const cases: Array<[string, Task]> = [
    ['worker', task({})],
    ['subtask', task({ parent_task_id: 'mt-lead-0' })],
    ['project lead', task({ org_role: 'lead' } as Partial<Task>)],
    ['main agent', task({ org_role: 'main', project: 'Ask Walnut', walnut_agent: true } as Partial<Task>)],
    ['ask', task({ project: 'Ask Walnut', walnut_agent: true } as Partial<Task>)],
  ]
  for (const [label, t] of cases) {
    it(`the session prompt of a ${label}, once`, async () => {
      const { systemPrompt } = await buildSessionContext(t.id, '/x', 'h', { task: t })
      expect(count(systemPrompt, MISPLACED_MESSAGE_RULE)).toBe(1)
    })
  }

  it('the operating contract, once', () => {
    expect(count(renderSelfKnowledgeContract(), MISPLACED_MESSAGE_RULE)).toBe(1)
  })
})

describe('ratchet: the narrow wording is gone everywhere', () => {
  it('no source file or shipped skill still tells a session to forward only what the user says is misplaced', () => {
    const narrow = /When the user says a message reached the wrong chat/
    const hits: string[] = []
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (/\.(?:ts|md)$/.test(entry.name) && narrow.test(fs.readFileSync(full, 'utf-8'))) hits.push(path.relative(REPO, full))
      }
    }
    walk(path.join(REPO, 'src'))
    expect(hits).toEqual([])
  })
})
