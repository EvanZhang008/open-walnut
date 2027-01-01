/**
 * Every place that starts a session, and what it does on the cloud companion while the primary is away.
 *
 * A start on the companion's own machine is one decision (src/core/leader/start-here.ts over
 * replica/start-core.ts). A door of its own beside it would start a second session of a task the primary
 * also starts, or make a task whose start nobody runs. So each file that starts a session is in one list here:
 * a door that asks the core first, or one that needs none, with why. A new one fails until it is.
 */
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { loadSources, type SourceSet } from '../../helpers/source-files.js'

/** What starts a session, or is one call from it. */
const STARTS = /\b(?:startSessionForTask|quickStartSession|performMobileLaunch|startQueuedNow|startOrgNodeSoon)\(|\bemit\(\s*EventNames\.SESSION_START\b|\.startSession\(/
/** The core's doors (start-doors.ts, start-here.ts). */
const ASKS_CORE = /\b(?:launchOnOwnMachine|launchAs|startOnOwnMachine)\(/

/** The person's and a session's doors: each asks the core before it starts anything itself. How many of its starts are its own. */
const DOORS: Record<string, string> = {
  'src/web/routes/task-v1.ts': 'a task\'s Start, task_create\'s start, and Start now on a queued start',
  'src/web/routes/session-launch-v1.ts': 'the phone\'s New Session',
  'src/web/routes/sessions.ts': 'the web draft; its /execute goes on with a session that is there',
  'src/web/routes/org-v1.ts': 'a lead\'s start',
  'src/web/routes/session-chat.ts': 'the console\'s own channel',
}

/** Starts nothing of the primary's while it is away, and why. */
const NOT_THERE: Record<string, string> = {
  // Below the doors: what a door calls once it may.
  'src/core/sessions/quick-start.ts': 'called by the doors',
  'src/core/sessions/mobile-launch.ts': 'called by the phone\'s door, and by the primary for a relayed one',
  'src/core/sessions/task-start.ts': 'called by the doors',
  'src/providers/claude-code-session.ts': 'the session runner every start ends in',
  'src/core/session-channel/host-routes.ts': 'a start the primary sends to a host',
  // The primary's own work: none of it runs on a companion.
  'src/core/sessions/start-queue.ts': 'the start queue runs on the primary alone (startStartQueue `cloud`)',
  'src/core/org/org-autostart.ts': 'the primary starts its leads by itself',
  'src/core/org/org-node-edit.ts': 'an edit of the org, which the primary makes',
  'src/core/org/org-store.ts': 'an edit of the org, which the primary makes',
  'src/core/router/wake.ts': 'the mail router runs on the primary alone',
  'src/core/router/service.ts': 'the mail router runs on the primary alone',
  'src/core/workspaces/manager.ts': 'workspaces are made by the primary; a start that needs one is refused by the core',
  'src/core/routines/run-start-deps.ts': 'routines run on the primary; a host runs its own by its own rules (providers/clock-host-start-core.ts)',
  'src/core/routines/executors/session.ts': 'routines run on the primary',
  'src/core/health-monitor/fix-task.ts': 'a repair of the primary by the primary',
  'src/web/routes/notifications.ts': 'a repair runs in the source of the machine that failed',
  'src/web/routes/quick-input-v1.ts': 'answers on the primary only (primaryOnly)',
  'src/web/routes/triage-rules-v1.ts': 'asked by a triage run, which the primary runs',
  'src/commands/direct-commands.ts': 'a command with no server, on the machine whose store it is',
  'src/providers/subagent-runner.ts': 'a subagent of the server\'s own agent',
  // They go on with a session, or with the task of one, that is there.
  'src/core/sessions/engine-switch.ts': 'goes on with a session',
  'src/core/sessions/session-controls.ts': 'a fork of a session',
  'src/core/sessions/session-rewind.ts': 'goes on with a session',
  'src/core/sessions/session-lifecycle.ts': 'goes on with a session',
  'src/core/sessions/folder-gone.ts': 'goes on with a session',
  'src/core/sessions/lane-fork.ts': 'a fork of a session',
  'src/core/sessions/side-thread-fork.ts': 'a fork of a session',
  'src/core/subagents/on-host.ts': 'a subagent of a session, on its host',
  // This box's own sessions, which are no session of the primary's (core/cloud-exec.ts).
  'src/core/sessions/cloud-chat-lane.ts': 'the companion\'s own chat, in its own runtime',
  'src/core/sessions/personal-ai-lane.ts': 'the server\'s own agent',
  'src/core/ai/ai-agent.ts': 'the server\'s own agent',
}

let src: SourceSet
beforeAll(async () => { src = await loadSources(path.resolve(import.meta.dirname, '../../..'), ['src']) }, 60_000)

describe('every door a session starts through', () => {
  it('is listed: one that asks the core, or one that needs none and says why', () => {
    const found = src.filesWith(STARTS)
    const listed = new Set([...Object.keys(DOORS), ...Object.keys(NOT_THERE)])
    expect(found.filter((f) => !listed.has(f)), 'a new place starts a session: ask launchOnOwnMachine or startOnOwnMachine first, or say here why it need not').toEqual([])
    expect([...listed].filter((f) => !found.includes(f)), 'listed, and starts nothing any more').toEqual([])
  })

  it('a door asks the core before its own first start', () => {
    for (const [file, what] of Object.entries(DOORS)) {
      const code = src.code(file)
      const asks = code.search(ASKS_CORE)
      expect(asks, `${file} (${what}) asks the core`).toBeGreaterThan(-1)
      expect(asks < code.search(STARTS), `${file} (${what}) asks the core before it starts anything itself`).toBe(true)
    }
  })

  it('every route that starts a named task or a new one asks it in its own handler', () => {
    const handler = (file: string, route: string) => {
      const code = src.code(file)
      const from = code.indexOf(route)
      expect(from, `${file} has ${route}`).toBeGreaterThan(-1)
      const next = code.slice(from + route.length).search(/\n\w+Router\.(?:get|post|put|patch|delete)\(/)
      return code.slice(from, next === -1 ? undefined : from + route.length + next)
    }
    for (const [file, route] of [
      ['src/web/routes/task-v1.ts', 'taskV1Router.post(\'/tasks/:id/start\''],
      ['src/web/routes/task-v1.ts', 'taskV1Router.post(\'/tasks/:id/start-queue/start\''],
      ['src/web/routes/session-launch-v1.ts', 'sessionLaunchV1Router.post(\'/sessions\''],
      ['src/web/routes/sessions.ts', 'sessionsRouter.post(\'/quick-start\''],
      ['src/web/routes/org-v1.ts', 'orgV1Router.post(\'/org/nodes/:id/start\''],
    ] as const) expect(ASKS_CORE.test(handler(file, route)), `${file} ${route}`).toBe(true)
  })
})
