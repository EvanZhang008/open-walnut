/**
 * Guard: every route that takes an op id goes through the shared path, so a write the server stopped
 * in the middle of (a restart, a handover past its 1 s settle) never runs a second time on the next
 * server. The shared path is the applied-ops ledger's reservation (src/core/offline-merge/ledger.ts
 * reserveOp with the write's route): it records the answer once the write ends, and on the way out
 * (markOpsCutOnExit, installed by startServer) marks every write still running as `cut`, which a
 * resend of its id is refused on (`409 op_cut_by_restart`).
 *
 * The routes that take an op id today:
 *   - every /api write with `x-walnut-op-id` (POST, PUT, PATCH, DELETE): the op-id middleware, mounted
 *     on /api before every router that applies a change (web/server.ts);
 *   - a placed plugin's write on the leader's backend door (`write`, body.opId): reserveOp in
 *     core/plugins/backend-leader-writes.ts;
 *   - a host drain's journal records: reserveJournaled, recorded after the apply and acked only then;
 *   - exempt, each deduped another way: the secret routes (SECRET_ROUTE_RE: the vault keeps nothing in
 *     the ledger, an ask dedupes in the approvals store, keyed by the op id in its own locked write),
 *     and a plugin's outward send (send/begin: the permit's durable send ledger marks it before it sends).
 *
 * Each check below fails on a new member of the class: a new file that reads the op id header or a
 * body's opId, a new reserveOp caller, a router mounted on /api ahead of the middleware, or the exit
 * mark taken out of startServer. Add a new reader to its list with the reason it is safe.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
const SRC = path.join(ROOT, 'src')

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...sourceFiles(p))
    else if (/\.(ts|tsx|mts)$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

const rel = (p: string) => path.relative(ROOT, p).split(path.sep).join('/')
/** Code only: a line comment or a doc line that names the header is not a read of it. */
const code = (text: string) => text.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')

/** Files that read a request's op id (the header, or a door body's opId), and why each is safe. */
const READERS: Record<string, string> = {
  'src/web/middleware/op-id.ts': 'the shared path itself',
  'src/core/plugins/backend-leader-writes.ts': 'the backend door write: reserveOp with its route (write/part only stages bytes, write/status only reads)',
  'src/core/plugins/backend-leader-sends.ts': 'an outward send: the permit marks it sending in its durable ledger before the send, so it is sent once across a restart',
  'src/web/middleware/handled-failure.ts': 'logs the id of a failed request; decides nothing',
  'src/web/middleware/request-logger.ts': 'logs the id; decides nothing',
  'src/web/plugin-route-dispatcher.ts': 'names a plugin route write\'s outward sends by its id (op:<id>); the write itself passed the middleware',
  'src/replica/backend-door.ts': 'names a placed plugin route write\'s sends by its id; the leader\'s send ledger counts them',
  'src/core/leader/start-here.ts': 'a start on the companion\'s own machine: the task and the session take their ids from the press, so the same one sent again is the same start',
  'src/web/routes/task-v1.ts': 'a replica keeps a session start for the Mac under the id; the Mac\'s start of it dedupes there',
  'src/web/routes/session-extras-v1.ts': 'a queued message\'s edit or delete made on the host a companion leads: the id names the press to that host, which acts on it once; the route itself passed the middleware',
  'src/web/routes/session-lifecycle-v1.ts': 'an interrupt made on the host a companion leads: the id names the press to that host, which acts on it once',
  'src/web/routes/session-launch-v1.ts': 'names a launch to the companion\'s own machine and to the Mac it relays to (core/sessions/start-press.ts, the same ledger), and finds a press the companion took; the route itself passed the middleware',
  'src/web/routes/session-send-v1.ts': 'the interrupt of an "interrupt and send" on such a host, named the same way',
  'src/web/routes/human-inbox-v1.ts': 'attributes the write to the op call that made it (opTurn); the write passed the middleware',
  'src/web/routes/org-threads-v1.ts': 'attributes the write to its op call (opTurn) and reads a held replay\'s mark; the write passed the middleware',
  'src/web/routes/approvals-v1.ts': 'a secret route: the ask is keyed by the op id in the approvals store\'s own locked write (core/approvals/ask-again.ts)',
  'src/web/routes/vault-agent-v1.ts': 'a secret route: its ask is keyed by the op id in the approvals store, as above',
  'src/web/routes/vault-notes-v1.ts': 'a secret route: its ask is keyed by the op id in the approvals store, as above',
  'src/replica/dispatch.ts': 'a replica mints or forwards the id to the leader, whose middleware takes it; the replica journals a lost forward under it',
}

