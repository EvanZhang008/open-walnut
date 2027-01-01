/**
 * What the cloud companion answers now for a call from a host it leads, and what waits for the primary:
 * the lists `walnut_status` says there (providers/wait-hand-core.ts OWN_ANSWERS_CAPABILITY).
 *
 * No list of its own. Every op of the registry goes by the rules that decide a call of it: the gateway's
 * (`everyHost`: backup-gateway.ts takenFromEveryHost), then, on its own machine, the `host` rows
 * (companion-own-server.ts isOwnServerOp) and its sessions' stop (isOwnStopOp), by the copies its route needs, held or not
 * (replica/companion-own-reads.ts), and what is held for the primary by the decision table
 * (replica/away-op-decisions.ts). An op with neither a binding nor declared `routes` counts as answered
 * when the gateway takes it; tests/e2e/companion-own-machine-ops-e2e.test.ts holds this list to what each
 * op really ends as.
 */
import type { HttpBinding, WalnutOp } from '../../ops/registry.js'
import { AWAY_OP_DECISIONS } from '../../replica/away-op-decisions.js'
import { heldHere, ownMachineReadNeeds, ownMachineWriteTaken, type OwnMachineNeed } from '../../replica/companion-own-reads.js'
import { isOwnServerOp, isOwnStopOp } from './companion-own-server.js'

export interface AnswersNow {
  /** Work here now. */
  answers: string[]
  /** Kept as they are asked, and run once the primary is back. */
  held: string[]
  /** Only the primary answers. */
  needsPrimary: string[]
}

/**
 * `host` rows whose route here leaves the write to the primary: a start (startWhileAway keeps one of a
 * task made here alone), and what the machine's process manager keeps itself, so no route here journals it
 * (its triggers, its Board writes, its letters, its MEMORY.md lines: that process manager adds them to what
 * works, offline-host-core.ts statusWhileLed).
 */
const LEFT_BY_ITS_ROUTE: readonly string[] = [
  'task_start', 'session_start', 'agent_memory_write', 'human_inbox_send', 'board_set', 'board_edit', 'board_post', 'board_project_set',
  'trigger_create', 'trigger_test', 'trigger_pause', 'trigger_resume', 'trigger_delete', 'trigger_update',
]

/** The route as the API serves it, after /api. */
const underApi = (path: string): string => (path.startsWith('/api/') ? path.slice('/api'.length) : `/v1${path}`).replace(/:[^/]+/g, 'x')

async function routesAnswer(op: WalnutOp, held: (need: OwnMachineNeed) => Promise<boolean>): Promise<boolean> {
  const routes: ReadonlyArray<Pick<HttpBinding, 'method' | 'path'>> = op.bind ? [op.bind] : op.routes ?? []
  // A write's routes are ways to make it (ops/registry.ts `routes`): one taken is enough. A read may need each.
  if (op.tags.readonly !== true) return routes.length === 0 || routes.some((r) => ownMachineWriteTaken(r.method, `/api${underApi(r.path)}`))
  for (const r of routes) {
    const needs = ownMachineReadNeeds(underApi(r.path))
    if (!needs) return false
    for (const need of needs) if (!(await held(need))) return false
  }
  return true
}

export async function answersNow(rule: {
  ops: readonly WalnutOp[]
  /** Whether the gateway takes op `name` from every host. */
  everyHost: (name: string) => boolean
  held?: (need: OwnMachineNeed) => Promise<boolean>
}): Promise<AnswersNow> {
  const known = new Map<OwnMachineNeed, Promise<boolean>>()
  const held = (need: OwnMachineNeed): Promise<boolean> => {
    let k = known.get(need)
    if (!k) known.set(need, k = (rule.held ?? heldHere)(need))
    return k
  }
  const out: AnswersNow = { answers: [], held: [], needsPrimary: [] }
  for (const op of rule.ops) {
    // Never a session's on this machine, the primary there or not.
    if (op.tags.remote === 'deny') continue
    const row = AWAY_OP_DECISIONS[op.name]
    if (!row || row.companion?.answer === 'daemon') continue
    const taken = !LEFT_BY_ITS_ROUTE.includes(op.name)
      && (rule.everyHost(op.name) || isOwnStopOp(op.name) || (isOwnServerOp(op.name) && await routesAnswer(op, held)))
    if (taken) out.answers.push(op.name)
    else if (row.answer === 'held' || row.companion?.answer === 'held') out.held.push(op.name)
    else out.needsPrimary.push(op.name)
  }
  return out
}
