/**
 * The calendar's HTTP surface, registered by the plugin.
 *
 * Canonical path is `/api/plugins/calendar/*`; `/api/calendar/*` is a core alias kept for
 * the existing web clients (src/web/routes/calendar-alias.ts says when it can go).
 *
 * GET    /events?from=YYYY-MM-DD&to=YYYY-MM-DD[&fresh=1][&include_hidden=1] → { events, sources }
 *          `fresh=1` skips the read cache (~0.25s slower) — use it when a stale
 *          answer is worse than a slow one. `sources[0].lastRefresh` always says
 *          how old the served data actually is. `include_hidden=1` also returns
 *          single hidden events, marked `hidden: true`.
 *          Events may carry `status` ('confirmed' | 'tentative' | 'canceled')
 *          and `selfStatus` ('pending' | 'accepted' | 'declined' | 'tentative' |
 *          'delegated'). Cancelled and declined events are MARKED, not dropped:
 *          the calendar shows what macOS holds and callers decide how to render.
 * GET    /sources                              → { sources, calendars, defaultCalendar }
 *          `sources[0]` is always the Mac's (EventKit); a mail account's calendar adds its own
 *          entry (`kind: 'caldav'`, `account`) while the `mail_calendars` experiment is on.
 *          `defaultCalendar`: { id, configuredId, title?, account?, warning? }; `id` is null
 *          when nothing usable is set (a configured id that is gone or read-only carries a warning).
 * PUT    /sources/eventkit                     → { enabled?, hidden_calendar_ids?, visible_calendar_ids?, default_calendar_id? }
 *          `visible_calendar_ids: null` CLEARS the allowlist (an omitted key changes nothing).
 *          `default_calendar_id` must name a writable calendar (400 otherwise); null or '' clears it.
 * POST   /refresh                              → force re-fetch all cached windows
 * PATCH  /events/:id/visibility                → { hidden: boolean } → { id, hidden, changed, sources }
 *          Walnut-only hide/show by exact id; 400 bad body/id or uncached one-off id, 404 missing.
 * PATCH  /calendars/:id/visibility             → { hidden: boolean } → { id, hidden, changed, sources }
 *          One calendar hidden or shown by its id alone: no other id in the list changes.
 * PATCH  /events/:id                           → { start, end, title? }
 * POST   /events                               → { calendarId?, title, start, end, allDay? }
 *          No calendarId (or `calendar_id`) creates on the default calendar; 400 when none is usable.
 * DELETE /events/:id
 * POST   /mail-accounts/:accountId/calendar     → { address? } → { ok, source, calendars } | { ok: false, reason, message }
 * DELETE /mail-accounts/:accountId/calendar     → { removed }   (mail-calendars.ts, behind `mail_calendars`)
 *
 * Date contract: tz-less local ISO (same as task dates).
 */
import type { WalnutServerPluginApi } from '../../core/plugins/server-api.js'
import { thisMachine } from '../../core/own-machine.js'
import type { PluginRouteReply, PluginRouteRequest } from '../../core/plugins/plugin-route-adapter.js'
import { calendarErrorCode } from './api.js'
import { calendarDoorRefusal, calendarErrorStatus, dayRangeRefusal } from './errors.js'
import { ORIGIN_HEADER, LOCAL_ORIGIN } from '../../lib/caller-origin.js'
import { CALLER_KIND_HEADER } from '../../lib/cli-sender.js'
import { ambientAutomatedClient } from '../../core/sessions/automated-client.js'
import type { CalendarService } from './service.js'
import { backendOnHostOn, readExperimentalFlags } from './config.js'
import type { CalendarInfo } from './types.js'

/**
 * A yes only the person at this Mac can give (a protected write's human_confirm, a calendar
 * server Walnut found): never from a session (it carries its caller sid), a caller the CLI or the
 * server marked an automation (x-walnut-caller-kind: a script, and on the user's install a local call
 * with no proof of his client, web/routes/local-person-proof.ts stampUnproven), a browser under
 * automation, or a caller off this Mac (2026-12-15: the caller mark was not read, so a session's bare
 * `curl localhost` with human_confirm passed).
 */
export function fromPersonHere(request: Pick<PluginRouteRequest, 'headers'>): boolean {
  const origin = request.headers[ORIGIN_HEADER]
  if (request.headers['x-walnut-caller-sid'] || request.headers[CALLER_KIND_HEADER] || ambientAutomatedClient()) return false
  return !origin || origin === LOCAL_ORIGIN
}

const LOCAL_ISO_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2}))?$/
const QUERY_BOOLEANS = new Set(['1', 'true', '0', 'false'])
const VISIBILITY_SUFFIX = '/visibility'

