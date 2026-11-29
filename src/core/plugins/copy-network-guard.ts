/**
 * On a copy of the person's data (closeAccountDoors, core/leader/switch/doors.ts), a plugin's own
 * network code never writes to his accounts either. A plugin that is not built in (the plugin
 * store's, his own under ~/.open-walnut/plugins) runs in this process with the copy's live secrets,
 * and may call the global `fetch` or `node:http(s)` itself instead of `walnut.http.fetch`, so the
 * plugin-fetch door never sees it (2026-11-27: the notes importer reads Notion with its own fetch).
 *
 * `guardPluginNetworkOnCopy` wraps those three once, for the life of the process, and only on a
 * copy. A request whose method may write (anything but GET, HEAD and OPTIONS) to a host that is not
 * this machine is refused when a plugin's own code (a directory `notePluginCodeDir` recorded as the
 * loader loaded it, its node_modules included) is on the caller's stack, before anything leaves.
 * Walnut's own requests carry no such frame, except one made for a plugin: a model call is let
 * through by its host, and `walnut.http.fetch` is refused alike by its own door.
 * A read that a service takes as a POST (a search) is refused too: a copy fails closed.
 *
 * The engine drops the frame of a tail call (`() => fetch(url)` in strict code), so a plugin's sync
 * callback can leave no frame of its own. On a copy the loader hands such a plugin its API through
 * `markPluginCallbacks`: every function the plugin gives Walnut (a route handler, an event handler,
 * a timer, its activate) runs inside a `walnutPluginCode` frame that no tail call removes.
 *
 * On a host replica that runs a plugin for its leader (the experiment plugin_backend_on_host,
 * replica/leader-sends.ts) the same wrappers refuse a write of a placed plugin's code, built-in
 * plugins included, unless it runs inside a send the leader counted (outward-send.ts withOutwardSend)
 * or is the one request a read its service takes as a write names (asAccountRead: a token refresh, a
 * CalDAV read). There a write to an account made outside every plugin's scope is refused too, except
 * Walnut's own call inside asWalnut: such a write would be counted nowhere.
 * There the plugin is found by the scope (an AsyncLocalStorage) the loader runs every function the
 * plugin hands to Walnut in (markPluginFn with a plugin id), not by a frame: a built-in plugin has
 * no directory of its own in the compiled build, and a scope follows awaits and timers. On such a
 * replica placed-code-guard.ts also judges the other ways out (sockets, which node:http(s) and
 * http2 reach whatever the import form; datagrams, WebSockets, child processes, workers, Bun's own)
 * and placed-home-guard.ts every file write into the handed-over home; their headers list exactly
 * what none of them sees. A fetch or request judged here runs in withJudgedRequest, so its own
 * socket is not judged twice. Not covered there: a function the plugin hands over inside a class
 * instance, and an event listener it adds to an emitter of its own (no scope reaches them).
 *
 * Not covered on a copy: a child process a plugin starts itself (its own MCP server through
 * `walnut.mcp` is covered by the mcp-write door); a named import of `request` from `node:https` taken
 * before the guard was installed; and a sync tail call to fetch that runs where no marked frame is left: a
 * promise continuation (`.then(() => fetch(...))`), the plugin's own timer or event listener, a
 * method of a class instance it hands over. The guard lets a request through when it sees no
 * plugin frame, so those go; refusing every write without one would refuse Walnut's own reads too.
 */
import http from 'node:http'
import https from 'node:https'
import fs from 'node:fs'
import path from 'node:path'
import { accountDoorsGuarded, outwardDoorRefusal, replicaSendPathInstalled } from '../leader/switch/doors.js'
import { inWalnutCall, isPlacedAccountHost, placedPluginWriteRefusal, runAsPlugin } from './outward-send.js'
import { guardPlacedPluginCode, isLocalHost, withJudgedRequest } from './placed-code-guard.js'

export { isLocalHost }

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])
const pluginDirs = new Set<string>()
let installed = false

