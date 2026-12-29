import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Router, type RequestHandler, type Response } from 'express'
import { PLUGIN_STARTING_RETRY_SECS, findAfterBoot, pluginBootWaitDeps, pluginStartingMessage, type PluginBootWaitDeps } from '../../core/plugins/plugin-boot-wait.js'
import { CLOUD_MODE, WALNUT_HOME, WALNUT_INSTALL_DIR, WALNUT_PACKAGE_ROOT } from '../../constants.js'
import { bus } from '../../core/event-bus.js'
import type { IntegrationRegistry } from '../../core/integration-registry.js'
import { PluginDependentsError } from '../../core/plugins/dependency-gate.js'
import { validatePluginId } from '../../core/plugins/ids.js'
import type {
  LinkedCheckoutInfo,
  LinkedCheckoutStatus,
  LinkedUpdateResult,
} from '../../core/plugins/linked-checkout.js'
import type { UpdateStatusCache } from '../../core/plugins/update-status-cache.js'
import {
  ROW_CHECK_DEADLINE_MS,
  ROW_TIMEOUT_REASON,
  describeGitFailure,
  fetchEnv,
  maskCredentials,
  withDeadline,
} from '../../core/plugins/update-status.js'
import {
  CLOUD_LINKED_NOTE,
  LINKED_UPDATE_DEADLINE_MS,
  UPDATE_TIMEOUT_MESSAGE,
  defaultLinkedCheckoutOps,
  linkedRowKeyOf,
  type LinkedCheckoutOps,
} from './plugin-linked-ops.js'
import { LINKED_LISTING_COLD_GRACE_MS, createLinkedListingCache, type LinkedListingCache } from './plugin-linked-listing.js'
import { markHandledFailure } from '../middleware/handled-failure.js'
import { mountBundledPluginRoutes, type BundledPluginConfigWriter } from './plugin-bundled-routes.js'
import { mountPluginJobsRoutes } from './plugin-jobs-routes.js'
import { mountPluginRunsOnRoute } from './plugin-runs-on-route.js'
import { mountPluginIconRoute, withPluginIconUrls, type PluginIconDirs } from './plugin-icon-route.js'
import { pluginManifestHasUi } from '../../core/integration-loader.js'
import { appFocusDeclaration } from '../../core/focus-spaces/apps.js'
import { resolveBundledStoreDir } from '../../core/plugins/bundled-store.js'
import {
  loadPluginCatalog,
  mergePluginRegistry,
  type InstalledPluginFacts,
  type PluginCatalogEntry,
  type PluginRegistryResult,
} from '../../core/plugins/plugin-catalog.js'
import type { PluginSourceView } from '../../core/plugin-sources.js'
import type { PluginLifecycleRecord } from '../../core/plugins/plugin-manager.js'
import { RESTART_PENDING_STATE, clearRestartPending, isRestartPending, markRestartPending } from '../../core/plugins/restart-pending.js'
import {
  listPluginWebModules,
  readPluginWebModule,
  type PluginWebModule,
} from '../../core/plugins/plugin-web-module.js'
import { callPluginOp, listPluginOps, pluginOpCallerSid, type PluginOpCaller } from '../../core/plugins/server-api.js'
import { ACTION_EXPIRES_HEADER, expiredActionRefusal } from '../../core/plugins/notice-action-expiry.js'
import { callerSidOrOutside } from './changed-by.js'
import { CALLER_KIND_HEADER } from '../../lib/cli-sender.js'
import {
  callPrimaryPluginOp,
  listPrimaryPluginOps,
  listPrimaryPluginWebModules,
  managePrimaryPlugin,
  PluginRuntimeRelayError,
  readPrimaryPluginWebModule,
  type DiscoveredPluginRecord,
  type PluginManagementAction,
  type PrimaryPluginRuntimeCatalogue,
} from './plugin-runtime-bridge.js'

/**
 * Discovery is additive, so being told `active` does not mean the caller's just-changed
 * files are the ones running. Said in plain words because the usual caller is a person
 * or a CLI that has this second to rsync a directory.
 */
const ALREADY_LOADED_NOTE = 'already loaded; use POST /api/plugin-runtime/<id>/reload to pick up changed files'

/**
 * A manifest the loader never read (a test registry, a plugin it skipped): the same rule
 * as `pluginManifestHasUi`, from the file. Async, so the route never blocks.
 */
async function manifestDeclaresUi(dir: string): Promise<boolean> {
  try {
    const manifest = JSON.parse(await fsp.readFile(path.join(dir, 'manifest.json'), 'utf8')) as {
      apiVersion?: unknown; web?: unknown; webview?: unknown; capabilities?: { ui?: { app?: unknown } }
    }
    const isObject = (value: unknown) => typeof value === 'object' && value !== null && !Array.isArray(value)
    return (manifest.apiVersion === 1 && typeof manifest.web === 'string' && manifest.web !== '')
      || isObject(manifest.webview) || isObject(manifest.capabilities?.ui?.app)
  } catch {
    return false
  }
}

// Re-exported so existing importers (server.ts, tests) keep one import path.
export {
  CLOUD_LINKED_NOTE,
  LINKED_UPDATE_DEADLINE_MS,
  UPDATE_TIMEOUT_MESSAGE,
  defaultLinkedCheckoutOps,
  linkedRowKeyOf,
  type LinkedCheckoutOps,
} from './plugin-linked-ops.js'

