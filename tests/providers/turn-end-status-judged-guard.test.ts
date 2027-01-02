/**
 * A status the session's stream reports is judged by the row: a row a person ended keeps their end.
 *
 * A person's Stop (the stop coordinator's confirm, the runner's own Stop, terminate) writes the row
 * stopped. The CLI or worker they stopped can still read lines it already had (a turn's end, a withheld
 * turn end, a late mid-turn line, a new turn's init, an ACP turn end) before it ends,
 * and each of those used to write 'idle' or 'running' over the stop: a row left live for a process
 * about to end (src/core/sessions/ended-since.ts endedOnPurpose). The session's status commit
 * (emitStatusChanged) judges every write by default; only new work opts out (a delivery the CLI took,
 * a start decided on the row it read).
 *
 * What it scans (the TypeScript AST):
 * - src/providers/claude-code-session.ts, where a Claude Code session's stream writes its status
 *   (ClaudeCodeSession) and the runner writes a turn's end (SessionRunner):
 *   - emitStatusChanged writes its patch as it is only for a delivery, judges every other write
 *     through keepPersonEnd, and every conditional write in it is judged (keepPersonEnd, endedSince,
 *     or a predicate that reads endedOnPurpose); its three judgements (the default arrow, the decidedOn
 *     condition, the merge path's person's-end line) read word for word as they do today;
 *   - keepPersonEnd keeps its one rule and its list of the fields a person's end keeps;
 *   - the process exit (handleRemoteProcessExit: an expected teardown, a daemon-reported exit, an exit
 *     message with no code read as 1) writes each patch through exitWriteOn, which is keepPersonEnd
 *     and the pid gone, and holds no plain write;
 *   - every emitStatusChanged call that opts out (decidedOn, a delivery) is on OPT_OUTS;
 * - that file, src/providers/acp-session.ts (an ACP session's own turn end) and
 *   src/providers/session-server-client.ts (an SDK worker's status): every object literal that names
 *   process_status, and every assignment to a process_status property, is on STATUS_WRITES, each judged
 *   by the row, an end (never a live status, through a conditional write and no plain one) or
 *   reviewed; a judged function holds only its listed number of plain updateSessionRecord calls
 *   (JUDGED_PLAIN).
 * - every updateSessionRecordConditionally call in src/: its updates and predicate (a function there,
 *   or one of the same file a name means) change nothing from outside them (a delete, an assignment,
 *   ++ or --, push/add/set/delete/splice and the other changing methods, Object.assign and the Object
 *   functions that change their argument), nor does a function they call that the scan reads through
 *   (tests/helpers/conditional-write-scan.ts scanner: one of the same file, a method of the same
 *   class, one imported from src/, a module's or a closure's object's method, a callback a caller
 *   passes, a function passed by name, to any depth); a section may run again (the session writer's
 *   conflict), so what decides is the write's answer, not a flag a pass set. Every name is traced to
 *   where its value comes from (an alias, a destructured name, a loop or callback variable, a literal
 *   holding it), so a change through one is a change of that value.
 *   A call the scan cannot place is always reported (`call: X`, a limit of the guard), never taken as
 *   changing nothing; one that only reads is kept where it is written: READ_ONLY_CALLS
 *   (`file > site > X`). Read through by a list: a port's module (PORTS), a callback an exported
 *   function is passed (CALLBACKS, its callers pinned). Kept with its reason: CHANGES_OUTSIDE; a
 *   memo function, by a digest of its text (MEMO_FUNCTIONS); a write handed a parameter whose callers
 *   are not all read: PASSED_IN; a patch built before the call, as written: UNREAD_ARGS.
 * A new status write, an opt-out, a new conditional write or a change of the rule fails it until it
 * is judged or listed with its reason.
 * Not seen:
 * - a patch built in another module and spread in;
 * - a tracker function called under another name (`const { updateSessionRecord: put } = ...`): calls
 *   are matched by the callee's own name;
 * - a quoted or computed key (`{ 'process_status': ... }`, `{ [STATUS]: ... }`);
 * - an opt-out spread into emitStatusChanged's options (`{ ...decision }` carrying decidedOn);
 * - a status a tracker function these files call writes itself: createSessionRecord through
 *   persistSessionRecord (running when the pid changes) and acceptAcpPrompt (an ACP prompt's
 *   acceptance writes running), both driven by stream lines;
 * - status writes in other files (the stop coordinator, the reconciler, the health monitor, the daemon
 *   connection's ACP recovery, terminateSession in sessions/session-lifecycle.ts, the host's stale
 *   repair in session-channel/host-stale-repair.ts);
 * - a status literal of a judged function handed to a helper of the same file that writes it with a
 *   plain updateSessionRecord: the judged function's own calls are what is checked (a conditional
 *   write, a person's end read, JUDGED_PLAIN), so only the literal count moves;
 * - whether an 'end' is judged against a person's end: kind 'end' says only that the literal is
 *   stopped or error and that its function writes through a conditional write with no plain one;
 *   the predicate it passes is not read;
 * - a write that names no process_status but moves last_status_change over a person's end (endedOnPurpose
 *   then reads false with no status write at all): only process_status is keyed on;
 * - for the conditional writes' rule: a getter or setter a property read or write runs, a constructor
 *   (`new X()`), `super`'s methods, a global's method called on another value (`.call`, `.apply`), a
 *   name built at run time, and a change through a parameter a call leaves out whose default value is
 *   from outside (`function note(id, seen = SEEN)` called `note(id)`).
 * The process exit's rule at work, through the stop coordinator's resend and the daemon's exit message:
 * tests/providers/process-exit-after-person-stop.test.ts and tests/providers/turn-end-status-write.test.ts.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import {
  GLOBALS, MAX_DEPTH, bindingOf, calls, fnName, isFn, memoDigest, resolveFn, scanner, siteOf, squash, walk,
  type Fn, type Read, type ScanOptions, type Scanner,
} from '../helpers/conditional-write-scan.js'

const repoRoot = path.resolve(__dirname, '../..')
const MAIN = 'src/providers/claude-code-session.ts'
const STATUS_FILES = [MAIN, 'src/providers/acp-session.ts', 'src/providers/session-server-client.ts']

/** emitStatusChanged calls that are not judged by keepPersonEnd, by the function that makes them. */
const OPT_OUTS = new Map<string, { count: number; reason: string }>([
  ['ClaudeCodeSession > send [decidedOn]', { count: 2,
    reason: 'a start\'s live status: judged by endedSince on the row it read when it decided, so a resume writes its turn running over yesterday\'s stop' }],
  ['ClaudeCodeSession > _handleStreamLine [decidedOn]', { count: 1,
    reason: 'the init line\'s live status: judged by endedSince on the row read at the line, so a new process\'s first init writes its turn running over an end made before it; an init of a process already read (a new turn of the same CLI) also keeps a person\'s end (personEndHolds)' }],
  ['ClaudeCodeSession > writeMessage [delivery]', { count: 1,
    reason: 'the CLI took a new line: its running is that CLI\'s own, over any end (a Stop the CLI outlived, then a message to it)' }],
])

/** The fields a person's end keeps (keepPersonEnd): its status, and who and why and when. */
const PERSON_END_KEEPS = ['activity', 'endCause', 'errorKind', 'errorMessage', 'last_status_change', 'pid', 'process_status', 'status_changed_by', 'status_reason']

type Kind = 'judged' | 'end' | 'reviewed'
/** Writes of process_status (object literals, assignments), by file and the function that builds them. */
const STATUS_WRITES = new Map<string, { count: number; kind: Kind; reason: string }>([
  [`${MAIN} > ClaudeCodeSession > emitStatusChanged`, { count: 1, kind: 'judged',
    reason: 'the status commit: judged by its own rule (the first tests here)' }],
  [`${MAIN} > ClaudeCodeSession > _onTurnStartEdge`, { count: 1, kind: 'judged',
    reason: 'a turn the stream opens: none of it over a person\'s end' }],
  [`${MAIN} > SessionRunner > init > writeTurnEnd > write`, { count: 1, kind: 'judged',
    reason: 'the runner\'s turn-end write: judged on the row inside the write' }],
  [`${MAIN} > ClaudeCodeSession > handleRemoteProcessExit`, { count: 2, kind: 'judged',
    reason: 'the process exited (an expected teardown, a daemon-reported exit): an end, judged on the row inside each write (exitWriteOn), so a person\'s end keeps its status, reason, author and time' }],
  [`${MAIN} > SessionRunner > failUnspawnedStart`, { count: 1, kind: 'end',
    reason: 'a start that spawned no process: an end, judged against a spawn\'s pid in its own write' }],
  [`${MAIN} > ClaudeCodeSession > downgradeOnAttach`, { count: 1, kind: 'reviewed',
    reason: 'an assignment to the attach\'s in-memory copy of the row, after the reconciler wrote its verdict: no store write' }],
  [`${MAIN} > SessionRunner > performNativeReinitialize`, { count: 1, kind: 'reviewed',
    reason: 'a restart a person asked for: their own write, it says who' }],
  [`${MAIN} > SessionRunner > restartThrough`, { count: 1, kind: 'reviewed',
    reason: 'a restart a person or the runner asked for: their own write, it says who' }],
  ['src/providers/acp-session.ts > AcpSession > commitTerminal', { count: 1, kind: 'judged',
    reason: 'an ACP session\'s own turn end: a person\'s end keeps its status, the read position still moves' }],
  ['src/providers/session-server-client.ts > SessionServerClient > commitStatusEvent', { count: 1, kind: 'reviewed',
    reason: 'the SDK worker\'s own status: running only when it takes a message (new work, as a delivery), otherwise stopped (an end)' }],
])

