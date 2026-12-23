/**
 * A task does not close itself while its own work has not ended (src/core/sessions/own-work-open.ts).
 * 2026-11-24 and 11-25, the Walnut VP: tasks completed with a land still running, a production check
 * still to come, or a deploy watch still armed, and the VP reopened each by force.
 *
 * The real shapes: fd717c01 at 01:10:48 started its land in the background ("The land is still
 * running... I won't mark the task complete until I've checked production"); 2a6ec4cb closed at 21:08
 * with its deploy watch (live-trigger.sh, watches own) still armed. Read from Walnut's own records only,
 * never from the close's words.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { admitOwnWorkEnded, type OwnWorkDeps } from '../../../src/core/sessions/own-work-open.js'

const quiet: OwnWorkDeps = { outliving: async () => [], openSubtasks: async () => [], armedTriggers: async () => [] }
const task = { id: 'task-own-work' }

describe('admitOwnWorkEnded', () => {
  it('lets a close through when nothing of its own runs or waits', async () => {
    expect(await admitOwnWorkEnded(task, 'sid', {}, quiet)).toBeNull()
  })

  it('refuses while its own background command runs (a land, a test run)', async () => {
    const r = await admitOwnWorkEnded(task, 'sid', {}, { ...quiet, outliving: async () => ['a background command or subagent it started'] })
    expect(r).toMatchObject({ ok: false, code: 'own_work_open', items: [{ source: 'background' }] })
    expect(r!.message).toMatch(/Wait for it to end/)
  })

  it('refuses while a subtask of its own is still open (713c0d39: its review task still running)', async () => {
    const r = await admitOwnWorkEnded(task, 'sid', {}, { ...quiet, openSubtasks: async () => ['"Review: thread folds" (mwx3sskd-d3d4)'] })
    expect(r?.items).toEqual([{ source: 'subtask', text: '"Review: thread folds" (mwx3sskd-d3d4)' }])
    expect(r!.message).toMatch(/read its findings/)
  })

  it('refuses while a trigger still delivers into it (the deploy watch of its land)', async () => {
    const r = await admitOwnWorkEnded(task, 'sid', {}, { ...quiet, armedTriggers: async () => [{ id: 'mwwlwq7z-1a06', name: 'watches 1c9c6fa70b going live' }] })
    expect(r?.items).toEqual([{ source: 'trigger', text: 'trigger mwwlwq7z-1a06 (watches 1c9c6fa70b going live)' }])
    expect(r!.message).toMatch(/trigger_delete/)
  })

  it('force with a reason closes past it; force without one is refused and says why', async () => {
    const deps = { ...quiet, outliving: async () => ['its agent team'] }
    expect(await admitOwnWorkEnded(task, 'sid', { force: true, reason: 'The team runs another task\'s review, not this one' }, deps)).toBeNull()
    const r = await admitOwnWorkEnded(task, 'sid', { force: true, reason: 'ok' }, deps)
    expect(r!.message).toMatch(/force needs a reason of 10\+ characters/)
  })

  it('a host that cannot say holds nothing', async () => {
    expect(await admitOwnWorkEnded(task, 'sid', {}, { ...quiet, outliving: async () => null })).toBeNull()
  })
})

describe('the close gate asks it for every close a task makes of itself', () => {
  it('admitSessionClose runs admitOwnWorkEnded in its own-close branch, after the held requests', () => {
    const src = fs.readFileSync(path.resolve(import.meta.dirname, '../../../src/core/sessions/owed-to-user.ts'), 'utf-8')
    const own = src.slice(src.indexOf('if (closer.taskId === task.id && !opts.replayed) {'))
    const branch = own.slice(0, own.indexOf('\n  }\n'))
    expect(branch).toMatch(/admitHeldRequests\(/)
    expect(branch).toMatch(/admitOwnWorkEnded\(task, closer\.sessionId \?\? callerSid, opts\)/)
  })
})
