/**
 * Every turn error text Walnut knows, with the way it must be handled (2026-11-03: the Mac's model
 * proxy went down, eight sessions ended on "API Error: Connection refused — a firewall or proxy may be
 * blocking it (ECONNREFUSED)", and the daemon's classifier read "refused" as a model refusal, so no
 * layer retried and every task read Needs you).
 *
 *   wait       the endpoint was never reached: the endpoint wait probes it and continues once it
 *              answers (sessions/endpoint-wait.ts); the task waits on its machine
 *   drop       the connection to the endpoint dropped mid-request (2026-11-08): the endpoint wait
 *              too, trying again on a widening clock; the task waits on its machine
 *   outdated   the machine's Claude Code is too old for its model (2026-12-22): the endpoint wait
 *              looks for the update and then restarts the session on it; no retry changes it
 *   retry      reached and failed in passing (timeouts, 5xx, overload): the daemon's turn retry and
 *              session-auto-continue
 *   terminal   an answer that a retry cannot change (auth, refusal, too long, quota, a cancel)
 *
 * Guards for the class:
 *  - each text is handled as listed, by the daemon's classifier;
 *  - every pattern of the three lists is exercised by a text here: a new pattern (a new error text
 *    someone met) fails until its text is added with how it is handled;
 *  - every wait pattern is also a retryable one (an older daemon retries what the wait owns).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { classifyTurnError } from '../../../src/providers/daemon-core.js'
import { ENDPOINT_UNREACHABLE_PATTERNS, ENDPOINT_DROPPED_PATTERNS, matchesEndpointUnreachable, matchesEndpointDropped } from '../../../src/core/sessions/endpoint-unreachable.js'
import { isEndpointUnreachableError, endpointWaitTakes } from '../../../src/core/sessions/endpoint-wait.js'
import { endpointWaitCause } from '../../../src/core/sessions/endpoint-wait-takes.js'
import { matchesRetryExhaustion } from '../../../src/core/session-auto-continue.js'

type Handling = 'wait' | 'drop' | 'outdated' | 'retry' | 'terminal'

/** Real texts first (where seen), then the shapes each pattern exists for. Names and ids neutral. */
const CORPUS: Array<[string, Handling]> = [
  // The endpoint was never reached.
  ['API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)', 'wait'], // 2026-11-03, 8 sessions
  ['API Error: connect ECONNREFUSED 127.0.0.1:8402', 'wait'],
  ['API Error: Connection error.', 'wait'],
  ['API Error: getaddrinfo ENOTFOUND bedrock-runtime.us-west-2.amazonaws.com', 'wait'],
  ['API Error: getaddrinfo EAI_AGAIN api.anthropic.com', 'wait'],
  ['API Error: fetch failed', 'wait'],
  ['API Error: fetch failed (EAI_AGAIN)', 'wait'],
  ['API Error: socket hang up', 'wait'],
  ['API Error: connect EHOSTUNREACH 10.0.0.5:443', 'wait'],
  ['API Error: connect ENETUNREACH 10.0.0.5:443', 'wait'],
  ['API Error: connect EHOSTDOWN 10.0.0.5:443', 'wait'],
  ['API Error: ENETDOWN', 'wait'],
  ['API Error: Unable to connect to API (ConnectionRefused)', 'wait'],
  // Reached, failed in passing.
  ['API Error: The operation timed out.', 'retry'],
  ['API Error: Request timed out', 'retry'],
  ['API Error: api_timeout', 'retry'],
  ['API Error: Server error mid-response. The response above may be incomplete.', 'retry'],
  ['API Error: Stream idle timeout - no chunks received', 'retry'],
  ['API Error: No chunks received from the stream', 'retry'],
  ['API Error: Response stalled mid-stream. The response above may be incomplete.', 'retry'],
  ['API Error: The system encountered an unexpected error during processing. Try your request again.', 'retry'],
  ['API Error: 429 Too Many Requests', 'retry'],
  ['API Error: 500 {"type":"error"}', 'retry'],
  ['API Error: Rate limit reached for requests', 'retry'],
  ['API Error: 529 overloaded_error', 'retry'],
  ['API Error: Service Unavailable', 'retry'],
  ['API Error: Bad Gateway', 'retry'],
  ['API Error: Gateway Timeout', 'retry'],
  ['API Error: Internal Server Error', 'retry'],
  ['API Error: connect ETIMEDOUT 10.0.0.5:443', 'retry'],
  // The connection dropped mid-request.
  ['API Error: Connection dropped (ECONNRESET)', 'drop'], // 2026-11-08, three sessions on one Mac, 11 times
  ['ECONNRESET: The socket connection was closed unexpectedly', 'drop'], // the CLI's debug log, same day
  ['API Error: Connection reset by peer', 'drop'],
  ['API Error: Connection closed unexpectedly', 'drop'],
  ['API Error: read ECONNRESET', 'drop'],
  ['API Error: write EPIPE', 'drop'],
  // A reset inside a wrapper that otherwise reads as never connected is still a drop.
  ['API Error: Unable to connect to API (ECONNRESET)', 'drop'],
  ['API Error: fetch failed (cause: read ECONNRESET)', 'drop'],
  ['API Error: Network error while streaming', 'retry'],
  ['API Error: Premature close', 'retry'],
  ['API Error: terminated', 'retry'],
  // Claude Code itself is too old for the model.
  ["API Error: 400 bedrock: Claude Code 2.1.322 does not support this model; version 2.1.323 or newer is required. Run 'claude update', or update the Claude desktop app, then try again.", 'outdated'], // 2026-12-22, 32 sessions of one Mac
  ['API Error: 400 Claude Code 2.1.252 does not support this model; version 2.1.255 or newer is required.', 'outdated'],
  // An answer a retry cannot change.
  ["API Error: Fable 5 can't help with this. Start a new session to continue.", 'terminal'], // real
  // The subscription's usage limit: the usage-limit wait continues it at the reset (sessions/usage-limit-wait.ts).
  ["You've hit your session limit \u00b7 resets 3pm (America/Los_Angeles)", 'terminal'], // Claude Code
  ["You've hit your usage limit. Upgrade to Pro or try again at 3:05 PM.", 'terminal'], // Codex
  ['Claude AI usage limit reached|1762282800', 'terminal'], // older Claude Code
  ["You're out of extra usage \u00b7 resets 3pm (UTC)", 'terminal'],
  ['usageLimitExceeded', 'terminal'], // codex error info
  // A provider's per-minute rate limit is no usage limit: retried as before.
  ["API Error: You've hit your rate limit, retry in 20s", 'retry'],
  ['API Error: the model refused to answer', 'terminal'],
  ['API Error: stop_reason: "refusal"', 'terminal'],
  ['Prompt too long', 'terminal'],
  ['API Error: context window exceeded', 'terminal'],
  ['API Error: input length 250000 exceeds the maximum', 'terminal'],
  ['API Error: too many tokens in the request', 'terminal'],
  ['API Error: 400 invalid_request_error', 'terminal'],
  ['API Error: 401 Unauthorized', 'terminal'],
  ['API Error: 403 Forbidden', 'terminal'],
  ['API Error: authentication failed: expired token', 'terminal'],
  ['API Error: quota exceeded for this account', 'terminal'],
  ['API Error: permission denied', 'terminal'],
  ['API Error: not found: model claude-x', 'terminal'],
  ['Request cancelled by user', 'terminal'],
  ['API Error: ECANCELED', 'terminal'],
  // An auth failure that also mentions a dead connection is still an auth failure: never waited on.
  ['API Error: 401 Unauthorized (fetch failed)', 'terminal'],
  // A credential fetch the network broke (2026-11-19, the Mac offline): retried, never the user's.
  ['API Error: 502 could not fetch AWS credentials for managed-profile: CredentialRetrievalError: dispatch failure: io error: error trying to connect: dns error: failed to lookup address information: nodename nor servname provided, or not known', 'retry'],
  ['API Error: 502 could not fetch AWS credentials for managed-profile: CredentialRetrievalError: Get "https://sign-in.example.test/token": dial tcp: lookup sign-in.example.test: no such host', 'retry'],
  // The same fetch refused by the service stays terminal.
  ['API Error: 502 could not fetch AWS credentials for managed-profile: CredentialRetrievalError: token expired, sign in again', 'terminal'],
  ['API Error: something nobody has ever seen before', 'terminal'],
]