/** Map helper error codes to HTTP statuses (errors.ts: the op answers by the same table). */
function errorReply(walnut: WalnutServerPluginApi, err: unknown): PluginRouteReply {
  // An outward door refused the write (leader switch, or a copy of the person's data): not a crash, so no error card.
  const door = calendarDoorRefusal(err)
  if (door) return { status: 503, json: { error: door.message, code: door.code } }
  const code = calendarErrorCode(err)
  if (code) return { status: calendarErrorStatus(code), json: { error: err instanceof Error ? err.message : String(err), code } }
  walnut.log.error('calendar route failed', { error: String(err).slice(0, 300) })
  return { status: 500, json: { error: 'internal calendar error' } }
}

function firstQuery(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

/**
 * The event id out of the request path.
 *
 * A plugin route handler is handed the path, not Express's `req.params`, so the id is
 * parsed here. Two things this has to keep true, both covered by the route tests: a
 * recurring occurrence id contains `#` and therefore arrives percent-encoded (`%23`), and
 * the same handler serves both the canonical `/api/plugins/calendar/events/<id>` and the
 * legacy `/api/calendar/events/<id>`, so the prefix is found rather than assumed.
 * `suffix` (`/visibility`) is cut off first, or it would be read as part of the id.
 */
function eventIdFrom(request: PluginRouteRequest, suffix = '', marker = '/events/'): string {
  let pathname = request.path.split('?')[0]
  if (suffix) {
    pathname = pathname.replace(/\/+$/, '')
    if (pathname.endsWith(suffix)) pathname = pathname.slice(0, -suffix.length)
  }
  const at = pathname.lastIndexOf(marker)
  const raw = at < 0 ? '' : pathname.slice(at + marker.length)
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw // a malformed escape is not an id we can fix; let the source 404 it
  }
}

/** Parsed JSON body, or `{}` — a malformed body is the caller's 400, not a 500. */
async function readBody(request: PluginRouteRequest): Promise<Record<string, unknown> | null> {
  try {
    const body = await request.json<Record<string, unknown> | null>()
    return body && typeof body === 'object' ? body : {}
  } catch {
    return null
  }
}

/**
 * `unread: true` on an answer with no events (or calendars) because nothing could be read (the source is on, and
 * no source of it answers: its machine away, or this one runs another system), while a plugin's
 * backend may run on another machine (the experiment; 2026-11-30 review, blocker 1): a page keeps the
 * events it shows, and their read time, instead of taking this for an empty calendar. Off: never.
 */
async function unreadMark(service: CalendarService, events: readonly unknown[], failed = false): Promise<{ unread?: true }> {
  if (events.length || !(failed || service.unreadable())) return {}
  return backendOnHostOn(await readExperimentalFlags()) ? { unread: true } : {}
}