/** Plain updateSessionRecord calls each judged function may hold (the delivery path, in the commit). */
const JUDGED_PLAIN = new Map<string, number>([
  [`${MAIN} > ClaudeCodeSession > emitStatusChanged`, 1],
  [`${MAIN} > ClaudeCodeSession > _onTurnStartEdge`, 0],
  [`${MAIN} > SessionRunner > init > writeTurnEnd > write`, 0],
  [`${MAIN} > ClaudeCodeSession > handleRemoteProcessExit`, 0],
  ['src/providers/acp-session.ts > AcpSession > commitTerminal', 0],
])

const parse = (file: string): ts.SourceFile => ts.createSourceFile(file, fs.readFileSync(path.join(repoRoot, file), 'utf8'), ts.ScriptTarget.Latest, true)
const src = parse(MAIN)

const line = (n: ts.Node): number => n.getSourceFile().getLineAndCharacterOfPosition(n.getStart()).line + 1
const propNamed = (o: ts.ObjectLiteralExpression, name: string): ts.ObjectLiteralElementLike | undefined =>
  o.properties.find((p) => (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && p.name.getText() === name)

function method(className: string, name: string): ts.MethodDeclaration {
  let found: ts.MethodDeclaration | undefined
  walk(src, (n) => {
    if (ts.isMethodDeclaration(n) && n.name.getText() === name && ts.isClassDeclaration(n.parent) && n.parent.name?.text === className) found = n
  })
  if (!found) throw new Error(`${className}.${name} not found in ${MAIN}`)
  return found
}

function functionNamed(name: string): ts.FunctionDeclaration {
  let found: ts.FunctionDeclaration | undefined
  walk(src, (n) => { if (ts.isFunctionDeclaration(n) && n.name?.text === name) found = n })
  if (!found) throw new Error(`${name} not found in ${MAIN}`)
  return found
}

function identifiersIn(n: ts.Node): string[] {
  const out = new Set<string>()
  walk(n, (m) => { if (ts.isIdentifier(m)) out.add(m.text) })
  return [...out].sort()
}

/** `arg` as a function: itself, or the function a name of it means (resolveFn). */
function fnOf(_scope: ts.Node, arg: ts.Node | undefined): Fn | null {
  if (!arg) return null
  if (isFn(arg)) return arg
  if (!ts.isIdentifier(arg)) return null
  const found = resolveFn(arg, arg.text)
  return found === 'param' ? null : found
}

/** A file of this repository by its path from its root, or undefined when there is none. */
const readRepo: Read = (rel) => {
  const at = path.join(repoRoot, rel)
  return fs.existsSync(at) ? fs.readFileSync(at, 'utf8') : undefined
}

/** The function `name` declared in `file` (exported or not), or the function a const of it holds. */
function declaredFn(scan: Scanner, file: string, name: string): Fn {
  let found: Fn | null = null
  walk(scan.parse(file)!, (n) => {
    if (found) return
    if (ts.isFunctionDeclaration(n) && n.name?.text === name && n.body) found = n
    else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name && n.initializer && isFn(n.initializer)) found = n.initializer
  })
  if (!found) throw new Error(`${name} not found in ${file}`)
  return found
}

/**
 * Functions the scan does not read through: their only changes outside them are a memo of what they
 * answer, which gives the same answer on every pass and decides nothing. Keyed `file > name`; the
 * digest is memoDigest's (the function and the functions of its file it calls), so an edit of any of
 * them fails here until it is read again and the digest replaced.
 */
const MEMO_FUNCTIONS = new Map<string, { digest: string; reason: string }>([
  ['src/core/sessions/instruction-text-cache.ts > hashOf', { digest: 'f6c742328f36d44d',
    reason: 'a long text\'s hash, remembered in a budgeted cache with its counters (instruction-diff.ts hash): the same text answers the same hash on every pass' }],
  ['src/core/session-prompts.ts > promptSha256', { digest: '856c27f189990a1e',
    reason: 'a prompt text\'s sha256, the last three texts kept with their hashes (isNoOpUpdate through promptStubOf): the same text answers the same hash on every pass, and the kept list only moves a text to the front or drops the oldest' }],
])

/**
 * Calls whose answer is a module of src/: the names destructured from it are that module's exports.
 * Keyed by the call as written (squashed).
 */
const PORTS = new Map<string, { file: string; reason: string }>([
  ['sessionPort().records.loadTracker()', { file: 'src/core/session-tracker.ts',
    reason: 'the session port\'s tracker: the leader\'s port loads session-tracker.ts, a host\'s port calls through to it for each name read here (pinned below)' }],
])

/**
 * Functions a caller passes for a parameter of a function the scan cannot find a same-file call of (an
 * exported one): `file > function > parameter`, and the functions passed there (pinned below).
 */
const CALLBACKS = new Map<string, { fns: (scan: Scanner) => Fn[]; reason: string }>([
  ['src/core/session-snapshot-apply.ts > applySnapshot > canRecoverConnection', {
    fns: (scan) => {
      const capture = declaredFn(scan, 'src/core/session-snapshot-apply.ts', 'captureSnapshotReadGuard')
      const arrows: Fn[] = []
      walk(capture, (n) => { if (ts.isReturnStatement(n) && n.expression && isFn(n.expression)) arrows.push(n.expression) })
      return arrows
    },
    reason: 'every caller passes the arrow captureSnapshotReadGuard returns, or passes its own parameter on (applySnapshot\'s drain-grace retry), or nothing' }],
])

const scanOptions: ScanOptions = {
  memos: MEMO_FUNCTIONS,
  ports: new Map([...PORTS].map(([call, { file }]) => [call, file])),
  callbacks: new Map([...CALLBACKS].map(([key, { fns }]) => [key, fns])),
}
const repoScan = scanner(readRepo, scanOptions)

/**
 * Calls a conditional write's functions make that the scan cannot read through (a guard limit), kept
 * with why each changes nothing outside them. Keyed `file > site > callee`: where the call is written
 * (the named functions around it) and the callee as written.
 */
const READ_ONLY_CALLS = new Map<string, string>([
  ['src/utils/file-ops.ts > computeContentHash > crypto.createHash', 'node:crypto: a new hash object, fed the text and read at once'],
  ['src/utils/file-ops.ts > computeContentHash > crypto.createHash(\'sha256\').update', 'the new hash object\'s own update'],
  ['src/utils/file-ops.ts > computeContentHash > crypto.createHash(\'sha256\').update(content).digest', 'the new hash object\'s own digest'],
  ['src/utils/file-ops.ts > computeContentHash > crypto.createHash(\'sha256\').update(content).digest(\'hex\').slice', 'a method of a string (the digest)'],
  ['src/core/routines/run-start-deps.ts > defaultRunStartDeps > failSession > reason.slice', 'a method of a string (failSession\'s reason)'],
  ['src/core/session-error-kind.ts > classifySessionError > text.includes', 'a method of a string (the row\'s error message, lower-cased)'],
  ['src/core/session-prompts.ts > isBlankText > text.charCodeAt', 'a method of a string (the prompt text it judges)'],
  ['src/core/session-reconcile.ts > reconcileProcessStatus > sameTurn > sessionRunner.findSessionByClaudeId', 'SessionRunner.findSessionByClaudeId: a lookup in the runner\'s map of live sessions'],
  ['src/core/session-snapshot-apply.ts > applySnapshot > runnerEndedTurnAt > sessionRunner.findSessionByClaudeId', 'SessionRunner.findSessionByClaudeId: a lookup in the runner\'s map of live sessions'],
  ['src/core/session-snapshot-apply.ts > applySnapshot > runnerWork > sessionRunner.findSessionByClaudeId', 'SessionRunner.findSessionByClaudeId: a lookup in the runner\'s map of live sessions'],
  ['src/core/session-snapshot-apply.ts > applySnapshot > sameTurn > sessionRunner.findSessionByClaudeId', 'SessionRunner.findSessionByClaudeId: a lookup in the runner\'s map of live sessions'],
  ['src/core/session-snapshot-apply.ts > captureSnapshotReadGuard > sessionRunner.findSessionByClaudeId', 'SessionRunner.findSessionByClaudeId: a lookup in the runner\'s map of live sessions (the read guard applySnapshot is passed)'],
  ['src/core/sessions/instruction-notice.ts > toldOnto > (told.replaced??[]).map', 'a method of a list (the told statement\'s replaced lines), its callback read where it is written'],
  ['src/core/sessions/person-input-stamp.ts > inputsTakenBack > his > rows.includes', 'a method of a list (the ids of the rows he took back)'],
  ['src/core/sessions/person-input-stamp.ts > personInputStamp > sent.map', 'a method of a list (the rows of this send), its callback read where it is written'],
  ['src/core/sessions/person-input-stamp.ts > personInputStamp > now.some', 'a method of a list (the inputs made of this send), its callback read where it is written'],
  ['src/core/sessions/place-notice.ts > promptHash > createHash', 'node:crypto: a new hash object, fed the prompt text and read at once (place-notice heldPlace)'],
  ['src/core/sessions/place-notice.ts > promptHash > createHash(\'sha1\').update', 'the new hash object\'s own update'],
  ['src/core/sessions/place-notice.ts > promptHash > createHash(\'sha1\').update(prompt??\'\').digest', 'the new hash object\'s own digest'],
  ['src/core/sessions/place-notice.ts > promptHash > createHash(\'sha1\').update(prompt??\'\').digest(\'hex\').slice', 'a method of a string (the digest)'],
  ['src/providers/acp-session.ts > AcpSession > commitTerminal > log.session.info', 'a log line'],
  ['src/providers/claude-code-session.ts > ClaudeCodeSession > emitStatusChanged > log.session.info', 'a log line'],
  ['src/providers/claude-code-session.ts > ClaudeCodeSession > respondToControlRequest > settle > this._pendingPermissionRequests.has', 'a lookup in the session\'s map of open permission requests'],
  ['src/providers/claude-code-session.ts > SessionRunner > findAcpSession > this.acpSessions.get', 'a lookup in the runner\'s map of ACP sessions (writeTurnEnd\'s nobodyHolds)'],
  ['src/providers/claude-code-session.ts > SessionRunner > findAcpSession > this.acpSessions.values', 'the runner\'s ACP sessions, read in a loop (writeTurnEnd\'s nobodyHolds)'],
  ['src/providers/claude-code-session.ts > SessionRunner > init > nobodyHolds > this.sdkSessionMap.has', 'a lookup in the runner\'s map of SDK sessions (writeTurnEnd\'s nobodyHolds)'],
  ['src/providers/claude-code-session.ts > SessionRunner > init > writeTurnEnd > write > log.session.info', 'a log line'],
  ['src/providers/claude-code-session.ts > keepPersonEnd > log.session.info', 'a log line'],
  ['src/providers/stream-epoch-core.ts > streamEpochIdentity > epoch.indexOf', 'a method of a string (streamEpochIdentity takes the epoch as a string)'],
  ['src/providers/stream-epoch-core.ts > streamEpochIdentity > epoch.slice', 'a method of a string (streamEpochIdentity)'],
  ['src/core/sessions/session-stop.ts > confirm > saidByHost > isSnapshotCovered', 'session-snapshot-gate.ts isSnapshotCovered: a lookup in the map of the sessions a snapshot told'],
])

