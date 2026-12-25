/**
 * Ratchet: "no session id" is never the person by itself (2026-11-28 review). A request that names no
 * session (`x-walnut-caller-sid`) is the person only when the one rule says so
 * (src/web/routes/person-caller.ts isPersonCaller: no automation mark, and this computer with a proof
 * of his client, or a paired device). Before, many routes read "no sid" alone as him, so a plain
 * `curl localhost:3456` or a script marked `x-walnut-caller-kind: automation` was framed
 * `sentBy: person`, answered his inbox, and was recorded `by: 'human'`.
 *
 * The class, enumerated from the source: every file that reads the caller's session id header and
 * makes a person decision from it (a `human` / `person` / `user` label, or a core rule that reads a
 * missing sid as the person: resolveCaller, resolveCallerPlacement, resolveBoardCaller,
 * answeredByCaller, the start-mode ceiling, ...) must also apply the rule (isPersonCaller,
 * changedBy, callerSidOrOutside, wordsCallerSid), or be listed in ALLOWED
 * with the reason its decision is not "this is the person". A new member fails here until it does.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, SRC, walk } from '../../helpers/send-call-sites.js'

/** Reading the caller's session id (or the CLI's caller mark) from a request. */
const READS_SID = /x-walnut-caller-sid|\bCALLER_SID_HEADER\b|\bcallerSid\(req\)|x-walnut-caller-kind|\bCALLER_KIND_HEADER\b/

