/**
 * /api/v1 console reads (additive, Wave 2) — config projection, usage
 * overview, composer slash-command palette, and skills read.
 *
 *   GET /config                      → whitelisted read-only projection
 *   GET /usage/overview?start&end&source&model&agent&limit → usage aggregates
 *   GET /slash-commands?cwd&host&fresh=1 → { items, degraded? }
 *   GET /skills                      → { skills } (content stripped)
 *   GET /skills/:dirName             → { skill } (full content)
 *
 * Replica classes:
 * - config: A — the replica serves its own (git-synced) config through the
 *   SAME whitelist projection. The projection is allowlist-only: secrets are
 *   structurally absent, not masked (see buildConfigProjection).
 * - usage: C — the usage DB lives on the primary → 501 not_supported_cloud.
 * - slash-commands: B — relays via the box-level `server.slash-commands`
 *   control action (the palette describes the EXEC hosts' capabilities,
 *   which only the primary can discover).
 * - skills read: A — skill files ride git-sync.
 *
 * Frozen-contract note: everything here is additive (docs/reference/api-v1.md).
 */

import { logRouteError } from './route-error-log.js'
import { Router, type Request, type Response, type NextFunction } from 'express'
import { CLOUD_MODE, WALNUT_INSTALL_DIR } from '../../constants.js'
import { isCompanion, isFollower } from '../../core/server-role.js'
import { log } from '../../logging/index.js'
import { relayControlAction, sendV1Error as sendError } from './v1-control-relay.js'
import { SEND_CAPABILITIES } from '../../core/org/box-ref.js'
import { handsToAppErrorHandler } from '../middleware/link-failure-answer.js'
import { companionSkillRoutes } from '../../replica/companion-copy-routes.js'
import { experimentalConfigView } from '../../core/experimental-prefs.js'
import { effectiveExperimentalFlags } from '../../core/experimental.js'
import { processMemoryMb } from '../../core/observability/memory-ledger.js'
import { nameAnswersHere } from '../middleware/answer-name.js'
import { refuseSettingsWriteHere } from '../../core/settings-writes.js'

export const consoleV1Router = Router()
// A middleware below may answer before the route: real use names it as that route (answer-name.ts).
consoleV1Router.use(nameAnswersHere())
// The companion's skill reads take the Mac's copy, its skill writes need the Mac (stage 4d); a pass-through elsewhere.
consoleV1Router.use(companionSkillRoutes('v1'))

/** Placeholder sessionId for the box-level `server.*` relay actions. */
const SERVER_RELAY_SID = '__server__'

// ─── Config (read-only whitelist projection) ─────────────────────────────────

/**
 * ALLOWLIST projection — the inverse of the internal route's redactConfig
 * (which deep-masks a denylist of secret field names). Only fields named here
 * ever leave the box, so a future config key holding a credential can never
 * leak by default. Config write is Class D; the one write twin is the phone's ui switches
 * (PUT /config/ui, PHONE_UI_SWITCHES).
 */
