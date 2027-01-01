/**
 * Config routes — read/write application configuration.
 */
import { endForGoneClient } from '../client-gone.js'
import { experimentalConfigView, writeTestExperimental } from '../../core/experimental-prefs.js'
import { effectiveExperimentalFlags, validExperimentalFlags } from '../../core/experimental.js'

import { Router, type Request, type Response, type NextFunction } from 'express'
import path from 'node:path'
import { getConfig, updateConfig } from '../../core/config-manager.js'
import { sharedHostsNow } from '../../core/hosts/shared-host.js'
import { WALNUT_INSTALL_DIR } from '../../constants.js'
import { notesRoot } from '../../core/notes/note-paths.js'
import { isCompanion, isFollower, isHostReplicaProgram, placement, role } from '../../core/server-role.js'
import { serverFacts } from '../server-facts.js'
import { serverMachineFact } from '../server-machine.js'
import { refuseSettingsWriteHere } from '../../core/settings-writes.js'
import { VALID_PRIORITIES } from '../../core/types.js'
import { log } from '../../logging/index.js'
import { buildProviderMap, resolveProvider, type ProviderConfig } from '../../model/providers/index.js'
import { autoDetectApiKey, resolveProviderSecrets } from '../../model/providers/secret.js'
import { getModelsForProvider } from '../../model/providers/model-catalog.js'
import { KNOWN_PROVIDERS, DEFAULT_BASE_URLS } from '../../model/providers/defaults.js'
import type { ModelEntry } from '../../model/providers/types.js'
import { pickTestModel } from '../../model/providers/test-model.js'
import { callerSidOrOutside } from './changed-by.js'
import { isPersonAtThisMachine } from './expose.js'
import { isPersonAtLeaderMachine } from '../middleware/this-machine.js'

export const configRouter = Router()

/**
 * Whether the built web app is still on disk where this server serves it from.
 * Registered by the server (which owns the resolved static dir) so /api/config
 * can report it: a deploy boots from a staged copy under TMPDIR, and that copy
 * has been deleted under a live server before (2026-09-02) — the API stayed
 * green while every asset 404ed. Undefined in dev / when static serving is off.
 */
export interface WebAssetsReport {
  staticDir: string
  ok: boolean
  mirrorDir?: string
  mirrorReady?: boolean
  /** Hash of the entry bundle this process serves (`assets/index-<hash>.js`); null when unknown. */
  bundle?: string | null
}

let staticRootReporter: (() => WebAssetsReport) | null = null

export function setStaticRootReporter(fn: () => WebAssetsReport): void {
  staticRootReporter = fn
}

/** The same answer /api/config reports as `webAssets`; null when nothing is served. */
export function getWebAssetsReport(): WebAssetsReport | null {
  return staticRootReporter?.() ?? null
}

// The client view of the config lives in core (core/config-broadcast.ts), so
// every config:changed broadcast carries the same view this route answers with.
// Every secret in it is masked, on every machine: any paired device can read this
// route, and any agent that reads it keeps the answer in its transcript, which is
// stored, indexed and searched.
import { configForClients, emitConfigChanged } from '../../core/config-broadcast.js'
import { MaskedValueError, hasMask, maskSecretTail, maskUrlSecrets, mayShowTail, restoreMaskedSecrets } from '../../core/config-secret-shape.js'
import { CONFIG_MERGE_HEADER, writeConfigSection } from '../../core/config-section-write.js'
import { storedBackupLike } from '../../core/backup/destination.js'
import { backupEncrypted } from '../../core/backup/repo-mode.js'
import type { BackupConfig } from '../../core/backup/types.js'
import { getSelfRepairStatus } from '../../core/self-repair/walnut-source.js'
import { getBuildInfo } from '../../lib/build-info.js'
import { buildWithWebCommit } from '../web-swap-marker.js'
import { selfMoveSwitch } from '../self-move-switch.js'
import { permissionsApplicable } from '../../core/permissions/applicable.js'
import { ownPlatform } from '../../core/own-machine.js'
import { withoutCloudBoxHost } from '../../core/hosts/cloud-box-host.js'
import { walnutRequestTagHeaders } from '../../core/sessions/request-tag.js'
import { keepFoundHostScan } from '../../core/hosts/found-hosts.js'
import { processMemoryMb } from '../../core/observability/memory-ledger.js'
import { WEB_SEND_CAPABILITIES } from '../../core/org/box-ref.js'

