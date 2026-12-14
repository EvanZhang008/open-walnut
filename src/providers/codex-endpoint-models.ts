/**
 * The models an OpenAI-compatible endpoint really serves, read from its own
 * `GET <base_url>/models`, so a Codex model menu offers only what its route answers.
 *
 * Codex lists the models IT knows, and a newer Codex knows models an endpoint may
 * not serve yet: on 2026-11-18 a Codex update listed openai.gpt-6.2-sol, the picker
 * offered it, and the local proxy the session went through answered every turn
 * "404 The model 'openai.gpt-6.2-sol' does not exist".
 *
 * The same list tells a turn that nothing listens at the address at all (2026-12-14: the Mac's
 * old proxy on 8402 had stopped for weeks and its Codex sessions only said "Response interrupted.
 * Codex is retrying." until Walnut's 30-minute retry limit): that turn fails at once, saying where.
 *
 * Unknown is never empty: an endpoint that does not answer the list (no such route,
 * a timeout, a shape we cannot read) leaves the menu as Codex listed it, and so does
 * a list that matches none of Codex's ids (the endpoint names its models some other way).
 */

const LIST_TIMEOUT_MS = 4_000
const CACHE_MS = 60_000
const MAX_BODY_BYTES = 4 * 1024 * 1024

export interface EndpointProvider {
  base_url: string
  env_key?: string
  experimental_bearer_token?: string
  http_headers?: Record<string, string>
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

/** The provider a Codex config routes threads to (`model_providers[model_provider]`), when it names one with a base_url. */
export function providerFromCodexConfig(config: unknown): EndpointProvider | undefined {
  if (!isRecord(config)) return undefined
  const id = config.model_provider
  const providers = config.model_providers
  if (typeof id !== 'string' || !isRecord(providers)) return undefined
  const def = providers[id]
  if (!isRecord(def) || typeof def.base_url !== 'string' || !/^https?:\/\//i.test(def.base_url)) return undefined
  const headers = isRecord(def.http_headers)
    ? Object.fromEntries(Object.entries(def.http_headers).filter((e): e is [string, string] => typeof e[1] === 'string'))
    : undefined
  return {
    base_url: def.base_url,
    ...(typeof def.env_key === 'string' && def.env_key ? { env_key: def.env_key } : {}),
    ...(typeof def.experimental_bearer_token === 'string' && def.experimental_bearer_token ? { experimental_bearer_token: def.experimental_bearer_token } : {}),
    ...(headers && Object.keys(headers).length > 0 ? { http_headers: headers } : {}),
  }
}

/** The ids of an OpenAI-shaped list (`{data:[{id}]}`), or of a bare `{models:[{id|slug}]}`; null when it is neither. */
export function parseModelList(body: unknown): Set<string> | null {
  if (!isRecord(body)) return null
  const rows = Array.isArray(body.data) ? body.data : Array.isArray(body.models) ? body.models : null
  if (!rows) return null
  const ids = new Set<string>()
  for (const row of rows) {
    const id = isRecord(row) ? (typeof row.id === 'string' ? row.id : typeof row.slug === 'string' ? row.slug : undefined) : undefined
    if (id) ids.add(id)
  }
  return ids
}

const cache = new Map<string, { at: number; ids: Set<string> }>()

/** Test hook. */
export function _resetEndpointModelCache(): void { cache.clear() }

/**
 * What the endpoint said about its model list: the ids it serves (null when it cannot say), and
 * `refused` when nothing listens at its address (the connection was refused). Only a refusal is
 * that sure: a timeout, a 404 or a list we cannot read says nothing about the turns it serves.
 */
export interface EndpointProbe {
  served: Set<string> | null
  refused: boolean
}

/** A fetch that failed because the address refused the connection (Bun puts the code on the error, Node on its cause). */
function connectionRefused(err: unknown): boolean {
  const codeOf = (e: unknown): unknown => (isRecord(e) ? e.code : undefined)
  return codeOf(err) === 'ECONNREFUSED' || (isRecord(err) && codeOf(err.cause) === 'ECONNREFUSED')
}

export async function probeEndpoint(
  provider: EndpointProvider | undefined,
  env: NodeJS.ProcessEnv,
  options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<EndpointProbe> {
  if (!provider) return { served: null, refused: false }
  const url = `${provider.base_url.replace(/\/+$/, '')}/models`
  const hit = cache.get(url)
  if (hit && Date.now() - hit.at < CACHE_MS) return { served: hit.ids, refused: false }
  const headers: Record<string, string> = { accept: 'application/json', ...(provider.http_headers ?? {}) }
  const key = provider.experimental_bearer_token ?? (provider.env_key ? env[provider.env_key] : undefined)
  if (key) headers.authorization = `Bearer ${key}`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? LIST_TIMEOUT_MS)
  try {
    const resp = await (options.fetchImpl ?? fetch)(url, { headers, signal: controller.signal })
    if (!resp.ok) return { served: null, refused: false }
    const text = await resp.text()
    if (text.length > MAX_BODY_BYTES) return { served: null, refused: false }
    const ids = parseModelList(JSON.parse(text))
    if (!ids || ids.size === 0) return { served: null, refused: false }
    cache.set(url, { at: Date.now(), ids })
    return { served: ids, refused: false }
  } catch (err) {
    return { served: null, refused: connectionRefused(err) }
  } finally {
    clearTimeout(timer)
  }
}

/** The ids the endpoint serves; null when it cannot say. */
export async function endpointServedModels(
  provider: EndpointProvider | undefined,
  env: NodeJS.ProcessEnv,
  options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<Set<string> | null> {
  return (await probeEndpoint(provider, env, options)).served
}

/** A proxy that restarts refuses for a second or two: a refusal counts once it holds this long. */
export const REFUSAL_RECHECK_MS = 1_500

/**
 * The words for a turn that cannot reach its model, or undefined when the endpoint is there.
 * Asked twice, REFUSAL_RECHECK_MS apart, before it says no one is there.
 */
export async function endpointDownWords(
  provider: EndpointProvider | undefined,
  env: NodeJS.ProcessEnv,
  options: { recheckMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<string | undefined> {
  if (!provider || !(await probeEndpoint(provider, env, options)).refused) return undefined
  await new Promise((r) => setTimeout(r, options.recheckMs ?? REFUSAL_RECHECK_MS))
  if (!(await probeEndpoint(provider, env, options)).refused) return undefined
  return `Codex cannot reach its model: nothing answers at ${provider.base_url.replace(/\/+$/, '')} on this machine (connection refused). `
    + 'Point engines.codex.provider.base_url, or this host\'s hosts.<host>.engines.codex.provider, at the model proxy this machine runs, '
    + 'or start that proxy, then send the message again.'
}

/** The base of a catalog id (`model[effort]` → model). */
const baseOf = (id: string): string => id.replace(/\[[^\]]*\]$/, '')

/**
 * Only the entries whose model the endpoint serves. Unchanged when the endpoint
 * could not say (`served` null) or when nothing would be left (the endpoint names
 * its models in a shape Codex's ids do not share).
 */
export function keepServedModels<T>(entries: T[], served: Set<string> | null, idOf: (entry: T) => string): T[] {
  if (!served) return entries
  const kept = entries.filter((e) => served.has(baseOf(idOf(e))))
  return kept.length > 0 ? kept : entries
}