async function buildConfigProjection(res?: Response): Promise<Record<string, unknown>> {
  const { getConfig } = await import('../../core/config-manager.js')
  const own = await getConfig()
  // The companion answers this read only when the Mac did not (away, or the forward
  // went unanswered): its copy of the Mac's settings lies over its own file, key by
  // top-level key, so the phone sees the Mac's (stage 2b of
  // docs/plan/walnut-companion-unified-replica.md). The box's own file is untouched.
  const config = await overlayConfigCopy(own, res)
  const hosts: Record<string, unknown> = {}
  // Each machine once: a found twin of a joined machine is left out (hosts/joined-twins.ts).
  const { joinedTwins } = await import('../../core/hosts/joined-twins.js')
  const twins = new Set(joinedTwins(config.hosts ?? {}, config.net).map((t) => t.alias))
  // The leading machine's own row is this machine, which the phone already has as its own: not listed twice (hosts/this-machine-row.ts).
  const { ownRowsOf } = await import('../../core/hosts/this-machine-row.js')
  const ownRows = ownRowsOf(config)
  for (const [alias, h] of Object.entries(config.hosts ?? {})) {
    if (twins.has(alias) || ownRows.includes(alias)) continue
    hosts[alias] = {
      label: h.label ?? alias,
      enabled: h.enabled !== false,
    }
  }
  const projection: Record<string, unknown> = {
    user: { ...(config.user?.name ? { name: config.user.name } : {}) },
    defaults: {
      priority: config.defaults?.priority,
      ...(config.defaults?.platform ? { platform: config.defaults.platform } : {}),
      ...(config.defaults?.project !== undefined ? { project: config.defaults.project } : {}),
    },
    launch_defaults: {
      ...(config.launch_defaults?.model ? { model: config.launch_defaults.model } : {}),
      ...(config.launch_defaults?.effort ? { effort: config.launch_defaults.effort } : {}),
    },
    provider: {
      type: config.provider?.type,
      ...(config.provider?.model ? { model: config.provider.model } : {}),
      ...(config.provider?.bedrock_region ? { bedrock_region: config.provider.bedrock_region } : {}),
    },
    agent: {
      ...(config.agent?.main_model ? { main_model: config.agent.main_model } : {}),
      ...(config.agent?.fast_model ? { fast_model: config.agent.fast_model } : {}),
      ...(config.agent?.session_effort ? { session_effort: config.agent.session_effort } : {}),
      ...(config.agent?.main_provider ? { main_provider: config.agent.main_provider } : {}),
    },
    hosts,
    session: {
      ...(config.session?.idle_timeout_minutes !== undefined ? { idle_timeout_minutes: config.session.idle_timeout_minutes } : {}),
      ...(config.session?.enabled_modes ? { enabled_modes: config.session.enabled_modes } : {}),
    },
    // Whether the chat always shows what Walnut added to a message (additive, 2026-10-29).
    // On unless the person turned it off (since 2026-10-31), so the additions are visible by default.
    // Whether the chat shows, folded under a reply, the lines Walnut hid from it (additive,
    // 2026-11-25), resolved: unset, on where this Walnut runs from its own source checkout (a
    // developer; GET /api/config's `installDir`, which the web reads the same way), off elsewhere.
    ui: {
      show_walnut_additions: config.ui?.show_walnut_additions !== false,
      // A follower cannot tell whether the Mac runs from its source, so it leaves the key out
      // while unset: the phone keeps what it last read rather than flipping to off while the Mac is away.
      ...(config.ui?.show_hidden_lines !== undefined ? { show_hidden_lines: config.ui.show_hidden_lines }
        : isFollower() ? {} : { show_hidden_lines: WALNUT_INSTALL_DIR !== null }),
    },
    // The experiments that are on or off by choice (additive, 2026-11-20): the phone shows what
    // an experiment changes only when it is on, as the web does. Booleans only.
    experimental: experimentalForPhone(config),
  }
  return projection
}

/** The experiment switches as a client reads them (a test run's own choices included), booleans only, each registered one resolved and each graduated one on. */
function experimentalFlagsOf(config: Parameters<typeof experimentalConfigView>[0]): Record<string, boolean> {
  // Resolved here, so a phone that reads only `flags[id] === true` follows "every experiment on" too.
  return effectiveExperimentalFlags(experimentalConfigView(config).experimental)
}

/** The phone's own name for threads_light_card: an app that can draw the new Threads look right reads this one. */
const PHONE_LIGHT_CARD = 'threads_light_card_phone_2'
/**
 * The names installed apps read that draw it wrong: build 430 stops at the wrong places of that page, 431 stands still for seconds
 * while a long one is flung. An installed app cannot be changed from here, so each of these reads as off. The next app that draws it
 * wrong: its name joins them, and the repaired one reads a new PHONE_LIGHT_CARD (`OrgLight.experimentID`).
 */
