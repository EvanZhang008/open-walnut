/**
 * A check run that could not read its source reads as "could not read", never as a quiet run
 * (trigger-unreadable-core.ts, trigger-check-core.ts unreadableOfRun).
 *
 * 2026-12-20: a sign-in on a dev host expired at 04:00 UTC; for twelve hours the checks that read
 * code reviews and a prod dashboard there printed `{"fire": false}` and each read as "no change".
 * SWALLOWED is the class guard: what those checks wrote while they stayed quiet (made generic, the
 * shapes kept). A new way a check says it was refused joins it and must be read as unreadable;
 * NOT_A_FAILURE holds lines that must never be.
 */
import { describe, it, expect } from 'vitest'
import {
  parseCheckStdout, templateCheckGap, templateCheckInput, unreadableOfRun, type TriggerCheckOutput,
} from '../../src/providers/trigger-check-core.js'
import { UNREADABLE_ERROR_PREFIX, UNREADABLE_REASON_MAX, isReadFailureLine, readFailureOf } from '../../src/providers/trigger-unreadable-core.js'

const QUIET = '{"fire": false}'
const on = { takesUnreadable: true as const }
const out = (stdout: string): TriggerCheckOutput => {
  const p = parseCheckStdout(stdout)
  if (!p.ok) throw new Error(p.error)
  return p.output
}
const run = (stdout: string, stderrTail = '', def: { takesUnreadable?: true } = on) =>
  unreadableOfRun(def, out(stdout), { stdout, stderrTail })

/** What the swallowing checks of 2026-12-20 wrote, where, with the JSON line they ended on. */
const SWALLOWED: Array<{ name: string; stdout: string; stderr?: string }> = [
  { name: 'a review read answered 401, logged above the JSON', stdout: `read failed: {"status":"error","content":{"status":"error","error":"the reviews API returned HTTP 401: {\\"message\\":\\"Unauthenticated\\",\\"desc\\":\\"You should authenticate\\"}"}}\n${QUIET}` },
  { name: 'a sign-in guard skipped the run, on stderr', stdout: QUIET, stderr: 'signin_guard: devhost is signed out of the sign-in service, check skipped' },
  { name: 'the reason in the JSON line itself', stdout: '{"fire": false, "note": "sign-in signed out on devhost, check skipped"}' },
  { name: 'an expired sign-in, skipping', stdout: `sign-in expired on devhost; skipping this run\n${QUIET}` },
  { name: 'a pipeline read answered 401', stdout: QUIET, stderr: 'error: build page -> HTTP 401; sign in again' },
  { name: 'no credentials', stdout: `no credentials (signed out?), quiet\n${QUIET}` },
  { name: 'an AWS token expired', stdout: QUIET, stderr: 'An error occurred (ExpiredToken) when calling the GetMetricData operation: The security token included in the request is expired' },
  { name: 'a stale state read answered Unauthenticated', stdout: `no state read: {"status":"error","message":"Unauthenticated"}\n{"fire": false, "state": {"cursor": "a"}}` },
  { name: 'a chat API answered invalid_auth', stdout: QUIET, stderr: 'slack: HTTP 401 Unauthorized (token has expired)' },
  { name: 'a certificate expired', stdout: QUIET, stderr: 'ssh: certificate has expired; run the sign-in again' },
  { name: 'the pipeline read, its fix hint naming a refresh flag', stdout: QUIET, stderr: 'track failed rc=1 fetch of the build page failed: HTTP 401; sign in again (add --refresh-cache if the page is stale)' },
  // Other tools' words for the same thing (review 2026-12-20).
  { name: 'an AWS ExpiredTokenException', stdout: QUIET, stderr: 'An error occurred (ExpiredTokenException) when calling the AssumeRole operation' },
  { name: 'an AWS security token', stdout: QUIET, stderr: 'The security token included in the request is expired' },
  { name: 'curl -f', stdout: QUIET, stderr: 'curl: (22) The requested URL returned error: 401' },
  { name: 'a web session', stdout: QUIET, stderr: 'Your session has expired. Please log in again.' },
  { name: 'a Kerberos ticket', stdout: QUIET, stderr: 'kinit: Ticket expired while getting initial credentials' },
  { name: 'an OAuth grant', stdout: QUIET, stderr: 'invalid_grant: Token has been expired or revoked.' },
  { name: 'AWS with no credentials', stdout: QUIET, stderr: 'Unable to locate credentials. You can configure credentials by running "aws configure".' },
  { name: 'a CLI asking for its login', stdout: QUIET, stderr: 'To get started with the CLI, please run: gh auth login' },
]

/** A quiet run's lines that are not a failed read. */
const NOT_A_FAILURE: Array<{ name: string; stdout: string; stderr?: string }> = [
  { name: 'a bare quiet run', stdout: QUIET },
  { name: 'a log of what it counted', stdout: `3 comments, 0 new\n${QUIET}` },
  { name: 'a watched comment quoting a 401 rides in input', stdout: JSON.stringify({ fire: false, input: 'comment: the API returns HTTP 401 Unauthorized when the token expired' }) },
  { name: 'items and state are what it watches', stdout: JSON.stringify({ fire: false, items: [{ id: 'c1', title: 'Unauthenticated users see a 403' }], state: { note: 'token expired' } }) },
  { name: 'a cookie and a session in the log', stdout: `read 2 sessions with the cookie jar\n${QUIET}` },
  { name: 'a bare 403 number', stdout: `cells checked: 403\n${QUIET}` },
  { name: 'a status word beside a 403 count', stdout: QUIET, stderr: 'status 403 count 0' },
  { name: 'a token renewed on the way', stdout: QUIET, stderr: 'access token expired, refreshing' },
  { name: 'expired entries skipped', stdout: QUIET, stderr: 'pruned 3 expired entries, skipping them' },
  { name: 'a pull request title the check echoed', stdout: `PR #42: Return 401 Unauthorized for anonymous callers\n${QUIET}` },
  { name: 'a review title the check echoed', stdout: `new CR 123: fix unauthorized access to the admin page\n${QUIET}` },
  { name: 'a quoted title with 401 and unauthenticated', stdout: `checked PR #44 "Return 401 for unauthenticated callers"\n${QUIET}` },
  { name: 'a watched user logged out', stdout: `user bob logged out at 10:02\n${QUIET}` },
  { name: 'a token renewed by the tool', stdout: QUIET, stderr: 'aws: Your token has expired; refreshed via sso, continuing' },
]