// GET /api/config
configRouter.get('/', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    // A host replica with no copy of the Mac's config reads the defaults: it says so
    // (`configCopied: false`), so a settings view never shows them as the user's.
    // Not a 503: this route also carries the page's role, placement and build, the
    // replica's first answer at boot.
    const configCopied = isHostReplicaProgram()
      ? (await (await import('../../core/replication/kinds/config.js')).readConfigCopy()) !== null
      : undefined
    const config = await getConfig()
    // Include env var bearer token hint so the UI can show it without a test call
    const envBearerToken = process.env.AWS_BEARER_TOKEN_BEDROCK
    // Only show env hint if no token is configured in either legacy or new-style config
    const hasConfigToken = !!(config.provider?.bedrock_bearer_token || config.providers?.bedrock?.bearer_token)
    const envTokenHint = !hasConfigToken && envBearerToken
      ? maskSecretTail(envBearerToken)
      : undefined
    // installDir: Walnut's own source checkout (null on npm installs / cloud
    // bundles) — drives the "Fix Walnut" quick-start button. A replica's own
    // paths are not the Mac's, so a local path would be wrong there.
    // notesDir: the vault root — cwd for "Start Claude Code session" launched
    // from the /notes page. Local-only for the same reason as installDir.
    // processNice: >0 means the server inherited a positive nice (launched from
    // a niced shell) and will be scheduler-starved under load — surfaced so
    // fix-walnut / bug reports can spot it without shell access.
    let processNice = 0
    try { processNice = (await import('node:os')).getPriority() } catch { /* diagnostics only */ }
    // memory: same purpose as processNice — a diagnostic a bug report can carry
    // without shell access. Unbounded whole-file JSONL reads drove RSS to ~3 GB
    // within minutes and ended in V8 OOM aborts; those reads are gone, but the
    // symptom was invisible from the UI, so the number is now always available.
    // uptimeSec is the denominator that makes it meaningful (2 GB after a week is
    // ordinary; 2 GB after five minutes is the bug).
    const { rssMb, heapUsedMb, heapTotalMb, externalMb } = processMemoryMb()
    const memory = { rssMb, heapUsedMb, heapTotalMb, externalMb, uptimeSec: Math.round(process.uptime()) }
    // canRevealLocalFiles: whether POST /api/files/reveal can hand a path to the
    // desktop (`open`): the Mac's console only, never a replica (its desktop is not
    // the person's). The UI hides
    // its "Reveal in Finder / Open in default app" items when false instead of
    // offering menu entries that always 400.
    const canRevealLocalFiles = role() === 'leader' && process.platform === 'darwin'
    // macAccess: whether /api/permissions has a report here (a Mac console). Settings
    // lists its macOS Access pane only then, never as an entry that opens nothing.
    const macAccess = permissionsApplicable()
    // platform: the platform of the machine this server's data calls its own (`__local__`: the
    // leader's, on a follower too), so the console names it as it is ("This Mac", "This computer":
    // core/own-machine.ts ownPlatform, web/src/utils/host-display-label.ts).
    // remoteIdUniquenessGaps: non-empty means a sync plugin's remote-id UNIQUE
    // index could NOT be opened because the tasks table already holds two rows
    // owning one remote id. That is the task-forking bug's footprint, and the
    // constraint is the guarantee against it — so a degraded state is reported
    // here rather than being silently tolerated. Empty = enforced by the DB.
    let remoteIdUniquenessGaps: ReadonlyArray<{ source: string; path: string; groups: number }> = []
    try {
      const { getExtIndexUniquenessGaps } = await import('../../core/task-db.js')
      remoteIdUniquenessGaps = getExtIndexUniquenessGaps()
    } catch { /* diagnostics only */ }
    // webAssets: reported only when this process serves them (production), so a
    // client or monitor can tell "the app is broken" from "the app is slow".
    const webAssets = staticRootReporter?.() ?? null
    // selfRepair: whether an error notification's "Ask AI to fix" can start a
    // session here, and in which source tree. Unlike installDir it stays
    // available on an npm install (the first repair clones upstream); false only
    // on a replica, without git, or when the clone path is taken by something
    // else. Best-effort: a failed probe must not take /api/config down with it.
    let selfRepair: Awaited<ReturnType<typeof getSelfRepairStatus>> | null = null
    try { selfRepair = await getSelfRepairStatus() } catch { /* diagnostics only */ }
    // build: which commit this server was built from (package.json alone cannot
    // tell a source checkout of main from the last npm release).
    // build.webCommit: the commit of the web app it serves, newer than build.commit after a deploy
    // that swapped only the web app under this server (web-swap-marker.ts).
    const buildInfo = getBuildInfo()
    const build = await buildWithWebCommit(buildInfo, webAssets?.staticDir)
    // The injected cloud box row is not a Settings host (nothing to edit, and a
    // save must never write it back): Settings sees config.yaml's hosts only.
    const hosts = withoutCloudBoxHost(config.hosts)
    // Other people's machines as they count, not as they were written: under each of their names (core/hosts/shared-host.ts).
    const shared = await sharedHostsNow()
    const shown = hosts === config.hosts && !shared ? config : { ...config, hosts, ...(shared ? { shared_hosts: shared } : {}) }
    // The client view (core/config-broadcast.ts), the same every config:changed
    // carries: every secret masked, on every machine.
    // A host replica (WP7): the Mac's name for this host, the `host` of the sessions
    // that run here, so the console tells a session here from one on the Mac. Absent
    // everywhere else (the Mac, the companion): their answer is unchanged.
    const replicaHostKey = role() === 'replica' && placement() === 'host' ? (process.env.WALNUT_HOST_KEY ?? '').trim() : ''
    // `config.experimental` is what is STORED (the choices a person made; Settings reads and writes
    // it back, so "Every experiment on" stays one switch). `experimentalEffective` is what is IN
    // FORCE, every registered switch resolved the way /api/v1/config reads it (2026-12-08: an audit
    // read the stored map, saw no sign of a switch that was on, and told the user it was off).
    const view = experimentalConfigView(shown)
    res.json({ config: configForClients(view), experimentalEffective: effectiveExperimentalFlags(view.experimental), ...(configCopied === undefined ? {} : { configCopied }), envTokenHint, installDir: isFollower() ? null : WALNUT_INSTALL_DIR, notesDir: isFollower() ? null : notesRoot(), processNice, memory, loginSession: (await import('../../core/login-session.js')).loginSessionState(), canRevealLocalFiles, macAccess, platform: ownPlatform(), remoteIdUniquenessGaps, cloud: isCompanion(), ...serverFacts(), ...(await serverMachineFact(_req, config as never)), configWrites: 'merge', sendCapabilities: WEB_SEND_CAPABILITIES, webAssets, selfMove: await selfMoveSwitch(), selfRepair, build, ...(replicaHostKey ? { replica: { hostKey: replicaHostKey } } : {}) })
  } catch (err) {
    next(err)
  }
})

// POST /api/config/test-connection — test Bedrock connection with any auth method
configRouter.post('/test-connection', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { bedrock_region, bedrock_profile, bedrock_credential_export } = req.body
    if (!isRegion(bedrock_region)) { res.json({ ok: false, error: NOT_A_REGION }); return }
    const config = await getConfig()
    // The form holds masks for what is saved: each is tested as the value it stands for.
    const saved = config.providers?.bedrock
    const { bedrock_bearer_token, bedrock_access_key, bedrock_secret_key } = restoreMaskedSecrets({
      bedrock_bearer_token: req.body.bedrock_bearer_token,
      bedrock_access_key: req.body.bedrock_access_key,
      bedrock_secret_key: req.body.bedrock_secret_key,
    }, {
      bedrock_bearer_token: saved?.bearer_token ?? config.provider?.bedrock_bearer_token,
      bedrock_access_key: saved?.aws_access_key_id,
      bedrock_secret_key: saved?.aws_secret_access_key,
    })
    const region = bedrock_region || config.provider?.bedrock_region || config.providers?.bedrock?.region || 'us-west-2'

    const { default: AnthropicBedrock } = await import('@anthropic-ai/bedrock-sdk')
    let client: InstanceType<typeof AnthropicBedrock>
    let authMethod = 'auto'

    // Priority: explicit request params → config → env → auto-detect
    const token = bedrock_bearer_token
      || config.provider?.bedrock_bearer_token
      || config.providers?.bedrock?.bearer_token
      || process.env.AWS_BEARER_TOKEN_BEDROCK
    const accessKey = bedrock_access_key || config.providers?.bedrock?.aws_access_key_id
    const secretKey = bedrock_secret_key || config.providers?.bedrock?.aws_secret_access_key
    const profile = bedrock_profile || config.providers?.bedrock?.aws_profile
    const credentialExport = bedrock_credential_export || config.providers?.bedrock?.aws_credential_export

    if (bedrock_credential_export || (!bedrock_bearer_token && !bedrock_access_key && !bedrock_profile && credentialExport)) {
      // Credential-process command → temp creds
      const { runCredentialProcess } = await import('../../core/aws-credential-process.js')
      const creds = await runCredentialProcess(credentialExport)
      client = new AnthropicBedrock({
        awsRegion: region,
        awsAccessKey: creds.accessKeyId,
        awsSecretKey: creds.secretAccessKey,
        ...(creds.sessionToken && { awsSessionToken: creds.sessionToken }),
      } as unknown as ConstructorParameters<typeof AnthropicBedrock>[0])
      authMethod = 'credential_process'
    } else if (bedrock_bearer_token || (!bedrock_access_key && !bedrock_profile && token)) {
      // Bearer token auth
      client = new AnthropicBedrock({
        awsRegion: region,
        skipAuth: true,
        authToken: token,
      } as unknown as ConstructorParameters<typeof AnthropicBedrock>[0])
      authMethod = 'bearer_token'
    } else if (bedrock_access_key && bedrock_secret_key) {
      // Explicit access keys from request
      client = new AnthropicBedrock({ awsRegion: region, awsAccessKey: bedrock_access_key, awsSecretKey: bedrock_secret_key })
      authMethod = 'access_keys'
    } else if (accessKey && secretKey) {
      // Access keys from config
      client = new AnthropicBedrock({ awsRegion: region, awsAccessKey: accessKey, awsSecretKey: secretKey })
      authMethod = 'access_keys'
    } else if (bedrock_profile || profile) {
      // AWS profile
      const profileName = bedrock_profile || profile
      client = new AnthropicBedrock({
        awsRegion: region,
        providerChainResolver: () =>
          import('@aws-sdk/credential-providers').then(({ fromNodeProviderChain }) =>
            fromNodeProviderChain({ profile: profileName }),
          ),
      } as unknown as ConstructorParameters<typeof AnthropicBedrock>[0])
      authMethod = 'profile'
    } else {
      // Auto-detect (default credential chain)
      client = new AnthropicBedrock({ awsRegion: region })
      authMethod = 'auto'
    }

    const start = Date.now()
    await client.messages.create({
      model: 'global.anthropic.claude-haiku-5-5',
      max_tokens: 1,
      messages: [{ role: 'user', content: 'hi' }],
    }, { headers: walnutRequestTagHeaders(config) })
    const latencyMs = Date.now() - start

    res.json({ ok: true, latencyMs, authMethod })
  } catch (err) {
    log.web.warn('test-connection failed', { error: (err as Error).message })
    res.json({ ok: false, error: (err as Error).message })
  }
})