/** A finding the scan made: a change, a call it cannot read through (`call: X`, with where it is written), or `not known`. */
type Finding = { text: string; at?: string }
const findings = (fn: Fn): Finding[] => repoScan.findings(fn)
/** The READ_ONLY_CALLS key of a call the scan cannot read through, or null for a change or a `not known`. */
const callKey = (w: Finding): string | null => {
  if (w.text.includes('not known: ')) return null
  const at = w.text.lastIndexOf('call: ')
  return at < 0 || !w.at ? null : `${w.at} > ${w.text.slice(at + 'call: '.length)}`
}
/** A change or call the guard reports: anything but a call kept on READ_ONLY_CALLS. */
const reported = (w: Finding): boolean => {
  const key = callKey(w)
  return key === null || !READ_ONLY_CALLS.has(key)
}
const writesOutside = (fn: Fn): string[] => findings(fn).filter(reported).map((w) => w.text)

/** What each kind of line in a failure means, and which list it may go on. */
const FOUND_HELP = [
  'Each line is one finding of the scan, by kind:',
  '- a change (an assignment, a delete, a changing method): fix it, or keep it on CHANGES_OUTSIDE with why the pass that answered decides;',
  '- `call: X`: a call the scan cannot read through, a limit of the guard, not a finding that X changes anything: READ_ONLY_CALLS (`file > site > X`) only if X changes nothing;',
  '- `not known: ...`: the scan cannot decide (a chain past MAX_DEPTH, or calls that loop back and change something): restructure, it goes on no list.',
].join('\n')

const mentions = (n: ts.Node, names: string[]): boolean => identifiersIn(n).some((id) => names.includes(id))

