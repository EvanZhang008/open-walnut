import { contentActions, newTaskFromContent, talkToCeo } from '@/utils/content-actions'
import { apiDelete, apiGet, apiPost } from '@/api/client'
import { getDeviceToken } from '@/api/device-token'
import { wsClient } from '@/api/ws'
import { getAppInfo } from '@/utils/app-info'
import { asDeadlineError } from '@/utils/request-failure'
import { log } from '@/utils/log'
import { disposable, type WebPluginContext } from './disposable'
import { APP_PLACEMENTS, appRegistry, assertBadge, type AppBadge, type AppContribution } from '@/apps/registry'
import { pluginUiRegistry } from './registry'
import { registerLinkHandler, type LinkHandlerContribution } from './link-handlers'
import { createWebAi } from './plugin-ai'
import { createWebPasswords } from './plugin-passwords'
import { createWebStt } from './plugin-stt'
import { usePluginExperimental } from './use-experimental'
import { createPluginViews } from './views'
import { createPluginUseView } from './use-view'
import { createPluginUseDraft } from './use-draft'
import { prefixedStorage } from '@/focus-spaces/app-space'
import { holdPage } from '@/utils/page-hold'
import type {
  PluginEvent,
  PluginFetchInit,
  PluginFetchResponse,
  PluginLogger,
  PluginOpResult,
  PluginPageContribution,
  PluginSettingsContribution,
  PluginSlotContribution,
  PluginSlotTarget,
  WalnutWebApiHost,
} from './types'
import { PLUGIN_SLOT_TARGETS } from './types'
import { openPluginDialog } from './dialog-store'
import { deadlineSignal } from '../utils/deadline-signal'

/** How a refusal's message opens for an agent (src/ops/own-refusal.ts API_ERROR_OPENING). */
const REFUSAL_OPENING = 'Walnut API error ('

/**
 * A refusal an op threw with its code, as the plugin's page shows it to the person: its own words,
 * its `code` beside them. The "Walnut API error (<code>): " opening is for an agent reading text
 * (2026-12-09: Rhythm's and notes-import's refusals gained their codes, and their pages show
 * `message` as it is). Only an opening that names the answer's own code is taken off: a server
 * error's opening names its status number and stays.
 */
export function refusalInItsWords<T>(answer: PluginOpResult<T>): PluginOpResult<T> {
  if (answer.ok || typeof answer.code !== 'string') return answer
  const opening = `${REFUSAL_OPENING}${answer.code}): `
  return answer.message.startsWith(opening) ? { ...answer, message: answer.message.slice(opening.length) } : answer
}

const LOCAL_EVENT = 'walnut:plugin-web-event'
const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/
const RESERVED_PAGE_ROOTS = new Set([
  '/',
  '/agents',
  '/apps',
  '/calendar',
  '/chat',
  '/commands',
  '/cron',
  '/hooks',
  '/memory',
  '/notes',
  '/org',
  '/plugins',
  '/popout',
  '/repos',
  '/routines',
  '/search',
  '/sessions',
  '/settings',
  '/skills',
  '/tasks',
  '/time',
  '/timeline',
  '/usage',
])

function loggerFor(pluginId: string, child?: string): PluginLogger {
  const subsystem = `plugin/${pluginId}${child ? `/${child}` : ''}`
  return {
    trace: (message, data) => log.debug(subsystem, message, data),
    debug: (message, data) => log.debug(subsystem, message, data),
    info: (message, data) => log.info(subsystem, message, data),
    warn: (message, data) => log.warn(subsystem, message, data),
    error: (message, data) => log.error(subsystem, message, data),
    fatal: (message, data) => log.error(subsystem, message, data),
    child: (name) => loggerFor(pluginId, child ? `${child}/${name}` : name),
  }
}

function validateLocalId(id: string): void {
  if (!ID_PATTERN.test(id)) throw new Error(`Plugin contribution id is invalid: ${JSON.stringify(id)}`)
}

function validatePath(value: string): void {
  if (
    !value.startsWith('/')
    || value.startsWith('//')
    || value.includes('\0')
    || value.replace(/\\/g, '/').split('/').some((segment) => segment === '..')
  ) {
    throw new Error(`Plugin route path is invalid: ${JSON.stringify(value)}`)
  }
}

