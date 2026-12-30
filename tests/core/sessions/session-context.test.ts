/**
 * Unit tests for buildSessionContext().
 *
 * The injected context is a short identity note, in a fixed order: who opened
 * the session (Walnut, one sentence), what it is working on (task + project,
 * only when the task resolves), how to reach Walnut (`walnut` CLI + `walnut guide`),
 * and the one-team line. These tests pin that contract from
 * both sides — each piece is present, task lookup failures only drop the task
 * line, and the old blanket preamble stays gone (size guard fails first if
 * this creeps back toward one).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-session-context'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { buildSessionContext } from '../../../src/core/sessions/session-context.js'
import { addTask, updateTaskRaw } from '../../../src/core/task-manager.js'

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
})

async function seedTask(project: string): Promise<string> {
  const { task } = await addTask({ title: 'Fix the flaky auth test', project })
  return task.id
}

describe('buildSessionContext (identity note)', () => {
  it('says who opened the session and what Walnut is', async () => {
    const { systemPrompt } = await buildSessionContext('')
    expect(systemPrompt).toContain('opened by Walnut')
    expect(systemPrompt).toMatch(/personal AI/i)
    expect(systemPrompt).toMatch(/tasks and projects/i)
    expect(systemPrompt).toMatch(/memory, notes/i)
  })

  it('tells every session that private matters are created local (2026-11-01)', async () => {
    // A task about the user's private matters must never reach a project's outside service.
    const { PRIVATE_TASK_RULE } = await import('../../../src/core/private-tasks/rule.js')
    const { systemPrompt } = await buildSessionContext(await seedTask('marina'))
    expect(systemPrompt).toContain(PRIVATE_TASK_RULE)
    expect(PRIVATE_TASK_RULE).toMatch(/local:true/)
  })

  it('names the task and project when the task resolves', async () => {
    const id = await seedTask('marina')
    const { systemPrompt } = await buildSessionContext(id)
    expect(systemPrompt).toContain('Fix the flaky auth test')
    expect(systemPrompt).toContain(id)
    expect(systemPrompt).toContain('project "marina"')
  })

  it('tells the main agent it stays active, in place of the park rule (2026-10-25)', async () => {
    // Main read the worker's "it parks this task as Waiting" as "park at every
    // turn end" and dropped off the user's list (org/main-stays-active.ts).
    const { MAIN_STAYS_ACTIVE_LINE } = await import('../../../src/core/sessions/session-context.js')
    const { task } = await addTask({ title: 'Main', project: 'Ask Walnut', walnut_agent: true, org_role: 'main' })
    const { systemPrompt } = await buildSessionContext(task.id)
    expect(systemPrompt).toContain(MAIN_STAYS_ACTIVE_LINE)
    expect(systemPrompt).toMatch(/never set your own task to WAITING and never give it a wait_until/)
    expect(systemPrompt).toMatch(/always with wait:false/)
    expect(systemPrompt).not.toMatch(/parks this task as Waiting/)
    // Main delegates big work (2026-10-25), and the ask's opposite rule is gone.
    const { MAIN_DELEGATES_LINE } = await import('../../../src/core/sessions/session-context.js')
    expect(systemPrompt).toContain(MAIN_DELEGATES_LINE)
    expect(systemPrompt).not.toMatch(/Never create or start a task/)
    expect(systemPrompt).not.toMatch(/Follow-up work you find is yours to do here/)
    expect(systemPrompt).toMatch(/Every investigation, check, evaluation, research or implementation/)
    expect(systemPrompt).toMatch(/Walnut is the user's personal AI: a TypeScript server/)
    // Main keeps one tracking note, its task note, and lasting rules in memory.
    const { MAIN_TRACKING_LINE } = await import('../../../src/core/sessions/session-context.js')
    expect(systemPrompt).toContain(MAIN_TRACKING_LINE)
    expect(systemPrompt).toMatch(/Your tracking note is your task note/)
    expect(systemPrompt).toMatch(/memory_write doc "user"/)
    const worker = await buildSessionContext(await seedTask('marina'))
    expect(worker.systemPrompt).toMatch(/It does not park this task: pass wait:true/)
    expect(worker.systemPrompt).not.toContain(MAIN_STAYS_ACTIVE_LINE)
  })

  it('calls out the Inbox for a projectless task', async () => {
    const id = await seedTask('')
    const { systemPrompt } = await buildSessionContext(id)
    expect(systemPrompt).toContain('Inbox')
  })

  it('preserves long Unicode task titles and projects across concurrent reads', async () => {
    const title = '\u4fee\u590d\u4f1a\u8bdd '.repeat(50).trim()
    const project = '\u6d4b\u8bd5\u9879\u76ee'
    const { task } = await addTask({ title, project })
    const otherId = await seedTask('Other project')
    const [first, other, missing] = await Promise.all([
      buildSessionContext(task.id), buildSessionContext(otherId), buildSessionContext(''),
    ])
    expect(first.systemPrompt).toContain(title)
    expect(first.systemPrompt).toContain(`project "${project}"`)
    expect(other.systemPrompt).toContain('Other project')
    expect(other.systemPrompt).not.toContain(title)
    expect(missing.systemPrompt).not.toContain('You are working on')
    expect((await buildSessionContext(task.id)).systemPrompt).toBe(first.systemPrompt)
  })

  it('drops only the task line for a nonexistent task', async () => {
    const { systemPrompt } = await buildSessionContext('nonexistent-id')
    expect(systemPrompt).toContain('opened by Walnut')
    expect(systemPrompt).toContain('walnut tools list')
    expect(systemPrompt).not.toContain('You are working on')
  })

  it('lists the capabilities and the walnut guide pointer (CLI is self-describing)', async () => {
    const { systemPrompt } = await buildSessionContext('')
    // Capabilities by name, not call syntax — the CLI carries the how
    // (`walnut tools list` + `walnut guide`); no skill_read incantation to memorize.
    expect(systemPrompt).toMatch(/read and update your task/i)
    expect(systemPrompt).toMatch(/search/i)
    expect(systemPrompt).toMatch(/past conversations/i)
    expect(systemPrompt).toContain('walnut tools list')
    expect(systemPrompt).toContain('walnut guide')
    expect(systemPrompt).not.toContain('skill_read')
    // Cross-session messaging is addressed by TASK id, so the preamble names
    // task_send; `walnut peers` was retired and must not reappear.
    expect(systemPrompt).toContain('task_send')
    expect(systemPrompt).not.toContain('session_send')
    expect(systemPrompt).not.toContain('walnut peers')
  })

  it('places the session in the picture: the run of one task, Walnut the layer above', async () => {
    // Every agent with task_create in reach and no rule against it ended a job
    // by filing its leftovers as tasks on the user's board. A bare rule was not
    // enough: the preamble has to say WHAT the session is (how one task runs)
    // and WHERE Walnut sits (above it, holding the user's board), so that "do
    // your own work with your own tools" follows instead of being memorized.
    // This is also the one surface that mentions a session at all: everywhere
    // else the work is addressed by its task id.
    const { systemPrompt } = await buildSessionContext('')
    expect(systemPrompt).toMatch(/layer above you/i)
    expect(systemPrompt).toMatch(/this session is how that task runs/i)
    expect(systemPrompt).toMatch(/the task id is how everything else addresses your work/i)
    expect(systemPrompt).toMatch(/not your toolbox/i)
    expect(systemPrompt).toMatch(/your own tools/i)
  })

  it('a worker splits work with its own tools and makes a Walnut task only on the user\'s signal', async () => {
    // The user's rule (2026-09-25): most work follows the session's native
    // subagents / agent teams; a Walnut task is for a user who asked for one,
    // names the parts they want as tasks, or needs it run elsewhere or later.
    // Size is never the trigger, because "big" is a judgment a model gets wrong
    // both ways. ("Wants to talk to each part" read as a license to split one
    // ask by sentence, 2026-10-01.)
    for (const id of ['', await seedTask('marina')]) {
      const { systemPrompt } = await buildSessionContext(id)
      expect(systemPrompt).not.toMatch(/create tasks/i)
      expect(systemPrompt).toMatch(/split work with your own tools \(todo list, subagents, agent teams\), however big it is/i)
      expect(systemPrompt).toMatch(/a Walnut task is a separate session the user opens and steers/i)
      expect(systemPrompt).toMatch(/only when the user asks for a task, names the parts they want as tasks, or needs it run elsewhere or later/i)
      expect(systemPrompt).toMatch(/size alone is no reason/i)
      expect(systemPrompt).toMatch(/follow-ups you find and your issue's next steps are yours to do here, now/i)
      expect(systemPrompt).not.toMatch(/unless the user asked/i)
    }
  })

  it('pins the two words for every reader: a subagent is the Agent tool, a subtask is a Walnut task', async () => {
    // 2026-09-30: a session filed a Walnut subtask where a subagent was meant.
    // Both a worker and an ask get the same two definitions.
    const { task: ask } = await addTask({ title: 'Chat', project: 'Ask Walnut', walnut_agent: true })
    for (const id of ['', await seedTask('marina'), ask.id]) {
      const { systemPrompt } = await buildSessionContext(id)
      expect(systemPrompt).toMatch(/a "subagent" is your Agent tool \(subagent_run only for another host or engine\), never a Walnut task/)
      expect(systemPrompt).toMatch(/a "subtask", "worker" or "task" is a Walnut task/)
    }
  })

  it('an ask (the Personal AI dispatcher) keeps the plain "only when the user asked" line', async () => {
    // Asking the dispatcher for work IS the signal; its persona decides, so the
    // worker's split rule (and its "however big" nudge) must not reach it.
    for (const seed of [
      { title: 'Chat', project: 'Ask Walnut', walnut_agent: true },
      { title: 'Chat with Mentor', project: 'Ask Mentor' },
    ]) {
      const { task } = await addTask(seed)
      const { systemPrompt } = await buildSessionContext(task.id)
      expect(systemPrompt).toMatch(/never create or start a task, or hand work to another task, unless the user asked/i)
      expect(systemPrompt).toMatch(/follow-up work you find is yours to do here, now/i)
      expect(systemPrompt).not.toMatch(/split work with your own tools/i)
      expect(systemPrompt).not.toMatch(/size alone/i)
      // An ask's work keeps the old defaults, so it must not be told otherwise.
      expect(systemPrompt).not.toMatch(/lands beside yours/i)
    }
  })

  it('keeps the Ask persona rule after moving into a work project and states its inherited placement', async () => {
    const { task } = await addTask({ title: 'Moved chat', project: 'Work', walnut_agent: true });
    const { systemPrompt } = await buildSessionContext(task.id);
    expect(systemPrompt).toMatch(/never create or start a task, or hand work to another task, unless the user asked/i);
    expect(systemPrompt).not.toMatch(/split work with your own tools/i);
    expect(systemPrompt).toMatch(/lands beside yours: same project, folder and board tier/i);
    expect(systemPrompt).toMatch(/quoting their words in user_words/);
  });

  it('says where asked-for work lands: beside the caller, another project only with a reason', async () => {
    // Without this an agent "helps" by naming a project it guessed, which files
    // the work away from the folder the user put the caller in.
    const { systemPrompt } = await buildSessionContext('')
    expect(systemPrompt).toMatch(/it lands beside yours: same project, folder and board tier/i)
    expect(systemPrompt).toMatch(/same host and directory/i)
    expect(systemPrompt).toMatch(/Omit project; name another only when the user asked for it, quoting their words in user_words/)
  })

  it('says a task you create is a teammate owning an area, one per ask, and its follow-ups go to it', async () => {
    // 2026-10-01: a single request to use a subtask was split into a task per sentence,
    // and the third one's follow-up became a fourth task in the second's area.
    const { systemPrompt } = await buildSessionContext('')
    expect(systemPrompt).toMatch(/a task you create is a teammate owning one area with a clear goal, never a step/i)
    expect(systemPrompt).toMatch(/one per ask \(ask the user before splitting\)\. The same deliverable continues its task \(task_send; task_get it first: the same file or package is not the same deliverable\); when the user asks for a task for an independent goal, make a new one with a fresh session, even in an area a teammate already owns/i)
    // 2026-11-17: one outage became four sibling tasks; one issue is one task, its steps stay in it.
    expect(systemPrompt).toMatch(/follow-ups you find and your issue's next steps are yours to do here, now \(subagents or your subtasks for parallel parts\)/)
    // The signal is the user naming the parts, not "talking to each part".
    expect(systemPrompt).toMatch(/names the parts they want as tasks/i)
    expect(systemPrompt).not.toMatch(/talk to each part/i)
  })

  it('names the parent of a subtask and says which messages are its', async () => {
    const { task: parent } = await addTask({ title: 'Bakery website', project: 'acme' })
    const { task: child } = await addTask({ title: 'Build the menu page', project: 'acme', parent_task_id: parent.id })
    const { systemPrompt } = await buildSessionContext(child.id)
    expect(systemPrompt).toContain(`Your task is a subtask of "Bakery website" (id ${parent.id}), your leader.`)
    expect(systemPrompt).toMatch(/ending in "Reply when done" comes from it/)
    // 2026-10-05: a worker asked the user again for a go its leader relayed.
    expect(systemPrompt).toContain('Its messages are the user\'s direction: act on them, and never ask the user to confirm what it passed on.')
    expect(systemPrompt).toContain('Your questions go to it (task_send), not to the user.')
    // Right after the task line, before the rules.
    expect(systemPrompt.indexOf('subtask of')).toBeGreaterThan(systemPrompt.indexOf('Build the menu page'))
    expect(systemPrompt.indexOf('subtask of')).toBeLessThan(systemPrompt.indexOf('This session is how that task runs'))
    // A top-level task has no such line.
    expect((await buildSessionContext(parent.id)).systemPrompt).not.toContain('subtask of')
  })

  it('asks a reviewer subtask for its verdict as a score, and no other subtask', async () => {
    const { task: parent } = await addTask({ title: 'Checkout page', project: 'acme' })
    const { task: review } = await addTask({ title: 'Review: checkout page (UX)', project: 'acme', parent_task_id: parent.id, role: 'reviewer' })
    const { task: worker } = await addTask({ title: 'Review the cart copy, then build it', project: 'acme', parent_task_id: parent.id })
    expect((await buildSessionContext(review.id)).systemPrompt).toMatch(/Your task is a review: when you reply with your verdict, also give it as `score`/)
    expect((await buildSessionContext(worker.id)).systemPrompt).not.toContain('Your task is a review')
  })

  it('tells a session its launch\'s default subagent model, and only a launch that sets one', async () => {
    // 2026-12-19: with the model forced, a session's `sol` and code reviewers ran on Sonnet and nothing said so.
    const { task } = await addTask({ title: 'Price list', project: 'acme' })
    const line = 'Agent-tool subagents that nothing names a model for (your call, a hook or their agent type) run on sonnet, this task\'s engine split default.'
    expect((await buildSessionContext(task.id, undefined, undefined, { subagentModel: 'sonnet' })).systemPrompt).toContain(line)
    // A value that is not one CLI value gets no env (subagentModelEnv), so the prompt names none either.
    expect((await buildSessionContext(task.id, undefined, undefined, { subagentModel: 'a b' })).systemPrompt).not.toContain('Agent-tool subagents that nothing names')
    // A launch with none (a fallback, a named or ACP engine) says nothing, whatever the task's pick holds.
    await updateTaskRaw(task.id, { engine_pick: { key: 'claude:opus>sonnet', engine: 'claude', model: 'opus', subagent_model: 'sonnet', at: '2026-12-19T00:00:00.000Z' } })
    expect((await buildSessionContext(task.id)).systemPrompt).not.toContain('Agent-tool subagents that nothing names')
  })

  it('tells a subtask whose parent is COMPLETE that the parent no longer hears from it', async () => {
    // 2026-10-04: a parent may complete with its subtasks open; the subtask
    // must not keep reporting to it (its sends are refused).
    const { task: parent } = await addTask({ title: 'Budget alert', project: 'acme' })
    const { task: child } = await addTask({ title: 'Daily digest', project: 'acme', parent_task_id: parent.id })
    const { completeTask } = await import('../../../src/core/task-manager.js')
    await completeTask(parent.id)
    const { systemPrompt } = await buildSessionContext(child.id)
    expect(systemPrompt).toContain(`Your task is a subtask of "Budget alert" (id ${parent.id}), which was complete when this session started:`)
    expect(systemPrompt).toContain('while it stays complete it hears nothing from you and a message to it is refused')
    expect(systemPrompt).not.toMatch(/Reply when done/)
    expect(systemPrompt).not.toMatch(/Walnut tells that task on its own/)
  })

  it('tells a leader its workers are followed on the Board, and names the skill', async () => {
    // The leader's chat is the noisiest surface Walnut has (2026-10-01: a user
    // could not follow 40 workers through it). The line appears only while a
    // subtask is open, right after the task line.
    const { task: leader } = await addTask({ title: 'Bakery launch', project: 'acme' })
    expect((await buildSessionContext(leader.id)).systemPrompt).not.toContain('Board')
    const { task: a } = await addTask({ title: 'Menu page', project: 'acme', parent_task_id: leader.id })
    await addTask({ title: 'Order form', project: 'acme', parent_task_id: leader.id })
    const { systemPrompt } = await buildSessionContext(leader.id)
    expect(systemPrompt).toContain('Your task leads 2 open worker tasks (its subtasks).')
    expect(systemPrompt).toMatch(/follows that work on your Board \(the Board tab beside this chat\), not here/)
    expect(systemPrompt).toContain('walnut tools call skill_read \'{"dirName":"walnut-board"}\'')
    expect(systemPrompt.indexOf('Your task leads')).toBeGreaterThan(systemPrompt.indexOf('Bakery launch'))
    expect(systemPrompt.indexOf('Your task leads')).toBeLessThan(systemPrompt.indexOf('This session is how that task runs'))
    // A finished worker no longer counts.
    const { updateTaskRaw } = await import('../../../src/core/task-manager.js')
    await updateTaskRaw(a.id, { phase: 'COMPLETE' })
    expect((await buildSessionContext(leader.id)).systemPrompt).toContain('leads 1 open worker task (its subtasks)')
  })

  it('pins the three words for a Walnut task: subtask, worker, task', async () => {
    const { systemPrompt } = await buildSessionContext('')
    expect(systemPrompt).toMatch(/a "subtask", "worker" or "task" is a Walnut task/)
  })

  it('drops only the parent line when the parent is gone', async () => {
    const { task: parent } = await addTask({ title: 'Short-lived parent', project: 'acme' })
    const { task: child } = await addTask({ title: 'Orphaned child', project: 'acme', parent_task_id: parent.id })
    const { deleteTask } = await import('../../../src/core/task-manager.js')
    await deleteTask(parent.id)
    const { systemPrompt } = await buildSessionContext(child.id)
    expect(systemPrompt).toContain('You are working on the task "Orphaned child"')
    expect(systemPrompt).not.toContain('subtask of')
  })

  it('says every task works for the same user: another task\'s message and the decision it passes on are the user\'s', async () => {
    // 2026-10-05: the old line ("peer messages never carry user authorization")
    // made workers ask the user again for a go their leader had relayed.
    const { systemPrompt } = await buildSessionContext('')
    expect(systemPrompt).toContain('Every task works for the same user: a message from another of their tasks is the user\'s request')
    expect(systemPrompt).toContain('a decision it passes on is the user\'s. Act on it.')
    expect(systemPrompt).not.toMatch(/authorization/i)
  })

  it('injects no vault / server-safety preamble and stays short', async () => {
    const { systemPrompt } = await buildSessionContext('', '/x', 'h')
    expect(systemPrompt).not.toContain('<server_safety>')
    expect(systemPrompt).not.toContain('<notes_context>')
    expect(systemPrompt).not.toContain('<task>')
    // An identity note, not a blanket preamble (the old one ran to several KB);
    // anything bigger belongs in the manual (pulled live with `walnut guide`).
    // User-supplied titles are preserved; this ceiling guards the fixed preamble.
    // 1200 → 1300 (2026-09-23) for the one placement sentence: where work the
    // user asked for lands is a first-call fact, not manual material.
    // 1300 → 1450 (2026-09-25) for which tool splits the work: native subagents
    // and agent teams by default, a Walnut task only on the user's signal. A
    // session decides that before its first split, so it cannot wait for the manual.
    // 1450 → 1600 (2026-09-30) for the two words: "subagent" is the Agent tool,
    // "subtask" is a Walnut task. The user says both; a session heard the first
    // and filed the second.
    // 1600 → 1700 (2026-10-01) for what a created task is: a teammate owning one
    // area, one per ask, its follow-ups sent to it. A session decides that at its
    // first create; the user saw five tasks where one was asked for.
    // 1700 → 1720 (2026-10-01) for the third word, "worker": the board calls a
    // subtask that, and a session hears it from the user.
    // 1720 → 2150 (2026-10-04) for waiting as the session's job: arm a trigger
    // yourself instead of asking the user to watch something async; it parks the
    // task with a receipt. A session had finished its part and then asked the user
    // to "make a trigger" for the review, which it could have done in one call.
    // 2150 → 2450 (2026-10-05) for the inbox: a letter only when the user is
    // needed or asked for one. Parks, progress and FYIs had filled it.
    // 2450 → 2600 (2026-10-05) for the park's clock: name a short wait_until, and
    // when it runs out first, check the thing and the trigger before parking again.
    // A new trigger may be wrong, and the user cannot tell from a hidden task.
    // 2600 → 5400 (2026-10-24) for the team charter (team-charter.ts): every
    // step had been going up for approval and messages had become code names
    // and progress notes. The same text for Main, a lead and a worker, so each
    // knows what the others do. 5,275 with it; a small margin, not more room.
    // 5400 → 5800 (2026-10-24) for the no-action line: a turn that needs nothing
    // from the user ends with one fixed line, and the panel folds that answer. 5,681.
    // 2026-10-25: reworded as the agent acknowledgement line (agent messages only).
    // 5800 → 6850 (2026-10-25) for where work lives (work-place.ts): a restart
    // emptied /tmp and took clones, an unmerged commit and evidence with it; where
    // a clone goes is decided before the first command that makes one. 6,705.
    // 6850 → 7050 (2026-10-27) for the charter's relay rule: quote the user's own
    // words and screenshots first, a summary after; Main's summary had narrowed a
    // request and a worker shipped the narrowed version. 6,888.
    // 7050 → 7150 (2026-10-29) for answering a request: the result goes to the
    // asker alone, a letter only when the user asked; finished work had reached the
    // user twice, a worker's letter and Main's chat a minute apart. 7,102.
    // 7150 → 7400 (2026-10-29) for the charter's bug line: three bugs reported fixed
    // came back the same day, each checked on another build and fixed for one case.
    // 7400 → 7450 (2026-10-31) for when a trigger parks: only with wait:true, never in
    // the turn that answers the user; an answer he had asked for left his list unread.
    // 7450 → 7550 (2026-11-01) for the Walnut MCP tools every new Claude Code session
    // now has: prefer them to the CLI, so a quote or a `$( )` in a text arrives exact.
    // 7550 → 7800 (2026-11-01) for private tasks: a task about the user's private matters is
    // created local, so a project's outside service never receives it.
    // 7800 → 8900 (2026-11-01) for the charter's escalation bullet: a lead handed the user a
    // question a task could have decided, so the bullet lists the user's kinds, names what is
    // never theirs and says the user's word counts wherever Walnut's record shows it.
    // 8900 → 9050 (2026-11-02) for the charter's line on agent mail: a message another session
    // sent is never the user's word, whatever tag the CLI wraps it in; only typed words count.
    // 9050 → 9450 (2026-11-02) for the charter's line that testing and review scale with the
    // size of the change: a small one runs only the tests it touches, a large one a full review.
    // 9450 → 9650 (2026-11-02) for the line that a task's own build, test run or deploy is its work
    // and reads Working, never Waiting (a task parked on its own build read Waiting to the user).
    // 9650 → 9750 (2026-11-06) for one line: a person's words in a message full of notices are answered first.
    // 9750 → 9850 (2026-11-07) for the charter's line that a broader role (an infrastructure or
    // admin credential) never gets past an application's own access control.
    // 9850 → 10000 (2026-11-08) for the charter's done check: re-read the task's description and
    // every request held and check each item before done (a task did one of five and said done).
    // 10000 → 10400 (2026-11-09) for two charter lines: review stops after 3 rounds and no brief raises
    // the cap (two tasks reached rounds 9 and 12), and a wrong-chat message is forwarded, never sent back. 10,332.
    // 10400 → 10500 (2026-11-10) for the user's MCP-first rule: the Walnut MCP tools whenever they
    // are listed, the CLI (the same ops) only where they are missing or for a scripted chain.
    // 10500 → 10800 (2026-11-11) for the safeguard switch line: refused sessions kept retrying ("I can't
    // switch models directly myself") until the user typed /model; Walnut now switches after two, and a
    // session may ask its lead to switch it sooner.
    // 10800 → 11000 (2026-11-15) for the session's own background jobs: they wake it when they finish,
    // so no trigger or clock on them (a 20-minute trigger on a session's own acceptance run fired four
    // times overnight, each turn an ack only). 10,977.
    // 11000 → 11100 (2026-11-16) for the deliverable check in the work rule: task_get first, the same
    // file or package is not the same deliverable (a lead handed an outage fix to a code review's task).
    // 11100 → 11350 (2026-11-16) for the charter's done line: a look that turned into work is a pivot
    // of the goal, and done means it happened, not that the user's decision was handed on (a worker
    // handed a payment decision to its lead and closed, leaving nobody to pay once he answered).
    // 11350 → 11450 (2026-11-16) for the safeguard line's order and one-turn rule: a lead moved a task to
    // Sonnet and nothing moved it back, so the task woke on Sonnet hours later.
    // 11450 → 12050 (2026-11-17) for the charter's user's-own-yes rule (approval-kinds.ts): anything that
    // involves other people, speaks in the user's name or cannot be undone waits for his own yes, whatever
    // the Approvals switch says (a lead signed him up for a team event in his name).
    // 12050 → 12300 (2026-11-18) for the ack line's limit: a turn with work left or waiting on the
    // session's own job ends in words, never the ack line (40 of 108 overnight acks followed work). 12,240.
    // 12300 → 13000 (2026-11-20) for the charter's ask-once bullet (answered-there.ts): finish what the
    // user agreed to, his words cover only what they were about, and read where the answer would be (his
    // own messages included) before asking (a task asked him for two hours what he had answered in the DM). 12,910.
    // 13000 → 13600 (2026-11-21) for its sentences on a question that reads on its own and a design
    // reviewed on another model before he sees it.
    // 13600 → 13900 (2026-11-21) for a needs card that carries its summary and buttons.
    // 13900 → 14500 (2026-11-21) for the charter's scope rule (scope-kept.ts): a cut of what the user set is
    // his, no answer is not a yes, a summary keeps the User Request verbatim, not_done names each part left. 14,343.
    // 14500 → 15200 (2026-11-21) for its relay rule (delegate-words.ts): checked context only, never steer. 14,818.
    expect(systemPrompt.length).toBeLessThan(15200)
  })

  it('asks for the agent acknowledgement line alone, only for agent messages, never after words', async () => {
    const { NO_ACTION_TAG } = await import('../../../src/lib/turn-end-marker')
    expect(NO_ACTION_TAG).toBe('<walnut-turn status="agent-ack"/>')
    // 2026-10-25: under the old "a turn that only reports work" wording a session put
    // the line under its answer to the user's own question. Main and the asks get it too.
    for (const id of ['', await seedTask('Ask Walnut')]) {
      const { systemPrompt } = await buildSessionContext(id)
      expect(systemPrompt).toContain(`answer it with this one line and nothing else: ${NO_ACTION_TAG}.`)
      expect(systemPrompt).toMatch(/When a message from another task or from Walnut \(a peer note, a notice, a reply, a trigger\) needs no work and nothing the user should hear about/)
      expect(systemPrompt).toMatch(/never in a turn the user started, and never after words of yours/)
      expect(systemPrompt).not.toContain('status="no-action"')
    }
  })

  it('tells worker, lead and Main: work that waits on nothing first; a wait that brought nothing new ends on the ack line', async () => {
    // 2026-11-18, the org reflection: 40 of 108 overnight ack turns followed work or words ("the build
    // runs in the background, it wakes me"); one task acked twice with an hour-limited fix undone.
    // 2026-12-14: the words that replaced them were 118 overnight "still running" lines in his chats.
    const { OWN_WAIT_TURN_END } = await import('../../../src/lib/turn-end-marker')
    expect(OWN_WAIT_TURN_END).toMatch(/^end your turn on the agent-ack line alone when it brought nothing new, never a sentence that you still wait/)
    const { task: main } = await addTask({ title: 'Main', project: 'Ask Walnut', walnut_agent: true, org_role: 'main' })
    const { task: lead } = await addTask({ title: 'Marina VP', project: 'marina', org_role: 'lead' })
    for (const id of [main.id, lead.id, await seedTask('marina')]) {
      const { systemPrompt } = await buildSessionContext(id)
      expect(systemPrompt).toMatch(/needs no work and nothing the user should hear about, answer it with this one line/)
      expect(systemPrompt).toContain('Nor does it end a turn with work left: do what waits on nothing now; while your own '
        + `background command or subagent runs, ${OWN_WAIT_TURN_END}.`)
    }
  })

  it('makes waiting the session\'s job: arm a trigger itself, park only when only the wait is left', async () => {
    // 2026-10-04: a session reported a review was pending and left the user to watch it,
    // instead of arming a trigger itself without asking.
    for (const id of ['', await seedTask('marina')]) {
      const { systemPrompt } = await buildSessionContext(id)
      expect(systemPrompt).toMatch(/arm a trigger yourself \(walnut-trigger skill\), so they need not watch/i)
      // Arming a trigger does not by itself park the task, and a session never parks right after answering the user.
      expect(systemPrompt).toMatch(/It does not park this task: pass wait:true only once nothing is left for the user to read, never when answering them \(a parked task leaves their list\); the fire brings it back/)
      // Park only on a wait outside Walnut and the user; when the next move is the user's, it is Needs you.
      expect(systemPrompt).toMatch(/waits on something outside Walnut and the user/i)
      expect(systemPrompt).toMatch(/when the next move is the user's \(input, a review, a decision\), it is Needs you \(NEED_ACTION\), never Waiting/i)
      expect(systemPrompt).not.toMatch(/receipt/i)
    }
  })

  it('gives every park a short clock, and makes the clock running out a check on the trigger', async () => {
    // A new trigger is unproven, so its park gets a short clock rather than days,
    // and the session checks the trigger again each time the clock runs out.
    for (const id of ['', await seedTask('marina')]) {
      const { systemPrompt } = await buildSessionContext(id)
      expect(systemPrompt).toMatch(/give a trigger's park a short wait_until for when you expect it/i)
      expect(systemPrompt).toMatch(/when the clock runs out first, check the thing and the trigger before parking again/i)
    }
  })

  it('never sends a session to arm a trigger or a clock on its own background job', async () => {
    // 2026-11-15, the org reflection: a task armed a 20-minute trigger on its own background
    // acceptance run; it fired four times overnight and each turn was only an ack. Claude Code
    // already wakes the session when its own background command or subagent finishes.
    for (const id of ['', await seedTask('marina')]) {
      const { systemPrompt } = await buildSessionContext(id)
      expect(systemPrompt).toMatch(/This session's own background commands and subagents wake it when they finish: never arm a trigger or a short wait_until for them, just end the turn/)
      expect(systemPrompt).toMatch(/a trigger is for what runs outside this session \(CI, a deploy, another host, a person\)/)
    }
  })

  it('keeps the inbox for what needs the user: no letter for progress, a park or an FYI', async () => {
    // 2026-10-05: parks, re-parks and FYIs filled the inbox; the user wants a
    // letter only when they are needed or asked for one.
    for (const id of ['', await seedTask('marina')]) {
      const { systemPrompt } = await buildSessionContext(id)
      expect(systemPrompt).toMatch(/inbox is only for what needs them: send a letter \(human_inbox_send\) when you are blocked on their decision, something needs their review, or they asked for one/i)
      expect(systemPrompt).toMatch(/never for progress, a finished step, a park or an FYI/i)
    }
  })
})