describe('a session\'s status writes judge a row a person ended', () => {
  it('the status commit writes its patch as it is only for a delivery, and judges the rest', () => {
    const emit = method('ClaudeCodeSession', 'emitStatusChanged')
    const plain = calls(emit, 'updateSessionRecord')
    expect(plain.length).toBeGreaterThan(0)
    for (const call of plain) {
      let side: ts.Node = call
      while (ts.isAwaitExpression(side.parent) || ts.isParenthesizedExpression(side.parent)) side = side.parent
      const choice = side.parent
      expect(ts.isConditionalExpression(choice) && choice.whenFalse === side, `plain write at line ${line(call)} is not the other side of the rule`).toBe(true)
      const rule = choice as ts.ConditionalExpression
      // What decides: only a delivery opts out.
      expect(identifiersIn(rule.condition)).toEqual(['delivery', 'opts'])
      expect(calls(rule.whenTrue, 'keepPersonEnd').length, `line ${line(rule)}: the judged side calls keepPersonEnd`).toBe(1)
      const judged = calls(rule.whenTrue, 'updateSessionRecordConditionally')
      expect(judged.length).toBe(1)
      // The judged side's updates are keepPersonEnd itself, nothing around it.
      expect(squash(judged[0].arguments[1])).toBe('(row)=>keepPersonEnd(row,patch,sessionId,phase)')
    }
  })

  it('the status commit\'s other two judgements read as they do today', () => {
    const emit = method('ClaudeCodeSession', 'emitStatusChanged')
    // The decidedOn side: a live status lands unless the row ended since the decision, or a person's
    // end holds when asked.
    const decided = calls(emit, 'endedSince').map((c) => {
      let n: ts.Node = c
      while (!ts.isIfStatement(n)) n = n.parent
      return squash((n as ts.IfStatement).expression)
    })
    expect(decided).toEqual(['!endedSince(row,decidedOn)&&!(opts?.personEndHolds&&endedOnPurpose(row))'])
    // The merge path after the runner's write: a person's end drops every field it keeps.
    const merges: string[] = []
    walk(emit, (n) => { if (ts.isIfStatement(n) && squash(n.expression) === 'endedOnPurpose(current)') merges.push(squash(n)) })
    expect(merges).toEqual(['if(endedOnPurpose(current))for(constkeyofPERSON_END_KEEPS)deleteleft[key]'])
  })

  it('every conditional write in the status commit is judged by the row', () => {
    const emit = method('ClaudeCodeSession', 'emitStatusChanged')
    const conditional = calls(emit, 'updateSessionRecordConditionally')
    expect(conditional.length).toBeGreaterThan(0)
    for (const call of conditional) {
      const [, updatesArg, predicateArg] = call.arguments
      const updates = fnOf(emit, updatesArg)
      const predicate = fnOf(emit, predicateArg)
      // The updates judge the row they are built on, or the predicate reads a person's end on it.
      const judgedUpdates = !!updates && (calls(updates, 'keepPersonEnd').length > 0 || calls(updates, 'endedSince').length > 0 || mentions(updates, ['endedOnPurpose']))
      const judgedPredicate = !!predicate && mentions(predicate, ['endedOnPurpose'])
      expect(judgedUpdates || judgedPredicate, `line ${line(call)}: a conditional write in emitStatusChanged that judges no row`).toBe(true)
      // A section may run again (the session writer's conflict): its updates and predicate change
      // nothing but what they declare, so a second pass judges the whole patch on the row it finds.
      for (const fn of [updates, predicate]) {
        if (fn) expect(writesOutside(fn), `line ${line(call)}: a conditional write's function changes what it did not declare\n${FOUND_HELP}`).toEqual([])
      }
    }
  })

  it('keepPersonEnd keeps its one rule and the fields a person\'s end keeps', () => {
    const keep = functionNamed('keepPersonEnd')
    const ifs: ts.IfStatement[] = []
    walk(keep, (n) => { if (ts.isIfStatement(n)) ifs.push(n) })
    expect(ifs.map((s) => [squash(s.expression), squash(s.thenStatement)])).toEqual([['!endedOnPurpose(row)', 'returnpatch']])
    const returns: string[] = []
    walk(keep, (n) => { if (ts.isReturnStatement(n)) returns.push(squash(n)) })
    expect(returns).toEqual(['returnpatch', 'returnrest'])
    expect(squash(keep).includes('for(constkeyofPERSON_END_KEEPS)deleterest[key]')).toBe(true)
    let keeps: string[] | null = null
    walk(src, (n) => {
      if (ts.isVariableDeclaration(n) && n.name.getText() === 'PERSON_END_KEEPS') {
        const strings: string[] = []
        walk(n.initializer!, (m) => { if (ts.isStringLiteral(m)) strings.push(m.text) })
        keeps = strings.sort()
      }
    })
    expect(keeps).toEqual(PERSON_END_KEEPS)
  })

  it('the process exit writes every patch through exitWriteOn, which is keepPersonEnd and the pid gone', () => {
    const exit = method('ClaudeCodeSession', 'handleRemoteProcessExit')
    expect(calls(exit, 'updateSessionRecord').map(line), 'plain writes in handleRemoteProcessExit, by line').toEqual([])
    const judged = calls(exit, 'updateSessionRecordConditionally')
    // Each write judges the row in its own section: its updates are exitWriteOn itself, it passes every row.
    expect(judged.map((c) => [squash(c.arguments[1]), squash(c.arguments[2]), squash(c.arguments[3])])).toEqual([
      ['(row)=>exitWriteOn(row,teardown,sid,\'expectedteardownexit\',exiting)', '()=>true', '{judgeStub:true}'],
      ['(row)=>exitWriteOn(row,patch,sid,\'processexit\',exiting)', '()=>true', '{judgeStub:true}'],
    ])
    // Every patch of the exit goes through that one write: the archive, the error kind, the error status.
    const writeFn = judged[1]!.parent
    expect(isFn(writeFn) && ts.isVariableDeclaration(writeFn.parent) && writeFn.parent.name.getText()).toBe('write')
    let viaWrite = 0
    walk(exit, (n) => { if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'write') viaWrite++ })
    expect(viaWrite).toBe(3)
    const rule = functionNamed('exitWriteOn')
    const returns: string[] = []
    walk(rule, (n) => { if (ts.isReturnStatement(n)) returns.push(squash(n)) })
    // Its own rule: a person's end, over the process it was about (spawned at or before it); then
    // keepPersonEnd, and the pid only when the row names the exiting process's.
    expect(returns).toEqual([
      'returnpatch',
      'return\'pid\'inpatch&&exiting.pid!=null&&row.pid===exiting.pid?{...kept,pid:undefined}:kept',
    ])
    const ifs: string[] = []
    walk(rule, (n) => { if (ts.isIfStatement(n)) ifs.push(squash(n.expression)) })
    expect(ifs).toEqual(['!personEndOutlives(row,exiting)'])
    expect(squash(rule).includes('constkept=keepPersonEnd(row,patch,sessionId,phase)')).toBe(true)
    // The one judgment: a person's end, made at or after the exiting process was spawned.
    const judge: string[] = []
    walk(functionNamed('personEndOutlives'), (n) => { if (ts.isReturnStatement(n)) judge.push(squash(n)) })
    expect(judge).toEqual(['returnendedOnPurpose(row)&&exiting.spawnedAtMs<=Date.parse(row.status_history![0]!.timestamp)'])
    // The process it reads is read before the exit forgets it.
    expect(squash(exit).includes('constexiting:ExitingProcess={spawnedAtMs:this._spawnedAtMs,pid:this.pid,lost:code===-1}')).toBe(true)
  })

  it('the exit\'s turn end says a person\'s end by the same judgment as its writes, and by nothing else', () => {
    const say = method('ClaudeCodeSession', 'sayExitTurnEnd')
    // Every verdict it says is personEndOutlives on a row: read at once, or after a pending stop's try.
    const verdicts: string[] = []
    walk(say, (n) => {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'say') verdicts.push(squash(n.arguments[0]!))
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'then'
        && n.arguments.length === 1 && ts.isIdentifier(n.arguments[0]!) && n.arguments[0].text === 'say') verdicts.push('then(say)')
    })
    expect(verdicts).toEqual(['!!row&&personEndOutlives(row,exiting)', 'then(say)'])
    const returns: string[] = []
    walk(say, (n) => { if (ts.isReturnStatement(n) && n.expression) returns.push(squash(n.expression)) })
    expect(returns).toEqual(['!!now&&personEndOutlives(now,exiting)', 'false'])
    // The exit says its turn end only through it.
    const exit = method('ClaudeCodeSession', 'handleRemoteProcessExit')
    expect(squash(exit).includes('bus.emit(EventNames.SESSION_ERROR')).toBe(false)
    expect(squash(exit).includes('this.sayExitTurnEnd(errMsg,startRecovering,exiting)')).toBe(true)
  })

  it('every emitStatusChanged call that opts out of the rule is listed with its reason', () => {
    const seen = new Map<string, number[]>()
    for (const call of calls(src, 'emitStatusChanged')) {
      if (!ts.isPropertyAccessExpression(call.expression)) continue
      const opts = call.arguments[3]
      const kinds: string[] = []
      if (opts && ts.isObjectLiteralExpression(opts)) {
        if (propNamed(opts, 'decidedOn')) kinds.push('decidedOn')
        if (propNamed(opts, 'delivery')) kinds.push('delivery')
      } else if (opts) kinds.push('options not written out')
      for (const kind of kinds) {
        const key = `${siteOf(call).site} [${kind}]`
        seen.set(key, [...(seen.get(key) ?? []), line(call)])
      }
    }
    const counts = Object.fromEntries([...seen].map(([key, lines]) => [key, lines.length]))
    expect(counts, `opt-outs at: ${JSON.stringify(Object.fromEntries(seen))}`).toEqual(
      Object.fromEntries([...OPT_OUTS].map(([key, { count }]) => [key, count])))
  })

  it('the init line\'s status write keeps a person\'s end when the same process opens a new turn', () => {
    const inits = calls(method('ClaudeCodeSession', '_handleStreamLine'), 'emitStatusChanged').filter((call) => {
      const opts = call.arguments[3]
      return !!opts && ts.isObjectLiteralExpression(opts) && !!propNamed(opts, 'decidedOn')
    })
    expect(inits.length).toBe(1)
    for (const call of inits) {
      const opts = call.arguments[3] as ts.ObjectLiteralExpression
      expect(!!propNamed(opts, 'personEndHolds'), `line ${line(call)}: the init's write says whether a person's end holds`).toBe(true)
    }
    // The decidedOn side of the status commit reads it, and judges a person's end with it.
    const emit = method('ClaudeCodeSession', 'emitStatusChanged')
    const judged = calls(emit, 'endedSince').map((c) => {
      let fn: ts.Node = c
      while (!isFn(fn)) fn = fn.parent
      return fn
    })
    expect(judged.some((fn) => mentions(fn, ['personEndHolds']) && mentions(fn, ['endedOnPurpose'])), 'the decidedOn write judges a person\'s end when asked').toBe(true)
  })

  it('every process_status write is judged by the row, an end, or reviewed', () => {
    const seen = new Map<string, Array<{ line: number; node: ts.Node; fn: Fn | null }>>()
    const note = (file: string, n: ts.Node): void => {
      const { site, fn } = siteOf(n)
      const key = `${file} > ${site}`
      seen.set(key, [...(seen.get(key) ?? []), { line: line(n), node: n, fn }])
    }
    for (const file of STATUS_FILES) {
      walk(parse(file), (n) => {
        if (ts.isObjectLiteralExpression(n) && propNamed(n, 'process_status')) note(file, n)
        // An assignment to a process_status property is a write too (`patch.process_status = ...`).
        if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
          const left = n.left
          const named = ts.isPropertyAccessExpression(left) ? left.name.text
            : ts.isElementAccessExpression(left) && ts.isStringLiteral(left.argumentExpression) ? left.argumentExpression.text : null
          if (named === 'process_status') note(file, n)
        }
      })
    }
    const counts = Object.fromEntries([...seen].map(([site, at]) => [site, at.length]))
    expect(counts, `status writes at: ${JSON.stringify(Object.fromEntries([...seen].map(([s, at]) => [s, at.map((a) => a.line)])))}`).toEqual(
      Object.fromEntries([...STATUS_WRITES].map(([site, { count }]) => [site, count])))

    for (const [site, { kind }] of STATUS_WRITES) {
      for (const at of seen.get(site) ?? []) {
        if (kind === 'judged') {
          // Judged inside the write: the conditional write, and the person's end read on its row.
          expect(at.fn && calls(at.fn, 'updateSessionRecordConditionally').length > 0, `${site} line ${at.line}: a conditional write`).toBe(true)
          expect(at.fn && mentions(at.fn, ['endedOnPurpose', 'keepPersonEnd', 'exitWriteOn']), `${site} line ${at.line}: judges a person's end`).toBe(true)
          // No plain write beside it but the listed ones (one reusing the judged patch would pass the above).
          expect(at.fn ? calls(at.fn, 'updateSessionRecord').length : -1, `${site}: plain updateSessionRecord calls`).toBe(JUDGED_PLAIN.get(site))
        } else if (kind === 'end') {
          const status = ts.isObjectLiteralExpression(at.node) ? propNamed(at.node, 'process_status') : undefined
          const value = status && ts.isPropertyAssignment(status) && ts.isStringLiteral(status.initializer) ? status.initializer.text : null
          expect(['stopped', 'error'], `${site} line ${at.line}: an end writes no live status`).toContain(value)
          // An end is still written by a conditional write, never a plain one (the process exit sat on
          // this list as "an end over any end" while it wrote an error over a person's Stop).
          expect(at.fn && calls(at.fn, 'updateSessionRecordConditionally').length > 0, `${site} line ${at.line}: an end's conditional write`).toBe(true)
          expect(at.fn ? calls(at.fn, 'updateSessionRecord').map(line) : null, `${site}: plain updateSessionRecord calls beside an end`).toEqual([])
        }
      }
    }
  })
})

/**
 * A conditional write's updates and predicate, at a call in src/ that changes a name from outside
 * them, kept with its reason: the pass that answered must decide it (a later pass's value replaces
 * an earlier one's), except where the reason says otherwise.
 */