const PHONE_LIGHT_CARD_BEFORE = { threads_light_card: false, threads_light_card_phone: false }
/** The switches as the phone reads them. */
function experimentalForPhone(config: Parameters<typeof experimentalConfigView>[0]): Record<string, boolean> {
  const flags = experimentalFlagsOf(config)
  return { ...flags, ...PHONE_LIGHT_CARD_BEFORE, [PHONE_LIGHT_CARD]: flags.threads_light_card === true }
}

/** `config` with the companion's held config copy laid over it (top-level keys), else `config` as it is. */
async function overlayConfigCopy<C extends object>(config: C, res?: Response): Promise<C> {
  // The Mac holds no copy; on a host replica getConfig already is the copy.
  const [{ readConfigCopy }, { assertCopyKept, copyKindAsOf, COPY_AS_OF_HEADER }] = await Promise.all([
    import('../../core/replication/kinds/config.js'), import('../../core/replication/kinds/gate.js'),
  ])
  // Settings turned off for this replica: the Mac's alone, never this box's own file shown as them.
  await assertCopyKept('config')
  const asOf = await copyKindAsOf('config')
  const copied = asOf === null ? null : await readConfigCopy()
  if (!copied) return config
  res?.setHeader(COPY_AS_OF_HEADER, String(asOf))
  return { ...config, ...copied } as C
}

// GET /api/v1/config — read-only projection + box diagnostics. Works on BOTH
// boxes (the replica projects its own git-synced config).
consoleV1Router.get('/config', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const config = await buildConfigProjection(res)
    // Diagnostics the mobile bug-report flow needs (same rationale as the
    // internal route: visible without shell access).
    let processNice = 0
    try { processNice = (await import('node:os')).getPriority() } catch { /* diagnostics only */ }
    const { rssMb, heapUsedMb } = processMemoryMb()
    res.json({
      config,
      cloud: isCompanion(),
      // What a send may carry here (the box of a thread card): the phone asks before it sends one.
      sendCapabilities: SEND_CAPABILITIES,
      processNice,
      memory: {
        rssMb,
        heapUsedMb,
        uptimeSec: Math.round(process.uptime()),
      },
    })
  } catch (err) {
    next(err)
  }
})

/** The ui switches a phone may set (PUT /api/v1/config/ui): booleans the app shows in its Settings. */
export const PHONE_UI_SWITCHES = ['show_hidden_lines'] as const

// PUT /api/v1/config/ui — the phone's write of its ui switches (PHONE_UI_SWITCHES), merged
// into the leader's config.yaml. A follower answers 503 needs_leader: through the companion
// the call reaches the Mac while it answers (v1-forward), and nothing else may keep it.
consoleV1Router.put('/config/ui', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = req.body
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendError(res, 400, 'invalid_body', 'Send an object of ui switches')
      return
    }
    const keys = Object.keys(body)
    const unknown = keys.filter((k) => !(PHONE_UI_SWITCHES as readonly string[]).includes(k))
    if (keys.length === 0 || unknown.length > 0 || keys.some((k) => typeof body[k] !== 'boolean')) {
      sendError(res, 400, 'invalid_body', `Send booleans for: ${PHONE_UI_SWITCHES.join(', ')}`)
      return
    }
    refuseSettingsWriteHere('PUT /api/v1/config/ui')
    const { getConfig, updateConfig } = await import('../../core/config-manager.js')
    const { emitSettingsConfigChanged } = await import('../../core/config-broadcast.js')
    await updateConfig({ ui: body })
    emitSettingsConfigChanged(await getConfig())
    res.json({ ok: true, ui: Object.fromEntries(keys.map((k) => [k, body[k]])) })
  } catch (err) {
    next(err)
  }
})

// ─── Usage overview ──────────────────────────────────────────────────────────

