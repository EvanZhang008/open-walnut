/**
 * Calendar — a builtin capability plugin.
 *
 * It owns the cache, the refresh loop, the visibility rules, its config namespace, its
 * REST surface and its Personal AI tools. It does NOT own the platform door: the signed
 * EventKit helper carries the macOS calendar grant, and a TCC identity cannot move into a
 * plugin, so the source arrives through the host's `core:calendar-source` service.
 *
 * Turning this plugin off therefore turns the calendar off completely, routes included
 * (`/api/plugins/calendar/*` and its `/api/calendar` alias both stop answering), which is
 * the honest meaning of a capability living in a plugin.
 */
import type { WalnutServerPluginApi } from '../../core/plugins/server-api.js'
import type { CoreCalendarSourceApi } from '../../core/platform-services.js'
import type { PermissionGrantedEvent } from '../../core/event-types.js'
import type { Disposable } from '../../core/plugins/disposable.js'
import { registerCalendarRoutes } from './routes.js'
import {
  adoptCalendarService,
  getCalendarService,
  releaseCalendarService,
  setCalendarAnnouncer,
  type CalendarService,
} from './service.js'
import { asTool, createCalendarActions } from './tools.js'
import { calendarOpError } from './op-errors.js'
import { codedRefusalOf } from '../../lib/coded-refusal.js'
import { mailCalendarSourceFactory, readSignedInCalendar, registerMailCalendarRoutes } from './mail-calendars.js'
import type { CoreMailCalendarCredentialsApi } from '../../core/calendar/mail-credentials.js'
import { WALNUT_HOME } from '../../constants.js'
import { CalendarSignInStore } from './sign-in/store.js'
import { calendarGrantMayGo, resolveCalendarClient, type ClientSecrets } from './sign-in/providers.js'
import { registerSignInRoutes } from './sign-in/routes.js'
import type { SignInDeps } from './sign-in/flow.js'

/**
 * The Permission Doctor's grant event (payload: `PermissionGrantedEvent`, declared in
 * src/core/event-types.ts). src/web/routes/permissions.ts is the only emitter and this is the
 * only subscriber. The name is spelled out because `walnut.events.on` takes a plain string;
 * the PAYLOAD is typed, so the two ends cannot drift.
 */
const PERMISSION_GRANTED = 'permission:granted'
/** The host's config change (any save, Settings > Experimental included). */
const CONFIG_CHANGED = 'config:changed'

const OP_TITLES: Record<string, string> = {
  calendar_query: 'Query calendar events',
  calendar_event_create: 'Create a calendar event',
  calendar_event_update: 'Move or rename a calendar event',
  calendar_event_delete: 'Delete a calendar event',
  calendar_event_visibility: 'Hide or show a calendar event in Walnut',
}

let live: CalendarService | null = null

function teardown(): void {
  if (!live) return
  const instance = live
  live = null
  setCalendarAnnouncer(null)
  releaseCalendarService(instance)
}

