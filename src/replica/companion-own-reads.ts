/**
 * The reads the cloud companion answers for a session on its own machine
 * (core/leader/companion-own-server.ts), by what each route reads: answered only when every copy it needs is
 * held here, else `needs_leader` before the route runs. On an empty store a route answers "nothing"
 * for data the primary has.
 *
 * A read that is not in the list needs the primary: most routes read the primary's settings, its
 * plugins, its browsers or a store no copy carries, and the companion's own (its own settings, its
 * own plugins, its own session store) would be given as the user's. The twin list for a host that
 * keeps no copy is copyless-reads.ts.
 *
 * A write is let through where a host's own server would take it (ownMachineWriteTaken), and so is the stop of a
 * session of this machine, which its route does for the phone as well (companion-own-server.ts stopsHere).
 *
 * Only a call this server makes to itself for that machine is looked at (fromOwnMachine): a phone,
 * a browser and every other host pass by untouched.
 */
import type { IncomingMessage } from 'node:http'
import type { NextFunction, Request, Response } from 'express'
import { NEEDS_LEADER_HEADERS, NEEDS_LEADER_MESSAGE, needsLeaderBody } from '../core/replication/needs-leader.js'
import { KIND_NOT_COPIED } from '../core/replication/kinds/gate.js'
import { answersAsOwnServer, stopsHere } from '../core/leader/companion-own-server.js'
import { CLOUD_BOX_HOST_ALIAS } from '../core/hosts/cloud-box-host.js'
import { fromHost } from '../core/hosts/session-host-origin.js'
import { CALLER_OP_HEADER } from '../lib/caller-name.js'
import { claimedOrigin } from '../web/middleware/request-origin.js'
import { log } from '../logging/index.js'
import { classify, journals } from './route-table.js'
import { isSelfCall } from './write-actor.js'

/**
 * What a route reads here: the task store, the primary's sessions a list can show (`sessions`), every
 * row of them (`session-rows`: one read by its id, all of one task), one of the copy kinds, or the
 * triage rules' file.
 */
export type OwnMachineNeed = 'tasks' | 'sessions' | 'session-rows' | 'config' | 'requests' | 'inbox' | 'routines' | 'triage-rules'

const ID = '(?!(?:enriched|bulk|groups|board-counts|meta|suggest-accuracy|reorder|start-check)(?:/|$))[^/]+'

const SID = '(?!(?:recent|summaries|list-dirs|launch-options|launch-mode)(?:/|$))[^/]+'

/**
 * Paths after /api/v1. `web`: the path after a bare /api too, for a route whose twin there reads the
 * same store; any other bare path is the companion's own (its sessions, its routines, its hosts). No
 * need: the route says itself what it lacks, or reads this server's own record.
 */
const READS: ReadonlyArray<{ re: RegExp; needs: readonly OwnMachineNeed[]; web?: true }> = [
  { re: /^\/tasks(?:\/(?:enriched|bulk|groups))?$/, needs: ['tasks'], web: true },
  { re: new RegExp(`^/tasks/${ID}(?:/(?:agent-memory|memory-files))?$`), needs: ['tasks'], web: true },
  { re: new RegExp(`^/tasks/${ID}/sessions$`), needs: ['tasks', 'session-rows'] },
  { re: new RegExp(`^/tasks/${ID}/brief$`), needs: ['tasks', 'config'] },
  // Each says what its copy lacks (board-store.ts readableBoard, threads-copy-read.ts).
  { re: new RegExp(`^/tasks/${ID}/(?:board(?:/owner)?|threads(?:/.*)?)$`), needs: [] },
  { re: /^\/focus\/tasks$/, needs: ['tasks'], web: true },
  { re: /^\/projects(?:\/[^/]+\/metadata)?$/, needs: ['tasks'], web: true },
  { re: /^\/integrations$/, needs: [] },
  { re: /^\/org\/reports$/, needs: ['tasks', 'sessions'] },
  { re: /^\/me(?:\/task-dir)?$/, needs: ['tasks', 'sessions'] },
  { re: /^\/me\/reply-language$/, needs: ['config'] },
  { re: /^\/sessions$/, needs: ['sessions'] },
  { re: new RegExp(`^/sessions/${SID}(?:/transcript)?$`), needs: ['session-rows'] },
  { re: /^\/search$/, needs: ['tasks'], web: true },
  // The notes, memory and skills routes answer needs_leader for a copy that is not here (notes-routes.ts, companion-copy-routes.ts).
  { re: /^\/(?:notes(?:-v2)?|memory|skills)(?:\/.*)?$/, needs: [], web: true },
  { re: /^\/requests\/[^/]+$/, needs: ['requests'] },
  { re: /^\/human-inbox(?:\/[^/]+(?:\/body)?)?$/, needs: ['inbox'] },
  { re: /^\/routines(?:\/(?!actions|status|executors)[^/]+)?$/, needs: ['routines'] },
  { re: /^\/triage\/routing-rules$/, needs: ['triage-rules'] },
  // This server's own records and its own view, each said as such.
  { re: /^\/(?:op-calls|transfers)\/[^/]+$/, needs: [] },
  { re: /^\/(?:status|instance)$/, needs: [] },
  { re: /^\/hosts(?:\/(?!pick$|load$)[^/]+)?$/, needs: [] },
  // Refused to every host with the reason that stays true once the primary is back (its own sessions only).
  { re: /^\/(?:health|places|time)(?:\/.*)?$/, needs: [], web: true },
]