function validatePagePath(value: string): void {
  validatePath(value)
  if (value.includes('?') || value.includes('#')) {
    throw new Error(`Plugin page path is invalid: ${JSON.stringify(value)}`)
  }
  for (const reserved of RESERVED_PAGE_ROOTS) {
    if (value === reserved || (reserved !== '/' && value.startsWith(`${reserved}/`))) {
      throw new Error(`Plugin page path conflicts with Walnut: ${JSON.stringify(value)}`)
    }
  }
  if (appRegistry.findByPath(value)) {
    throw new Error(`Plugin page path conflicts with Walnut: ${JSON.stringify(value)}`)
  }
}

function validateComponent(component: unknown): void {
  if (typeof component === 'function') return
  // React's wrapper types are components, unlike null, element instances or arbitrary objects.
  const tag = component && typeof component === 'object' ? (component as { $$typeof?: unknown }).$$typeof : undefined
  if (tag === Symbol.for('react.memo') || tag === Symbol.for('react.lazy') || tag === Symbol.for('react.forward_ref')) return
  throw new Error('Plugin UI contribution requires a React component')
}

function validateAppBadge(badge: AppBadge | undefined): void {
  if (badge === undefined) return
  // Same rule as the registry's own setBadge, so a bad initial badge fails here
  // with the plugin's name instead of later with a bare registry error.
  try { assertBadge(badge) } catch (error) {
    throw new Error(`Plugin ${error instanceof Error ? error.message : String(error)}`)
  }
}

function publicFetchResponse(response: Response): PluginFetchResponse {
  return {
    ok: response.ok,
    status: response.status,
    headers: Object.fromEntries(response.headers.entries()),
    text: () => response.text(),
    json: <T>() => response.json() as Promise<T>,
  }
}

function normalizeEventName(pluginId: string, name: string): string {
  if (!/^[a-z0-9][a-z0-9._:/-]{0,127}$/i.test(name)) {
    throw new Error(`Invalid Plugin event name: ${JSON.stringify(name)}`)
  }
  return `plugin:${pluginId}:${name}`
}

/** Publishes inside this window fold into one request: the host keeps only the latest anyway. */
const APP_STATE_FOLD_MS = 300

type AppStateOptions = { mode?: 'passive' | 'proactive'; label?: string; note?: string }
type AppStateAnswer = { version: number; kept: boolean }

/**
 * `walnut.appState` for one plugin's App: the server keeps the state
 * (core/sessions/app-state.ts); this side folds a burst (an editor publishing on every
 * keystroke) into one POST per task. Every caller in a burst gets that POST's answer.
 * A proactive publish in the burst makes the folded one proactive.
 */
function createAppStatePublisher(pluginId: string, signal: AbortSignal): WalnutWebApiHost['appState'] {
  const base = `/api/plugin-runtime/${encodeURIComponent(pluginId)}/app-state`
  const pending = new Map<string, {
    state: Record<string, unknown>
    options: AppStateOptions
    timer: ReturnType<typeof setTimeout>
    waiters: Array<{ resolve: (answer: AppStateAnswer) => void; reject: (error: unknown) => void }>
  }>()
  const flush = (taskId: string) => {
    const batch = pending.get(taskId)
    if (!batch) return
    pending.delete(taskId)
    if (signal.aborted) {
      for (const waiter of batch.waiters) waiter.reject(new Error('The plugin was unloaded before its app state was sent'))
      return
    }
    apiPost<AppStateAnswer>(base, { taskId, state: batch.state, ...batch.options })
      .then((answer) => { for (const waiter of batch.waiters) waiter.resolve(answer) })
      .catch((error: unknown) => { for (const waiter of batch.waiters) waiter.reject(error) })
  }
  return {
    publish(taskId, state, options = {}) {
      return new Promise<AppStateAnswer>((resolve, reject) => {
        if (typeof taskId !== 'string' || !taskId.trim()) {
          reject(new TypeError('App state needs the id of the task whose session reads it'))
          return
        }
        const prior = pending.get(taskId)
        if (prior) clearTimeout(prior.timer)
        const proactive = options.mode === 'proactive' || prior?.options.mode === 'proactive'
        pending.set(taskId, {
          state,
          options: { ...options, ...(proactive ? { mode: 'proactive' as const } : {}) },
          timer: setTimeout(() => flush(taskId), APP_STATE_FOLD_MS),
          waiters: [...(prior?.waiters ?? []), { resolve, reject }],
        })
      })
    },
    async clear(taskId) {
      const prior = pending.get(taskId)
      if (prior) {
        clearTimeout(prior.timer)
        pending.delete(taskId)
        for (const waiter of prior.waiters) waiter.resolve({ version: 0, kept: false })
      }
      await apiDelete(`${base}/${encodeURIComponent(taskId)}`)
    },
  }
}