// GET /api/config/aws-profiles — list AWS profiles from ~/.aws/config + ~/.aws/credentials
configRouter.get('/aws-profiles', async (_req: Request, res: Response) => {
  try {
    const { readFileSync, existsSync } = await import('fs')
    const { homedir } = await import('os')
    const { join } = await import('path')
    const home = homedir()
    const profiles = new Set<string>()

    // Parse profile names from INI-style files
    const parseProfiles = (filePath: string, configStyle: boolean) => {
      if (!existsSync(filePath)) return
      const content = readFileSync(filePath, 'utf-8')
      for (const line of content.split('\n')) {
        const trimmed = line.trim()
        if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) continue
        let name = trimmed.slice(1, -1).trim()
        // ~/.aws/config uses [profile foo], ~/.aws/credentials uses [foo]
        if (configStyle && name.startsWith('profile ')) name = name.slice(8).trim()
        if (name === 'default' || name.length > 0) profiles.add(name)
      }
    }

    parseProfiles(join(home, '.aws', 'credentials'), false)
    parseProfiles(join(home, '.aws', 'config'), true)

    res.json({ profiles: [...profiles].sort() })
  } catch {
    res.json({ profiles: [] })
  }
})

// GET /api/config/credential-trace — step-by-step Bedrock credential resolution.
// Shows every layer the resolver reads (Walnut config vs Claude Code settings vs
// shell env vs ~/.aws), what it looked for, and which layer won. `?verify=1`
// additionally exercises the winning credential with STS GetCallerIdentity so
// an expired ~/.aws cache can't masquerade as "ready" (secrets never leave the
// box — trace values are masked, verify returns only the ARN/account/expiry).
configRouter.get('/credential-trace', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const config = await getConfig()
    const {
      traceCredentialResolution, resolveCredentials,
      readClaudeSettingsEnv, readClaudeCredentialExport,
    } = await import('../../core/credential-resolver.js')
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const home = os.homedir()
    const exists = (p: string) => { try { return fs.existsSync(p) } catch { return false } }

    const trace = traceCredentialResolution({
      config,
      claudeEnv: readClaudeSettingsEnv(),
      processEnv: process.env,
      awsFiles: {
        credentials: exists(path.join(home, '.aws', 'credentials')),
        config: exists(path.join(home, '.aws', 'config')),
      },
      claudeCredentialExport: readClaudeCredentialExport(),
    })

    if (req.query.verify === '1') {
      const { verifyResolvedCredential } = await import('../../core/credential-verify.js')
      const verify = await verifyResolvedCredential(resolveCredentials(config))
      res.json({ trace, verify })
      return
    }
    res.json({ trace })
  } catch (err) {
    next(err)
  }
})

/** Cached Ollama model list — refreshed at most once per 30s. */
let _ollamaCache: { models: ModelEntry[]; ts: number } = { models: [], ts: 0 }
// 30s balances model freshness after `ollama pull` vs avoiding repeated /api/tags I/O on every settings page load.
const OLLAMA_CACHE_TTL = 30_000

/** Fetch installed models from a running Ollama server. Cached for 30s. Returns [] on any error. */
async function fetchOllamaModels(baseUrl?: string): Promise<ModelEntry[]> {
  if (Date.now() - _ollamaCache.ts < OLLAMA_CACHE_TTL) return _ollamaCache.models
  const url = (baseUrl ?? DEFAULT_BASE_URLS['ollama'] ?? 'http://localhost:11434') + '/api/tags'
  try {
    const resp = await fetch(url, { signal: AbortSignal.timeout(2000) })
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
    const data = await resp.json() as { models?: { name: string; size?: number; modified_at?: string }[] }
    if (!Array.isArray(data.models)) throw new Error('Unexpected response: models is not an array')
    const models = data.models.map(m => ({
      id: m.name,
      provider: 'ollama' as const,
      label: m.name,
    }))
    _ollamaCache = { models, ts: Date.now() }
    return models
  } catch (err) {
    log.web.warn('fetchOllamaModels failed', { url, error: (err as Error).message })
    _ollamaCache = { models: [], ts: Date.now() }
    return []
  }
}

/**
 * Build the providers status payload (shared by GET /api/config/providers and
 * the /api/v1 read — v1 strips `key_hint` before serving).
 */
