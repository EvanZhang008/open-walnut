/**
 * Link patterns (`walnut.ui.link`), as pure functions: the console matches a click with them, and the
 * server a big letter it streams (`human-inbox-body.ts`). The syntax is documented in
 * `web/src/plugins/link-handlers.ts`.
 */
export interface CompiledLinkPattern {
  source: string
  schemes: ReadonlySet<string>
  /** Null = any host. */
  host: { exact: string } | { suffix: string } | null
  /** The path's literal pieces, a `*` between each two. */
  path: readonly string[]
}

const SCHEMES: Record<string, string[]> = { http: ['http:'], https: ['https:'], '*': ['http:', 'https:'] }
/** Patterns one handler may declare. */
export const MAX_LINK_PATTERNS = 32
const MAX_PATTERN_LENGTH = 512
const HOST_PATTERN = /^(\*|(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*)$/

/** Pure: a pattern as matcher parts, or an Error naming what is wrong with it. */
export function compileLinkPattern(source: string): CompiledLinkPattern | Error {
  if (typeof source !== 'string' || !source || source.length > MAX_PATTERN_LENGTH) {
    return new Error(`Link pattern must be a string of 1 to ${MAX_PATTERN_LENGTH} characters`)
  }
  const m = /^([^:/]+):\/\/([^/]+)(\/.*)$/.exec(source)
  if (!m) return new Error(`Link pattern must look like https://host/path: ${JSON.stringify(source)}`)
  const [, scheme, rawHost, path] = m as unknown as [string, string, string, string]
  const schemes = SCHEMES[scheme]
  if (!schemes) return new Error(`Link pattern scheme must be http, https or *: ${JSON.stringify(source)}`)
  const hostName = rawHost.toLowerCase()
  if (!HOST_PATTERN.test(hostName)) {
    return new Error(`Link pattern host must be *, *.example.com or example.com: ${JSON.stringify(source)}`)
  }
  const host = hostName === '*'
    ? null
    : hostName.startsWith('*.') ? { suffix: hostName.slice(2) } : { exact: hostName }
  return { source, schemes: new Set(schemes), host, path: path.split('*') }
}

/**
 * Each piece in order, leftmost first: one pass. A regex built from the pattern backtracks, and one with a few
 * `*` held a thread for seconds; the server matches patterns a request names, on its event loop.
 */
function wildcardMatches(pieces: readonly string[], text: string): boolean {
  const first = pieces[0]!
  if (pieces.length === 1) return text === first
  const last = pieces[pieces.length - 1]!
  const end = text.length - last.length
  if (end < first.length || !text.startsWith(first) || !text.endsWith(last)) return false
  let at = first.length
  for (const piece of pieces.slice(1, -1)) {
    const found = text.indexOf(piece, at)
    if (found < 0 || found + piece.length > end) return false
    at = found + piece.length
  }
  return true
}

/** Pure: does one compiled pattern take this URL? */
export function linkPatternMatches(pattern: CompiledLinkPattern, url: URL): boolean {
  if (!pattern.schemes.has(url.protocol)) return false
  const hostname = url.hostname.toLowerCase()
  if (pattern.host) {
    if ('exact' in pattern.host) {
      if (hostname !== pattern.host.exact) return false
    } else if (hostname !== pattern.host.suffix && !hostname.endsWith(`.${pattern.host.suffix}`)) {
      return false
    }
  }
  return wildcardMatches(pattern.path, `${url.pathname}${url.search}`)
}

/** Patterns a request may name for a document the server writes. */
export const MAX_TAKE_PATTERNS = 64

/**
 * Whether any of `sources` takes a URL; a source that does not compile takes nothing. By pattern alone: what a
 * handler `accepts` is asked at the click. A URL with a user name in it is never taken: the hand-off refuses one.
 */
export function linkPatternsTake(sources: readonly string[]): (href: string) => boolean {
  const patterns = sources.map(compileLinkPattern).filter((one): one is CompiledLinkPattern => !(one instanceof Error))
  return (href) => {
    let url: URL
    try { url = new URL(href) } catch { return false }
    if (url.username || url.password) return false
    return patterns.some((pattern) => linkPatternMatches(pattern, url))
  }
}