describe('a check run that could not read', () => {
  it.each(SWALLOWED)('swallowed failure read as unreadable: $name', ({ stdout, stderr }) => {
    const error = run(stdout, stderr ?? '')
    expect(error, 'this line says a read was refused').toBeDefined()
    expect(error!.startsWith(UNREADABLE_ERROR_PREFIX)).toBe(true)
  })

  it.each(NOT_A_FAILURE)('never read as unreadable: $name', ({ stdout, stderr }) => {
    expect(run(stdout, stderr ?? '')).toBeUndefined()
  })

  it('the script says it itself: a reason, or true', () => {
    expect(run('{"fire": false, "unreadable": "the review service answered 401"}')).toBe(`${UNREADABLE_ERROR_PREFIX}the review service answered 401`)
    expect(run('{"fire": false, "unreadable": true}')).toBe(`${UNREADABLE_ERROR_PREFIX}the check said it could not read its source`)
    // Its own word wins over a line it logged.
    expect(run('signed out\n{"fire": false, "unreadable": "the dashboard is down"}')).toBe(`${UNREADABLE_ERROR_PREFIX}the dashboard is down`)
  })

  it('a run that fires read something: unreadable is ignored, with a warning', () => {
    const o = out('{"fire": true, "unreadable": "half the reads failed"}')
    expect(o.unreadable).toBeUndefined()
    expect(o.warnings?.join(' ')).toContain('"unreadable" was ignored')
    expect(run('{"fire": true, "unreadable": "x"}', 'HTTP 401')).toBeUndefined()
  })

  it('a wrong type is dropped with a warning and never fails the run', () => {
    const p = parseCheckStdout('{"fire": false, "unreadable": 7}')
    expect(p.ok).toBe(true)
    expect(p.ok && p.output.unreadable).toBeFalsy()
    expect(p.ok && p.output.warnings?.join(' ')).toContain('"unreadable" must be a reason')
    expect(parseCheckStdout('{"fire": false, "unreadable": false}').ok).toBe(true)
  })

  it('only a def whose server reads it reports it: otherwise the quiet run it always was', () => {
    expect(run('{"fire": false, "unreadable": "x"}', '', {})).toBeUndefined()
    expect(run(SWALLOWED[0]!.stdout, '', {})).toBeUndefined()
  })

  it('the reason is one line, clipped, with credentials blotted out', () => {
    const long = `HTTP 401 Unauthorized ${'x'.repeat(2_000)}`
    expect(readFailureOf(QUIET, long)!.length).toBeLessThanOrEqual(UNREADABLE_REASON_MAX)
    const error = run(QUIET, 'curl: HTTP 401 Unauthorized, Authorization: Bearer abcdefghijklmnopqrstuvwxyz')!
    expect(error).not.toContain('abcdefghijklmnopqrstuvwxyz')
    expect(error).toContain('[redacted]')
    expect(run('{"fire": false, "unreadable": "line one\\nline two"}')).toBe(`${UNREADABLE_ERROR_PREFIX}line one line two`)
  })

  it('reads only the head of a long line, so a 64 KB line costs the daemon\'s loop nothing', () => {
    // The patterns run on the host's event loop for every quiet run: the words past a line's first
    // 2,000 characters are never read (a failure says so near its start).
    const pad = 'x'.repeat(2_000)
    expect(readFailureOf(QUIET, `${pad} HTTP 401 Unauthorized`)).toBeUndefined()
    expect(readFailureOf(QUIET, `HTTP 401 Unauthorized ${pad}`)).toBeDefined()
    expect(isReadFailureLine(`${'expired '.repeat(8_000)}`)).toBe(false)
  })

  it('isReadFailureLine reads the words, not one word alone', () => {
    expect(isReadFailureLine('status: 401')).toBe(true)
    expect(isReadFailureLine('401 items')).toBe(false)
    expect(isReadFailureLine('session expired')).toBe(true)
    expect(isReadFailureLine('read 3 sessions, 1 expired cookie dropped')).toBe(false)
  })
})

describe("Walnut's own template gap", () => {
  it('a template check Walnut could not run says so, keeping its pending mark', () => {
    const now = Date.UTC(2026, 11, 20, 12)
    const gap = templateCheckGap(templateCheckInput('{"state":{"c":1}}', new Date(now).toISOString()), 'unreachable', 'Walnut server not running', now)
    expect('line' in gap).toBe(true)
    const o = out((gap as { line: string }).line)
    expect(o.fire).toBe(false)
    expect(o.unreadable).toContain('Walnut could not run this check')
    expect(o.hasState).toBe(true)
  })
})