export async function buildProvidersPayload(): Promise<{
  providers: Record<string, {
    api: string
    base_url?: string
    status: 'ready' | 'no_key' | 'not_implemented'
    key_hint?: string
    auto_detected: boolean
    models: ModelEntry[]
    credential_source?: string
    credential_detail?: string
  }>
}> {
    const config = await getConfig()
    const merged = buildProviderMap(config.providers)

    // Determine which providers are auto-detected vs explicit
    const explicitNames = new Set(Object.keys(config.providers ?? {}))

    const providers: Record<string, {
      api: string
      base_url?: string
      status: 'ready' | 'no_key' | 'not_implemented'
      key_hint?: string  // last 4 chars of resolved key
      auto_detected: boolean
      models: import('../../model/providers/types.js').ModelEntry[]
      credential_source?: string  // bedrock: 'bearer_token' | 'api_key' | 'aws_credentials_file'
      credential_detail?: string  // claude-cli: how the CLI signs in, e.g. "Bedrock (us-west-2)"
    }> = {}

    for (const [name, prov] of Object.entries(merged)) {
      // Ollama models are runtime-discovered from /api/tags (empty code catalog).
      // Merge dynamic results with user config overrides.
      if (prov.api === 'ollama') {
        const dynamicModels = await fetchOllamaModels(prov.base_url)
        const isReachable = dynamicModels.length > 0
        // Dynamic models as base, user config overrides on top (same-ID wins)
        const userOverrides = prov.models ?? []
        const ollamaModels: ModelEntry[] = [...dynamicModels]
        for (const override of userOverrides) {
          const idx = ollamaModels.findIndex(m => m.id === override.id)
          if (idx >= 0) ollamaModels[idx] = { ...ollamaModels[idx], ...override }
          else ollamaModels.push({ ...override, provider: 'ollama' })
        }
        providers[name] = {
          api: prov.api,
          base_url: prov.base_url && maskUrlSecrets(prov.base_url),
          status: isReachable ? 'ready' : 'no_key',
          auto_detected: !explicitNames.has(name),
          models: ollamaModels,
        }
        continue
      }

      // claude-cli is keyless: "ready" means the local CLI is installed. Its login
      // (Bedrock, subscription, a key) is the CLI's own; we only name the mode.
      if (prov.api === 'claude-cli') {
        const { detectClaudeCliAsync } = await import('../../core/claude-cli-detect.js')
        const caps = await detectClaudeCliAsync()
        providers[name] = {
          api: prov.api,
          base_url: prov.base_url && maskUrlSecrets(prov.base_url),
          status: caps.installed ? 'ready' : 'no_key',
          auto_detected: !explicitNames.has(name),
          models: getModelsForProvider(name, prov.models),
          credential_source: caps.installed ? `cli_${caps.auth.mode}` : 'cli_not_installed',
          credential_detail: caps.installed ? caps.auth.label : undefined,
        }
        continue
      }

      // Try to resolve the key from env
      const envKey = autoDetectApiKey(name)
      let hasKey = !!(prov.api_key || prov.bearer_token || envKey
        || prov.aws_access_key_id || prov.aws_profile || prov.aws_credential_export)

      // For Bedrock: check the full AWS credential chain when no explicit key is found
      let awsCredentialSource: 'env' | 'credentials_file' | 'config_file' | undefined
      if (prov.api === 'bedrock' && !hasKey) {
        // AWS_ACCESS_KEY_ID env var (standard AWS SDK credential chain)
        if (process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY) {
          awsCredentialSource = 'env'
          hasKey = true
        }
        if (!hasKey) {
          try {
            const { existsSync } = await import('fs')
            const { homedir } = await import('os')
            const home = homedir()
            if (existsSync(`${home}/.aws/credentials`)) {
              awsCredentialSource = 'credentials_file'
              hasKey = true
            } else if (existsSync(`${home}/.aws/config`)) {
              // May contain SSO profiles or credential_process
              awsCredentialSource = 'config_file'
              hasKey = true
            }
          } catch { /* ignore */ }
        }
      }

      // Must match adapter implementations in registry.ts getOrCreateAdapter()
      const implemented = prov.api === 'bedrock' || prov.api === 'anthropic-messages'
        || prov.api === 'openai-chat' || prov.api === 'google-generative-ai'

      // Mask key: show last 4 chars
      const rawKey = prov.api_key || prov.bearer_token || envKey
      const keyHint = rawKey && mayShowTail(rawKey) ? `...${rawKey.slice(-4)}` : undefined

      // Build credential source label for Bedrock
      let credentialSource: string | undefined
      if (prov.api === 'bedrock' && hasKey) {
        if (prov.bearer_token) credentialSource = 'bearer_token'
        else if (prov.aws_access_key_id) credentialSource = 'access_keys'
        else if (prov.aws_profile) credentialSource = 'profile'
        else if (prov.aws_credential_export) credentialSource = 'credential_process'
        else if (envKey) credentialSource = 'env_api_key'
        else if (prov.api_key) credentialSource = 'api_key'
        else if (awsCredentialSource) credentialSource = `aws_${awsCredentialSource}`
      }

      providers[name] = {
        api: prov.api,
        base_url: prov.base_url && maskUrlSecrets(prov.base_url),
        status: !implemented ? 'not_implemented' : hasKey ? 'ready' : 'no_key',
        key_hint: keyHint,
        auto_detected: !explicitNames.has(name),
        models: getModelsForProvider(name, prov.models),
        ...(credentialSource && { credential_source: credentialSource }),
      }
    }

    // Include catalog-only providers not in merged map so UI shows all known providers
    for (const name of Object.keys(KNOWN_PROVIDERS)) {
      if (!providers[name]) {
        const template = KNOWN_PROVIDERS[name]
        // claude-cli is keyless: the installed binary is the credential.
        if (template.api === 'claude-cli') {
          const { detectClaudeCliAsync } = await import('../../core/claude-cli-detect.js')
          const caps = await detectClaudeCliAsync()
          providers[name] = {
            api: template.api,
            status: caps.installed ? 'ready' : 'no_key',
            auto_detected: false,
            models: getModelsForProvider(name),
            credential_source: caps.installed ? `cli_${caps.auth.mode}` : 'cli_not_installed',
            credential_detail: caps.installed ? caps.auth.label : undefined,
          }
          continue
        }
        providers[name] = {
          api: template.api,
          base_url: template.base_url,
          status: 'no_key',
          auto_detected: false,
          models: getModelsForProvider(name),
        }
      }
    }

    return { providers }
}

// GET /api/config/providers — list all providers with status
configRouter.get('/providers', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await buildProvidersPayload())
  } catch (err) {
    next(err)
  }
})

/** A Bedrock region is part of the host its calls go to, so only a region's own characters may name one. */
const isRegion = (v: unknown): boolean => v === undefined || (typeof v === 'string' && /^[a-z0-9-]*$/.test(v))
const NOT_A_REGION = 'That is not an AWS region. It looks like us-west-2.'

/** Where a provider's calls go: its own address, else its protocol's. */
const addressOf = (p: ProviderConfig): string => `${p.api} ${(p.base_url ?? DEFAULT_BASE_URLS[p.api] ?? '').replace(/\/+$/, '')}`

/** Environment variables the Anthropic SDK sends by itself, whatever key the config names (the other adapters always pass a key). */
const ANTHROPIC_SDK_READS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']

/** Whether every credential a call with `p` would carry is written out in it: no mask, no reference, none found in the environment. */
function bringsItsOwnKey(p: ProviderConfig, name: string): boolean {
  if (hasMask(p) || p.api === 'bedrock') return false
  if (p.api === 'anthropic-messages' && ANTHROPIC_SDK_READS.some((v) => process.env[v])) return false
  const used = resolveProviderSecrets(p, name)
  return (used.api_key || '') === (p.api_key || '') && (used.bearer_token || '') === (p.bearer_token || '')
}

// POST /api/config/test-provider — test a specific provider connection
const TEST_PROVIDER_TIMEOUT_MS = 180_000
configRouter.post('/test-provider', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { provider_name, provider_config, model } = req.body as {
      provider_name: string
      provider_config?: ProviderConfig
      model?: string
    }

    if (!provider_name) {
      res.status(400).json({ ok: false, error: 'provider_name is required' })
      return
    }

    // Build the full provider map, overlay test config if provided
    const config = await getConfig()
    const providers = buildProviderMap(config.providers)
    if (provider_config) {
      if (!isRegion(provider_config.region)) { res.json({ ok: false, error: NOT_A_REGION }); return }
      const saved = config.providers?.[provider_name]
      // A key this server holds (saved, in a file or in the environment) is sent only where it is
      // used now; another address a caller names gets only the key typed for it.
      if (addressOf(provider_config) !== addressOf(providers[provider_name] ?? { api: provider_config.api }) && !bringsItsOwnKey(provider_config, provider_name)) {
        res.json({ ok: false, error: 'The saved key belongs to another address. Type the key for this one.' })
        return
      }
      providers[provider_name] = restoreMaskedSecrets(provider_config, saved, `providers.${provider_name}`)
    }

    if (!providers[provider_name]) {
      res.json({ ok: false, error: `Provider "${provider_name}" not found` })
      return
    }

    const { adapter, config: resolvedConfig } = resolveProvider(provider_name, providers)

    // A cheap fixed model for a cloud catalog; the configured (or first listed)
    // model for a server the user hosts (src/model/providers/test-model.ts).
    const pick = await pickTestModel({ providerName: provider_name, prov: resolvedConfig, agent: config.agent, requested: model })
    if (!pick.ok) {
      res.json({ ok: false, error: pick.error })
      return
    }

    const start = Date.now()
    // A local model server may load the model from disk first (tens of seconds
    // for a 30B model), so the deadline is generous. The race holds it even for an
    // adapter that takes no signal; a client that went away stops the call.
    const abort = new AbortController()
    const onClose = () => abort.abort()
    res.on('close', onClose)
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<{ aborted: true }>((resolve) => {
      timer = setTimeout(() => { abort.abort(); resolve({ aborted: true }) }, TEST_PROVIDER_TIMEOUT_MS)
    })
    const result = await Promise.race([
      adapter.sendMessage({
        providerConfig: resolvedConfig,
        model: pick.model,
        maxTokens: 1,
        system: 'Respond with OK.',
        messages: [{ role: 'user', content: 'test' }],
        signal: abort.signal,
      }),
      deadline,
    ]).finally(() => { clearTimeout(timer); res.off('close', onClose) })
    const latencyMs = Date.now() - start
    if (res.writableEnded || res.destroyed) return endForGoneClient(res)
    if ((result as { aborted?: boolean }).aborted) {
      res.json({ ok: false, error: `No answer from ${pick.model} within ${Math.round(TEST_PROVIDER_TIMEOUT_MS / 1000)} s.`, model: pick.model })
      return
    }

    res.json({ ok: true, latencyMs, model: pick.model })
  } catch (err) {
    log.web.warn('test-provider failed', { error: (err as Error).message })
    res.json({ ok: false, error: (err as Error).message })
  }
})