export async function activate(walnut: WalnutServerPluginApi): Promise<Disposable> {
  const source = walnut.services.require<CoreCalendarSourceApi>('core:calendar-source')

  // Installed before the service exists so even an update announced during init() rides
  // the HOST's bus. `walnut.events.emit` namespaces this to `plugin:calendar:updated`,
  // which core re-emits as the legacy `calendar:updated` (src/core/calendar-events-shim.ts).
  setCalendarAnnouncer((payload) => walnut.events.emit('updated', payload))

  // A factory, not a value: when a fixture already put a service in place, the EventKit
  // helper is never built (which on a developer's Mac would compile Swift and prompt).
  const service = adoptCalendarService(() => source.createSource())
  live = service
  // A mail account can bring its calendar (the `mail_calendars` experiment): its password comes
  // from the host's broker, which hands it to this plugin only. Lazy, so a Walnut without the
  // broker just has no such calendars.
  const mailCredentials = walnut.services.get<CoreMailCalendarCredentialsApi>('core:mail-calendar-credentials')
  // A Google or Microsoft account signs in instead (sign-in/): its tokens are files of this
  // machine, its OAuth client in this plugin's secret store.
  const secrets: ClientSecrets = walnut.secrets
  const resolveClient = (provider: Parameters<typeof resolveCalendarClient>[0]) => resolveCalendarClient(provider, secrets, WALNUT_HOME)
  const signIns = new CalendarSignInStore(WALNUT_HOME, async (provider) => (await resolveClient(provider))?.client ?? null, {
    mayRevoke: (t, file) => calendarGrantMayGo(t, file, WALNUT_HOME),
  })
  await signIns.load().catch((err: unknown) => walnut.log.warn('reading calendar sign-ins failed', { error: String(err).slice(0, 200) }))
  service.setMailCalendarSourceFactory(mailCalendarSourceFactory(mailCredentials, signIns))
  const signInDeps: SignInDeps = {
    store: signIns,
    client: resolveClient,
    afterSignIn: (accountId, address) => readSignedInCalendar(getCalendarService(), accountId, (patch) => walnut.config.patch(patch), address),
  }

  for (const tool of createCalendarActions(getCalendarService, (patch) => walnut.config.patch(patch))) {
    const asModelTool = asTool(tool)
    walnut.registry.tool({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.input_schema,
      execute: (input) => asModelTool.execute(input),
    })
    // The same definition in the op catalogue, so `walnut tools call` reaches this service
    // (and its live update) instead of an agent driving the EventKit helper directly.
    walnut.registry.op({
      // Local name: the host prefixes `calendar_`, so the op keeps the tool's exact name.
      name: tool.name.slice('calendar_'.length),
      title: OP_TITLES[tool.name] ?? tool.name,
      description: tool.description,
      inputSchema: tool.input_schema,
      readonly: tool.name === 'calendar_query',
      remote: 'allow',
      ...(tool.name === 'calendar_event_delete' ? { destructive: true } : {}),
      // What it refused is thrown with its status and code, never as a bare error (op-errors.ts);
      // what failed is logged, as the routes log theirs.
      handler: (args) => tool.run(args).catch((err: unknown) => {
        const answer = calendarOpError(err)
        if (!codedRefusalOf(answer)) walnut.log.error('calendar op failed', { op: tool.name, error: answer.message.slice(0, 300) })
        throw answer
      }),
    })
  }

  // Resolved per request, not captured: the route tests swap the service instance between
  // requests while the server stays up.
  registerCalendarRoutes(walnut, getCalendarService)
  registerMailCalendarRoutes(walnut, getCalendarService, mailCredentials, signIns)
  registerSignInRoutes(walnut, signInDeps, secrets, (accountId) => mailCredentials.account(accountId))

  // The experiment switched in Settings takes effect at once: mail accounts' calendars come
  // or go without a restart. Only a switch of `mail_calendars` reloads anything.
  walnut.events.on(CONFIG_CHANGED, () => {
    try {
      getCalendarService().experimentsChanged().catch((err: unknown) =>
        walnut.log.warn('calendar reload after an experiment change failed', { error: String(err).slice(0, 200) }),
      )
    } catch { /* torn down meanwhile */ }
  })

  // The user granting Calendar access mid-session used to be wired by the permissions
  // route reaching into the service directly. It goes through the bus now, so core keeps
  // no reference to a plugin's internals.
  walnut.events.on(PERMISSION_GRANTED, (event) => {
    if ((event.data as PermissionGrantedEvent | undefined)?.id !== 'calendar') return
    // Resolved per event, not captured: a fixture may have swapped the instance since
    // activate, and during teardown this throws rather than refreshing a released service.
    try {
      getCalendarService().refreshAll().catch((err: unknown) =>
        walnut.log.warn('post-grant refresh failed', { error: String(err).slice(0, 200) }),
      )
    } catch (err) {
      walnut.log.warn('post-grant refresh skipped', { error: String(err).slice(0, 200) })
    }
  })

  // Awaited so the poll is armed by the time activate resolves, but never fatal: a config
  // read that fails must not take the whole calendar surface down with it.
  try {
    await service.init()
  } catch (err) {
    walnut.log.warn('calendar service init failed', { error: String(err).slice(0, 200) })
  }

  // Returned as well as exported below: an activation that blows its deadline is abandoned
  // rather than deactivated, and this Disposable is what still stops the loop in that case.
  return { dispose: teardown }
}

export function deactivate(): void {
  teardown()
}