const CHANGES_OUTSIDE = new Map<string, { writes: string[]; reason: string }>([
  ['src/core/sessions/session-lifecycle.ts > patchSession', { writes: ['refused=textMoved(current.human_note,human_noteasstring,expectedHash)'],
    reason: 'set on every pass the predicate judges, so the pass that answered decides: a refusal answers null at once, and a pass that writes cleared it' }],
  ['src/core/sessions/instruction-notice.ts > recordTold', { writes: ['patch.taskRoutingNoted=next'],
    reason: 'the predicate fills the patch from the whole row (its prompt texts: the updates function gets only stubs), on every pass that passes; recordTold says told from the write\'s answer, null when a pass refuses' }],
  ['src/core/sessions/place-notice.ts > recordTold', { writes: ['patch.placeNoted={...stated,...statementBoundary(current),...(prior?{prior}:{})}'],
    reason: 'the predicate fills the patch from the whole row (heldPlace reads the prompt text\'s hash: the updates function gets only stubs), on every pass, and always passes: the pass that answered wrote what it filled, and nothing reads the patch after' }],
  ['src/core/session-snapshot-apply.ts > applySnapshot', { writes: ['statusChanged=current.process_status!==projected'],
    reason: 'assigned on every pass that gets past the predicate\'s first refusals, before any later return: the pass that answered set it, and it is read only after an answer (a null answer returns first)' }],
  ['src/providers/claude-code-session.ts > ClaudeCodeSession > healStaleWatermark', { writes: ['movedOn=refuse?current:undefined'],
    reason: 'set on every pass the predicate judges, so the pass that answered decides; left from an earlier pass only when a later pass finds no row at all, and the attach then seeds its watermark from a row that is gone, which no write reads again (the tracker answers null for both a refusal and a missing row)' }],
])

/**
 * Conditional writes whose updates or predicate is a parameter of a function whose callers the guard
 * cannot all read: one no call in the same file reaches by name, or one callers elsewhere may call
 * (exported, a class's method, an object's member: its same-file calls are read too). Kept with its
 * reason. A parameter of a function only its own file can call is read at those calls (each argument
 * there that is a function).
 */
const PASSED_IN = new Map<string, { count: number; reason: string }>([
  ['src/core/sessions/context-full-recovery.ts > defaultDeps > saveSession', { count: 1,
    reason: 'the default deps\' saveSession: its file\'s calls pass a patch written out (read above); deps are given only by the class\'s owner and by tests, and the tracker runs no patch' }],
  ['src/core/sessions/idle-compaction.ts > defaultDeps > saveSession', { count: 1,
    reason: 'the default deps\' saveSession: its file\'s calls pass a patch written out (read above); deps are given only by the class\'s owner and by tests, and the tracker runs no patch' }],
  ['src/core/sessions/prompt-refresh-respawn.ts > defaultDeps > saveSession', { count: 1,
    reason: 'the default deps\' saveSession: its file\'s calls pass a patch written out (read above); deps are given only by the class\'s owner and by tests, and the tracker runs no patch' }],
  ['src/core/sessions/safeguard-switch.ts > defaultDeps > saveSession', { count: 1,
    reason: 'the default deps\' saveSession: its file\'s calls pass a patch written out (read above); deps are given only by the class\'s owner and by tests, and the tracker runs no patch' }],
])

/**
 * Updates arguments that are neither a function the scan reads nor an object literal: a patch built
 * before the call, kept with its reason and the arguments as written (squashed), in order.
 */
const UNREAD_ARGS = new Map<string, { args: string[]; reason: string }>([
  ['src/core/session-health-monitor.ts > SessionHealthMonitor > checkInner', { args: ['updates'], reason: 'the end of a process its probe found gone, built before the call from the task\'s phase and whether its output holds a result: a value, run by nothing' }],
  ['src/core/hints/hint-send.ts > writeHintState', { args: ['patch'], reason: 'a patch the caller\'s change function built before the write: a value, run by nothing' }],
  ['src/core/sessions/instruction-notice.ts > recordTold', { args: ['patch'], reason: 'the patch its predicate fills (CHANGES_OUTSIDE): a value, run by nothing' }],
  ['src/core/sessions/place-notice.ts > recordTold', { args: ['patch'], reason: 'the patch its predicate fills (CHANGES_OUTSIDE): a value, run by nothing' }],
  ['src/core/sessions/session-binding.ts > bindHere', { args: ['patch'], reason: 'the binding\'s fields (lane, task, project), built before the write: a value, run by nothing' }],
  ['src/core/sessions/session-binding.ts > bindOnHost', { args: ['next', 'back'], reason: 'the binding\'s fields and the ones the row had before, both built before the first write: values, run by nothing' }],
  ['src/core/sessions/session-lifecycle.ts > patchSession', { args: ['updates'], reason: 'the fields the client sent, checked and built before the write: a value, run by nothing' }],
])

/** Conditional writes judged since CHECKED was last counted whose functions change nothing: the site, and why it is one. */
const JUDGED_CLEAN = new Map<string, string>([
  ['src/core/session-health-monitor.ts > SessionHealthMonitor > checkInner > writeDeath', 'the end of a process its probe found gone (writeDeath); its predicate only compares the row\'s status, its time and its pid with the row that was probed, and a null answer means the turn ended or went on meanwhile, so that row stands'],
  ['src/core/pods/sessions-back.ts > bringBack', 'both patches are the loss mark alone, no status: a session brought back after its machine was lost, built from the row as it is in the write; their predicates only read that mark and whether its CLI is up, and a null answer means the mark is another loss\'s or its turn is not told yet'],
  ['src/core/sessions/task-complete-stop.ts > oweUntilAwayWorkKnown', 'the patch is the stop still owed to the host, no status; its predicate only asks that it is not owed already, and a null answer means it is'],
  ['src/core/sessions/kept-session-patch.ts > patchKeptSession', 'the patch is the note alone, no status, so a person\'s end stands; its predicate only compares the note with the one the text was settled against, and a lost race is read from the write\'s answer and settled again'],
  ['src/core/sessions/session-binding.ts > bindHere', 'the patch is the binding alone (lane, task, project), no status; its predicate only compares who judges the row and where it runs with the row its caller read, and a row that changed hands is read from the write\'s answer and bound once more on the row as it is'],
  ['src/core/sessions/session-binding.ts > bindOnHost > onCopy', 'the same comparison on the leader\'s copy of a row its host judges; a null answer ends the bind before the host is asked, or leaves the copy as the host\'s next record says'],
  ['src/core/sessions/side-thread-manager.ts > SideThreadManager > retireSession', 'the patch is the archive mark alone; its predicate only compares who judges the row and where it runs with the row read before the stop, and a null answer leaves the record for the next sweep'],
  ['src/core/sessions/session-lifecycle.ts > putSessionModeBack', 'the patch is the mode alone (and auto\'s kept denial with it), no status; its predicate only compares the row\'s mode with the pick the CLI did not take, and a null answer means a newer pick stands, which its caller tells the CLI'],
  ['src/providers/host-saved-mode.ts > savedModeNotKept', 'the patch is the mode alone, no status: the mode the session started in, once its host was told a saved one four times and surely took none; its predicate only compares who judges the row and its mode with the saved one, and a null answer means a newer mode stands'],
  ['src/providers/host-start-seed.ts > seedStoppedBeforeHandOver', 'a start a person stopped before it was handed to its host: the patch is the person\'s end (and the mark of a start whose CLI never ran), written only while the row still waits for its spawn with no process known, as failUnspawnedStart writes a failure; the second write is that mark alone, for a row the stop\'s own confirmation ended first'],
  ['src/providers/claude-code-session.ts > ClaudeCodeSession > _handleStreamLine', 'the patch is the mode the CLI\'s line names, no status; its predicate only looks the session up in the set of records whose mode no CLI answered for (untold-mode.ts), and a null answer keeps the saved pick, which this CLI is told next'],
  ['src/core/sessions/person-input-stamp.ts > inputsTakenBack', 'the patch is his kept inputs alone, no status: those that went as the rows he took back lose their chat mark; its predicate only looks for such an input in the row, and a null answer means there is none to change'],
  ['src/providers/claude-code-session.ts > SessionRunner > stampPersonInput', 'the patch is when he last wrote and the rows of his last inputs, no status: built from the row as it is in the write, so two sends at once keep both; its predicate takes every row'],
  ['src/providers/claude-code-session.ts > ClaudeCodeSession > settleLaunchMode', 'the patch is the mode this start came to and its mark, no status, read from the instance in the write; its predicate only asks whether a pick waits for the CLI'],
])

/** Every function the guard reads at a conditional write in src/ today; one more or fewer changes it.
 *  92: applySnapshot's patch is a function since 2026-12-25 (the patch built before the write, with or without its
 *  time by what the row reads); its predicate is one of CHANGES_OUTSIDE.
 *  93: seedStoppedBeforeHandOver (host-start-seed.ts) makes two conditional writes, one site in JUDGED_CLEAN.
 *  96: a person's Stop writes, ends and takes back its mark (sessions/person-stop.ts).
 *  98: a turn of an ACP engine a restart cut is written stopped, patch and predicate (sessions/cut-acp-turns.ts).
 *  100: his inputs are stamped, and taken back, each with a patch and a predicate read, one site each in JUDGED_CLEAN
 *  (sessions/person-input-stamp.ts).
 *  106: what one input of his speaks to is noted on it, a patch and a predicate that always holds (inputSpeaksTo there).
 *  112: the loss of a machine is marked as told and as gone on with, and a stop is owed until what was done away is
 *  known, each a patch and a predicate (pods/sessions-back.ts, sessions/task-complete-stop.ts).
 *  107: the mode a start came to is saved, a patch and a predicate read, one site in JUDGED_CLEAN (settleLaunchMode).
 *  114: what a running process's Walnut mount is now, a patch and a predicate (noteWalnutMountVerdict). */
const CHECKED = 114 + JUDGED_CLEAN.size