// PUT /api/config
/** The words of plugins/backend-elsewhere.ts credentialsNotSentWords for one save (none with nothing placed). */
async function credentialNotices(before: Awaited<ReturnType<typeof getConfig>>, after: Awaited<ReturnType<typeof getConfig>>): Promise<string[]> {
  try {
    const [{ credentialsNotSentWords }, { registry }, { getPluginLifecycleRecords }] = await Promise.all([
      import('../../core/plugins/backend-elsewhere.js'), import('../../core/integration-registry.js'), import('../../core/integration-loader.js'),
    ])
    return credentialsNotSentWords(before.plugins as Record<string, unknown> | undefined, after.plugins as Record<string, unknown> | undefined, {
      plugin: (id) => getPluginLifecycleRecords(registry).find((r) => r.id === id)?.name ?? id,
      host: (key) => after.hosts?.[key]?.label?.trim() || key,
    })
  } catch {
    return []
  }
}

/**
 * The stored providers as Settings reads them: a Bedrock token kept in the older
 * `provider.bedrock_bearer_token` is shown in the Bedrock form, and a save writes it (its mask)
 * under `providers.bedrock`.
 */
function storedProvidersLike(config: { provider?: { bedrock_bearer_token?: string }; providers?: Record<string, ProviderConfig> }): Record<string, ProviderConfig> | undefined {
  const older = config.provider?.bedrock_bearer_token
  if (!older || config.providers?.bedrock?.bearer_token) return config.providers
  return { ...config.providers, bedrock: { api: 'bedrock', ...config.providers?.bedrock, bearer_token: older } }
}

