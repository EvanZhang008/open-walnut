/**
 * Kubernetes pods that coding tasks run in (docs/reference/kubernetes-pods.md), over the v1 API
 * (additive, 2026-12), for Settings, the new task draft and agents (ops `pods_list`, `pod_wake`, `pod_sleep`).
 *
 *   GET  /api/v1/pods                              → PodsOverview: every backend and pod
 *   GET  /api/v1/pods/choice?project=&cwd=&host=   → { choice: PodChoice | null, options }: can a new task run in one, and in which clusters
 *   POST /api/v1/pods/:name/wake                   → { name, state, message? }
 *   POST /api/v1/pods/:name/sleep                  → { name, state } (409 while something runs in it)
 *
 * The leader holds every backend's token and link, so a follower refuses them all. There is no
 * route that deletes a pod: it goes by itself once its task is done and nothing on it would be lost.
 */
import { Router, type NextFunction, type Request, type Response } from 'express'
import { NeedsLeaderError } from '../../core/replication/needs-leader.js'
import { isFollower } from '../../core/server-role.js'
import { POD_NAME_RE } from '../../pods/protocol.js'

export const podsV1Router = Router()

type Handler = (req: Request, res: Response) => Promise<void>
/** A refusal that carries its own status and code (PodsError `status`, a manager's `statusCode`) answers as it says. */
const handle = (work: Handler) => async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    if (isFollower()) throw new NeedsLeaderError('fleet_needs_mac')
    await work(req, res)
  } catch (err) {
    const e = err as { status?: unknown; statusCode?: unknown; code?: unknown; message?: string }
    const status = typeof e.statusCode === 'number' ? e.statusCode : err instanceof Error && err.name === 'PodsError' && typeof e.status === 'number' ? e.status : 0
    if (status >= 400 && status < 600 && !(err instanceof NeedsLeaderError)) {
      res.status(status).json({ error: e.message ?? 'The pod refused', ...(typeof e.code === 'string' ? { code: e.code } : {}) })
      return
    }
    next(err)
  }
}

const query = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 2_000) : undefined)

podsV1Router.get('/pods', handle(async (_req, res) => {
  const { podsOverview } = await import('../../core/pods/manager.js')
  res.json(await podsOverview())
}))

podsV1Router.get('/pods/choice', handle(async (req, res) => {
  const { podChoiceFor } = await import('../../core/pods/start.js')
  const choice = await podChoiceFor({ project: query(req.query.project), cwd: query(req.query.cwd), host: query(req.query.host) })
  if (!choice) { res.json({ choice: null, options: [] }); return }
  // Every cluster a new pod may open in, the one a start takes by itself first with its own words.
  const { podsOverview, noRoom } = await import('../../core/pods/manager.js')
  const { backends } = await podsOverview()
  const options = backends.filter((b) => b.opens).map((b) => {
    const full = b.id === choice.backend ? choice.full : b.error ?? (b.status ? noRoom(b.status) ?? undefined : undefined)
    return { backend: b.id, label: b.label, ...(full ? { full } : {}) }
  })
  res.json({ choice, options })
}))

const nameOf = (req: Request, res: Response): string | null => {
  const name = String(req.params.name ?? '')
  if (POD_NAME_RE.test(name)) return name
  res.status(400).json({ error: 'Not a pod name', code: 'bad_request' })
  return null
}

podsV1Router.post('/pods/:name/wake', handle(async (req, res) => {
  const name = nameOf(req, res)
  if (!name) return
  const { wakePod } = await import('../../core/pods/manager.js')
  res.json({ name, ...await wakePod(name, 'asked') })
}))

podsV1Router.post('/pods/:name/sleep', handle(async (req, res) => {
  const name = nameOf(req, res)
  if (!name) return
  const { sleepPod } = await import('../../core/pods/manager.js')
  res.json({ name, ...await sleepPod(name) })
}))