export function createWebPluginApi(
  pluginId: string,
  pluginName: string,
  context: WebPluginContext,
  /** `ws.<space id>.` when this activation is for a focus space the App starts fresh in. */
  focusPrefix = '',
): WalnutWebApiHost {
  const pluginLog = loggerFor(pluginId)
  let unsafeWarned = false
  const own = context.own.bind(context)
  const appState = createAppStatePublisher(pluginId, context.signal)

  return {
    pluginId,
    pluginName,
    walnutVersion: getAppInfo()?.version ?? 'unknown',
    signal: context.signal,
    log: pluginLog,
    focus: {
      spaceId: focusPrefix ? focusPrefix.slice('ws.'.length, -1) : null,
      storage: (kind) => prefixedStorage(focusPrefix, () => (kind === 'session' ? window.sessionStorage : window.localStorage)),
    },
    events: {
      on(prefixInput, handler) {
        const prefixes = Array.isArray(prefixInput) ? prefixInput : [prefixInput]
        if (prefixes.length === 0 || prefixes.some((prefix) => !prefix)) {
          throw new Error('Plugin event subscription requires at least one prefix')
        }
        const deliver = (name: string, data: unknown) => {
          if (!prefixes.some((prefix) => name.startsWith(prefix))) return
          void Promise.resolve(handler({
            name,
            data,
            timestamp: Date.now(),
          })).catch((error) => pluginLog.error('event handler failed', {
            name,
            error: error instanceof Error ? error.message : String(error),
          }))
        }
        const unsubscribeWs = wsClient.subscribeAll(deliver)
        const onLocal = (event: Event) => {
          const pluginEvent = (event as CustomEvent<PluginEvent>).detail
          if (pluginEvent) deliver(pluginEvent.name, pluginEvent.data)
        }
        window.addEventListener(LOCAL_EVENT, onLocal)
        return own(disposable(() => {
          unsubscribeWs()
          window.removeEventListener(LOCAL_EVENT, onLocal)
        }))
      },
      emit(name, data) {
        const event: PluginEvent = {
          name: normalizeEventName(pluginId, name),
          data,
          timestamp: Date.now(),
          source: `plugin/${pluginId}`,
        }
        window.dispatchEvent(new CustomEvent(LOCAL_EVENT, { detail: event }))
      },
    },
    ops: {
      async call<T = unknown>(name: string, args: Record<string, unknown> = {}) {
        const answer = await apiPost(`/api/plugin-runtime/${encodeURIComponent(pluginId)}/ops/${encodeURIComponent(name)}`, args) as PluginOpResult<T>
        return refusalInItsWords(answer)
      },
      unwrap<T>(result: PluginOpResult<T>): T {
        if (!result.ok) throw new Error(result.message)
        return result.result
      },
      async list() {
        const response = await apiGet<{ ops: Array<{ name: string; title: string; readonly: boolean; owner?: string }> }>(
          `/api/plugin-runtime/${encodeURIComponent(pluginId)}/ops`,
        )
        return response.ops
      },
    },
    appState,
    ai: createWebAi(pluginId, context.signal),
    passwords: createWebPasswords(pluginId, pluginName),
    stt: createWebStt(pluginId, context.signal),
    holdPage: (read) => own(disposable(holdPage(read))),
    // The same two choices Walnut's own surfaces offer; the item is checked there (normalizeContentItem).
    content: {
      actions: (item) => contentActions(item),
      talkToCeo: (item) => talkToCeo(item),
      newTask: (item) => newTaskFromContent(item),
    },
    ws: {
      call<T = unknown>(id: string, payload: unknown = {}) {
        validateLocalId(id)
        return wsClient.sendRpc<T>(`${pluginId}:${id}`, payload)
      },
    },
    http: {
      async fetch(url: string, init: PluginFetchInit = {}) {
        const target = new URL(url, window.location.href)
        const headers = new Headers(init.headers)
        if (target.origin === window.location.origin) {
          const token = getDeviceToken()
          if (token && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`)
        }
        const signal = AbortSignal.any([
          context.signal,
          deadlineSignal(init.timeoutMs ?? 30_000),
        ])
        let response: Response
        try {
          response = await fetch(target, { method: init.method, headers, body: init.body as BodyInit | undefined, signal })
        } catch (err) {
          // The deadline is a TimeoutError in every engine (WebKit says AbortError).
          throw asDeadlineError(err, signal)
        }
        return publicFetchResponse(response)
      },
    },
    ui: {
      app(contribution: AppContribution) {
        validateLocalId(contribution.id)
        if (!contribution.title?.trim()) throw new Error('Plugin App title is required')
        if (contribution.icon) validateComponent(contribution.icon)
        validateComponent(contribution.component)
        // Optional and additive: an App without it keeps only its page.
        if (contribution.sessionPane !== undefined) {
          try { validateComponent(contribution.sessionPane) } catch {
            throw new Error('Plugin App sessionPane must be a React component')
          }
        }
        validateAppBadge(contribution.badge)
        if (contribution.order !== undefined && !Number.isFinite(contribution.order)) {
          throw new Error('Plugin App order must be finite')
        }
        // The registry validates it too; failing here names the CONTRIBUTION rather
        // than a registry internal, which is what the author is looking at.
        if (contribution.placement !== undefined && !APP_PLACEMENTS.includes(contribution.placement)) {
          throw new Error(`Plugin App placement must be one of ${APP_PLACEMENTS.join(', ')}`)
        }
        return own(appRegistry.registerPlugin(pluginId, pluginName, contribution))
      },
      page(contribution: PluginPageContribution) {
        validateLocalId(contribution.id)
        validatePagePath(contribution.path)
        validateComponent(contribution.component)
        return own(pluginUiRegistry.registerPage(pluginId, pluginName, contribution))
      },
      settings(contribution: PluginSettingsContribution) {
        validateLocalId(contribution.id)
        validateComponent(contribution.component)
        return own(pluginUiRegistry.registerSettings(pluginId, pluginName, contribution))
      },
      slot<T extends PluginSlotTarget>(contribution: PluginSlotContribution<T>) {
        validateLocalId(contribution.id)
        // An unknown target would register fine and then render nowhere: refuse it here.
        if (!PLUGIN_SLOT_TARGETS.includes(contribution.target)) {
          throw new Error(`Plugin slot target must be one of ${PLUGIN_SLOT_TARGETS.join(', ')}`)
        }
        if (!contribution.title?.trim()) throw new Error('Plugin slot title is required')
        validateComponent(contribution.component)
        if (contribution.order !== undefined && !Number.isFinite(contribution.order)) {
          throw new Error('Plugin slot order must be finite')
        }
        return own(pluginUiRegistry.registerSlot(pluginId, pluginName, contribution as unknown as PluginSlotContribution))
      },
      openDialog(id: string, args?: Record<string, unknown>) {
        validateLocalId(id)
        if (context.signal.aborted) return false
        return openPluginDialog(pluginId, id, args)
      },
      link(contribution: LinkHandlerContribution) {
        validateLocalId(contribution.id)
        if (contribution.title !== undefined && typeof contribution.title !== 'string') {
          throw new Error('Plugin link handler title must be a string')
        }
        return own(registerLinkHandler(pluginId, pluginName, contribution))
      },
      injectCss(css: string) {
        if (typeof css !== 'string') throw new Error('Plugin CSS must be a string')
        const style = document.createElement('style')
        style.dataset.walnutPlugin = pluginId
        style.textContent = css
        document.head.append(style)
        return own(disposable(() => { style.remove() }))
      },
      views: createPluginViews(pluginId),
      useView: createPluginUseView(pluginId, focusPrefix),
      useDraft: createPluginUseDraft(pluginId, focusPrefix),
      useExperimental: usePluginExperimental,
    },
    get unsafe() {
      if (!unsafeWarned) {
        unsafeWarned = true
        pluginLog.warn('Plugin accessed unstable unsafe browser APIs')
      }
      return {
        react: globalThis.__WALNUT_PLUGIN_HOST__?.React,
        host: { appRegistry, uiRegistry: pluginUiRegistry },
        dom: document,
      }
    },
  }
}