/** The loader, for every plugin that is not built in: where its code lives (and its real path). */
export function notePluginCodeDir(dir: string): void {
  const add = (p: string) => { if (p) pluginDirs.add(p.endsWith(path.sep) ? p : p + path.sep) }
  add(path.resolve(dir))
  try { add(fs.realpathSync(dir)) } catch { /* a dir that is gone has no frames */ }
}

const THIS_FILE = /copy-network-guard\.(?:ts|js|mjs)/

/**
 * The plugin directory of any frame on `stack` outside this file, or null. Any frame, not only the
 * direct caller: the engine drops the frame of a tail call (`return fetch(url)` in strict code), so
 * the direct caller is often gone. Walnut's own requests made for a plugin (a model call) are let
 * through by their host instead (WALNUT_OWN_HOSTS).
 */
export function pluginFrameIn(stack: string | undefined): string | null {
  if (!stack) return null
  for (const frame of stack.split('\n').slice(1)) {
    if (!/^\s*at\s/.test(frame)) continue
    if (frame.includes(`at ${PLUGIN_CODE_FRAME} `)) return PLUGIN_CODE_FRAME
    if (THIS_FILE.test(frame)) continue
    for (const dir of pluginDirs) {
      if (frame.includes(dir)) return dir
    }
  }
  return null
}

/** The name of the frame `markPluginCallbacks` runs a plugin's callback in. */
const PLUGIN_CODE_FRAME = 'walnutPluginCode'
const marked = new WeakMap<object, unknown>()

/**
 * `fn`, run inside a `walnutPluginCode` frame (the same wrapper for the same function, so an off() finds it).
 * With `pluginId` (a placed plugin on a host replica) it also runs as that plugin's own code (runAsPlugin).
 */