/** A decision that a caller with no session is the person. */
const PERSON_DECISIONS: Array<[string, RegExp]> = [
  ['a human label', /\bby:\s*'human'|\bkind:\s*'human'|\bhuman:\s*true\b|return\s+'human'|[?:]\s*'human'\s*[:)}]|=\s*'human'/],
  ['a person frame', /\bsentBy:\s*'person'/],
  ['the user as author', /'user'\s+as\s+const|\bauthor:\s*'user'/],
  ['a person source when no sid', /\b(?:callerSid|sid)\s*\?\s*'[a-z-]+'\s*:\s*'(?:ui|web-ui-retry|mobile|cli|web-api|api-v1|chat)'/],
  ['a core rule that reads no sid as the person',
    /\b(resolveCaller|resolveCallerPlacement|resolveBoardCaller|resolveThreadCaller|answeredByCaller|startCallerOf|capStartMode|modeChangeRefusal|projectSourceRefusal|stopperOf|performMobileLaunch)\(/],
  // 2026-12-15: own copies of the rule the labels above missed (model-restore.ts modelChoiceOf's
  // 'person', this-machine.ts isPersonAtThisMachine's bare-absence yes, a human_only refusal keyed on
  // the sid alone, the desktop restart's `force: asked && !callerSid`).
  ['a person label', /[?:]\s*'person'\s*[:)}]|\bkind:\s*'person'|return\s+'person'|=\s*'person'(?!\w)/],
  ['a person-only refusal', /'human_only'|'person_at_this_machine'|'person_only'/],
  ['the bare absence of a session as a yes', /!\s*(?:\w+\.)*headers\[['"]x-walnut-caller-sid['"]\]\s*&&|!\s*req\.get\(['"]x-walnut-caller-sid['"]\)\s*&&|!\s*callerSid\s*&&|&&\s*!callerSid\b/],
]

/** The one rule, in any of its forms. */
// A call of a form, never its own declaration (2026-12-15: `function isPersonAtThisMachine(` exempted
// the very copy it declared).
const APPLIES_RULE = /(?<!function\s+)\b(isPersonCaller|isPersonWriting|isPersonInOwnWindow|changedBy|callerSidOrOutside|wordsCallerSid|noSessionReaches|noSessionIsPerson|requestCaller|routeSource|startRouteSource|routeIsPerson|isPersonAtThisMachine|isPersonAtLeaderMachine)\(|=\s*(?:callerSidOrOutside|wordsCallerSid)\b/

/**
 * Files that read the sid and make one of those decisions, but whose decision is not "this caller is
 * the person". Each says why. A file leaves this list once it applies the rule.
 */
const ALLOWED: Record<string, string> = {
  // The rule itself and the helpers that implement it.
  'src/web/routes/person-caller.ts': 'the rule itself',
  'src/web/routes/local-person-proof.ts': 'the proof the rule reads',
  'src/core/sessions/session-send-core.ts': 'core: resolveCaller is handed callerSidOrOutside by every route (this test checks the routes)',
  'src/core/sessions/caller-placement.ts': 'core: handed callerSidOrOutside by every route that decides a person from it',
  'src/core/boards/board-team.ts': 'core: resolveBoardCaller is handed callerSidOrOutside by board-v1.ts and brief-v1.ts',
  'src/core/org/thread-caller.ts': 'core: handed callerSidOrOutside by org-threads-v1.ts; topics-v1.ts refuses a non-person itself',
  'src/core/sessions/outside-wait.ts': 'core: a session id from the op, a session check only',
  // Routes whose sid decides something other than "the person did it".
  'src/web/routes/hosts-fleet-v1.ts': 'prefers the calling session\'s host; no sid only means no preference',
  'src/web/routes/task-watch-v1.ts': 'whom a watch reports to: a caller with no task falls back to the node that follows the task',
  'src/web/routes/api-v1.ts': 'caller placement of created work and the calling session\'s own task; its person labels go through routeSource',
  'src/web/routes/tasks.ts': 'caller placement of created work; its person labels go through routeSource',
  'src/ops/executor.ts': 'the client side: it sets the header; its human mode is the terminal rule (lib/cli-sender.ts)',
  'src/lib/cli-sender.ts': 'the client side: it names the caller (session, script or the person at his terminal) on the requests it sends',
  'src/replica/away-reads.ts': 'a phone\'s own Board post shown as the user\'s on a host replica; the sid only hides a status read',
  'src/web/routes/task-start-check-v1.ts': 'its caller is requestCaller\'s (core/sessions/request-caller.ts), which applies callerSidOrOutside (checked below)',
  'src/web/routes/approvals-v1.ts': 'person-only: refuses with isPersonCaller before it reads the sid',
}

function code(file: string): string {
  // Comments name the header and the labels in prose; only code decides.
  return fs.readFileSync(path.join(ROOT, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
}

/** Why a file's code is a member of the class with no rule applied, or null. */
function unguardedPersonDecision(src: string): string | null {
  if (!READS_SID.test(src)) return null
  if (APPLIES_RULE.test(src)) return null
  const hit = PERSON_DECISIONS.find(([, re]) => re.test(src))
  return hit ? hit[0] : null
}

/** A top-level function, route handler or const of a file's code: the unit the per-function check reads. */
const UNIT_START = /^(?:export\s+)?(?:async\s+)?function\b|^(?:export\s+)?const\s+\w+\s*=|^\w+Router\.\w+\(|^\w+\.(?:get|post|put|patch|delete|use)\(/m

/** Each unit that reads the caller's sid and decides a person with no rule applied in it. */
function unguardedUnits(src: string): Array<{ head: string; why: string }> {
  // `const callerSid = callerSidOrOutside` in a file makes its `callerSid(req)` the rule itself.
  const aliased = /\bconst\s+callerSid\s*=\s*(?:callerSidOrOutside|wordsCallerSid)\b/.test(src)
  const reads = (u: string) => READS_SID.test(aliased ? u.replace(/\bcallerSid\(req\)/g, '') : u)
  const starts = [0, ...[...src.matchAll(new RegExp(UNIT_START.source, 'gm'))].map((m) => m.index!), src.length]
  const out: Array<{ head: string; why: string }> = []
  for (let i = 0; i + 1 < starts.length; i++) {
    const unit = src.slice(starts[i], starts[i + 1])
    if (!reads(unit) || APPLIES_RULE.test(unit)) continue
    const hit = PERSON_DECISIONS.find(([, re]) => re.test(unit))
    if (hit) out.push({ head: unit.trim().split('\n')[0].slice(0, 90), why: hit[0] })
  }
  return out
}

/**
 * Functions that read the sid and match a decision pattern, but decide nothing about the person.
 * `<file>: <pattern> :: <first line of the function>`; each says why.
 */
const ALLOWED_UNITS: string[] = [
  // resolveCaller only when a session is named: no session means no readback, never the person.
  "src/web/routes/agent-skills-v1.ts: a core rule that reads no sid as the person :: agentSkillsV1Router.get('/me/own-readback', route(async (req, res) => {",
  // A log label only; the person-only doors of the file use isPersonCaller.
  'src/web/routes/engine-sign-in.ts: a person label :: function by(req: Request): string {',
  // How an answer is shaped for the reader (cards drawn for the person's window); it records and allows nothing.
  'src/web/routes/org-threads-v1.ts: a person label :: function shapeAnswer(req: Request, res: Response, work: Work5): void {',
  // resolveCallerPlacement only when a session is named, to find the caller's own reports.
  "src/web/routes/org-v1.ts: a core rule that reads no sid as the person :: orgV1Router.get('/org/reports', async (req: Request, res: Response, next: NextFunction) =>",
  "src/web/routes/org-v1.ts: a core rule that reads no sid as the person :: orgV1Router.post('/org/report', async (req: Request, res: Response, next: NextFunction) =>",
]

const files = walk(SRC).map((f) => path.relative(ROOT, f).split(path.sep).join('/')).filter((f) => f.endsWith('.ts'))

describe('a missing caller session id is never the person by itself', () => {
  it('every file that reads the sid and decides a person from it applies the one rule', () => {
    const offenders = files
      .filter((f) => !(f in ALLOWED))
      .map((f) => ({ f, why: unguardedPersonDecision(code(f)) }))
      .filter((x) => x.why)
      .map((x) => `${x.f}: ${x.why}`)
    expect(offenders, 'apply isPersonCaller / changedBy / callerSidOrOutside / wordsCallerSid (src/web/routes/changed-by.ts), or list the file in ALLOWED with why').toEqual([])
  })

  it('in every function too: one rule call in a file never covers a decision in another of its functions', () => {
    const offenders = files
      .filter((f) => !(f in ALLOWED))
      .flatMap((f) => unguardedUnits(code(f)).map((u) => `${f}: ${u.why} :: ${u.head}`))
      .filter((o) => !ALLOWED_UNITS.includes(o))
    expect(offenders, 'apply the rule in that function (src/web/routes/changed-by.ts), or list it in ALLOWED_UNITS with why').toEqual([])
  })

  it('every ALLOWED_UNITS entry still names a function the check flags (a stale entry goes)', () => {
    const flagged = new Set(files.flatMap((f) => unguardedUnits(code(f)).map((u) => `${f}: ${u.why} :: ${u.head}`)))
    expect(ALLOWED_UNITS.filter((a) => !flagged.has(a))).toEqual([])
  })

  it('the per-function check flags the own copies found on 2026-12-15', () => {
    expect(unguardedUnits("export function isPersonAtThisMachine(req) {\n  return !req.headers['x-walnut-caller-sid'] && isOnThisMachine(req)\n}\n")[0]?.why).toBe('the bare absence of a session as a yes')
    expect(unguardedUnits("export function isHere(req) {\n  return !req.headers['x-walnut-caller-sid'] && isOnThisMachine(req)\n}\n")[0]?.why).toBe('the bare absence of a session as a yes')
    expect(unguardedUnits("export function modelChoiceOf(headers) {\n  return has('x-walnut-caller-sid') || has(CALLER_KIND_HEADER) ? 'agent' : 'person'\n}\n")[0]?.why).toBe('a person label')
    expect(unguardedUnits("router.post('/x', (req, res) => {\n  if (req.get('x-walnut-caller-sid')) { res.status(403).json({ error: 'human_only' }); return }\n})\n")[0]?.why).toBe('a person-only refusal')
    expect(unguardedUnits("router.post('/x', (req, res) => {\n  const callerSid = req.get('x-walnut-caller-sid')\n  send({ force: asked && !callerSid })\n})\n")[0]?.why).toBe('the bare absence of a session as a yes')
    // The rule in one function covers only that function.
    const two = "function a(req) { return isPersonCaller(req) }\nfunction b(req) {\n  return !req.headers['x-walnut-caller-sid'] && here(req)\n}\n"
    expect(unguardedUnits(two).map((u) => u.head)).toEqual(['function b(req) {'])
  })

  it('a record of who wrote or acted reads the words rule, never the one for what a caller reaches', () => {
    // 2026-12-25: a test run on the person's own client passes the reach forms (it sees and presses
    // what he does), so a `by: 'human'` read from one named him for a check's writes. The words forms
    // are isPersonWriting, noSessionIsPerson, wordsCallerSid, changedBy and routeSource (person-caller.ts).
    const reach = /\b(isPersonCaller|callerSidOrOutside|noSessionReaches)\(/
    const label = /\bby:\s*'human'|\bkind:\s*'human'|return\s+'human'|[?:]\s*'human'\s*[:)}]|(?<![=!])=\s*'human'|[?:]\s*'person'\s*[:)}]/
    // A yes or no kept with the words says it too: `person: isPersonCaller(req)`.
    const flag = /\b(?:human|\w*[pP]erson)\b['"]?\s*:\s*!*\(?\s*(?:isPersonCaller|callerSidOrOutside|noSessionReaches)\(/
    const says = (u: string) => reach.test(u) && (label.test(u) || flag.test(u))
    const flagged = files.flatMap((f) => {
      const src = code(f)
      const starts = [0, ...[...src.matchAll(new RegExp(UNIT_START.source, 'gm'))].map((m) => m.index!), src.length]
      return starts.slice(1).map((end, i) => src.slice(starts[i], end))
        .filter(says)
        .map((u) => `${f} :: ${u.trim().split('\n')[0].slice(0, 60)}`)
    })
    expect(flagged.sort(), 'use the words form there, or list it here with why').toEqual([
      // Its handler refuses a test run before it reads who asked.
      "src/web/routes/browser-v1.ts :: browserV1Router.post('/browser/act', (req, res, next) => {",
      // What the op's caller reaches (a test page reads the plain answer); the test-run label goes on
      // with each nested call, and that route judges the words.
      'src/web/routes/plugin-runtime.ts :: export function pluginOpCallerOf(req: Parameters<typeof call',
      // The host gate's own word for a start from the console, no record of who wrote.
      "src/web/routes/sessions.ts :: sessionsRouter.post('/quick-start', async (req: Request, res",
    ])
    // The detector itself.
    expect(says('relay({ text, person: isPersonCaller(req) })')).toBe(true)
    expect(says('keep({ byPerson: !callerSidOrOutside(req) })')).toBe(true)
    expect(says("return isPersonCaller(req) ? 'human' : 'agent'")).toBe(true)
    expect(says('relay({ text, person: isPersonWriting(req) })')).toBe(false)
    expect(says('const person = isPersonCaller(req)\nif (!person) return refuse(res)')).toBe(false)
  })

  it('a writer named from the test run alone is refused: the one question is ambientStandIn', () => {
    // The two doors a core rule names the writer at asked about test runs and forgot a browser under
    // automation (stand-in-client.ts asks both).
    const own = /\b(?:ambientTestRun|ambientAutomatedClient)\(\)[^\n;]*\?[^\n;]*'(?:human|person|agent)'/
    expect(files.filter((f) => own.test(code(f))), 'read ambientStandIn() (core/sessions/stand-in-client.ts)').toEqual([])
    expect(own.test("return ambientTestRun() ? { by: 'agent' } : { by: 'human' }")).toBe(true)
    for (const f of ['src/core/boards/board-team.ts', 'src/core/org/thread-caller.ts']) {
      expect(code(f), f).toMatch(/kind === 'human'\) return ambientStandIn\(\) \?/)
    }
  })

  it('a send\'s source comes from the shared rules, never an inline pick between a person\'s and an agent\'s', () => {
    // 2026-12-25: `person ? 'ui' : 'api-agent'` (the console's send), `rpcCallerIsPerson() ? 'chat' :
    // 'api-agent'` (the main chat) and `person ? 'web-ui-retry' : 'peer'` (a Retry, a Send now) each
    // forgot the stand-in (a browser under automation, a test run): its send went on as a task's, which
    // reopens a finished task. The rules are routeSource, socketSource, resendSource and, for a held
    // row Walnut releases itself, releasedRowSource (core/sessions/send-sent-by.ts). A file listed
    // here picks inline for the reason it gives.
    const inline = /\?\s*'[a-z0-9:-]+'\s*:\s*'(?:peer|api-agent)'|\?\s*'(?:peer|api-agent)'\s*:\s*'[a-z0-9:-]+'/
    const KNOWN: Record<string, string> = {
      'src/commands/direct-commands.ts': 'the CLI names its own caller kinds; no request to judge',
      'src/core/human-inbox/letter-ops.ts': 'a letter\'s answer on its way to the sender: his own as human-inbox, a task\'s for him as a peer\'s; a stand-in never gets this far (refuseStandIn)',
      'src/core/org/team-asks.ts': 'a label on a team ask, not a send source',
      'src/core/sessions/session-controls.ts': 'a control the companion relayed: judged there by routeSource',
      'src/core/sessions/session-send-core.ts': 'the walnut CLI\'s send: its `cli` goes through sendSourceOf',
    }
    expect(files.filter((f) => inline.test(code(f))).sort()).toEqual(Object.keys(KNOWN).sort())
    expect(inline.test("const source = person ? 'ui' : 'api-agent'")).toBe(true)
    expect(inline.test("source: callerSid ? 'peer' : 'web-ui-retry'")).toBe(true)
    expect(inline.test("const source = socketSource('ui')")).toBe(false)
    expect(code('src/web/routes/session-chat.ts')).toMatch(/const source = socketSource\('ui'\)/)
    expect(code('src/web/routes/chat.ts')).toMatch(/const sendSource = socketSource\('chat'\)/)
    // 2026-12-25: a row held for the turn's end was released as `api-agent` unless the person sent it,
    // so a stand-in's held row went on as a task's. The release reads the row through the shared rule.
    expect(code('src/core/sessions/queue-after-turn.ts')).toMatch(/source: releasedRowSource\(next\)/)
  })

  it('every ALLOWED entry still exists and still reads the sid (a stale entry goes)', () => {
    for (const f of Object.keys(ALLOWED)) {
      expect(fs.existsSync(path.join(ROOT, f)), f).toBe(true)
      expect(READS_SID.test(code(f)) || /callerSid/.test(code(f)), f).toBe(true)
    }
  })

  it('flags the shapes the review found (the detector itself)', () => {
    const header = "const sid = header(req, 'x-walnut-caller-sid')\n"
    // task-v1.ts callerBy, agent-memory-v1.ts, triage-rules-v1.ts, router-v1.ts, sessions.ts
    expect(unguardedPersonDecision(`${header}if (!sid) return { by: 'human' }`)).toBe('a human label')
    expect(unguardedPersonDecision(`${header}let by = 'human'`)).toBe('a human label')
    expect(unguardedPersonDecision(`${header}by: callerSid ? \`session:\${callerSid}\` : 'human' }`)).toBe('a human label')
    // org-v1.ts nodeCaller
    expect(unguardedPersonDecision(`${header}if (!sid) return { human: true, writer: { by: 'human' } }`)).toBe('a human label')
    // board-v1.ts
    expect(unguardedPersonDecision(`${header}const caller = await resolveBoardCaller(sid)`)).toBe('a core rule that reads no sid as the person')
    // human-inbox-v1.ts
    expect(unguardedPersonDecision(`${header}const by = await answeredByCaller(sid)`)).toBe('a core rule that reads no sid as the person')
    // messages-v1.ts Send now
    expect(unguardedPersonDecision(`${header}source: callerSid ? 'peer' : 'web-ui-retry'`)).toBe('a person source when no sid')
    // session-chat.ts style framing
    expect(unguardedPersonDecision(`${header}prepareHintedSend(id, r, t, { sentBy: 'person' })`)).toBe('a person frame')
    // The same code with the rule applied passes.
    expect(unguardedPersonDecision(`const sid = callerSidOrOutside(req)\nif (!sid) return { by: 'human' }`)).toBeNull()
    expect(unguardedPersonDecision(`${header}if (!sid) return isPersonCaller(req) ? 'human' : 'agent'`)).toBeNull()
    // A file that never reads the sid is not a member.
    expect(unguardedPersonDecision("return { by: 'human' }")).toBeNull()
  })

  it('the shared request reader applies the rule', () => {
    expect(code('src/core/sessions/request-caller.ts')).toMatch(/const callerSid = callerSidOrOutside\(req\)/)
  })

  it('routes hand routeSource and startRouteSource the request, never its headers alone', () => {
    const bad = files.filter((f) => /\b(?:startRouteSource|routeSource)\([^)]*\breq\.headers\b/.test(code(f)))
    expect(bad).toEqual([])
    const src = code('src/core/sessions/send-sent-by.ts')
    const body = (name: string) => src.slice(src.indexOf(`export function ${name}(`), src.indexOf('\n}\n', src.indexOf(`export function ${name}(`)))
    expect(body('routeSource')).toMatch(/noSessionIsPerson\(req\)/)
    expect(body('startRouteSource')).toMatch(/noSessionIsPerson\(req\)/)
  })

  it('a socket call frames words as the person only from the person\'s own socket', () => {
    const handler = code('src/web/ws/handler.ts')
    expect(handler).toMatch(/withRpcCaller\(client\.person === true,/)
    // Both ways a call is answered (a replica's own answer, a method's handler) run in the caller's
    // scopes, set in one place: the socket's person flag, the automation mark and the test run.
    const scopes = handler.slice(handler.indexOf('const inCallerScopes ='), handler.indexOf('const answerOwn ='))
    for (const scope of ['withSendClient(', 'withRpcCaller(', 'withAutomatedClient(', 'withTestRun(']) {
      expect(scopes, scope).toContain(scope)
      expect(handler.split(scope).length - 1, `${scope} is set once`).toBe(1)
    }
    expect(handler).toMatch(/inCallerScopes\(\(\) => answerOwn\(/)
    expect(handler).toMatch(/await inCallerScopes\(asPerson \?/)
    // No socket method reads the label itself: a new one could forget to.
    const socketFiles = files.filter((f) => /\bregister(?:Owned)?Method\(/.test(code(f)))
    expect(socketFiles).toContain('src/web/routes/session-chat.ts')
    expect(socketFiles.filter((f) => f !== 'src/web/ws/handler.ts' && /\bparseTestRunLabel\(\s*\(?payload|\bwithTestRun\(|\binSendTestRun\b/.test(code(f)))).toEqual([])
    const chat = code('src/web/routes/session-chat.ts')
    expect(chat).toMatch(/rpcCallerIsPerson\(\)/)
    // No literal person frame or person source: each comes from the socket's flag.
    expect(chat).not.toMatch(/sentBy:\s*'person'/)
    expect(chat).not.toMatch(/source:\s*'ui'/)
    expect(chat).not.toMatch(/\.\.\.attributedUnlessAutomated\('ui:typed-message'\),/)
  })
})