configRouter.put('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    // A host replica holds an allowlisted copy of the Mac's config (core/replication/kinds/config.ts):
    // a settings save waits for the Mac, before any mask is paired against that copy.
    refuseSettingsWriteHere('PUT /api/config')
    // A client saves back what it read, and GET masks secrets (core/config-broadcast.ts):
    // every mask in the write becomes the value stored at the same place again, so a
    // round trip never replaces a secret with its mask. Before any check below, which
    // compares sections with what is stored. A mask it cannot pair with one stored value
    // answers 400 naming the field (MaskedValueError), and nothing is written.
    // `push_tokens` is left out first: the push registry is its only writer (below), and
    // a phone may change its row between this client's read and its write.
    const { push_tokens: ignoredPushTokens, ...sent } = req.body ?? {}
    const sections = { wholeSections: wholeSectionsOf(req), mergeEntries: !fromPage(req) }
    const storedConfig = await getConfig()
    // And what the companion reads from the Mac's copy alone.
    refuseSettingsWriteHere('PUT /api/config', { written: sent, stored: storedConfig })
    const body = restoreMaskedSecrets(sent, {
      ...storedConfig,
      ...(sent.backup === undefined ? {} : { backup: storedBackupLike(sent.backup, storedConfig.backup) }),
      ...(sent.providers === undefined ? {} : { providers: storedProvidersLike(storedConfig) }),
    })

    // A flag sent as null is removed, where the write merges (core/config-section-write.ts).
    const flagsSent = body.experimental && typeof body.experimental === 'object' && !Array.isArray(body.experimental) && !sections.wholeSections
      ? Object.fromEntries(Object.entries(body.experimental as Record<string, unknown>).filter(([, v]) => v !== null))
      : body.experimental
    if (body.experimental !== undefined && !validExperimentalFlags(flagsSent)) {
      res.status(400).json({ error: 'experimental must be an object of boolean flags' })
      return
    }
    // When an experiment came on (core/org/holding-ack-switch.ts): a past ISO time, or null to remove it.
    const momentRefused = (await import('../../core/org/holding-ack-switch.js')).clientMomentRefusal(body.experimental_on)
    if (momentRefused) {
      res.status(400).json({ error: momentRefused, field: 'experimental_on' })
      return
    }

    // The only hosts offered their one Walnut service (providers/service-launcher-flag.ts): host keys, [] for none,
    // null to remove the list (every host is offered, but one whose hosts.<name>.service_offer is false).
    const offer: unknown = body.host_service_offer
    if (offer !== undefined && offer !== null && !(Array.isArray(offer) && offer.length <= 200
      && offer.every((k) => typeof k === 'string' && k.length > 0 && k.length <= 200))) {
      res.status(400).json({ error: 'host_service_offer must be a list of host keys', field: 'host_service_offer' })
      return
    }
    // A name that is no host of this Walnut offers nothing, silently: refused with the names it does know.
    if (Array.isArray(offer)) {
      const known = new Set(Object.keys({ ...(storedConfig.hosts ?? {}), ...((body.hosts as Record<string, unknown> | undefined) ?? {}) }))
      const unknown = (offer as string[]).filter((k) => !known.has(k))
      if (unknown.length > 0) {
        res.status(400).json({ error: `host_service_offer names no host: ${unknown.join(', ')} (hosts: ${[...known].join(', ') || 'none'})`, field: 'host_service_offer' })
        return
      }
    }

    if (body.version !== undefined && body.version !== 1) {
      res.status(400).json({ error: 'version must be 1' })
      return
    }
    if (body.defaults !== undefined) {
      if (typeof body.defaults !== 'object' || body.defaults === null) {
        res.status(400).json({ error: 'defaults must be an object' })
        return
      }
      // A key sent as null is removed (core/config-section-write.ts).
      if (body.defaults.priority !== undefined && body.defaults.priority !== null && !VALID_PRIORITIES.includes(body.defaults.priority)) {
        res.status(400).json({ error: `defaults.priority must be one of: ${VALID_PRIORITIES.join(', ')}` })
        return
      }
      // Settings > Sessions, "When it is out of usage" (core/agents/fallback-engine.ts).
      const fb = (body.defaults as { fallback_engine?: unknown }).fallback_engine as { engine?: unknown; model?: unknown; model_label?: unknown } | null | undefined
      if (fb !== undefined && fb !== null) {
        const { isKnownEngine } = await import('../../core/agents/engine-registry.js')
        const { resolveModelSwitchValue } = await import('../../core/types.js')
        if (typeof fb !== 'object' || !isKnownEngine(fb.engine)) {
          res.status(400).json({ error: 'defaults.fallback_engine.engine must be a known engine' })
          return
        }
        const { isAcpEngine } = await import('../../core/agents/engine-registry.js')
        const { splitAcpModelId } = await import('../../providers/acp-session.js')
        // The shape the launch takes for that engine: a provider id for an ACP engine (its base
        // before an effort suffix), a Claude Code alias or catalog id otherwise.
        // Every start takes a model of the shape task_start validates (task-launch-plan.ts), so the
        // setting does too: one the starts would refuse is refused here.
        const badModel = (m: string) => !resolveModelSwitchValue(m.trim()) || (isAcpEngine(fb.engine) && !splitAcpModelId(m.trim()).base)
        if (fb.model !== undefined && (typeof fb.model !== 'string' || (fb.model !== '' && badModel(fb.model)))) {
          res.status(400).json({ error: 'defaults.fallback_engine.model must be a model id of that engine' })
          return
        }
        if (fb.model_label !== undefined && (typeof fb.model_label !== 'string' || fb.model_label.length > 80 || /[\x00-\x1f]/.test(fb.model_label))) {
          res.status(400).json({ error: 'defaults.fallback_engine.model_label must be a short name' })
          return
        }
      }
    }

    // Settings > Sessions, "Default model" and "Default effort" of Claude Code sessions
    // (core/sessions/claude-launch-defaults.ts). A key sent as null is removed (Claude Code decides).
    if (body.launch_defaults !== undefined && body.launch_defaults !== null) {
      const launch = body.launch_defaults as { model?: unknown; effort?: unknown }
      if (typeof launch !== 'object' || Array.isArray(launch)
        || Object.keys(launch).some((k) => k !== 'model' && k !== 'effort')) {
        res.status(400).json({ error: 'launch_defaults takes model and effort only' })
        return
      }
      const { isClaudeLaunchModel } = await import('../../core/sessions/claude-launch-defaults.js')
      if (launch.model !== undefined && launch.model !== null && !isClaudeLaunchModel(launch.model)) {
        res.status(400).json({ error: 'launch_defaults.model must be a Claude Code model id or alias' })
        return
      }
      const { VALID_SESSION_EFFORT_IDS } = await import('../../core/types.js')
      if (launch.effort !== undefined && launch.effort !== null
        && (typeof launch.effort !== 'string' || !VALID_SESSION_EFFORT_IDS.has(launch.effort))) {
        res.status(400).json({ error: `launch_defaults.effort must be one of: ${[...VALID_SESSION_EFFORT_IDS].join(', ')}` })
        return
      }
    }

    if (body.external_session_import !== undefined) {
      const config = body.external_session_import
      const rules = config?.excluded_cwds
      if (!config || typeof config !== 'object' || Array.isArray(config)
        || (rules !== undefined && rules !== null && (typeof rules !== 'object' || Array.isArray(rules)
          || Object.values(rules).some(paths => !Array.isArray(paths) || paths.some(value =>
            typeof value !== 'string' || !path.posix.isAbsolute(value) || path.posix.normalize(value) === '/'))))) {
        res.status(400).json({ error: 'external_session_import.excluded_cwds must map host names to absolute non-root directories' })
        return
      }
    }

    // The skill listing cap of Claude Code sessions (providers/claude-scope-settings.ts): an integer
    // in the CLI's own range, or null to clear it.
    const listingCap = (body.session as { skill_listing_desc_chars?: unknown } | undefined)?.skill_listing_desc_chars
    if (listingCap !== undefined && listingCap !== null) {
      const { validSkillListingDescChars, SKILL_LISTING_DESC_CHARS_MIN, SKILL_LISTING_DESC_CHARS_MAX } = await import('../../providers/claude-scope-settings.js')
      if (!validSkillListingDescChars(listingCap)) {
        res.status(400).json({ error: `session.skill_listing_desc_chars must be an integer from ${SKILL_LISTING_DESC_CHARS_MIN} to ${SKILL_LISTING_DESC_CHARS_MAX}` })
        return
      }
    }

    // The leader's door addresses its hosts dial (core/session-channel/door-wire.ts): each wss://, or
    // ws:// to a loopback or private-network address (the host's token is a bearer), path /host-door.
    const doorUrls = (body.session as { host_door_urls?: unknown } | undefined)?.host_door_urls
    if (doorUrls !== undefined && doorUrls !== null) {
      const { doorUrlRefusal } = await import('../../core/session-channel/door-wire.js')
      const why = !Array.isArray(doorUrls) || doorUrls.length > 8 ? 'a list of at most 8 URLs' : doorUrls.map(doorUrlRefusal).find((x) => x !== null)
      if (why) {
        res.status(400).json({ error: `session.host_door_urls: ${why}`, field: 'session.host_door_urls' })
        return
      }
    }

    // Whether a machine's own guards read what Walnut runs there (providers/host-guards-core.ts): a
    // safety limit, so a session they refused cannot turn them off for itself (nor back on).
    const hostGuards = (body.session as { host_guards?: unknown } | undefined)?.host_guards
    if (hostGuards !== undefined) {
      if (hostGuards !== null && typeof hostGuards !== 'boolean') {
        res.status(400).json({ error: 'session.host_guards must be true or false', field: 'session.host_guards' })
        return
      }
      const { isPersonCaller } = await import('./person-caller.js')
      if ((hostGuards !== false) !== ((await getConfig()).session?.host_guards !== false) && !isPersonCaller(req)) {
        res.status(403).json({ error: 'Only the person turns a machine\'s own guards off or on for what Walnut runs there.', code: 'human_only' })
        return
      }
    }

    // Whether agents' steps wait for the person (core/approvals/ask-me.ts): the person's own choice,
    // from any of their screens. A session cannot turn the asking off (or on) for itself, and a test
    // browser cannot move the person's switch. A write that carries it back unchanged is fine.
    if (body.approvals !== undefined) {
      const a = body.approvals as { ask_me?: unknown } | null
      if (!a || typeof a !== 'object' || Array.isArray(a) || Object.keys(a).some((k) => k !== 'ask_me') || (a.ask_me !== undefined && typeof a.ask_me !== 'boolean')) {
        // ask_me is turned on or off, never removed: a null is refused like any other non-boolean.
        res.status(400).json({ error: a?.ask_me === null ? 'approvals.ask_me cannot be removed: send true or false' : 'approvals must be { ask_me: boolean }' })
        return
      }
      // Written only through setAskMe (ask-me.ts), never by the generic merge below, and only by a person.
      const askMe = await import('../../core/approvals/ask-me.js')
      const current = await getConfig()
      const want = askMe.storedAskMe({ approvals: a as { ask_me?: boolean } })
      const changes = a.ask_me !== undefined && (want !== askMe.askMeOf(current) || (want && askMe.storedAskMe(current) !== true))
      if (changes) {
        // The same person check as answering an approval (person-caller.ts): no session, no CLI
        // automation mark, no browser under automation on the person's own install, and this
        // computer or a paired device, never a session on another host.
        const { isPersonCaller } = await import('./person-caller.js')
        if (!isPersonCaller(req)) {
          res.status(403).json({ error: 'Only the person turns approvals on or off (Settings, Approvals).', code: 'human_only' })
          return
        }
        const { ambientTestRun } = await import('../../core/test-run.js')
        if (ambientTestRun()) {
          res.status(409).json({ error: 'A test run does not change the person\'s Approvals switch.', code: 'test_run' })
          return
        }
        await askMe.setAskMe(want, { person: true })
      }
      delete body.approvals
    }

    // The tunnel puts this server one address away from the internet, and its command runs
    // here: only the person at this machine changes it (routes/expose.ts). A write that
    // carries the section back unchanged (a whole-config round trip) is fine.
    // Both checks compare the section as the write leaves it (a partial one merges, see
    // core/config-section-write.ts) with the section stored now.
    if (body.expose !== undefined && !isPersonAtThisMachine(req)
      && JSON.stringify(writeConfigSection('expose', storedConfig.expose, body.expose, sections) ?? {}) !== JSON.stringify(storedConfig.expose ?? {})) {
      res.status(403).json({ error: 'Only you, at this computer, can change how Walnut is reached from outside (Settings, Phones & Cloud).', code: 'person_at_this_machine' })
      return
    }
    // Where backups go is the person's choice too: a write from anyone else that moves them
    // (another bucket, service, account or endpoint) would send the data home elsewhere, and
    // one that keeps less history would delete backups.
    // Switching them on or off and the interval stay open to all.
    if (body.backup !== undefined && !isPersonAtThisMachine(req)
      && backupTarget(writeConfigSection('backup', storedConfig.backup, body.backup, sections)) !== backupTarget(storedConfig.backup)) {
      res.status(403).json({ error: 'Only you, at this computer, can change where backups go (Settings, Backup).', code: 'person_at_this_machine' })
      return
    }
    // A task provider's rules loosened let tasks kept local out to that outside service: the
    // person's own step (core/private-tasks/release-consent.ts).
    if (body.private_tasks !== undefined && callerSidOrOutside(req) !== undefined) {
      const [{ rulesLoosened }, { registry }] = await Promise.all([import('../../core/private-tasks/release-consent.js'), import('../../core/integration-registry.js')])
      const after = writeConfigSection('private_tasks', storedConfig.private_tasks, body.private_tasks, sections) as typeof storedConfig.private_tasks
      const named = [storedConfig.private_tasks, after].flatMap((p) => [...Object.keys(p?.providers ?? {}), ...Object.keys(p?.audience ?? {})])
      const services = [...new Set([...registry.getAll().map((p) => p.id), ...named])].map((id) => ({ id, audience: registry.get(id)?.syncAudience }))
      const loosened = rulesLoosened(storedConfig, { private_tasks: after }, services)
      if (loosened.length) {
        res.status(403).json({ error: `Only the person loosens what is checked before a task goes to ${loosened.join(', ')}: turning a check off, taking a hard rule away or rewording the AI rule lets tasks kept local out (Settings, Tasks, Task providers). You may add a hard rule.`, code: 'human_only' })
        return
      }
    }
    // The switchable leader's machines name the command that starts a server and its
    // witnesses decide who may write (core/leader/switch/): only the person at this machine
    // changes them, here or at the old leader's window (its console, middleware/this-machine.ts). A write that carries the
    // section back unchanged is fine.
    if (body.leader_switch !== undefined && !await isPersonAtLeaderMachine(req)
      && JSON.stringify(writeConfigSection('leader_switch', storedConfig.leader_switch, body.leader_switch, sections) ?? {}) !== JSON.stringify(storedConfig.leader_switch ?? {})) {
      res.status(403).json({ error: 'Only you, at this computer, can change the leader switch\'s machines and witnesses (config.yaml leader_switch).', code: 'person_at_this_machine' })
      return
    }
    // No window turns the automatic takeover on while a main Walnut it moved could not move back
    // (core/leader/switch/takeover-window.ts); config.yaml and the command line still do.
    if (body.leader_switch !== undefined || body.experimental !== undefined) {
      const [{ takeoverWindowRefusal, takeoverWriteRefusal }, { readinessCheck }, { ambientTestRun }] = await Promise.all([
        import('../../core/leader/switch/takeover-window.js'), import('../../core/leader/switch/readiness.js'), import('../../core/test-run.js'),
      ])
      // A test run's flags are its own copy (writeTestExperimental below), never the user's: they turn nothing on.
      const flagsWritten = body.experimental !== undefined && !ambientTestRun()
      const standby = (body.standby !== undefined ? writeConfigSection('standby', storedConfig.standby, body.standby, sections) : storedConfig.standby) as { host?: unknown; dir?: unknown } | null | undefined
      const standbyHost = standby && typeof standby.host === 'string' && standby.dir ? standby.host : null
      const refusal = takeoverWriteRefusal(storedConfig, {
        experimental: flagsWritten ? writeConfigSection('experimental', storedConfig.experimental, body.experimental, sections) : storedConfig.experimental,
        leader_switch: body.leader_switch !== undefined ? writeConfigSection('leader_switch', storedConfig.leader_switch, body.leader_switch, sections) : storedConfig.leader_switch,
      }, takeoverWindowRefusal({ standbyHost, check: readinessCheck() }))
      if (refusal) {
        res.status(409).json({ error: refusal, code: 'takeover_one_way', field: 'leader_switch.takeover' })
        return
      }
    }
    // `companion` names the cloud companion (replication/companion-keep.ts): a host saved
    // under it would take the companion's keep choice. One already there stays.
    if (body.hosts && typeof body.hosts === 'object' && !Array.isArray(body.hosts)) {
      const { COMPANION_ALIAS, companionAliasRefusal } = await import('../../core/replication/companion-keep.js')
      const sentHost = (body.hosts as Record<string, { hostname?: unknown } | undefined>)[COMPANION_ALIAS]
      if (sentHost?.hostname && !(await getConfig()).hosts?.[COMPANION_ALIAS]?.hostname) {
        res.status(400).json({ error: companionAliasRefusal(COMPANION_ALIAS), code: 'host_alias_taken', field: `hosts.${COMPANION_ALIAS}` })
        return
      }
    }
    // A server this Mac runs on a host (hosts.<key>.server) is written through
    // /api/host-servers only: a hosts map sent without it (the Remote Hosts editor)
    // keeps each host's current one, so a stale editor never turns one off.
    if (body.hosts && typeof body.hosts === 'object' && !Array.isArray(body.hosts)) {
      const current = (await getConfig()).hosts ?? {}
      const sent = body.hosts as Record<string, Record<string, unknown> | undefined>
      for (const [key, host] of Object.entries(sent)) {
        const kept = (current as Record<string, { server?: unknown }>)[key]?.server
        if (host && typeof host === 'object' && host.server === undefined && kept !== undefined) sent[key] = { ...host, server: kept }
        // A found host's answer (core/hosts/found-hosts.ts) the sender left out (an editor
        // from before the field) is kept, with the `enabled` it implies, so a stale save
        // neither dials a host waiting for the yes nor drops a yes.
        // Who gave it (`connect_by`) rides along while the answer is the same one: an editor
        // that does not know the field never turns Walnut's own yes into the person's.
        const was = (current as Record<string, { discovered?: unknown; connect?: unknown; connect_by?: unknown }>)[key]
        const row = sent[key]
        // A partial row (an agent's write, merged into the stored one) that changes the answer
        // drops who gave the old one, as a whole row that leaves the field out does below.
        if (sections.mergeEntries && row && typeof row === 'object' && was?.discovered === true && row.discovered === undefined
          && row.connect !== undefined && row.connect !== was.connect && !('connect_by' in row) && was.connect_by !== undefined) {
          sent[key] = { ...row, connect_by: null }
        }
        if (row && typeof row === 'object' && was?.discovered === true && row.discovered === true) {
          let next = row
          if (row.connect === undefined && was.connect !== undefined) next = { ...next, connect: was.connect, ...(was.connect === 'yes' ? {} : { enabled: false }) }
          if (!('connect_by' in row) && was.connect_by !== undefined && next.connect === was.connect) next = { ...next, connect_by: was.connect_by }
          // What ~/.ssh/config said (`scanned`): an editor without the field keeps it, so the
          // row still follows the file, and a field the person changed here no longer matches it.
          // (`not_offered` stays too: updateConfig keeps it from the stored row, under its lock.)
          sent[key] = keepFoundHostScan(next, was as Parameters<typeof keepFoundHostScan>[1])
        }
      }
      // A machine on the host network is written by the network only (core/net/net-mac.ts):
      // the editor has no field for it, and one it leaves out is removed with Remove,
      // which also takes it off the companion's list.
      const { keepNetHosts, NetHostAliasTaken } = await import('../../core/net/net-hosts.js')
      try {
        const kept = keepNetHosts(sent, current, { merge: sections.mergeEntries })
        // A merged write touches only the hosts it names: a net row it left out stays as the
        // write lock finds it, never as this earlier read saw it.
        body.hosts = (sections.mergeEntries
          ? Object.fromEntries(Object.entries(kept).filter(([key]) => Object.hasOwn(sent, key)))
          : kept) as typeof body.hosts
      } catch (err) {
        if (!(err instanceof NetHostAliasTaken)) throw err
        res.status(409).json({ error: err.message, code: 'host_alias_taken', field: `hosts.${err.alias}` })
        return
      }
      // While a leader switch runs from this home, a host it needs keeps its row as it is: an edit, turning it off or
      // removing it could cut the link the switch needs (routes/switch-host-guard.ts).
      const { hostsWriteRefusal } = await import('./switch-host-guard.js')
      const cut = await hostsWriteRefusal(current as Record<string, { hostname?: unknown }>, writeConfigSection('hosts', current, body.hosts, sections) as Record<string, { hostname?: unknown }>)
      if (cut) {
        res.status(409).json(cut)
        return
      }
    }
    // And only the person at this machine changes one: it installs and runs a program
    // there and can put a tunnel in front of it (core/host-server/).
    if (body.hosts !== undefined && !isPersonAtThisMachine(req)) {
      const servers = (hosts: unknown) => JSON.stringify(Object.entries((hosts && typeof hosts === 'object' ? hosts : {}) as Record<string, { server?: unknown }>)
        .map(([k, h]) => [k, h?.server ?? null]).filter(([, v]) => v !== null).sort())
      const current = (await getConfig()).hosts
      if (servers(writeConfigSection('hosts', current, body.hosts, sections)) !== servers(current)) {
        res.status(403).json({ error: 'Only you, at this computer, can change which hosts run a Walnut server (Settings, Hosts).', code: 'person_at_this_machine' })
        return
      }
    }

    // The push registry is the only writer of `push_tokens` (left out above). GET masks
    // them, so a client that saves back what it read would otherwise overwrite every
    // phone's token with its mask.
    if (ignoredPushTokens !== undefined) {
      log.web.info('config: push_tokens in a config write ignored (the push registry owns them)')
    }
    const privateExperiment = body.experimental !== undefined && writeTestExperimental(body.experimental, (await getConfig()).experimental)
    if (privateExperiment) delete body.experimental
    // A test run's own choice neither writes the user's file nor tells other windows.
    if (privateExperiment && !Object.keys(body).length) { res.json({ ok: true }); return }
    await updateConfig(body, sections)
    // threads_sweep: the moment it came on follows the switch this write may have moved (core/org/thread-sweep-moment.ts).
    if (body.experimental !== undefined) await (await import('../../core/org/thread-sweep-moment.js')).sweepSwitchWritten(storedConfig.experimental, body.experimental_on)
    // Re-read merged config so the event carries the full picture
    const read = await getConfig()
    // Same view as GET /api/config: the injected cloud box row is not a Settings host.
    const shownHosts = withoutCloudBoxHost(read.hosts)
    const shared = await sharedHostsNow()
    const merged = shownHosts === read.hosts && !shared ? read : { ...read, hosts: shownHosts, ...(shared ? { shared_hosts: shared } : {}) }
    // In the client view, like GET: `web-ui` broadcasts this event to every connected client.
    emitConfigChanged(merged, ['web-ui', 'setup-health', 'plugin-config-reload'], { source: 'api' })
    // A credential saved for a plugin that runs on another machine now does not reach it: said here.
    const notices = body.plugins === undefined ? [] : await credentialNotices(storedConfig, read)
    res.json({ ok: true, ...(notices.length ? { notices } : {}) })
  } catch (err) {
    if (err instanceof MaskedValueError) {
      res.status(400).json({ error: err.message, code: err.code, field: err.field, reason: err.reason })
      return
    }
    next(err)
  }
})