/** An argument as written, through `x as T`, `x satisfies T` and parentheses. */
const unwrap = (e: ts.Expression): ts.Expression => {
  let x = e
  while (ts.isAsExpression(x) || ts.isSatisfiesExpression(x) || ts.isParenthesizedExpression(x)) x = x.expression
  return x
}
/** A patch written out: an object literal, or a choice between two. */
const literalPatch = (e: ts.Expression): boolean => {
  const x = unwrap(e)
  return ts.isObjectLiteralExpression(x) || (ts.isConditionalExpression(x) && literalPatch(x.whenTrue) && literalPatch(x.whenFalse))
}
const hasExport = (n: ts.Node): boolean => (ts.getCombinedModifierFlags(n as ts.Declaration) & ts.ModifierFlags.Export) !== 0
/** A function callers in other files may call: exported (itself or the const holding it), a class's method, an object's member. */
const openToOthers = (fn: Fn): boolean => ts.isMethodDeclaration(fn) || ts.isPropertyAssignment(fn.parent)
  || (ts.isFunctionDeclaration(fn) && hasExport(fn))
  || (ts.isVariableDeclaration(fn.parent) && ts.isVariableStatement(fn.parent.parent.parent) && hasExport(fn.parent.parent.parent))

/** The files of a directory of this repository, depth first, each directory's entries in name order. */
function filesUnder(dir: string, keep: (rel: string) => boolean): string[] {
  const out: string[] = []
  const entries = fs.readdirSync(path.join(repoRoot, dir), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  for (const e of entries) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) out.push(...filesUnder(rel, keep))
    else if (keep(rel)) out.push(rel)
  }
  return out
}
const srcHolding = (text: string): string[] => filesUnder('src', (rel) => /\.tsx?$/.test(rel) && fs.readFileSync(path.join(repoRoot, rel), 'utf8').includes(text))