const READ_RE = /headers\[\s*(?:'x-walnut-op-id'|"x-walnut-op-id"|OP_ID_HEADER)\s*\]|\breq\.(?:get|header)\(\s*(?:'x-walnut-op-id'|"x-walnut-op-id"|OP_ID_HEADER)|\bopIdOf\(\s*req\s*\)|\bbody\.opId\b|\{[^}]*\bopId\b[^}]*\}\s*=\s*(?:req\.)?body\b/

describe('every route that takes an op id goes through the shared path', () => {
  const files = sourceFiles(SRC)

  it('every file that reads a request\'s op id is known, with the reason it is safe', () => {
    const readers = files.filter((f) => READ_RE.test(code(fs.readFileSync(f, 'utf8')))).map(rel).sort()
    const unknown = readers.filter((f) => !(f in READERS))
    expect(unknown, `these files read a request's op id outside the shared path: take the write through the op-id middleware (mount the router after it) or reserveOp with its route, then list the file here with why it is safe`).toEqual([])
    // A reader that no longer reads it leaves the list, so the list stays the truth.
    expect(Object.keys(READERS).filter((f) => !readers.includes(f)).sort()).toEqual([])
  })

  it('reserveOp is taken only by the shared path, and every direct write names its route (the stop marks only those)', () => {
    const callers = files.flatMap((f) => {
      const text = code(fs.readFileSync(f, 'utf8'))
      // The rest of the line: a call's own arguments may hold parentheses (keyOf(req), { route }).
      return [...text.matchAll(/\breserveOp\((.*)$/gm)].map((m) => ({ file: rel(f), args: m[1]! }))
    }).filter((c) => !/^key: LedgerKey/.test(c.args))
    expect(callers.map((c) => c.file).sort()).toEqual([
      'src/core/offline-merge/ledger.ts', // reserveJournaled: a drain's record, recorded after its apply
      'src/core/plugins/backend-leader-writes.ts',
      'src/core/sessions/start-press.ts', // a launch the companion relays over its bridge: recorded once it started
      'src/web/middleware/op-id.ts',
    ])
    for (const c of callers.filter((x) => x.file !== 'src/core/offline-merge/ledger.ts')) expect(c.args, c.file).toMatch(/\{\s*route\b/)
  })

  it('the op-id middleware is mounted on /api before every router that applies a change, and the exit mark right after it', () => {
    const server = fs.readFileSync(path.join(SRC, 'web/server.ts'), 'utf8')
    const lines = server.split('\n')
    const at = lines.findIndex((l) => /app\.use\('\/api', opIdMiddleware\(\)\)/.test(l))
    expect(at).toBeGreaterThan(0)
    expect(lines.slice(at + 1, at + 6).join('\n')).toMatch(/markOpsCutOnExit\(/)
    // Everything mounted on /api ahead of it: body parsers, auth, logging, guards, the replica's away
    // routes (journaled, deduped at the Mac's drain), and the paste spill (a second copy of a paste is harmless).
    const before = lines.slice(0, at).map((l) => l.trim()).filter((l) => /^(?:if \(.*\) )?app\.(?:use|post|put|patch|delete|all)\(\s*(?:\[?\s*'\/api|[A-Z_]+_PATH)/.test(l))
    const ALLOWED = [
      /^app\.use\(\['\/api\/stt\/transcribe'/, /^app\.use\(\['\/api\/v1\/stt\/transcribe', '\/api\/stt\/transcribe', '\/api\/stt\/save'\], (express\.json|sttPayloadTooLargeHandler)/,
      /^app\.use\('\/api\/stt\/transcribe', express\.raw/, /^app\.use\('\/api\/plugins\/:pluginId', createPluginBodyParser/,
      /^app\.use\(\['\/api\/v1\/human-inbox', '\/api\/human-inbox'\], (express\.json|inboxPayloadTooLargeHandler)/,
      /^app\.use\(\['\/api\/v1\/stt\/draft', '\/api\/stt\/draft'\], express\.json/, /^app\.use\(BOARD_BODY_PATH, board(JsonParser|PayloadTooLargeHandler)\)/,
      /^app\.use\('\/api\/drawings', \(await import\('\.\/routes\/drawings\.js'\)\)\.drawingBodyParsers\)/, /^app\.use\('\/api\/preview-storage', express\.text/,
      /^app\.use\('\/api', \(_req, res, next\) => \{$/, /^app\.use\('\/api', authMiddleware\)/, /^app\.use\('\/api', \(await import\('\.\/routes\/raw-text-json\.js'\)\)\.assistantRawTextFilter\)/,
      /^app\.use\('\/api', \(req, res, next\) => \{$/, /^app\.use\('\/api', \(await import\('\.\.\/core\/sessions\/acp-caller-sid\.js'\)\)\.acpCallerSidMiddleware\)/,
      /^app\.use\('\/api', \(await import\('\.\/middleware\/router-area-access\.js'\)\)\.routerAreaAccess\)/, /^app\.use\('\/api', requestLogger\)/,
      /^app\.use\('\/api', away(SessionReads|KindReads|StartCheck)\(/, /^app\.use\('\/api', away\.(reads|notes|writes)\)/, /^app\.use\('\/api', asks\.handler\)/,
      /^app\.use\('\/api', (await )?\(await import\('\.\.\/replica\/away-(starts|sends|calls|triggers)\.js'\)\)\.wireAway(Starts|Sends|Calls|Triggers)\(/,
      /^app\.use\('\/api\/pastes', pastesRouter\)/, /^app\.use\('\/api', diskGuardMiddleware\)/,
      // The automation scope (middleware/automated-client.ts): it applies nothing, it only marks the request.
      /^app\.use\('\/api', await \(await import\('\.\/middleware\/automated-client\.js'\)\)\.automatedClientMiddleware\(\)\)/,
      // The test-run scope (middleware/test-run.ts): the same, mounted beside it so both stand-ins are marked before any reader.
      /^app\.use\('\/api', await \(await import\('\.\/middleware\/test-run\.js'\)\)\.testRunMiddleware\(\)\)/,
      // The refusal of a test run on the person's speech engine (middleware/stt-test-run.ts): it applies nothing, it only refuses.
      /^app\.use\(\['\/api\/stt', '\/api\/v1\/stt', '\/api\/audio'\], \(await import\('\.\/middleware\/stt-test-run\.js'\)\)\.sttTestRunGuard\)/,
      // The app a request came from (middleware/send-client.ts): it applies nothing, it only marks the request.
      /^app\.use\('\/api', \(await import\('\.\/middleware\/send-client\.js'\)\)\.sendClientMiddleware\)/,
      // Machine-to-machine doors (not /api): each keeps its own dedupe (a journal's seq and op id, the witness records).
      /^(?:if \(.*\) )?app\.use\(BRIDGE_[A-Z_]+_PATH, createBridge[A-Za-z]+Router\(\)\)/, /^app\.use\(WITNESS_DOOR_PATH, createWitnessDoorRouter\(\)\)/,
    ]
    const unknown = before.filter((l) => !ALLOWED.some((re) => re.test(l)))
    expect(unknown, 'mounted on /api ahead of the op-id middleware: mount it after (web/server.ts), or say here why a resend of it is safe').toEqual([])
  })
})