export function markPluginFn<F>(fn: F, pluginId?: string): F {
  if (typeof fn !== 'function') return fn
  const known = marked.get(fn)
  if (known) return known as F
  // A class handed over is constructed, never called: left as it is.
  if (/^class[\s{]/.test(Function.prototype.toString.call(fn))) return fn
  const real = fn as unknown as (...a: unknown[]) => unknown
  // Not `return real.apply(...)`: a call in tail position would drop this very frame.
  const wrapper = function walnutPluginCode(this: unknown, ...args: unknown[]) {
    const out = pluginId ? runAsPlugin(pluginId, () => real.apply(this, args)) : real.apply(this, args)
    return out
  }
  // A caller that reads a handler's arity (an error handler's four arguments) or name sees the plugin's.
  Object.defineProperty(wrapper, 'length', { value: real.length })
  Object.defineProperty(wrapper, 'name', { value: real.name })
  marked.set(fn, wrapper)
  marked.set(wrapper, wrapper)
  return wrapper as unknown as F
}

function isPlainObject(v: unknown): v is Record<string | symbol, unknown> {
  if (!v || typeof v !== 'object') return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

/**
 * A spec the plugin hands over (`walnut.tool({ execute })`, `registerSync({ createTask })`): its
 * own methods are marked in place, nested plain objects too (the object stays the same object).
 * A frozen or read-only property is left as it is.
 */
function markSpecFns(spec: Record<string | symbol, unknown>, seen: WeakSet<object>, pluginId: string | undefined, depth = 0): void {
  if (depth > 4 || seen.has(spec)) return
  seen.add(spec)
  for (const key of Reflect.ownKeys(spec)) {
    const d = Object.getOwnPropertyDescriptor(spec, key)
    if (!d || !('value' in d)) continue
    if (typeof d.value === 'function') {
      if (!d.writable) continue
      const m = markPluginFn(d.value, pluginId)
      if (m !== d.value) { try { spec[key] = m } catch { /* frozen: left as it is */ } }
    } else if (isPlainObject(d.value)) markSpecFns(d.value, seen, pluginId, depth + 1)
  }
}

function markArg(a: unknown, pluginId: string | undefined): unknown {
  if (typeof a === 'function') return markPluginFn(a, pluginId)
  if (isPlainObject(a)) markSpecFns(a, new WeakSet(), pluginId)
  return a
}

/**
 * The plugin's API with every function it passes in marked (markPluginFn): as an argument, or as a
 * method of a plain object it passes (a tool's execute, a sync's createTask). Its namespaces and the
 * plain objects its methods answer (a client, a service) are walked lazily the same way, every
 * method called on its own object; anything else (a store, a class instance, a value, a promise) is
 * handed back as it is. Used on a copy, and on a host replica for a placed plugin (`pluginId`).
 */
export function markPluginCallbacks<T extends object>(api: T, pluginId?: string): T {
  const proxies = new WeakMap<object, object>()
  const methods = new WeakMap<object, Map<string | symbol, unknown>>()
  const wrap = (target: Record<string | symbol, unknown>): object => {
    const known = proxies.get(target)
    if (known) return known
    const proxy = new Proxy(target, {
      get(t, key) {
        const value = Reflect.get(t, key, t)
        // A Proxy must answer a frozen property with its own value.
        const d = Object.getOwnPropertyDescriptor(t, key)
        if (d && !d.configurable && 'value' in d && !d.writable) return value
        if (typeof value === 'function') {
          let byKey = methods.get(t)
          if (!byKey) { byKey = new Map(); methods.set(t, byKey) }
          const cached = byKey.get(key)
          if (cached && (cached as { real?: unknown }).real === value) return cached
          const method = Object.assign(function (...args: unknown[]) {
            const out = (value as (...a: unknown[]) => unknown).apply(t, args.map((a) => markArg(a, pluginId)))
            return isPlainObject(out) ? wrap(out) : out
          }, { real: value })
          byKey.set(key, method)
          return method
        }
        return isPlainObject(value) ? wrap(value) : value
      },
    })
    proxies.set(target, proxy)
    return proxy
  }
  return isPlainObject(api) ? wrap(api) as T : api
}

/** Hosts Walnut's own model calls reach (src/model), which a plugin may ask for through walnut.model. */
const WALNUT_OWN_HOSTS = ['api.anthropic.com', 'api.openai.com', 'generativelanguage.googleapis.com', 'openrouter.ai']

function walnutOwnHost(hostname: string): boolean {
  const h = hostname.toLowerCase()
  return WALNUT_OWN_HOSTS.includes(h) || /^bedrock[a-z-]*\.[a-z0-9-]+\.amazonaws\.com$/.test(h)
}

/**
 * The plugin-fetch door for a plugin's own request: the refusal's sentence, or null when it may go.
 * Asked only for a method that may write, to a host that is not local, from a plugin's own code.
 */
export function pluginNetworkRefusal(method: string, url: URL | null, stack: string | undefined): string | null {
  if (READ_METHODS.has(method.toUpperCase())) return null
  const toAccount = !(url && (isLocalHost(url.hostname) || walnutOwnHost(url.hostname)))
  // A host replica that runs a plugin for its leader: the plugin's write goes only inside a send the
  // leader counted (outward-send.ts), found by the plugin scope the loader runs its code in.
  if (replicaSendPathInstalled()) {
    // Walnut's own call to its leader, which a plugin's code awaits (outward-send.ts asWalnut).
    if (inWalnutCall()) return null
    const placed = placedPluginWriteRefusal(toAccount, { method, host: url?.hostname ?? null })
    if (placed !== undefined) return placed
    // Outside any plugin's scope, fail closed for a placed plugin's accounts: a built-in plugin's code
    // Walnut runs for it there has no frame of its own to be judged by, and a write it makes would be
    // counted nowhere (2026-11-29, review round 2: createList from detectListMigration). Only to the
    // hosts those accounts use (review round 3): Walnut's own posts elsewhere (a model service at the
    // person's own base URL) go as before.
    if (toAccount && isPlacedAccountHost(url?.hostname)) return outsideScopeRefusal(method, url)
  }
  if (!toAccount) return null
  if (!pluginFrameIn(stack)) return null
  // The op id names no URL path: a query string may carry a secret.
  return accountDoorsGuarded() ? outwardDoorRefusal('plugin-fetch', `own:${method.toUpperCase()}:${url?.hostname ?? '?'}`) : null
}

/** The words for a write to an account outside every plugin's scope on a replica that runs placed plugins. */
function outsideScopeRefusal(method: string, url: URL | null): string {
  return `A write to ${url?.hostname ?? 'an account'} (${method.toUpperCase()}) was made outside any plugin's counted send: this machine runs plugins for Walnut's leader, which counts each write to an account once, and this one would be counted nowhere, so nothing was sent.`
}

function urlOf(input: unknown): URL | null {
  try {
    if (typeof input === 'string') return new URL(input)
    if (input instanceof URL) return input
    if (input && typeof input === 'object' && 'url' in input) return new URL(String((input as { url: unknown }).url))
  } catch { /* not a URL: judged by its caller frames alone */ }
  return null
}

function requestTarget(args: unknown[]): { method: string; url: URL | null } {
  let method = 'GET'
  let url: URL | null = null
  for (const a of args) {
    if (typeof a === 'string' || a instanceof URL) url = urlOf(a)
    else if (a && typeof a === 'object' && typeof a !== 'function') {
      const o = a as { method?: unknown; hostname?: unknown; host?: unknown; protocol?: unknown }
      if (typeof o.method === 'string') method = o.method
      const host = typeof o.hostname === 'string' ? o.hostname : typeof o.host === 'string' ? o.host.split(':')[0] : null
      if (host && !url) url = urlOf(`${typeof o.protocol === 'string' ? o.protocol : 'https:'}//${host}`)
    }
  }
  return { method, url }
}

/** A request this guard let through: on a replica that runs placed plugins its socket is not judged again. */
function judgedCall<T>(fn: () => T): T {
  return replicaSendPathInstalled() ? withJudgedRequest(fn) : fn()
}

/**
 * Wraps the global fetch and node:http(s) request/get once, on a copy only (web/server.ts calls it
 * after closeAccountDoors closed the account doors) or on a host replica that runs a plugin for its
 * leader (replica/leader-sends.ts, after it installed the leader-counted sender: then the other ways
 * out are guarded too, placed-code-guard.ts). A refused fetch rejects with the door's sentence; a
 * refused http request throws it synchronously, as a bad argument does.
 */
export function guardPluginNetworkOnCopy(): void {
  if (replicaSendPathInstalled()) guardPlacedPluginCode()
  if (installed) return
  installed = true
  const realFetch = globalThis.fetch
  globalThis.fetch = Object.assign(async function guardedFetch(input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) {
    const method = init?.method ?? (input && typeof input === 'object' && 'method' in input ? String((input as Request).method) : 'GET')
    const refused = pluginNetworkRefusal(method, urlOf(input), new Error().stack)
    if (refused) throw new Error(refused)
    return judgedCall(() => realFetch(input, init))
  }, realFetch) as typeof fetch
  for (const mod of [http, https] as const) {
    for (const name of ['request', 'get'] as const) {
      const real = mod[name] as (...a: unknown[]) => http.ClientRequest
      ;(mod as unknown as Record<string, unknown>)[name] = function guardedRequest(...args: unknown[]) {
        const { method, url } = requestTarget(args)
        const refused = pluginNetworkRefusal(name === 'get' ? 'GET' : method, url, new Error().stack)
        if (refused) throw new Error(refused)
        return judgedCall(() => real.apply(mod, args))
      }
    }
  }
}

/** Tests only: forget the recorded plugin directories. */
export function _forgetPluginCodeDirsForTesting(): void {
  pluginDirs.clear()
}