describe('every conditional write in src/ changes only what its functions declare', () => {
  const files = srcHolding('updateSessionRecordConditionally')

  it('each call\'s updates and predicate change nothing from outside them, or are kept with their reason', () => {
    const found = new Map<string, string[]>()
    const passedIn = new Map<string, number>()
    const unread = new Map<string, string[]>()
    const readOnlySeen = new Set<string>()
    let checked = 0
    const checkedSites = new Set<string>()
    const check = (site: string, fn: Fn): void => {
      checked++
      checkedSites.add(site)
      const all = findings(fn)
      for (const w of all) if (!reported(w)) readOnlySeen.add(callKey(w)!)
      const writes = all.filter(reported).map((w) => (callKey(w) && !READ_ONLY_CALLS.has(callKey(w)!) ? `${w.text}   (at ${w.at})` : w.text))
      if (writes.length > 0) found.set(site, [...(found.get(site) ?? []), ...writes])
    }
    const count = (map: Map<string, number>, site: string): void => { map.set(site, (map.get(site) ?? 0) + 1) }
    const unreadArg = (site: string, arg: ts.Expression): void => { unread.set(site, [...(unread.get(site) ?? []), squash(arg)]) }
    for (const file of files) {
      const source = repoScan.parse(file)!
      for (const call of calls(source, 'updateSessionRecordConditionally')) {
        const site = `${file} > ${siteOf(call).site}`
        for (const raw of [call.arguments[1], call.arguments[2]]) {
          if (!raw || literalPatch(raw)) continue
          const arg = unwrap(raw)
          const fn = isFn(arg) ? arg : ts.isIdentifier(arg) ? resolveFn(arg, arg.text) : null
          if (fn && fn !== 'param') { check(site, fn); continue }
          if (!fn || !ts.isIdentifier(arg)) { unreadArg(site, raw); continue }
          // A parameter: read what the same file's calls of that function pass in its place.
          let owner: ts.Node | undefined = arg.parent
          while (owner && !(isFn(owner) && owner.parameters.some((q) => ts.isIdentifier(q.name) && q.name.text === arg.text))) owner = owner.parent
          const ownerFn = owner as Fn
          const at = ownerFn.parameters.findIndex((q) => ts.isIdentifier(q.name) && q.name.text === arg.text)
          const name = fnName(ownerFn)
          const callers = name ? calls(source, name).filter((c) => !isFn(c.parent) || c.parent !== ownerFn) : []
          // Callers in other files are not read: kept with its reason, its same-file calls read all the same.
          if (callers.length === 0 || openToOthers(ownerFn)) count(passedIn, site)
          for (const c of callers) {
            const given = c.arguments[at]
            if (!given || literalPatch(given)) continue
            const plain = unwrap(given)
            const givenFn = isFn(plain) ? plain : ts.isIdentifier(plain) ? resolveFn(plain, plain.text) : null
            if (givenFn && givenFn !== 'param') check(`${file} > ${siteOf(c).site}`, givenFn)
            else unreadArg(`${file} > ${siteOf(c).site}`, given)
          }
        }
      }
    }
    expect(checked).toBe(CHECKED)
    expect([...JUDGED_CLEAN.keys()].filter((site) => !checkedSites.has(site)), 'JUDGED_CLEAN: a site no longer there').toEqual([])
    expect(Object.fromEntries(found), `findings not kept as listed (CHANGES_OUTSIDE holds the changes, READ_ONLY_CALLS the calls)\n${FOUND_HELP}`).toEqual(
      Object.fromEntries([...CHANGES_OUTSIDE].map(([site, { writes }]) => [site, writes])))
    expect(Object.fromEntries(passedIn), 'PASSED_IN: a write handed a parameter whose callers are not all read').toEqual(
      Object.fromEntries([...PASSED_IN].map(([site, { count: n }]) => [site, n])))
    expect(Object.fromEntries(unread), 'UNREAD_ARGS: an updates argument that is neither a function read nor a patch written out').toEqual(
      Object.fromEntries([...UNREAD_ARGS].map(([site, { args }]) => [site, args])))
    // Each kept read-only call is still made (one no longer made comes off the list); one more changes this number.
    expect([...readOnlySeen].sort(), 'READ_ONLY_CALLS: an entry no call uses any more').toEqual([...READ_ONLY_CALLS.keys()].sort())
    expect(READ_ONLY_CALLS.size).toBe(31)
    expect([...repoScan.memosMet].sort(), 'MEMO_FUNCTIONS: an entry no call reaches any more').toEqual([...MEMO_FUNCTIONS.keys()].sort())
    expect([...repoScan.callbacksMet].sort(), 'CALLBACKS: an entry no call reaches any more').toEqual([...CALLBACKS.keys()].sort())
  })

  it('a memo function is read again when it or a function of its file it calls changes', () => {
    for (const [key, { digest }] of MEMO_FUNCTIONS) {
      const [file, name] = key.split(' > ')
      expect(memoDigest(declaredFn(repoScan, file!, name!)), `${key}: read it again, and if its only change outside is still a memo, replace the digest`).toBe(digest)
    }
  })

  it('every caller of applySnapshot passes the read guard captureSnapshotReadGuard returns, its own parameter on, or nothing', () => {
    const seen: string[] = []
    for (const file of srcHolding('applySnapshot(')) {
      for (const call of calls(repoScan.parse(file)!, 'applySnapshot')) {
        const guard = call.arguments[3]
        const where = `${file} > ${siteOf(call).site}`
        if (!guard) { seen.push(`${where}: none`); continue }
        const x = unwrap(guard)
        const b = ts.isIdentifier(x) ? bindingOf(x, x.text) : null
        if (b?.kind === 'param' && fnName(b.fn) === 'applySnapshot' && file === 'src/core/session-snapshot-apply.ts') { seen.push(`${where}: its parameter`); continue }
        const init = b?.kind === 'var' && !b.element && b.decl.initializer ? squash(b.decl.initializer) : squash(x)
        seen.push(`${where}: ${/^awaitcaptureSnapshotReadGuard\(/.test(init) ? 'the read guard' : init}`)
      }
    }
    expect(seen.sort()).toEqual([
      // The row was made in this very drain, and this is the first its host says of it: there is nothing older to guard.
      'src/core/offline-merge/adopted-state.ts > settleAdopted: none',
      'src/core/session-health-monitor.ts > SessionHealthMonitor > checkSnapshotPull > runClass: the read guard',
      'src/core/session-snapshot-apply.ts > applySnapshot: its parameter',
      'src/core/sessions/session-lifecycle.ts > recheckSession: none',
      'src/providers/daemon-connection.ts > DaemonConnection > applyHostRecord: the read guard',
      'src/providers/daemon-connection.ts > DaemonConnection > recoverDisconnectedSessions: the read guard',
      'src/providers/remote-session-manager.ts > RemoteSessionManager > handleDaemonEvent: none',
    ])
  })

  it('a name read through a port is the tracker\'s own function, on the leader\'s port and a host\'s', () => {
    expect(squash(repoScan.parse('src/core/sessions/session-port-leader.ts')!).includes('loadTracker:()=>import(\'../session-tracker.js\')')).toBe(true)
    const host = repoScan.parse('src/core/session-channel/host-port.ts')!
    const text = squash(host)
    expect(text.includes('constbase=o.base??leaderSessionPort')).toBe(true)
    expect(text.includes('constt=():SessionTrackerPort=>base.records.tracker')).toBe(true)
    expect(text.includes('records:{tracker,loadTracker:async()=>tracker}')).toBe(true)
    const names = [...repoScan.portNames].map((k) => k.split(' > ')[1]!).sort()
    expect(names.length).toBeGreaterThan(0)
    for (const name of names) expect(text.includes(`${name}:callThrough(t,'${name}')`), `host-port.ts: ${name} calls through to the leader's tracker`).toBe(true)
  })

  /** A scanner over files given as text, and the function passed third to the first `update(...)` call of `file`. */
  const fixture = (files: Record<string, string>, opts: ScanOptions = {}) => {
    const s = scanner((rel) => files[rel], opts)
    return (file = 'src/x.ts'): string[] => {
      let target: Fn | null = null
      walk(s.parse(file)!, (n) => {
        if (!target && ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'update' && n.arguments[2] && isFn(n.arguments[2])) target = n.arguments[2] as Fn
      })
      return s.writesOutside(target!)
    }
  }
  const one = (text: string): string[] => fixture({ 'src/x.ts': text })()

  it('the scan sees a change through a list, a set, a map, Object.assign and a local helper', () => {
    expect(one('const seen = []; update(id, {}, (row) => { seen.push(row.id); return true })')).toEqual(['seen.push(row.id)'])
    expect(one('const ids = new Set(); update(id, {}, (row) => { ids.add(row.id); return true })')).toEqual(['ids.add(row.id)'])
    expect(one('const m = new Map(); update(id, {}, (row) => { m.set(row.id, 1); return true })')).toEqual(['m.set(row.id,1)'])
    expect(one('const patch = {}; update(id, {}, (row) => { Object.assign(patch, row); return true })')).toEqual(['Object.assign(patch,row)'])
    expect(one('const patch = {}; const drop = (k) => { delete patch[k] }; update(id, {}, (row) => { drop(row.k); return true })')).toEqual(['drop: deletepatch[k]'])
    // A predicate written as a function expression is read as an arrow is.
    expect(one('const seen = []; update(id, {}, function (row) { seen.push(row.id); return true })')).toEqual(['seen.push(row.id)'])
    // What the function declares itself, and a fresh value, are its own.
    expect(one('update(id, {}, (row) => { const left = { ...row }; delete left.k; [...row.ids].sort(); return true })')).toEqual([])
  })

  it('the scan sees a callback, an option, a method of this and a call it cannot read', () => {
    // Round 1's N1b shape: the caller's callback, called from inside the predicate.
    expect(one('function write(opts) { return update(id, {}, (row) => { if (row.taken) opts.gaveWay?.(); return true }) }')).toEqual(['call: opts.gaveWay'])
    expect(one('function write(cb) { return update(id, {}, (row) => { cb(); return true }) }')).toEqual(['call: cb'])
    // A method of the same class is read through; a member of this that is no method is a call it cannot read.
    expect(one('class S { gaveWay = false; noteGaveWay() { this.gaveWay = true } write() { return update(id, {}, (row) => { this.noteGaveWay(); return true }) } }')).toEqual(['this.noteGaveWay: this.gaveWay=true'])
    expect(one('class S { write() { return update(id, {}, (row) => { this.hooks.onTaken(); return true }) } }')).toEqual(['call: this.hooks.onTaken'])
    // A package's function, and a value from elsewhere, are not read: reported.
    expect(one('import { mark } from \'some-package\'\nupdate(id, {}, (row) => { mark(row); return true })')).toEqual(['call: mark'])
    expect(one('const { mark } = port()\nupdate(id, {}, (row) => { mark(row); return true })')).toEqual(['call: mark'])
    // A global's function is no call it reports.
    expect(one('update(id, {}, (row) => String(row.id) !== \'\' && Number.isFinite(row.n))')).toEqual([])
  })

  it('the scan reads an imported function through, to any depth: a mutator is red, a pure helper green', () => {
    const tree = {
      'src/x.ts': 'import { dropKept, isEnded, judge } from \'./helpers.js\'\nconst patch = {}\nupdate(id, {}, (row) => { dropKept(patch, row); return isEnded(row) })',
      'src/pure.ts': 'import { isEnded } from \'./helpers.js\'\nupdate(id, {}, (row) => isEnded(row))',
      'src/deep.ts': 'import { judge } from \'./helpers.js\'\nconst patch = {}\nupdate(id, {}, (row) => judge(patch, row))',
      'src/own.ts': 'import { dropKept } from \'./helpers.js\'\nupdate(id, {}, (row) => { const left = { ...row }; dropKept(left, row); return true })',
      'src/helpers.ts': [
        'export function dropKept(patch, row) { for (const k of row.keep) delete patch[k] }',
        'export const isEnded = (row) => row.status === \'stopped\' && endedBy(row)',
        'function endedBy(row) { return row.by === \'user\' }',
        'export { sift as judge } from \'./sift.js\'',
      ].join('\n'),
      'src/sift.ts': 'import { trim } from \'./trim.js\'\nexport function sift(p, r) { return trim(p, r.k) }',
      'src/trim.ts': 'export function trim(p, k) { delete p[k]; return true }',
    }
    const scan = fixture(tree)
    expect(scan('src/x.ts')).toEqual(['dropKept: deletepatch[k]'])
    expect(scan('src/pure.ts')).toEqual([])
    // Pure itself, it hands its argument two calls down to one that changes it.
    expect(scan('src/deep.ts')).toEqual(['judge: trim: deletep[k]'])
    // Handed a value the predicate made itself: its own.
    expect(scan('src/own.ts')).toEqual([])
  })

  // B2: a name bound to a value from outside is not the function's own, however it got there.
  it('a local alias of a value from outside is that value: a change or call through it is reported', () => {
    expect(one('const seen = new Set()\nupdate(id, {}, (row) => { const s = seen; s.add(row.id); return true })')).toEqual(['s.add(row.id)'])
    expect(one('function write(opts) { const seen = opts.seen; return update(id, {}, (row) => { seen.add(row.id); return true }) }')).toEqual(['seen.add(row.id)'])
    expect(one('const patch = {}\nupdate(id, {}, (row) => { const left = patch; delete left.k; return true })')).toEqual(['deleteleft.k'])
    // A local given another value later takes that value's origin too.
    expect(one('const patch = {}\nupdate(id, {}, (row) => { let left = {}; left = patch; delete left.k; return true })')).toEqual(['deleteleft.k'])
    expect(one('function write(opts) { return update(id, {}, (row) => { const cb = opts.onTaken; cb(); return true }) }')).toEqual(['call: cb'])
    // Why a fresh local is safe: a copy (a literal, a new Set) is the function's own, whatever it was filled from.
    expect(one('update(id, {}, (row) => { const left = { ...row }; delete left.k; const ids = new Set(row.ids); ids.add(1); return true })')).toEqual([])
  })

  it('a destructured callback is a call the scan cannot place', () => {
    expect(one('function write(opts) { return update(id, {}, (row) => { const { gaveWay } = opts; gaveWay?.(); return true }) }')).toEqual(['call: gaveWay'])
    expect(one('function write({ onTaken }) { return update(id, {}, (row) => { onTaken(); return true }) }')).toEqual(['call: onTaken'])
  })

  it('a loop or callback variable over a collection from outside is that collection\'s element', () => {
    expect(one('class S { waiters = []; write() { return update(id, {}, (row) => { for (const w of this.waiters) w.done = true; return true }) } }')).toEqual(['w.done=true'])
    expect(one('class S { waiters = []; write() { return update(id, {}, (row) => { for (const w of this.waiters) w.settle(row); return true }) } }')).toEqual(['call: w.settle'])
    expect(one('class S { waiters = []; write() { return update(id, {}, (row) => { this.waiters.forEach((w) => { w.done = true }); return true }) } }'))
      .toEqual(['call: this.waiters.forEach', 'w.done=true'])
    // Over the function's own value (the row): its own elements.
    expect(one('update(id, {}, (row) => { for (const k of row.keep) k.used = true; row.ids.forEach((i) => { i.n = 1 }); return true })')).toEqual([])
  })

  it('a method of a module\'s or a closure\'s object is read through, or reported', () => {
    expect(one('let taken = 0\nconst hooks = { mark() { taken++ } }\nupdate(id, {}, (row) => { hooks.mark(); return true })')).toEqual(['hooks.mark: taken++'])
    expect(one('let taken = 0\nconst mark = () => { taken++ }\nconst hooks = { mark }\nupdate(id, {}, (row) => { hooks.mark(); return true })')).toEqual(['hooks.mark: taken++'])
    expect(one('function write(opts) { const hooks = opts.hooks; return update(id, {}, (row) => { hooks.onTaken?.(); return true }) }')).toEqual(['call: hooks.onTaken'])
    expect(one('class S { write(id) { const live = this.findSession(id); return update(id, {}, (row) => { live?.noteGaveWay(); return true }) } }')).toEqual(['call: live?.noteGaveWay'])
    expect(one('const bag = { list: [] }\nupdate(id, {}, (row) => { bag.list.includes(row); return true })')).toEqual(['call: bag.list.includes'])
    // Why a module const holding data is safe: it has a global's methods only, and its changing methods are changes.
    expect(one('const KEEP = new Set([\'a\'])\nconst NAMES = [\'a\', \'b\']\nupdate(id, {}, (row) => KEEP.has(row.k) && NAMES.includes(row.k))')).toEqual([])
    expect(one('const KEEP = new Set([\'a\'])\nupdate(id, {}, (row) => { KEEP.add(row.k); return true })')).toEqual(['KEEP.add(row.k)'])
  })

  it('a namespace a dynamic import answers is read as the module it names', () => {
    const scan = fixture({
      'src/x.ts': 'async function w() { const tracker = await import(\'./t.js\'); return update(id, {}, (row) => { tracker.markSeen(row); return true }) }',
      'src/y.ts': 'async function w() { return update(id, {}, async (row) => { (await import(\'./t.js\')).markSeen(row); return true }) }',
      'src/z.ts': 'async function w() { const pkg = await import(\'some-package\'); return update(id, {}, (row) => { pkg.mark(row); return true }) }',
      'src/t.ts': 'const seen = new Set()\nexport function markSeen(r) { seen.add(r.id) }',
    })
    expect(scan('src/x.ts')).toEqual(['tracker.markSeen: seen.add(r.id)'])
    expect(scan('src/y.ts')).toEqual(['(awaitimport(\'./t.js\')).markSeen: seen.add(r.id)'])
    expect(scan('src/z.ts')).toEqual(['call: pkg.mark'])
  })

  it('a followed function\'s destructured parameter, and an object or array literal argument, carry the caller\'s values', () => {
    expect(one('const patch = {}\nfunction dropKept({ patch, row }) { for (const k of row.keep) delete patch[k] }\nupdate(id, {}, (row) => { dropKept({ patch, row }); return true })'))
      .toEqual(['dropKept: deletepatch[k]'])
    expect(one('const patch = {}\nfunction drop(o) { delete o.patch.k }\nupdate(id, {}, (row) => { drop({ patch }); return true })')).toEqual(['drop: deleteo.patch.k'])
    expect(one('const seen = new Set()\nfunction drop(xs) { xs[0].clear() }\nupdate(id, {}, (row) => { drop([seen]); return true })')).toEqual(['drop: xs[0].clear()'])
    // Literals holding only the function's own values are its own.
    expect(one('function drop(o) { delete o.k }\nupdate(id, {}, (row) => { drop({ k: 1 }); drop([row]); return true })')).toEqual([])
  })

  // S1: a callee the scan cannot place is reported, whatever is written around it.
  it('a callee through `!`, parentheses or `as`, an element access, a call\'s answer called, and a method of an answer, are placed or reported', () => {
    expect(one('function write(opts) { return update(id, {}, (row) => { opts.gaveWay!(); return true }) }')).toEqual(['call: opts.gaveWay'])
    expect(one('function write(cb) { return update(id, {}, (row) => { (cb as () => void)(); return true }) }')).toEqual(['call: cb'])
    expect(one('const handlers = { a: () => true }\nupdate(id, {}, (row) => handlers[row.kind](row))')).toEqual(['call: handlers[row.kind]'])
    expect(one('function write(opts) { return update(id, {}, (row) => { opts[\'gaveWay\']?.(); return true }) }')).toEqual(['call: opts[\'gaveWay\']'])
    expect(one('update(id, {}, (row) => { getCb()(); return true })')).toEqual(['call: getCb()', 'call: getCb'])
    expect(one('update(id, {}, (row) => { sessionPort().records.markSeen(row); return true })')).toEqual(['call: sessionPort().records.markSeen', 'call: sessionPort'])
    // A function read through answers what it returns: a value from outside is no fresh value.
    expect(one('class S { live = new Map(); findSession(id) { return this.live.get(id) } write(id) { return update(id, {}, (row) => { this.findSession(id)?.markTaken(); return true }) } }'))
      .toEqual(['call: this.findSession(id)?.markTaken', 'this.findSession: call: this.live.get'])
    expect(one('const SEEN = new Set()\nfunction bucket() { return SEEN }\nfunction fresh() { return new Set() }\nupdate(id, {}, (row) => { bucket().add(row.id); fresh().add(row.id); return true })'))
      .toEqual(['bucket().add(row.id)'])
  })

  // S2: a function passed by name is read as if called where it is passed.
  it('a function passed by name to forEach, then, queueMicrotask or a helper is read', () => {
    expect(one('const patch = {}\nfunction write() { const drop = (k) => { delete patch[k] }; return update(id, {}, (row) => { row.keep.forEach(drop); return true }) }'))
      .toEqual(['drop: deletepatch[k]'])
    expect(one('function write(opts) { return update(id, {}, (row) => { Promise.resolve().then(opts.gaveWay); return true }) }')).toEqual(['call: opts.gaveWay'])
    expect(one('let taken = 0\nfunction markTaken() { taken++ }\nupdate(id, {}, (row) => { queueMicrotask(markTaken); return true })')).toEqual(['markTaken: taken++'])
    // Handed to a helper that calls it: read where it is passed, not as the helper's call of its parameter.
    expect(one('const seen = new Set()\nfunction mark() { seen.add(1) }\nfunction run(cb) { cb() }\nupdate(id, {}, (row) => { run(mark); return true })')).toEqual(['mark: seen.add(1)'])
  })

  // B1: a callback or option is read at what its callers pass, never kept by its name.
  it('a caller\'s option or callback is read at each same-file call that passes it', () => {
    const write = 'function write(opts) { return update(id, {}, (row) => !opts.nobodyHolds || opts.nobodyHolds()) }\n'
    expect(one(`${write}let gaveWay = false\nwrite({ nobodyHolds: () => { gaveWay = true; return true } })`)).toEqual(['opts.nobodyHolds: gaveWay=true'])
    expect(one(`${write}let gaveWay = false\nconst nobodyHolds = () => { gaveWay = true; return true }\nwrite({ nobodyHolds })`)).toEqual(['opts.nobodyHolds: gaveWay=true'])
    expect(one(`${write}const live = new Map()\nwrite({ nobodyHolds: () => !live.has(1) })\nwrite({})`)).toEqual([])
    // Options the scan cannot read (not written out at the call): the call is reported.
    expect(one(`${write}write(someOptions)`)).toEqual(['call: opts.nobodyHolds'])
    expect(one('function write(check) { return update(id, {}, (row) => check(row)) }\nconst seen = new Set()\nwrite((r) => { seen.add(r.id); return true })')).toEqual(['check: seen.add(r.id)'])
  })

  it('a callback of an exported function is read at what CALLBACKS names; a port\'s names at its module', () => {
    const files = {
      'src/x.ts': 'export function apply(id, guard) { return update(id, {}, (row) => !guard || guard(row)) }',
      'src/g.ts': 'const seen = new Set()\nexport function capture() { return (row) => { seen.add(row.id); return true } }',
      'src/p.ts': 'async function w() { const { mark } = await port().load(); return update(id, {}, (row) => { mark(row); return true }) }',
      'src/t.ts': 'let n = 0\nexport function mark(r) { n++ }',
    }
    const guardOf = (scan: Scanner): Fn[] => {
      const arrows: Fn[] = []
      walk(scan.parse('src/g.ts')!, (n) => { if (ts.isReturnStatement(n) && n.expression && isFn(n.expression)) arrows.push(n.expression) })
      return arrows
    }
    expect(fixture(files)('src/x.ts')).toEqual(['call: guard'])
    expect(fixture(files, { callbacks: new Map([['src/x.ts > apply > guard', guardOf]]) })('src/x.ts')).toEqual(['guard: seen.add(row.id)'])
    expect(fixture(files)('src/p.ts')).toEqual(['call: mark'])
    expect(fixture(files, { ports: new Map([['port().load()', 'src/t.ts']]) })('src/p.ts')).toEqual(['mark: n++'])
  })

  // N2: the globals it accepts are a fixed list, the same on every runtime.
  it('a name bound nowhere is a global only when GLOBALS lists it', () => {
    expect(one('update(id, {}, (row) => { prompt(row.id); Bun.write(row.id); return true })')).toEqual(['call: prompt', 'call: Bun.write'])
    expect(GLOBALS.has('prompt') || GLOBALS.has('Bun') || GLOBALS.has('process') || GLOBALS.has('globalThis')).toBe(false)
  })

  // N1: a memo function's digest covers it and the functions of its file it calls.
  it('a memo function\'s digest changes when it or a function of its file it calls changes', () => {
    const digestOf = (text: string): string => {
      const scan = scanner((rel) => (rel === 'src/m.ts' ? text : undefined))
      return memoDigest(declaredFn(scan, 'src/m.ts', 'hashOf'))
    }
    const base = 'const cache = new Map()\nfunction keep(k, v) { cache.set(k, v) }\nfunction hashOf(t) { const h = cache.get(t) ?? t.length; keep(t, h); return h }\nfunction other() { return 1 }'
    expect(digestOf(base)).toBe(digestOf(`${base}\n`))
    expect(digestOf(base.replace('function other() { return 1 }', 'function other() { return 2 }'))).toBe(digestOf(base))
    expect(digestOf(base.replace('cache.set(k, v)', 'cache.set(k, v); flag = true'))).not.toBe(digestOf(base))
    expect(digestOf(base.replace('return h }', 'seen = true; return h }'))).not.toBe(digestOf(base))
  })

  it('calls that loop back are read once each; a chain past the depth limit is not known', () => {
    expect(one('function even(n) { return n === 0 || odd(n - 1) }\nfunction odd(n) { return n !== 0 && even(n - 1) }\nupdate(id, {}, (row) => even(row.n))')).toEqual([])
    const looped = one('const patch = {}\nfunction a(p, q) { delete p.k; b(q, p) }\nfunction b(p, q) { a(p, q) }\nupdate(id, {}, (row) => { a({}, patch); return true })')
    expect(looped.some((w) => w.startsWith('not known: ') || w.includes(': not known: '))).toBe(true)
    const chain = Array.from({ length: MAX_DEPTH + 2 }, (_, i) => `function f${i}(n) { return f${i + 1}(n) }`).join('\n')
    const deep = one(`${chain}\nfunction f${MAX_DEPTH + 2}(n) { return n }\nupdate(id, {}, (row) => f0(row.n) > 0)`)
    expect(deep).toHaveLength(1)
    expect(deep[0]).toMatch(/not known: f\d+ \(a chain of calls longer than \d+\)$/)
  })
})