/**
 * Whether this write stores each section as sent (core/config-section-write.ts). An
 * unmarked write from a browser page (fromPage) is a Settings page from before the merge,
 * which removes a key by leaving it out: it keeps exactly the old rule. Every other
 * write merges: an agent's, the CLI's, and a web client's that sends the header.
 */
function wholeSectionsOf(req: Request): boolean {
  if (req.get(CONFIG_MERGE_HEADER) === 'merge') return false
  return fromPage(req)
}

/**
 * A browser page's write (it carries Origin and Sec-Fetch-Site, and a forward through a replica
 * keeps them). Never told by Sec-Fetch-Mode: Node's own fetch sends that one too, and a script's
 * write would replace whole maps. Only a page's editor holds a whole map (`hosts`, `plugins`) and
 * removes an entry by leaving it out; every other writer's map merges by entry
 * (core/config-section-write.ts).
 */
function fromPage(req: Request): boolean {
  return !!(req.get('origin') || req.get('sec-fetch-site'))
}

/** Where a backup section sends the data (secrets left out: they arrive masked). */
function backupTarget(b: unknown): string {
  const c = (b ?? {}) as Record<string, unknown>
  const d = (c.destination ?? null) as Record<string, unknown> | null
  const a = (c.auth ?? null) as Record<string, unknown> | null
  const pick = (o: Record<string, unknown> | null, keys: string[]) => (o ? keys.map((k) => o[k] ?? '') : null)
  return JSON.stringify([
    c.bucket ?? '', c.region ?? '', c.prefix ?? '', pick(a, ['method', 'profile']),
    // How much history is kept: a smaller one deletes backups at the next prune.
    c.retention ?? null,
    // Encrypted or readable in the cloud (as it resolves: repo-mode.ts), the person's own choice.
    backupEncrypted(c as BackupConfig),
    pick(d, ['type', 'bucket', 'prefix', 'region', 'account_id', 'endpoint', 'client_id', 'folder_name']),
    pick((d?.auth ?? null) as Record<string, unknown> | null, ['method', 'profile']),
    // The services not in use yet: one of them becomes the destination with one click.
    (Array.isArray(c.other_destinations) ? c.other_destinations : []).map((o) =>
      pick(o as Record<string, unknown>, ['type', 'bucket', 'prefix', 'region', 'account_id', 'endpoint', 'client_id', 'folder_name'])),
  ])
}