/** Accept only well-formed YYYY-MM-DD; anything else is ignored. */
function parseDate(raw: unknown): string | undefined {
  return typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : undefined
}

/** A non-empty string token, trimmed; empty/absent → undefined. */
function parseTok(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const t = raw.trim()
  return t.length > 0 ? t : undefined
}

// GET /api/v1/usage/overview — every aggregate under one cross-filter, in one
// call (the composite endpoint the web dashboard uses). Any replica: 501, the
// usage DB lives on the leader.
consoleV1Router.get('/usage/overview', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (isFollower()) {
      sendError(res, 501, 'not_supported_cloud', 'Usage tracking lives on the primary box only')
      return
    }
    const { usageTracker } = await import('../../core/usage/index.js')
    const filter = {
      startDate: parseDate(req.query.start),
      endDate: parseDate(req.query.end),
      source: parseTok(req.query.source),
      model: parseTok(req.query.model),
      agentId: parseTok(req.query.agent),
    }
    const limit = Math.min(Math.max(parseInt(String(req.query.limit), 10) || 100, 1), 500)
    res.json(usageTracker.getOverview(filter, limit))
  } catch (err) {
    next(err)
  }
})

// ─── Slash-command palette ───────────────────────────────────────────────────

// GET /api/v1/slash-commands?cwd=&host=&fresh=1 — the composer palette
// (skills + command templates + built-ins; remote hosts discovered over the
// daemon). Same shared builder as the web route, incl. its per-host cache.
consoleV1Router.get('/slash-commands', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const cwd = typeof req.query.cwd === 'string' && req.query.cwd ? req.query.cwd : undefined
    const host = typeof req.query.host === 'string' && req.query.host ? req.query.host : undefined
    const fresh = req.query.fresh === '1' || req.query.fresh === 'true'
    if (CLOUD_MODE) {
      await relayControlAction(res, 'server.slash-commands', SERVER_RELAY_SID, {
        ...(cwd ? { cwd } : {}), ...(host ? { host } : {}), fresh,
      }, 200)
      return
    }
    const { buildSlashCommandItems } = await import('./slash-commands.js')
    res.json(await buildSlashCommandItems({ cwd, host, fresh }))
  } catch (err) {
    next(err)
  }
})

// ─── Skills (read-only; write CRUD is Wave 3) ────────────────────────────────

// GET /api/v1/skills — all skills, content stripped (a full list rides ~100s
// of KB of markdown otherwise; the detail endpoint carries the body).
consoleV1Router.get('/skills', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const { listAllSkills } = await import('../../core/skill-store.js')
    const skills = (await listAllSkills()).map(({ content: _content, ...rest }) => rest)
    res.json({ skills })
  } catch (err) {
    next(err)
  }
})

// GET /api/v1/skills/:dirName — one skill with its full content.
consoleV1Router.get('/skills/:dirName', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const dirName = String(req.params.dirName ?? '')
    if (!/^[A-Za-z0-9._-]+$/.test(dirName)) {
      sendError(res, 400, 'bad_request', 'Invalid skill name')
      return
    }
    const { getSkill } = await import('../../core/skill-store.js')
    const skill = await getSkill(dirName)
    if (!skill) {
      sendError(res, 404, 'not_found', `Skill not found: ${dirName}`)
      return
    }
    res.json({ skill })
  } catch (err) {
    next(err)
  }
})

// Router-level error funnel — keeps unexpected failures in the frozen shape.
consoleV1Router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  // A host replica's refusal of a store it only holds a copy of, or a host link that
  // failed: the app's error handler answers it 503 (needs_leader with its why, or
  // host_reconnecting), never a 500 card (middleware/link-failure-answer.ts).
  if (handsToAppErrorHandler(err) && !res.headersSent) { _next(err); return }
  logRouteError(err, 'api-v1 console route error', res)
  if (res.headersSent) {
    res.end()
    return
  }
  sendError(res, 500, 'internal', 'Internal server error')
})