export function registerCalendarRoutes(
  walnut: WalnutServerPluginApi,
  resolve: () => CalendarService,
): void {
  walnut.http.route('get', '/events', async (request) => {
    const from = firstQuery(request.query.from)
    const to = firstQuery(request.query.to)
    const fresh = firstQuery(request.query.fresh)
    const includeHiddenRaw = firstQuery(request.query.include_hidden)
    const badRange = dayRangeRefusal(from, to)
    // `!from || !to` only narrows the types: dayRangeRefusal already refuses a missing day.
    if (badRange !== null || !from || !to) return { status: 400, json: { error: badRange ?? 'from and to are required', code: 'usage' } }
    if (includeHiddenRaw !== undefined && !QUERY_BOOLEANS.has(includeHiddenRaw)) {
      return { status: 400, json: { error: 'include_hidden must be 1, true, 0 or false', code: 'usage' } }
    }
    const force = fresh === '1' || fresh === 'true'
    const includeHidden = includeHiddenRaw === '1' || includeHiddenRaw === 'true'
    // Resolving is itself guarded, in every handler: between `deactivate` and the dispose
    // that follows it there is no service, and `resolve()` throws `not-configured` then.
    // Unguarded that surfaced as a 500 rather than the documented 503.
    let service: CalendarService
    try {
      service = resolve()
    } catch (err) {
      return errorReply(walnut, err)
    }
    try {
      const events = await service.getEvents(from, to, { force, includeHidden })
      return { json: { events, sources: service.statuses(), ...(await unreadMark(service, events)) } }
    } catch (err) {
      // Reads degrade gracefully: the calendar view still renders tasks.
      if (calendarErrorCode(err)) return { json: { events: [], sources: service.statuses(), ...(await unreadMark(service, [], true)) } }
      return errorReply(walnut, err)
    }
  })

  walnut.http.route('get', '/sources', async () => {
    try {
      const service = resolve()
      let calendars: CalendarInfo[] = []
      let listed = false
      // Asked when any source can answer (the Mac's, or a mail account's calendar): each one
      // that fails says why in its own status, and the others' calendars still come back.
      if (service.statuses().some((s) => s.available && s.enabled)) {
        try {
          const read = await service.listCalendarsDetailed()
          calendars = read.calendars
          // A default is checked only against a complete list: one source missing would call it gone.
          listed = read.complete
        } catch {
          calendars = [] // status() will carry the failure reason on next call
        }
      }
      // Checked against the list just read: no second helper call. With no list at all (the
      // source is down) there is nothing to check against, and saying "your default calendar
      // is gone" would be false: the configured id is reported, unresolved, with no warning.
      const defaultCalendar = listed
        ? service.describeDefault(calendars)
        : { id: null, configuredId: service.configuredDefaultId() }
      // No calendars because none could be read (its machine away): `unread`, as GET /events says it.
      return { json: { sources: service.statuses(), calendars, defaultCalendar, ...(await unreadMark(service, calendars, !listed && service.statuses().some((s) => s.enabled))) } }
    } catch (err) {
      return errorReply(walnut, err)
    }
  })

  walnut.http.route('put', '/sources/eventkit', async (request) => {
    const body = await readBody(request)
    if (!body) return { status: 400, json: { error: 'body must be JSON' } }
    const { enabled, hidden_calendar_ids, visible_calendar_ids, default_calendar_id } = body as {
      enabled?: boolean
      hidden_calendar_ids?: string[]
      /** Allowlist: when set, ONLY these calendars show. null clears it. */
      visible_calendar_ids?: string[] | null
      /** Where a create with no calendar id goes. null or '' clears it. */
      default_calendar_id?: unknown
    }
    const badIdArray = (v: unknown) => !Array.isArray(v) || v.some((x) => typeof x !== 'string')
    if (hidden_calendar_ids !== undefined && badIdArray(hidden_calendar_ids)) {
      return { status: 400, json: { error: 'hidden_calendar_ids must be a string array' } }
    }
    if (visible_calendar_ids !== undefined && visible_calendar_ids !== null && badIdArray(visible_calendar_ids)) {
      return { status: 400, json: { error: 'visible_calendar_ids must be a string array or null' } }
    }
    if (default_calendar_id !== undefined && default_calendar_id !== null && typeof default_calendar_id !== 'string') {
      return { status: 400, json: { error: 'default_calendar_id must be a calendar id string, or null to clear it', code: 'usage' } }
    }
    // Resolved BEFORE the write: a torn-down plugin must answer 503 without having changed
    // the user's config first.
    let service: CalendarService
    try {
      service = resolve()
    } catch (err) {
      return errorReply(walnut, err)
    }
    const nextDefault = typeof default_calendar_id === 'string' ? default_calendar_id.trim() : ''
    if (nextDefault) {
      // Checked against macOS BEFORE anything is written, so a typo or a read-only calendar
      // never becomes the default (and nothing else in this body is half-applied).
      let calendars: CalendarInfo[]
      try {
        calendars = await service.listCalendars()
      } catch (err) {
        return errorReply(walnut, err)
      }
      const target = calendars.find((c) => c.id === nextDefault)
      if (!target) return { status: 400, json: { error: `default_calendar_id ${nextDefault} is not a calendar on ${thisMachine()}`, code: 'usage' } }
      if (target.readonly) {
        return { status: 400, json: { error: `"${target.title}" (${target.account}) is read-only and cannot be the default calendar`, code: 'usage' } }
      }
    }
    // Patch only what was sent: the host merges into `plugins.calendar` under its config
    // write lock, so there is no read-modify-write race with any other writer.
    const patch: Record<string, unknown> = {}
    // `source_enabled`, not `enabled` — see the CalendarPluginConfig comment in service.ts.
    if (enabled !== undefined) patch.source_enabled = !!enabled
    if (hidden_calendar_ids !== undefined) patch.hidden_calendar_ids = hidden_calendar_ids
    // `null` is written THROUGH, not turned into `undefined`: yaml.dump drops an undefined
    // key, and an absent key means "fall back to the legacy top-level allowlist", so every
    // hide/unhide (both web callers send null) silently kept the old allowlist alive.
    if (visible_calendar_ids !== undefined) patch.visible_calendar_ids = visible_calendar_ids
    // Cleared as '' (not null, not undefined): the key stays present so a legacy top-level
    // value cannot come back, and it keeps the manifest's string type.
    if (default_calendar_id !== undefined) patch.default_calendar_id = nextDefault
    if (Object.keys(patch).length > 0) await walnut.config.patch(patch)
    await service.reloadConfig()
    service.refreshAll().catch(() => {})
    return { json: { sources: service.statuses() } }
  })

  walnut.http.route('post', '/refresh', async () => {
    try {
      const service = resolve()
      await service.refreshAll()
      return { json: { sources: service.statuses() } }
    } catch (err) {
      return errorReply(walnut, err)
    }
  })

  // One event or one calendar shown or hidden in Walnut, by its id alone (never the source's list).
  // Before `PATCH /events/:id`: plugin routes mount with `router.use`, a prefix match.
  for (const what of ['event', 'calendar'] as const) {
    walnut.http.route('patch', `/${what}s/:id${VISIBILITY_SUFFIX}`, async (request) => {
      const body = await readBody(request)
      if (!body) return { status: 400, json: { error: 'body must be JSON' } }
      const { hidden } = body as { hidden?: unknown }
      if (typeof hidden !== 'boolean') {
        return { status: 400, json: { error: 'hidden must be true or false', code: 'usage' } }
      }
      const id = eventIdFrom(request, VISIBILITY_SUFFIX, `/${what}s/`)
      if (!id.trim()) return { status: 400, json: { error: `${what} id is required`, code: 'usage' } }
      let service: CalendarService
      try {
        service = resolve()
      } catch (err) {
        return errorReply(walnut, err)
      }
      try {
        const patch = (p: Record<string, unknown>) => walnut.config.patch(p)
        const result = what === 'event' ? await service.setEventHidden(id, hidden, patch) : await service.setCalendarHidden(id, hidden, patch)
        return { json: { ...result, sources: service.statuses() } }
      } catch (err) {
        return errorReply(walnut, err)
      }
    })
  }

  walnut.http.route('patch', '/events/:id', async (request) => {
    const body = await readBody(request)
    if (!body) return { status: 400, json: { error: 'body must be JSON' } }
    const { start, end, title, human_confirm } = body as { start?: string; end?: string; title?: string; human_confirm?: boolean }
    if (human_confirm !== undefined && typeof human_confirm !== 'boolean') return { status: 400, json: { error: 'human_confirm must be a boolean' } }
    if (human_confirm && !fromPersonHere(request)) return { status: 403, json: { error: 'Protected calendar writes must be confirmed in Walnut on the Mac. Use Hide event instead.', code: 'human-approval-required' } }
    if (!start || !end || !LOCAL_ISO_RE.test(start) || !LOCAL_ISO_RE.test(end)) {
      return { status: 400, json: { error: 'start and end are required, tz-less local ISO' } }
    }
    try {
      const event = await resolve().updateEvent(eventIdFrom(request), { start, end, title }, human_confirm ? { humanConfirm: true } : undefined)
      return { json: { event } }
    } catch (err) {
      return errorReply(walnut, err)
    }
  })

  walnut.http.route('post', '/events', async (request) => {
    const body = await readBody(request)
    if (!body) return { status: 400, json: { error: 'body must be JSON' } }
    const { title, start, end, allDay } = body as {
      title?: string
      start?: string
      end?: string
      allDay?: boolean
    }
    // Accept `calendar_id` too: the tool spells it that way, and rejecting it with a 400 invites
    // an agent to retry with a guessed id, which can put the event on the wrong calendar.
    const rawCalendarId = body.calendarId ?? body.calendar_id
    if (rawCalendarId !== undefined && rawCalendarId !== null && typeof rawCalendarId !== 'string') {
      return { status: 400, json: { error: 'calendarId must be a string', code: 'usage' } }
    }
    if (!title?.trim() || !start || !end || !LOCAL_ISO_RE.test(start) || !LOCAL_ISO_RE.test(end)) {
      return { status: 400, json: { error: 'title, start, end are required (tz-less local ISO dates); calendarId is optional and defaults to the default calendar' } }
    }
    try {
      const calendarId = typeof rawCalendarId === 'string' && rawCalendarId.trim() ? rawCalendarId : undefined
      const event = await resolve().createEvent({ calendarId, title: title.trim(), start, end, allDay })
      return { status: 201, json: { event } }
    } catch (err) {
      return errorReply(walnut, err)
    }
  })

  walnut.http.route('delete', '/events/:id', async (request) => {
    const confirmation = firstQuery(request.query.human_confirm)
    if (confirmation !== undefined && confirmation !== '1') return { status: 400, json: { error: 'human_confirm must be 1' } }
    if (confirmation && !fromPersonHere(request)) return { status: 403, json: { error: 'Protected calendar writes must be confirmed in Walnut on the Mac. Use Hide event instead.', code: 'human-approval-required' } }
    try {
      await resolve().deleteEvent(eventIdFrom(request), confirmation ? { humanConfirm: true } : undefined)
      return { json: { ok: true } }
    } catch (err) {
      return errorReply(walnut, err)
    }
  })
}