function handlingOf(text: string): Handling {
  const cause = endpointWaitCause(text)
  if (cause === 'unreachable') return 'wait'
  if (cause === 'dropped') return 'drop'
  if (cause === 'outdated') return 'outdated'
  // isEndpointUnreachableError is the wait's whole territory: every class.
  expect(isEndpointUnreachableError(text)).toBe(false)
  return classifyTurnError(text) === 'retryable' ? 'retry' : 'terminal'
}

const ROOT = path.resolve(__dirname, '../../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

/** The regex literals of `const|var NAME = [ ... ]` in a source file, as the regex reads them. */
function patternList(src: string, name: string): RegExp[] {
  const at = src.search(new RegExp(`(?:const|var) ${name}(?::[^=]+)? = \\[`))
  expect(at, name).toBeGreaterThan(-1)
  const body = src.slice(src.indexOf('[', at) + 1, src.indexOf('\n]', at))
  return body.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('/') && !l.startsWith('//'))
    .map((l) => {
      const lit = l.replace(/,$/, '')
      const m = /^\/(.*)\/([a-z]*)$/.exec(lit)
      expect(m, `not one regex literal per line: ${l}`).toBeTruthy()
      return new RegExp(m![1], m![2])
    })
}

const core = read('src/providers/daemon-core.ts')
const LISTS = ['RETRYABLE_TURN_ERROR_PATTERNS', 'TERMINAL_TURN_ERROR_PATTERNS', 'AUTH_TURN_ERROR_PATTERNS'] as const