/** POSTs that only read: judged as reads. The start check rules on the caller's session record, which no copy here gives it. */
const READING_POSTS: readonly RegExp[] = [/^\/tasks\/start-check$/]

/** What a read of `path` (after /api, with or without /v1) needs here; null: it is the primary's. */
export function ownMachineReadNeeds(path: string): readonly OwnMachineNeed[] | null {
  const v1 = /^\/v1(?=\/)/.test(path)
  let p = path.replace(/^\/v1(?=\/)/, '').replace(/\/{2,}/g, '/')
  if (p.length > 1) p = p.replace(/\/$/, '')
  return READS.find((r) => (v1 || r.web === true) && r.re.test(p))?.needs ?? null
}

/**
 * This server's own request for an op it takes only as its own machine's server, with the switch on. An
 * op its gateway takes from every host (backup-gateway.ts takenFromEveryHost: an approval's ask, a watch, a
 * Brief, a task write) reads and writes here as it does for every host: nothing here looks at it.
 */
export async function fromOwnMachine(req: IncomingMessage): Promise<boolean> {
  if (!isSelfCall(req) || !(await answersAsOwnServer(CLOUD_BOX_HOST_ALIAS)) || !(await fromHost(CLOUD_BOX_HOST_ALIAS, claimedOrigin(req)))) return false
  // The op's own name, which this process's executor set (ops/op-caller-name.ts); the self-call check above vouches for it.
  const op = req.headers[CALLER_OP_HEADER]
  return !(typeof op === 'string' && (await import('../core/leader/backup-gateway.js')).takenFromEveryHost(op))
}

/** Whether what a route needs is held here. */
export async function heldHere(need: OwnMachineNeed): Promise<boolean> {
  if (need === 'tasks') {
    const [{ taskCopyRound }, { taskStoreForReplica }] = await Promise.all([import('../core/replication/task-replica-store.js'), import('../core/task-manager.js')])
    // An older primary sends no copy rounds, only its projection: its tasks are in the store all the same.
    return (await taskCopyRound()) > 0 || (await taskStoreForReplica()).tasks.length > 0
  }
  if (need === 'triage-rules') {
    const [fs, { routingRulesPath }, { WALNUT_HOME }] = await Promise.all([import('node:fs/promises'), import('../core/triage/routing-rules.js'), import('../constants.js')])
    return fs.access(routingRulesPath(WALNUT_HOME)).then(() => true, () => false)
  }
  const { copyKindHeld } = await import('../core/replication/kinds/gate.js')
  if (need === 'session-rows') return copyKindHeld('sessions')
  if (await copyKindHeld(need)) return true
  if (need !== 'sessions') return false
  // Before the sessions copy, the primary's pushed projection of them (core/session-projection.ts): what a list shows, never every row.
  return (await (await import('../core/session-projection.js')).readSessionProjection()) !== null
}

/**
 * Whether a host's own server would take this write while the primary is away: the same table decides
 * for this machine (replica/route-table.ts), so its `walnut api` reaches no route here that another
 * host's does not (this companion's own settings, its devices' pairing, its engines). A row marked
 * `companionOwn` does another thing here. (The start of a task is its route's to judge: it keeps the
 * start of a task made here and leaves any other to the primary, as task_start does, startWhileAway.)
 */
export function ownMachineWriteTaken(method: string, apiPath: string): boolean {
  const d = classify(method, apiPath)
  return journals(d.row?.localAway ?? d.away) && d.row?.companionOwn !== true
}

/** A stop or an interrupt of one session: its id. */
const STOP = /^\/v1\/sessions\/([A-Za-z0-9_-]+)\/(?:terminate|interrupt)$/

/** Mounted on /api on the companion, after the auth middleware and before every route of it (web/server.ts). */
export function ownMachineReads(deps: { from?: typeof fromOwnMachine; held?: typeof heldHere; stops?: typeof stopsHere } = {}) {
  const from = deps.from ?? fromOwnMachine
  const held = deps.held ?? heldHere
  const stops = deps.stops ?? stopsHere
  return (req: Request, res: Response, next: NextFunction): void => {
    const m = req.method.toUpperCase()
    const reads = m === 'GET' || m === 'HEAD' || (m === 'POST' && READING_POSTS.some((re) => re.test(req.path.replace(/^\/v1(?=\/)/, ''))))
    void (async () => {
      if (!(await from(req))) return next()
      if (!reads) {
        if (ownMachineWriteTaken(m, `/api${req.path}`)) return next()
        const stopped = m === 'POST' ? STOP.exec(req.path)?.[1] : undefined
        if (stopped && await stops(stopped)) return next()
        log.leader.info('companion: a write of its own machine needs the primary', { method: m, path: req.path })
        res.status(503).set(NEEDS_LEADER_HEADERS).json(needsLeaderBody('own_machine_write', NEEDS_LEADER_MESSAGE))
        return
      }
      const needs = ownMachineReadNeeds(req.path)
      const missing: OwnMachineNeed[] = []
      for (const need of needs ?? []) if (!(await held(need))) missing.push(need)
      if (needs && missing.length === 0) return next()
      log.leader.info('companion: a read of its own machine needs the primary', { path: req.path, missing: needs ? missing : 'not_copied' })
      res.status(503).set(NEEDS_LEADER_HEADERS).json(needsLeaderBody(KIND_NOT_COPIED, NEEDS_LEADER_MESSAGE))
    })().catch(next)
  }
}