export interface PluginRuntimeRouterDeps {
  registry: IntegrationRegistry
  list(): PluginLifecycleRecord[]
  /**
   * True while the server is still walking its plugins at boot, so `list()` may lack some of
   * them. Sent as `loading: true`; a window must not unload a plugin over a list like that.
   * Absent means the list is complete.
   */
  catalogueLoading?(): boolean
  /** How a request for a plugin waits for it around a restart (tests inject it; default: pluginBootWaitDeps). */
  bootWait?: PluginBootWaitDeps
  discover?(pluginId: string): Promise<DiscoveredPluginRecord>
  reload(pluginId: string): Promise<PluginLifecycleRecord>
  reloadMany?(pluginIds: string[]): Promise<{ reloaded: string[]; skipped: string[] }>
  /** `cascade` blocks the plugins that depend on this one instead of refusing. */
  disable(pluginId: string, opts?: { cascade?: boolean }): Promise<PluginLifecycleRecord>
  clearQuarantine(pluginId: string): Promise<void>
  cloudMode?: boolean
  listPrimaryModules?(): Promise<PrimaryPluginRuntimeCatalogue>
  readPrimaryModule?(pluginId: string, expectedHash?: string): Promise<PluginWebModule>
  listPrimaryOps?(pluginId: string): ReturnType<typeof listPrimaryPluginOps>
  callPrimaryOp?(pluginId: string, opName: string, args: Record<string, unknown>, caller?: PluginOpCaller): ReturnType<typeof callPrimaryPluginOp>
  managePrimary?(
    pluginId: string,
    operation: PluginManagementAction,
    payload?: { cascade?: boolean },
  ): ReturnType<typeof managePrimaryPlugin>
  /** Which external source installed each plugin id — for the store's Update/Remove. */
  pluginSourceOwners?(sources?: readonly PluginSourceView[]): Promise<Map<string, { slug: string; kind: 'git' | 'npm'; install?: 'auto' | 'optional' }>>
  /** Config schemas for plugins that did NOT load because config is missing. */
  unconfiguredSchemas?(): Promise<Map<string, Record<string, unknown> | undefined>>
  /** Overridable so a test can point the catalog overlay at a temp home. */
  walnutHome?: string
  /** Linked-checkout detection and its two git actions. */
  linked?: LinkedCheckoutOps
  /**
   * The in-memory linked listing the registry reads (shared with /api/plugin-updates in
   * server.ts). Absent: one is built over `linked`.
   */
  linkedListing?: LinkedListingCache
  /** The update-status cache the check/update actions write into (shared with /api/plugin-updates). */
  cache?: UpdateStatusCache
  /** Override for the 60 s update deadline (tests only). */
  updateDeadlineMs?: number
  /** Drop a disabled bundled plugin's record, so its row reads available again. `storeOptional`:
   *  it is an optional plugin of a store source, which the same Remove takes back. */
  forgetBundled?(pluginId: string, opts?: { storeOptional?: boolean }): Promise<boolean>
  /** The store source on disk that carries this id, and the plugin's install mode (tests inject). */
  storePlugin?(pluginId: string): Promise<{ slug: string; install: 'auto' | 'optional' } | null>
  /** Optional store plugins nobody installed, as catalog rows (tests inject). */
  storeCatalog?(loadedIds: ReadonlySet<string>, sources?: readonly PluginSourceView[]): Promise<PluginCatalogEntry[]>
  /** The running copy of this id came from a store source (integration-loader isStoreSourcePlugin). */
  loadedFromStore?(pluginId: string): boolean
  /** The bundled store folder: undefined resolves this build's, null means none (tests). */
  bundledStoreDir?: string | null
  /** Install/Remove's two config writes (tests inject a fake). */
  bundledConfig?: BundledPluginConfigWriter
  /** Where plugin files live for icons: the installed folder of an id, the builtin folder, and
   *  the checkout example paths are relative to. Tests point these at temp folders. */
  pluginDirOf?(pluginId: string): Promise<string | undefined>
  builtinPluginDir?: string | null
  exampleRoot?: string | null
}

/**
 * Who a plugin op request runs for: a session id (`x-walnut-caller-sid`) is that session, and the
 * person only by the one rule (changed-by.ts callerSidOrOutside: no caller mark, no browser under
 * automation, and on this computer a proof of his own client); any other caller is an agent with no
 * session. This is what the caller reaches, so a test run on his client reads the op's plain answer
 * as its page does: whose words a nested write records is judged by the route that takes it (the
 * executor sends the test-run label on), and the plugin itself reads it with `walnut.testRun()`. Never read from this process's environment. A session id that is not one (empty, too
 * long, two joined headers) answers undefined: the op then runs as the plugin, never a person.
 */
export function pluginOpCallerOf(req: Parameters<typeof callerSidOrOutside>[0]): PluginOpCaller | undefined {
  const rawSid = req.headers['x-walnut-caller-sid']
  if (Array.isArray(rawSid)) return undefined
  if (rawSid !== undefined) {
    const sid = pluginOpCallerSid(rawSid)
    return sid ? { kind: 'agent', sid } : undefined
  }
  // A declared caller kind is an agent even when empty: the old reading, kept (plugin-runtime.test.ts).
  if (req.headers[CALLER_KIND_HEADER] !== undefined) return { kind: 'agent' }
  return callerSidOrOutside(req) === undefined ? { kind: 'person' } : { kind: 'agent' }
}

function routePluginId(value: string | string[]): string {
  return validatePluginId(Array.isArray(value) ? value[0] : value)
}

function errorStatus(error: unknown, fallback = 400): number {
  return error instanceof PluginRuntimeRelayError ? error.status : fallback
}