describe('every known turn error text is handled as listed', () => {
  it.each(CORPUS)('%s → %s', (text, handling) => {
    expect(handlingOf(text)).toBe(handling)
    // The endpoint wait takes exactly the wait texts at a real turn end, and nothing else.
    expect(endpointWaitTakes({ isError: true, result: text })).toBe(handling === 'wait' || handling === 'drop' || handling === 'outdated')
    // Auto-continue keeps the retries and leaves the wait texts to the endpoint wait.
    expect(matchesRetryExhaustion(text)).toBe(handling === 'retry')
  })

  it('the wait never takes a clean turn, or one whose own work runs on', () => {
    const text = CORPUS[0][0]
    expect(endpointWaitTakes({ isError: false, result: text })).toBe(false)
    for (const k of ['teamActive', 'backgroundActive', 'detachedBgActive', 'wakeupPending'] as const) {
      expect(endpointWaitTakes({ isError: true, result: text, [k]: true })).toBe(false)
    }
  })
})

describe('every pattern is exercised by a known text', () => {
  it.each(LISTS)('%s (daemon-core.ts)', (name) => {
    const unused = patternList(core, name).filter((re) => !CORPUS.some(([t]) => re.test(t)))
    expect(unused.map(String), 'add the error text this pattern exists for to CORPUS, with how it is handled').toEqual([])
  })

  it('ENDPOINT_UNREACHABLE_PATTERNS', () => {
    const unused = ENDPOINT_UNREACHABLE_PATTERNS.filter((re) => !CORPUS.some(([t, h]) => h === 'wait' && re.test(t)))
    expect(unused.map(String), 'add the error text this pattern exists for to CORPUS as wait').toEqual([])
  })

  it('ENDPOINT_DROPPED_PATTERNS', () => {
    const unused = ENDPOINT_DROPPED_PATTERNS.filter((re) => !CORPUS.some(([t, h]) => h === 'drop' && re.test(t)))
    expect(unused.map(String), 'add the error text this pattern exists for to CORPUS as drop').toEqual([])
    for (const [text, h] of CORPUS) if (h !== 'drop' && matchesEndpointDropped(text) && !matchesEndpointUnreachable(text)) expect(classifyTurnError(text), text).toBe('terminal')
  })

  it('every wait text is retryable to the daemon (an older server or daemon still retries it)', () => {
    for (const [text, h] of CORPUS) if (h === 'wait' || h === 'drop') expect(classifyTurnError(text), text).toBe('retryable')
    for (const [text, h] of CORPUS) if (h !== 'wait' && h !== 'drop' && matchesEndpointUnreachable(text)) expect(classifyTurnError(text), text).toBe('terminal')
  })
})