export function createPluginRuntimeRouter(deps: PluginRuntimeRouterDeps): Router {
  const router = Router()
  const cloudMode = deps.cloudMode ?? CLOUD_MODE
  const listPrimaryModules = deps.listPrimaryModules ?? listPrimaryPluginWebModules
  const readPrimaryModule = deps.readPrimaryModule ?? readPrimaryPluginWebModule
  const getPrimaryOps = deps.listPrimaryOps ?? listPrimaryPluginOps
  const invokePrimaryOp = deps.callPrimaryOp ?? callPrimaryPluginOp
  const managePrimary = deps.managePrimary ?? managePrimaryPlugin
  /**
   * id → the external source that installed it. Imported lazily so the plugin-sources
   * module (and the config read behind it) stays off this router's import path.
   */
  const resolveSourceOwners = deps.pluginSourceOwners ?? (async (sources?: readonly PluginSourceView[]) => {
    const list = sources ?? await (await import('../../core/plugin-sources.js')).listSources()
    const owners = new Map<string, { slug: string; kind: 'git' | 'npm'; install?: 'auto' | 'optional' }>()
    for (const source of list) {
      // A source whose clone is gone still OWNS the plugins it carried (one may still be
      // loaded from memory): the row keeps its slug, its chip and its Remove (N2-3).
      const carried = source.plugins.length > 0 ? source.plugins : (source.lastKnownPlugins ?? [])
      for (const plugin of carried) {
        // First source wins an id, the order discovery loads them in (findStorePlugin agrees).
        if (!plugin.id || owners.has(plugin.id)) continue
        const install = 'install' in plugin ? plugin.install : undefined
        owners.set(plugin.id, { slug: source.slug, kind: source.kind ?? 'git', ...(install ? { install } : {}) })
      }
    }
    return owners
  })
  const resolveStoreCatalog = deps.storeCatalog ?? (async (loadedIds: ReadonlySet<string>, sources?: readonly PluginSourceView[]) => {
    const [{ listSources }, { availableStoreEntries }, { getConfig }] = await Promise.all([
      import('../../core/plugin-sources.js'),
      import('../../core/plugins/store-install-mode.js'),
      import('../../core/config-manager.js'),
    ])
    const [list, config] = await Promise.all([sources ?? listSources(), getConfig()])
    return availableStoreEntries(list, config.plugins ?? {}, loadedIds)
  })
  /** One read of the sources serves both lookups above, unless a test injected them. */
  const readSources = async (): Promise<readonly PluginSourceView[] | undefined> =>
    deps.pluginSourceOwners && deps.storeCatalog
      ? undefined
      : (await import('../../core/plugin-sources.js')).listSources()
  const resolveStorePlugin = deps.storePlugin ?? (async (pluginId: string) =>
    (await import('../../core/plugins/store-install-mode.js')).findStorePlugin(pluginId))
  /**
   * A needs-config plugin is NOT in the registry (that is what "did not load" means),
   * so its schema cannot be read from there — and those are exactly the plugins whose
   * Configure button matters most. The loader keeps their manifests aside; read them.
   */
  const resolveUnconfiguredSchemas = deps.unconfiguredSchemas ?? (async () => {
    const { getUnconfiguredPlugins } = await import('../../core/integration-loader.js')
    return new Map(getUnconfiguredPlugins().map((plugin) => [plugin.id, plugin.configSchema]))
  })
  /** Lazily imported for the same reason as the source owners above: git stays off this
   *  module's import path until a caller actually asks about a linked checkout. */
  const linked: LinkedCheckoutOps = deps.linked ?? defaultLinkedCheckoutOps()
  const cache = deps.cache
  const updateDeadlineMs = deps.updateDeadlineMs ?? LINKED_UPDATE_DEADLINE_MS
  // The home directory the client folds checkout paths to `~` against. Realpath'd because the
  // linked scan realpaths its checkouts (macOS: /var -> /private/var) and a symlinked home
  // would never prefix-match otherwise. Resolved once; a failure keeps the plain form.
  const homeDirPromise = fsp.realpath(os.homedir()).catch(() => os.homedir())
  /** The listing runs git on every linked checkout (seconds), so the registry reads it from memory. */
  const linkedListing = deps.linkedListing ?? createLinkedListingCache(linked)
  /**
   * The linked checkout for ONE plugin, using the dir the registry recorded as a fallback
   * matcher for a link whose name is not the plugin id.
   */
  const detectLinked = (pluginId: string) =>
    linked.detect(pluginId, deps.registry.get(pluginId)?.pluginDir)
  const activePlugin = (pluginId: string) => {
    const active = deps.list().some((plugin) => plugin.id === pluginId && plugin.state === 'active')
    return active ? deps.registry.get(pluginId) : undefined
  }
  // A plugin not active because of a restart is coming back, never "not found" (plugin-boot-wait.ts).
  const activePluginAfterBoot = (pluginId: string) =>
    findAfterBoot(() => activePlugin(pluginId), deps.bootWait ?? pluginBootWaitDeps(deps.registry))
  const answerPluginStarting = (res: Response, pluginId: string) => {
    const name = deps.list().find((plugin) => plugin.id === pluginId)?.name ?? pluginId
    res.setHeader('Retry-After', String(PLUGIN_STARTING_RETRY_SECS))
    res.status(503).json({ code: 'plugin_starting', error: pluginStartingMessage(name) })
  }
  const publishCloudChange = (pluginId: string, action: string) => {
    if (!cloudMode) return
    bus.emit('plugin:runtime-changed', { pluginId, action }, ['web-ui'], { source: 'plugin-runtime-relay' })
  }
  /** Icons: the loader is imported lazily for the same reason as the schemas above. */
  const iconDirs: PluginIconDirs = {
    installed: deps.pluginDirOf ?? (async (pluginId) => {
      const live = deps.registry.get(pluginId)?.pluginDir
      if (live) return live
      const { getPluginSourceDir } = await import('../../core/integration-loader.js')
      return getPluginSourceDir(deps.registry, pluginId)
    }),
    storeDir: async () => (deps.bundledStoreDir === undefined ? resolveBundledStoreDir() : deps.bundledStoreDir),
    builtinDir: async () => {
      if (deps.builtinPluginDir !== undefined) return deps.builtinPluginDir
      const { getBuiltinPluginDir } = await import('../../core/integration-loader.js')
      return getBuiltinPluginDir()
    },
    exampleRoot: deps.exampleRoot !== undefined ? deps.exampleRoot : (WALNUT_INSTALL_DIR ?? WALNUT_PACKAGE_ROOT),
  }

  router.get('/', async (_req, res, next) => {
    try {
      const localPlugins = deps.list()
      const catalogue = cloudMode
        ? await listPrimaryModules()
        : {
            plugins: localPlugins,
            tombstones: deps.registry.getTombstones(),
            ...await listPluginWebModules(deps.registry, localPlugins),
            loading: deps.catalogueLoading?.() === true,
          }
      const modules = catalogue.modules.map((module) => ({
        ...module,
        url: `/api/plugin-runtime/${encodeURIComponent(module.id)}/web-module?v=${module.hash}`,
      }))
      res.json({
        // A replica's Apps page groups by `hasUi` and has no manifests of its own to read.
        plugins: cloudMode ? catalogue.plugins : await Promise.all(catalogue.plugins.map(async (plugin) => {
          if (!pluginManifestHasUi(deps.registry, plugin.id)) return plugin
          // Which App starts fresh in a focus space: the window needs it before it runs the App.
          const focusSpaces = await appFocusDeclaration(deps.registry, plugin.id)
          return { ...plugin, hasUi: true, ...(focusSpaces ? { focusSpaces } : {}) }
        })),
        tombstones: catalogue.tombstones,
        modules,
        moduleErrors: catalogue.errors,
        ...(catalogue.loading === true ? { loading: true } : {}),
      })
    } catch (error) {
      if (error instanceof PluginRuntimeRelayError) {
        res.status(error.status).json({ error: error.message })
        return
      }
      next(error)
    }
  })

  /**
   * GET /registry — the store's whole list in one call: the curated catalog merged
   * with what is actually installed and what state it is in.
   *
   * Mounted under /api/plugin-runtime because that is the plugin management surface
   * and it needs no new server mount point.
   *
   * Local file + in-memory state only, never the network. In cloud mode the install
   * state comes from the primary over the same relay `GET /` already uses; the
   * plugin-SOURCE list is Mac-local and is not relayed, so external rows come back
   * without their Update/Remove slug and the response says so rather than pretending
   * (`sourcesUnavailable`).
   */
  router.get('/registry', async (_req, res, next) => {
    try {
      const catalog = await loadPluginCatalog(deps.walnutHome ?? WALNUT_HOME, { bundledStoreDir: deps.bundledStoreDir })
      const lifecycle = cloudMode ? (await listPrimaryModules()).plugins : deps.list()
      let owners = new Map<string, { slug: string; kind: 'git' | 'npm'; install?: 'auto' | 'optional' }>()
      // The optional plugins of the installed sources nobody installed: offered under their source.
      let storeEntries: PluginCatalogEntry[] = []
      let pendingSchemas = new Map<string, Record<string, unknown> | undefined>()
      let linkedCheckouts = new Map<string, LinkedCheckoutInfo>()
      // The scan ran out of budget before it reached every link. A row it never looked at
      // must not read as "not linked", so the rows that COULD be one are flagged.
      let linkedScanSkipped = false
      let sourcesUnavailable = cloudMode
      if (!cloudMode) {
        try {
          pendingSchemas = await resolveUnconfiguredSchemas()
        } catch { /* no Configure button for a needs-config row; the reason still shows */ }
        // From memory: the git scan behind it takes seconds, and runs in the background when
        // the listing is old. With none yet (the first open after a start) the rows read as
        // they do when the scan runs out of budget, "not scanned", and the scan's end tells
        // the page to read again (plugin-linked-listing.ts).
        const listing = await linkedListing.read({ graceMs: LINKED_LISTING_COLD_GRACE_MS })
        if (listing) {
          linkedCheckouts = listing.found
          linkedScanSkipped = listing.skipped.length > 0
        } else {
          linkedScanSkipped = true
        }
        const sources = await readSources().catch(() => undefined)
        try {
          owners = await resolveSourceOwners(sources)
        } catch {
          // A store list that renders is worth more than one that 500s because the
          // sources file could not be read; the rows just lose their slug.
          sourcesUnavailable = true
        }
        try {
          storeEntries = await resolveStoreCatalog(new Set(lifecycle.map((record) => record.id)), sources)
        } catch { /* the optional rows are missing until the next read; nothing else is */ }
      }
      // Where each plugin's code loads from, for the Apps detail page. Only this host knows;
      // a replica's lifecycle list is the Mac's, so it says nothing rather than a wrong path.
      const dirs = cloudMode
        ? new Map<string, string>()
        : new Map((await Promise.all(lifecycle.map(async (record) => {
          try { return [record.id, await iconDirs.installed(record.id)] as const } catch { return [record.id, undefined] as const }
        }))).filter((entry): entry is readonly [string, string] => typeof entry[1] === 'string' && entry[1] !== ''))
      // Which plugins have a screen of their own (the Apps page groups by it): the validated
      // manifest the loader kept, which a plugin that is off keeps too, so turning one off
      // never moves its card. A replica reads the Mac's answer off the lifecycle list.
      const withUi = new Set((await Promise.all(lifecycle.map(async (record) => {
        if (cloudMode) return (record as { hasUi?: boolean }).hasUi === true ? record.id : undefined
        const known = pluginManifestHasUi(deps.registry, record.id)
        if (known !== undefined) return known ? record.id : undefined
        const dir = dirs.get(record.id)
        return dir && await manifestDeclaresUi(dir) ? record.id : undefined
      }))).filter((id): id is string => id !== undefined))
      const installed: InstalledPluginFacts[] = lifecycle.map((record) => {
        const live = deps.registry.get(record.id)
        const tombstone = deps.registry.getTombstone(record.id)
        const owner = owners.get(record.id)
        return {
          id: record.id,
          name: record.name,
          // A source update replaced this plugin's files while it was loaded: the process
          // still runs the old code, so the row reads RESTART TO ACTIVATE, not ON.
          state: isRestartPending(record.id) && record.state === 'active' ? RESTART_PENDING_STATE : record.state,
          builtin: record.builtin,
          ...(live?.version ?? tombstone?.version ? { version: live?.version ?? tombstone?.version } : {}),
          ...(live?.description ? { description: live.description } : {}),
          ...(live?.capabilities ?? tombstone?.capabilities
            ? { capabilities: live?.capabilities ?? tombstone?.capabilities }
            : {}),
          ...(record.missingConfig?.length ? { missingConfig: record.missingConfig } : {}),
          ...(record.missingDependencies?.length ? { missingDependencies: record.missingDependencies } : {}),
          ...(record.reason ? { reason: record.reason } : {}),
          ...(record.error ? { error: record.error } : {}),
          ...(record.heldElsewhere ? { heldElsewhere: true as const } : {}),
          // "Configure" must open something. A manifest can declare a configSchema
          // whose `properties` is empty (calendar does), and offering Configure for it
          // opens a form that is nothing but a Save button.
          configurable: Object.keys(
            ((
              (live?.configSchema ?? pendingSchemas.get(record.id)) as
                { properties?: Record<string, unknown> } | undefined
            )?.properties) ?? {},
          ).length > 0,
          ...(live?.settingsIn === 'app' ? { settingsIn: 'app' as const } : {}),
          ...(live?.category ? { category: live.category } : {}),
          // A bundled plugin was installed from this build's own folder: no source owns it,
          // and its row's Remove takes it back to available.
          ...(record.bundled
            ? { sourceKind: 'bundled' as const }
            : owner ? { sourceSlug: owner.slug, sourceKind: owner.kind, ...(owner.install ? { install: owner.install } : {}) } : {}),
          ...(linkedCheckouts.has(record.id) ? { linked: linkedCheckouts.get(record.id) } : {}),
          ...(linkedScanSkipped && !record.builtin && !record.bundled && !owner && !linkedCheckouts.has(record.id)
            ? { linkedScanSkipped: true }
            : {}),
          ...(dirs.has(record.id) ? { dir: dirs.get(record.id) } : {}),
          ...(withUi.has(record.id) ? { hasUi: true } : {}),
        }
      })
      // A source's own copy of an id outranks a catalog entry that names it.
      const storeIds = new Set(storeEntries.map((entry) => entry.id))
      const merged: PluginRegistryResult = mergePluginRegistry(
        [...catalog.filter((entry) => !storeIds.has(entry.id)), ...storeEntries],
        installed,
      )
      const rows = await withPluginIconUrls(merged.rows, catalog, iconDirs)
      // A replica's home is not where the checkouts live, so it says nothing about it.
      const homeDir = cloudMode ? undefined : await homeDirPromise
      res.json({ ...merged, rows, sourcesUnavailable, cloud: cloudMode, ...(homeDir ? { homeDir } : {}) })
    } catch (error) {
      if (error instanceof PluginRuntimeRelayError) {
        res.status(error.status).json({ error: error.message })
        return
      }
      next(error)
    }
  })

  mountPluginIconRoute(router, {
    dirs: iconDirs,
    loadCatalog: () => loadPluginCatalog(deps.walnutHome ?? WALNUT_HOME, { bundledStoreDir: deps.bundledStoreDir }),
  })

  // Before every `/:pluginId/...` route, so `bundled` is never read as a plugin id.
  mountPluginJobsRoutes(router, { cloudMode })
  mountPluginRunsOnRoute(router)
  mountBundledPluginRoutes(router, {
    cloudMode,
    list: () => deps.list(),
    ...(deps.discover ? { discover: (pluginId: string) => deps.discover!(pluginId) } : {}),
    disable: (pluginId, opts) => deps.disable(pluginId, opts),
    ...(deps.forgetBundled ? { forget: (pluginId: string, opts?: { storeOptional?: boolean }) => deps.forgetBundled!(pluginId, opts) } : {}),
    storePlugin: (pluginId: string) => resolveStorePlugin(pluginId),
    ...(deps.loadedFromStore ? { loadedFromStore: (pluginId: string) => deps.loadedFromStore!(pluginId) } : {}),
    managePrimary,
    publishCloudChange,
    ...(deps.bundledStoreDir !== undefined ? { bundledStoreDir: deps.bundledStoreDir } : {}),
    ...(deps.bundledConfig ? { pluginConfig: deps.bundledConfig } : {}),
  })

  router.post('/discover', async (req, res) => {
    try {
      const rawPluginId = req.body?.pluginId
      if (typeof rawPluginId !== 'string') throw new Error('Plugin discovery requires pluginId')
      const pluginId = routePluginId(rawPluginId)
      if (!cloudMode && !deps.discover) {
        res.status(501).json({ error: 'Plugin discovery is unavailable' })
        return
      }
      const plugin = cloudMode
        ? (await managePrimary(pluginId, 'discover')).plugin
        : await deps.discover!(pluginId)
      if (!plugin) throw new PluginRuntimeRelayError('Primary did not return the discovered Plugin', 502)
      // A discover usually follows `walnut-plugin link`: the listing may lack the new link.
      if (!cloudMode) linkedListing.invalidate()
      publishCloudChange(pluginId, 'discovered')
      res.json({ plugin, ...(plugin.alreadyLoaded ? { note: ALREADY_LOADED_NOTE } : {}) })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      res.status(message.includes('not discovered') ? 404 : errorStatus(error)).json({ error: message })
    }
  })

  const sendWebModule: RequestHandler = async (req, res) => {
    try {
      const pluginId = routePluginId(req.params.pluginId)
      const rawExpectedHash = req.query.v
      if (rawExpectedHash !== undefined && (
        typeof rawExpectedHash !== 'string' || !/^[a-f0-9]{64}$/.test(rawExpectedHash)
      )) {
        res.status(400).json({ error: 'Invalid Plugin module hash' })
        return
      }
      const expectedHash = rawExpectedHash as string | undefined
      let module: PluginWebModule
      if (cloudMode) {
        module = await readPrimaryModule(pluginId, expectedHash)
      } else {
        const { found: plugin, starting } = await activePluginAfterBoot(pluginId)
        if (!plugin && starting) {
          answerPluginStarting(res, pluginId)
          return
        }
        if (!plugin || plugin.apiVersion !== 1 || !plugin.webEntry) {
          res.status(404).json({ error: `Active native Web Plugin "${pluginId}" was not found` })
          return
        }
        module = await readPluginWebModule(plugin)
        if (expectedHash && module.hash !== expectedHash) {
          res.status(409).json({ error: 'Plugin module changed; refresh the Plugin catalogue' })
          return
        }
      }
      const etag = `"${module.hash}"`
      res.setHeader('ETag', etag)
      res.setHeader('Cache-Control', 'no-cache')
      res.setHeader('Content-Type', 'text/javascript; charset=utf-8')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      const requestEtags = String(req.headers['if-none-match'] ?? '')
        .split(',')
        .map((value) => value.trim())
      if (requestEtags.includes(etag)) {
        res.status(304).end()
        return
      }
      res.send(module.content)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const status = error instanceof PluginRuntimeRelayError
        ? error.status
        : message.includes('exceeds')
          ? 413
          : message.includes('not a file') || message.includes('ENOENT')
            ? 404
            : 400
      res.status(status).json({ error: message })
    }
  }

  router.get('/:pluginId/web-module', sendWebModule)
  router.head('/:pluginId/web-module', sendWebModule)
  router.all('/:pluginId/web-module', (_req, res) => {
    res.status(405).setHeader('Allow', 'GET, HEAD').end()
  })

  router.get('/:pluginId/ops', async (req, res) => {
    try {
      const pluginId = routePluginId(req.params.pluginId)
      if (cloudMode) {
        res.json({ ops: await getPrimaryOps(pluginId) })
        return
      }
      const after = await activePluginAfterBoot(pluginId)
      if (!after.found) {
        if (after.starting) answerPluginStarting(res, pluginId)
        else res.status(404).json({ error: `Active Plugin "${pluginId}" was not found` })
        return
      }
      res.json({ ops: await listPluginOps() })
    } catch (error) {
      res.status(errorStatus(error)).json({ error: error instanceof Error ? error.message : String(error) })
    }
  })

  router.post('/:pluginId/ops/:opName', async (req, res) => {
    try {
      const pluginId = routePluginId(req.params.pluginId)
      const rawOpName = req.params.opName
      const opName = Array.isArray(rawOpName) ? rawOpName[0] : rawOpName
      if (!/^[a-z0-9_]{1,128}$/.test(opName)) throw new Error('Invalid operation name')
      // A notice button whose moment passed (a break that ended) runs nothing, here or relayed.
      const expired = expiredActionRefusal(req.headers[ACTION_EXPIRES_HEADER])
      if (expired) {
        res.status(410).json({ error: expired })
        return
      }
      const args = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
        ? req.body as Record<string, unknown>
        : {}
      // Who the op runs for: its nested reads and writes carry this caller, never the plugin's
      // own name in its place (a person reads as a person, a session keeps its own area).
      const caller = pluginOpCallerOf(req)
      if (cloudMode) {
        res.json(await invokePrimaryOp(pluginId, opName, args, caller))
        return
      }
      const after = await activePluginAfterBoot(pluginId)
      if (!after.found) {
        if (after.starting) answerPluginStarting(res, pluginId)
        else res.status(404).json({ error: `Active Plugin "${pluginId}" was not found` })
        return
      }
      // The op acts for this request's caller: a paired phone or a remote host's
      // `api` call is not this Mac, and its self-calls say so (src/lib/caller-origin.ts).
      const { requestOrigin } = await import('../middleware/request-origin.js')
      res.json(await callPluginOp(pluginId, opName, args, requestOrigin(req), caller))
    } catch (error) {
      res.status(errorStatus(error)).json({ error: error instanceof Error ? error.message : String(error) })
    }
  })

  /**
   * App state from the plugin's App in the browser (`walnut.appState` on the web side):
   * the latest JSON object it shows, for the AI working on `taskId`
   * (core/sessions/app-state.ts). The leader keeps it; a replica answers `kept: false`.
   */
  router.post('/:pluginId/app-state', async (req, res) => {
    try {
      const pluginId = routePluginId(req.params.pluginId)
      if (cloudMode) {
        res.json({ version: 0, kept: false })
        return
      }
      const after = await activePluginAfterBoot(pluginId)
      if (!after.found) {
        if (after.starting) answerPluginStarting(res, pluginId)
        else res.status(404).json({ error: `Active Plugin "${pluginId}" was not found` })
        return
      }
      const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>
      const name = deps.list().find((plugin) => plugin.id === pluginId)?.name ?? pluginId
      const { publishAppState } = await import('../../core/sessions/app-state.js')
      res.json(await publishAppState(pluginId, name, {
        taskId: body.taskId as string,
        state: body.state as Record<string, unknown>,
        ...(body.mode !== undefined ? { mode: body.mode as 'passive' | 'proactive' } : {}),
        ...(typeof body.label === 'string' ? { label: body.label } : {}),
        ...(typeof body.note === 'string' ? { note: body.note } : {}),
      }))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      res.status(/^No task /.test(message) ? 404 : error instanceof RangeError ? 413 : errorStatus(error)).json({ error: message })
    }
  })

  /**
   * `walnut.ai.run` from a plugin's App in the browser (src/core/ai/ai-run.ts). The answer streams
   * as NDJSON: `{"type":"text","delta"}` lines while the model writes, then one
   * `{"type":"result",...}` or `{"type":"error","code","message"}` line. A client that goes away
   * cancels the run. Primary only: a replica has no plugin server code and no AI of the user's.
   */
  router.post('/:pluginId/ai/run', async (req, res) => {
    let pluginId: string
    try {
      pluginId = routePluginId(req.params.pluginId)
    } catch (error) {
      res.status(400).json({ code: 'ai_bad_request', error: error instanceof Error ? error.message : String(error) })
      return
    }
    if (cloudMode) {
      res.status(503).json({ code: 'ai_failed', error: 'AI calls from an App run on your Mac, not on this companion' })
      return
    }
    const after = await activePluginAfterBoot(pluginId)
    if (!after.found) {
      if (after.starting) answerPluginStarting(res, pluginId)
      else res.status(404).json({ code: 'ai_bad_request', error: `Active Plugin "${pluginId}" was not found` })
      return
    }
    const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>
    const name = deps.list().find((plugin) => plugin.id === pluginId)?.name ?? pluginId
    const controller = new AbortController()
    // `close` on the response fires when the client goes away before the answer is done.
    res.on('close', () => { if (!res.writableEnded) controller.abort() })
    res.status(200)
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Accel-Buffering', 'no')
    res.flushHeaders?.()
    const line = (value: Record<string, unknown>) => { if (!res.writableEnded) res.write(`${JSON.stringify(value)}\n`) }
    try {
      const { aiRun } = await import('../../core/ai/ai-run.js')
      const result = await aiRun(
        { kind: 'plugin', id: pluginId, name, homeDir: path.join(deps.walnutHome ?? WALNUT_HOME, 'plugin-data', pluginId) },
        {
          prompt: body.prompt as string,
          ...(body.context !== undefined ? { context: body.context as string } : {}),
          ...(typeof body.system === 'string' ? { system: body.system } : {}),
          ...(body.format !== undefined ? { format: body.format as { schema: Record<string, unknown> } } : {}),
          ...(body.needs !== undefined ? { needs: body.needs as Record<string, never> } : {}),
          ...(typeof body.conversation === 'string' ? { conversation: body.conversation } : {}),
          ...(typeof body.effort === 'string' ? { effort: body.effort as 'quick' } : {}),
          ...(typeof body.timeoutMs === 'number' ? { timeoutMs: body.timeoutMs } : {}),
          interactive: true,
          onText: (delta) => line({ type: 'text', delta }),
          signal: controller.signal,
        },
      )
      line({ type: 'result', ...result })
    } catch (error) {
      const code = error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code : 'ai_failed'
      line({ type: 'error', code, message: error instanceof Error ? error.message : String(error) })
    } finally {
      res.end()
    }
  })

  router.post('/:pluginId/ai/end', async (req, res) => {
    try {
      const pluginId = routePluginId(req.params.pluginId)
      const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>
      const { aiEnd } = await import('../../core/ai/ai-run.js')
      res.json(await aiEnd({ kind: 'plugin', id: pluginId }, String(body.conversation ?? '')))
    } catch (error) {
      const code = error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code : 'ai_failed'
      res.status(code === 'ai_bad_request' ? 400 : 500).json({ code, error: error instanceof Error ? error.message : String(error) })
    }
  })

  /** The AI row of a plugin in Settings: switch, monthly budget, spend this month. */
  router.get('/:pluginId/ai', async (req, res) => {
    try {
      const pluginId = routePluginId(req.params.pluginId)
      const { callerSettings, callerSpend } = await import('../../core/ai/ai-policy.js')
      const caller = { kind: 'plugin' as const, id: pluginId }
      const [settings, spend] = await Promise.all([callerSettings(caller), callerSpend(caller)])
      res.json({ enabled: settings.enabled, monthlyUsd: settings.monthlyUsd, spentUsd: spend.usd, calls: spend.calls, lastAt: spend.lastAt ?? null })
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) })
    }
  })

  router.patch('/:pluginId/ai', async (req, res) => {
    try {
      const pluginId = routePluginId(req.params.pluginId)
      const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>
      const { setCallerSettings } = await import('../../core/ai/ai-policy.js')
      const settings = await setCallerSettings(pluginId, {
        ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
        ...(typeof body.monthlyUsd === 'number' ? { monthlyUsd: body.monthlyUsd } : {}),
      })
      res.json(settings)
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) })
    }
  })

  router.delete('/:pluginId/app-state/:taskId', async (req, res) => {
    try {
      const pluginId = routePluginId(req.params.pluginId)
      const rawTask = req.params.taskId
      const taskId = Array.isArray(rawTask) ? rawTask[0] : rawTask
      if (!cloudMode) {
        const { clearAppState } = await import('../../core/sessions/app-state.js')
        clearAppState(pluginId, taskId)
      }
      res.json({ ok: true })
    } catch (error) {
      res.status(errorStatus(error)).json({ error: error instanceof Error ? error.message : String(error) })
    }
  })

  router.post('/:pluginId/reload', async (req, res) => {
    try {
      const pluginId = routePluginId(req.params.pluginId)
      const plugin = cloudMode
        ? (await managePrimary(pluginId, 'reload')).plugin
        : await deps.reload(pluginId)
      if (!plugin) throw new PluginRuntimeRelayError('Primary did not return the reloaded Plugin', 502)
      if (plugin.state !== 'active') {
        res.status(409).json({ plugin, error: plugin.error ?? plugin.reason ?? `Plugin "${pluginId}" is ${plugin.state}` })
        return
      }
      if (!cloudMode) {
        clearRestartPending(pluginId)
        linkedListing.invalidate()
      }
      publishCloudChange(pluginId, 'reloaded')
      res.json({ plugin })
    } catch (error) {
      res.status(errorStatus(error)).json({ error: error instanceof Error ? error.message : String(error) })
    }
  })

  /**
   * POST /:pluginId/disable — turn a plugin off.
   *
   * Refused with 409 `has-dependents` while other plugins run on this one; the caller
   * re-sends `{ cascade: true }` once the user has seen the list. The 409 body shape
   * (`code` + `dependents`) is a contract the store's confirmation reads, so a caller
   * never has to parse the message.
   *
   * Both halves also work through the cloud bridge: `cascade` rides the plugin-manage
   * relay, and a refusal comes back with its dependents decoded, so a replica opens the
   * same confirmation the Mac does.
   */
  router.post('/:pluginId/disable', async (req, res) => {
    try {
      const pluginId = routePluginId(req.params.pluginId)
      const cascade = (req.body as { cascade?: unknown } | undefined)?.cascade === true
      const plugin = cloudMode
        ? (await managePrimary(pluginId, 'disable', cascade ? { cascade: true } : undefined)).plugin
        : await deps.disable(pluginId, { cascade })
      if (!plugin) throw new PluginRuntimeRelayError('Primary did not return the disabled Plugin', 502)
      // Off is off: a disabled plugin is not "running stale code".
      if (!cloudMode) clearRestartPending(pluginId)
      publishCloudChange(pluginId, 'disabled')
      res.json({ plugin })
    } catch (error) {
      if (error instanceof PluginDependentsError) {
        res.status(409).json({ error: error.message, code: error.code, dependents: error.dependents })
        return
      }
      // The relayed twin of the same refusal, so a replica's store gets the same body.
      if (error instanceof PluginRuntimeRelayError && error.code === 'has-dependents') {
        res.status(409).json({ error: error.message, code: error.code, dependents: error.dependents ?? [] })
        return
      }
      const message = error instanceof Error ? error.message : String(error)
      const status = error instanceof PluginRuntimeRelayError
        ? error.status
        : message.includes('not discovered') ? 404 : 400
      res.status(status).json({ error: message })
    }
  })

  /**
   * The two linked-checkout actions.
   *
   *   POST /:pluginId/linked/check  → { behind, ahead, dirty, sha, branch, fetched, reason? }
   *   POST /:pluginId/linked/update → { sha, fromSha, updated, reloaded[], skipped[] }
   *
   * 404 when the plugin is not a linked checkout, so a caller can never be told "up to
   * date" about a directory nobody links to. 409 `dirty` / `diverged` are refusals the
   * store renders as a sentence, never as a crash: neither one touches the work tree.
   *
   * Cloud mode answers 501 with CLOUD_LINKED_NOTE (see its comment).
   *
   * Both write the update-status cache when one is injected, so the chip the store
   * renders from `/api/plugin-updates` flips with the action instead of ten minutes later,
   * and both are bounded: a check past 8 s answers 200 with `fetched: false`, an update
   * past 60 s answers 504. Old response fields are all kept; `state` and `checkedAt` ride
   * alongside them.
   */

  /** A refusal from linked-checkout, recognised without importing it (git stays lazy). */
  const linkedRefusal = (error: unknown): { code: 'dirty' | 'diverged'; message: string } | null => {
    if (!(error instanceof Error) || error.name !== 'LinkedCheckoutError') return null
    const code = (error as { code?: unknown }).code
    return code === 'dirty' || code === 'diverged' ? { code, message: error.message } : null
  }

  router.post('/:pluginId/linked/check', async (req, res) => {
    try {
      const pluginId = routePluginId(req.params.pluginId)
      if (cloudMode) {
        res.status(501).json({ error: CLOUD_LINKED_NOTE })
        return
      }
      const info = await detectLinked(pluginId)
      if (!info) {
        res.status(404).json({ error: `Plugin "${pluginId}" is not a linked checkout` })
        return
      }
      // A fetch nobody is watching: no prompt, no askpass window, ssh in batch mode. On
      // timeout the counts are unknown, and `fetched: false` says so rather than hanging.
      const status: LinkedCheckoutStatus = await withDeadline(
        linked.check(info, { env: fetchEnv() }),
        ROW_CHECK_DEADLINE_MS,
        () => ({ behind: null, ahead: null, dirty: info.dirty, sha: info.sha, branch: info.branch, fetched: false, reason: ROW_TIMEOUT_REASON }),
      )
      // The person asked about this checkout now: the registry's copy of it may be old.
      linkedListing.invalidate()
      if (!cache) {
        res.json(status)
        return
      }
      const row = cache.recordCheck(await linkedRowKeyOf(info), { kind: 'linked', status })
      res.json({ ...status, state: row.state, checkedAt: row.checkedAt })
    } catch (error) {
      res.status(errorStatus(error)).json({ error: error instanceof Error ? error.message : String(error) })
    }
  })

  router.post('/:pluginId/linked/update', async (req, res) => {
    try {
      const pluginId = routePluginId(req.params.pluginId)
      if (cloudMode) {
        res.status(501).json({ error: CLOUD_LINKED_NOTE })
        return
      }
      const info = await detectLinked(pluginId)
      if (!info) {
        res.status(404).json({ error: `Plugin "${pluginId}" is not a linked checkout` })
        return
      }
      const rowKey = await linkedRowKeyOf(info)
      cache?.setBusy(rowKey, true)
      let result: LinkedUpdateResult
      try {
        const TIMED_OUT = Symbol('timeout')
        const outcome = await withDeadline<LinkedUpdateResult | typeof TIMED_OUT>(linked.update(info), updateDeadlineMs, () => TIMED_OUT)
        if (outcome === TIMED_OUT) {
          // The row reports this itself; no incident card for a slow remote (N3-1).
          markHandledFailure(res).status(504).json({ error: UPDATE_TIMEOUT_MESSAGE })
          return
        }
        result = outcome
      } catch (error) {
        const refusal = linkedRefusal(error)
        if (refusal) {
          // The server just saw the tree: the row says dirty / diverged until the next snapshot.
          cache?.recordRefusal(rowKey, refusal.code)
          res.status(409).json({ error: refusal.message, code: refusal.code })
          return
        }
        throw error
      } finally {
        cache?.setBusy(rowKey, false)
        // Pulled, refused or timed out: git saw the tree, so the registry's copy may be old.
        linkedListing.invalidate()
      }
      // The whole checkout moved, so every plugin sharing the rowKey is current at `sha`.
      const row = cache?.recordUpdated(rowKey, result.sha)

      // One checkout can hold several plugins, and after a pull they all run stale code.
      // Only plugins that are ON get reloaded: `reload` writes `enabled: true`, so
      // reloading an off plugin would turn it on behind the user's back. The rest are
      // named in `skipped` rather than silently left out.
      const live = new Map(deps.list().map((plugin) => [plugin.id, plugin.state]))
      // The rescan the pull started names the siblings, so one scan serves both.
      const siblings = [...(await linkedListing.refresh().then((listing) => listing.found).catch(() => new Map<string, LinkedCheckoutInfo>()))]
        .filter(([id, sibling]) => id !== pluginId && sibling.checkout === info.checkout && live.has(id))
        .map(([id]) => id)
        .sort()
      const reloaded: string[] = []
      const skipped: string[] = []
      const failed: Array<{ id: string; error: string }> = []
      if (deps.reloadMany) {
        const targets = [pluginId, ...siblings];
        markRestartPending(targets.filter(id => live.get(id) === 'active'));
        try {
          const operation = deps.reloadMany(targets).then(outcome => {
            for (const id of [...outcome.reloaded, ...outcome.skipped]) clearRestartPending(id);
            return outcome;
          });
          const outcome = await withDeadline(operation, updateDeadlineMs, () => { throw new Error('Plugin reload is still running; its status will update when it finishes'); });
          reloaded.push(...outcome.reloaded);
          skipped.push(...outcome.skipped);
        } catch (error) {
          failed.push(...targets.filter(id => live.get(id) === 'active').map(id => ({ id, error: error instanceof Error ? error.message : String(error) })));
        }
      } else for (const id of [pluginId, ...siblings]) {
        const state = live.get(id)
        if (state !== 'active' && state !== 'activating') {
          skipped.push(id)
          continue
        }
        try {
          await deps.reload(id)
          reloaded.push(id)
        } catch (error) {
          failed.push({ id, error: error instanceof Error ? error.message : String(error) })
        }
      }
      if (reloaded.length > 0) publishCloudChange(pluginId, 'reloaded')
      res.json({
        ...result,
        reloaded,
        ...(skipped.length ? { skipped } : {}),
        ...(failed.length ? { failed } : {}),
        ...(row ? { state: row.state, checkedAt: row.checkedAt } : {}),
      })
    } catch (error) {
      if (error instanceof PluginRuntimeRelayError) {
        res.status(error.status).json({ error: error.message })
        return
      }
      // A git failure: one scrubbed sentence for the row (no path, no host, no `fatal:`),
      // the cause for the client's own copy, and the raw masked text for Details.
      const raw = maskCredentials(error instanceof Error ? error.message : String(error))
      const { cause, sentence } = describeGitFailure(raw)
      // Expected and already reported on the row: honest 502, but no red card (N3-1).
      markHandledFailure(res).status(502).json({ error: sentence, cause, detail: raw })
    }
  })

  router.post('/:pluginId/clear-quarantine', async (req, res) => {
    try {
      const pluginId = routePluginId(req.params.pluginId)
      if (cloudMode) await managePrimary(pluginId, 'clear-quarantine')
      else await deps.clearQuarantine(pluginId)
      publishCloudChange(pluginId, 'quarantine-cleared')
      res.json({ ok: true })
    } catch (error) {
      res.status(errorStatus(error)).json({ error: error instanceof Error ? error.message : String(error) })
    }
  })

  return router
}
