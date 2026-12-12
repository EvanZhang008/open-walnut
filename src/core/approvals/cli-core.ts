/**
 * `walnut approve "<what>" [--timeout 10m] [--detail <file>|-] [--why "<line>"] [--json]
 *   [--single-use] [--request-only | --approval <id>]`, shared by the Mac CLI (commands/approve.ts,
 * ops through executeOp) and the remote host CLI (providers/wn-cli.ts, ops through the daemon's
 * gateway). Imports only node builtins and src/core/approvals: the daemon bundles it.
 *
 * It asks once (approval_request), then waits in short calls (approval_wait, 12 s each, so
 * every relay on the way holds it: the daemon gives the Mac 20 s), until the approval is
 * decided, expired or canceled. A dropped link in between is retried until the deadline.
 *
 * The leader away mid-wait (2026-12-11: the ask was on the Mac, the Mac went away, and the wait
 * ended "not approved"): a wait that nobody can answer is waited out, as a dropped link. When the
 * box that leads the host meanwhile says it cannot answer this ask and takes a new one (a host's
 * call only: OpCallResult.askAgain), this run asks the same step again, once, naming the ask it
 * stands in for with a proof that it held its wait token (askAgainFor, core/approvals/supersedes.ts),
 * and waits on the new ask alone: the person answers it on the phone, and the leader withdraws the
 * old one when it is back. Not taken there, the run goes on waiting on the ask it has.
 *
 * Two ways to use it in a script:
 *  - pause: the script runs `walnut approve …` and blocks until a person answers, at most its
 *    --timeout. A task's or a session's ask stays open past that until the person answers
 *    (store.ts untilBack): it is saved (cli-token.ts), this run exits 4, Walnut tells the session
 *    the answer, and the same command run again picks the same ask up instead of asking twice;
 *  - ask and stop: `--request-only` asks, saves the wait token (cli-token.ts), prints the id and
 *    exits 4, so an agent can tell the person; the same command with `--approval <id>` then waits
 *    for that answer (the what and the detail must be the same bytes) and goes on.
 *
 * Every approval is a person's tap on any device they are signed in on (types.ts). `--single-use`
 * is the strict form: bound to this run's context and session, spent once, each wait at most 5 minutes. Waiting only
 * reads; before exit 0 this CLI checks the record itself (digest rebuilt from the fields, the
 * server's envelope around this run's detail, the asker, the clock) and then spends it once with
 * approval_consume. A failed check or a lost consume answer is exit 3: ask again. An older
 * script's `--biometric`, `--face-id`, `--touch-id` and `--signing-key <file>` are taken and change
 * nothing: no device key exists any more.
 *
 * Exit codes: 0 approved; 1 denied; 2 not answered in time, or withdrawn; 3 could not ask or could
 * not prove the approval (bad usage, Walnut unreachable, a check failed); 4 asked, answer pending
 * (--request-only, or a wait that ended with the ask still open), or held: not asked yet, and this
 * session is told when to take the step again (the leader held it, held-asks.ts; or the leader was
 * away and this host kept a note of the step, offline-host-core.ts holdWrite); 130 stopped with
 * Ctrl-C, the ask withdrawn. So `walnut approve "…" && deploy` runs only on a yes.
 */
import { askOnce, definiteRefusal, waitThroughRestart } from '../../lib/wait-through-restart.js'
import { approvalDigest } from './digest.js'
import { randomBytes } from 'node:crypto'
import { ANSWER_TAKE_MS } from './types.js'
import { findSavedAsk, isApprovalId, loadToken, removeToken, saveToken, sha256Hex, supersedesProofOf, sweepTokens, tokenDir, type SavedApproval } from './cli-token.js'

export const APPROVE_EXIT = { approved: 0, denied: 1, timeout: 2, error: 3, pending: 4, interrupted: 130 } as const

/** The words a held refusal carries (held-asks.ts HELD_MARK; kept here so the host CLI imports no store). */
export const HELD_MARK = 'Walnut holds this ask'

/**
 * What a session hears of an ask its host kept while the leader was away (offline-host-core.ts
 * holdWrite keeps a note of the step, never the ask; offline-handover.ts turns it into a held ask
 * once the leader is back, and the session is told then to take the step again). The host's answer
 * and the CLI both say it; it carries HELD_MARK, so a script that greps it reads "asked, answer later".
 */
export function awayAskWords(id?: string): string {
  return `your Mac is away, so nothing reached the person. ${HELD_MARK}${id ? ` (${id})` : ''} on this host as a note of this step and, `
    + 'once your Mac is back, tells this session to take the step again: its approval goes to the person\'s devices then. '
    + 'Until then do not ask again and do not ask the user about it. Keep this task open (not complete): the notice '
    + 'comes to this session, and a closed task is never told.'
}

/** The id of the note a host kept of this ask while the leader was away (awayAskWords), or null: not kept so. */
export function keptOnHost(r: OpCallResult): string | null {
  const body = (r.ok && r.result && typeof r.result === 'object' ? r.result : {}) as { held?: unknown; op?: unknown; heldAsk?: unknown }
  if (body.held !== true || body.op !== 'approval_request') return null
  return typeof body.heldAsk === 'string' && body.heldAsk ? body.heldAsk : ''
}

export interface OpCallResult {
  ok: boolean
  result?: unknown
  message?: string
  /** HTTP status when the server answered with an error; absent for a link failure. */
  status?: number
  code?: string
  /** The code of a failure that says Walnut could not answer now (the leader away): no refusal (wait-through-restart.ts opFailure). */
  noAnswerNow?: string
  /**
   * On a failed approval_wait: the leader that keeps the ask is away, and the box that leads this
   * host meanwhile takes the same step asked again (core/leader/led-asks-gateway.ts askAgainRefusal,
   * through the host's own Walnut server; never set by the Mac's own CLI).
   */
  askAgain?: true
}

export type OpCall = (name: string, args: Record<string, unknown>) => Promise<OpCallResult>

export interface ApproveArgs {
  what: string
  detail?: string
  timeoutMs: number
  json: boolean
  cwd?: string
  command?: string
  why?: string
  /** Strict: bound to this run's detail, spent once. */
  singleUse?: boolean
  /** Ask, save the token, print the id and exit 4. */
  requestOnly?: boolean
  /** A task terminal's session (WALNUT_TERMINAL_SESSION_ID), when no session runs this command. */
  terminalSession?: string
  /** Resume the saved ask with this id instead of asking. */
  approvalId?: string
  /** The session this command runs in (WALNUT_SESSION_ID): a rerun picks up only its own session's saved ask. */
  askerSession?: string
  /** `--screen-pass`: a yes writes the pass the screen gate on this machine reads (providers/screen-gate.ts). */
  screenPass?: boolean
}

export interface ApproveIo {
  call: OpCall
  /** Progress for the person running the script: stderr. */
  say: (line: string) => void
  /** The result record with --json: stdout. */
  out: (line: string) => void
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  /** Registers a handler for Ctrl-C / SIGTERM (told which); returns its remover. */
  onInterrupt?: (fn: (signal?: 'SIGINT' | 'SIGTERM') => void) => () => void
  /** Where saved asks live (tests); default cli-token.ts tokenDir(). */
  tokenDir?: string
  /** Writes the screen pass after a yes to `--screen-pass` (tests); default screen-gate.ts writeScreenPass. */
  writeScreenPass?: () => void
}

export const APPROVE_USAGE = 'usage: walnut approve "<what>" [--timeout 10m] [--detail <file>|-] [--why "<line>"] [--json]\n'
  + '         [--single-use] [--request-only | --approval <id>] [--screen-pass]'

/** The longest a single-use approval may stay open, and its default. */
export const SINGLE_USE_MAX_MS = 5 * 60_000

/** "90", "90s", "10m", "2h", "1d" -> ms; undefined when it is none of those. */
export function parseApproveDuration(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined
  const m = /^\s*(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)?\s*$/i.exec(raw)
  if (!m) return undefined
  const n = Number(m[1])
  const unit = (m[2] ?? 's').toLowerCase()
  const mult = unit === 'ms' ? 1 : unit === 's' ? 1_000 : unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : 86_400_000
  return Math.round(n * mult)
}

export interface ParsedApprove {
  ok: true
  what: string
  timeoutMs: number
  detailFrom?: string
  json: boolean
  command?: string
  why?: string
  singleUse?: true
  requestOnly?: true
  approvalId?: string
  /** `--screen-pass`: a yes lets this session's task act on this machine's screen while its person uses it (providers/screen-gate.ts); the caller writes the pass. */
  screenPass?: true
}

/** What a `--screen-pass` ask starts with, so the person reads what their yes allows. */
export const SCREEN_PASS_WHAT = 'Act on this screen while you use it (30 min, your typing may land in its window): '

/** argv after the word `approve`. */
export function parseApproveArgv(argv: readonly string[]): ParsedApprove | { ok: false; error: string } {
  const words: string[] = []
  let json = false
  let timeoutMs: number | undefined
  let detailFrom: string | undefined
  let command: string | undefined
  let why: string | undefined
  let singleUse = false
  let signingKeys = 0
  let requestOnly = false
  let screenPass = false
  let approvalId: string | undefined
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const valueOf = (flag: string): string | undefined => {
      if (a.startsWith(`${flag}=`)) return a.slice(flag.length + 1)
      if (a === flag) { i++; return argv[i] }
      return undefined
    }
    const is = (flag: string) => a === flag || a.startsWith(`${flag}=`)
    // An older script's way to ask for Face ID or Touch ID: every approval is a tap now.
    if (a === '--biometric' || a === '--face-id' || a === '--touch-id') continue
    if (a === '--json') { json = true; continue }
    if (a === '--single-use') { singleUse = true; continue }
    if (a === '--request-only') { requestOnly = true; continue }
    if (a === '--screen-pass') { screenPass = true; continue }
    if (is('--timeout')) {
      const ms = parseApproveDuration(valueOf('--timeout'))
      if (ms === undefined || ms < 10_000 || ms > 86_400_000) return { ok: false, error: '--timeout is 10s to 24h, like 90s, 10m or 2h' }
      timeoutMs = ms
      continue
    }
    if (is('--detail')) {
      detailFrom = valueOf('--detail')
      if (!detailFrom) return { ok: false, error: '--detail takes a file path, or - for stdin' }
      continue
    }
    if (is('--from')) {
      command = valueOf('--from')
      continue
    }
    if (is('--why')) {
      why = valueOf('--why')?.trim()
      if (!why || /[\r\n]/.test(why) || why.length > 300) return { ok: false, error: '--why takes one line of at most 300 characters' }
      continue
    }
    if (is('--signing-key')) {
      // An older script's pinned device (the Git gate passes its files): taken and not read.
      if (!valueOf('--signing-key')) return { ok: false, error: '--signing-key takes a file path (it changes nothing now: any device you are signed in on approves)' }
      signingKeys++
      continue
    }
    if (is('--approval')) {
      approvalId = valueOf('--approval')
      if (!isApprovalId(approvalId)) return { ok: false, error: '--approval takes an approval id, like apr-Ab3_x' }
      continue
    }
    if (a === '--') { words.push(...argv.slice(i + 1)); break }
    if (a.startsWith('--')) return { ok: false, error: `unknown option ${a}` }
    words.push(a)
  }
  if (screenPass && (singleUse || requestOnly || approvalId)) return { ok: false, error: '--screen-pass asks and waits in one run: no --single-use, --request-only or --approval' }
  const said = words.join(' ').trim()
  if (!said) return { ok: false, error: 'say what is to be approved' }
  const what = screenPass ? SCREEN_PASS_WHAT + said : said
  if (what.length > 300) return { ok: false, error: 'what is at most 300 characters; put the rest in --detail' }
  if (requestOnly && approvalId) return { ok: false, error: '--request-only asks; --approval waits for an ask made before: use one of them' }
  if (signingKeys && !singleUse) return { ok: false, error: '--signing-key goes with --single-use' }
  if (singleUse) {
    if (!detailFrom) return { ok: false, error: '--single-use needs --detail: the operation context the person approves' }
    if (timeoutMs !== undefined && timeoutMs > SINGLE_USE_MAX_MS) return { ok: false, error: '--timeout is at most 5m with --single-use' }
  }
  return {
    ok: true, what, timeoutMs: timeoutMs ?? (singleUse ? SINGLE_USE_MAX_MS : 10 * 60_000),
    ...(detailFrom ? { detailFrom } : {}), json, ...(command ? { command } : {}),
    ...(why ? { why } : {}),
    ...(singleUse ? { singleUse: true as const } : {}),
    ...(requestOnly ? { requestOnly: true as const } : {}),
    ...(approvalId ? { approvalId } : {}),
    ...(screenPass ? { screenPass: true as const } : {}),
  }
}

interface ApprovalLite {
  id: string
  status: string
  what: string
  mode: string
  detail?: string
  digest?: string
  createdAt?: string
  expiresAt?: string
  singleUse?: boolean
  /** It stays open until the person answers (store.ts untilBack). */
  untilBack?: boolean
  requester?: { host?: string; taskId?: string; sessionId?: string }
  answer?: { decision: string; mode: string; at: string; device?: { name?: string; kind?: string } }
}

interface Envelope { version: string; sessionId?: string; taskId?: string; host?: string; nonce: string; context: string }

function approvalOf(r: OpCallResult): ApprovalLite | undefined {
  const body = (r.result ?? {}) as { approval?: ApprovalLite }
  return body.approval && typeof body.approval.id === 'string' ? body.approval : undefined
}

function envelopeOf(detail: string | undefined): Envelope | undefined {
  if (typeof detail !== 'string') return undefined
  try {
    const v = JSON.parse(detail) as Envelope
    if (!v || typeof v !== 'object' || v.version !== 'walnut-single-use-v1') return undefined
    if (typeof v.nonce !== 'string' || !/^[0-9a-f]{64}$/.test(v.nonce) || typeof v.context !== 'string') return undefined
    return v
  } catch {
    return undefined
  }
}

function how(a: ApprovalLite): string {
  if (a.answer?.device?.kind === 'setting') return 'with nobody asked: approvals are off (Settings, General)'
  return `on ${a.answer?.device?.name ?? 'a device'}`
}

/** Why a single-use record cannot be used for this run, or null when every check holds. */
export function singleUseProblem(rec: ApprovalLite, want: { id: string; detail: string; nonce?: string; now: number }): string | null {
  if (rec.id !== want.id) return 'the answer is for another approval'
  if (rec.singleUse !== true) return 'the approval is not single-use'
  if (rec.status !== 'approved' || rec.answer?.decision !== 'approve') return 'the approval is not approved'
  if (rec.answer.device?.kind === 'setting') return 'nobody approved it (approvals were off)'
  const req = rec.requester
  if (!req || typeof req.host !== 'string' || !req.taskId || !req.sessionId) return 'the approval names no asking task session'
  if (typeof rec.digest !== 'string' || typeof rec.createdAt !== 'string' || typeof rec.expiresAt !== 'string') return 'the approval record is incomplete'
  if (rec.mode !== 'tap' && rec.mode !== 'biometric') return 'the approval record is incomplete'
  const digest = approvalDigest({
    id: rec.id, mode: rec.mode, createdAt: rec.createdAt, expiresAt: rec.expiresAt,
    host: req.host, taskId: req.taskId, what: rec.what, detail: rec.detail,
  })
  if (digest !== rec.digest) return 'the record does not match what was approved'
  const env = envelopeOf(rec.detail)
  if (!env) return 'the detail is not a single-use envelope'
  if (want.nonce !== undefined && env.nonce !== want.nonce) return 'the envelope is not the one this request was given'
  if (env.context !== want.detail) return 'the approved detail is not this run\'s detail'
  if (env.sessionId !== req.sessionId || env.taskId !== req.taskId || env.host !== req.host) return 'the envelope names another asker'
  const expires = Date.parse(rec.expiresAt)
  if (!Number.isFinite(expires) || want.now >= expires) return 'the approval has expired'
  return null
}

/** onInterrupt for a real process: Ctrl-C and SIGTERM, told apart. */
export function onProcessInterrupt(fn: (signal?: 'SIGINT' | 'SIGTERM') => void): () => void {
  const int = () => fn('SIGINT')
  const term = () => fn('SIGTERM')
  process.on('SIGINT', int)
  process.on('SIGTERM', term)
  return () => { process.off('SIGINT', int); process.off('SIGTERM', term) }
}

/** What a run waits on: the ask it made now, or one an earlier run saved (cli-token.ts). */
interface Ask {
  id: string
  token: string
  first: ApprovalLite
  nonce?: string
  /** The ask's own end (epoch ms) when it stays open until the person answers (store.ts untilBack). */
  openUntil?: number
  /** The saved request this run holds, if any: removed once the ask has reached its end. */
  kept?: SavedApproval
  /** Asked by an earlier run: stopping this one always leaves it open. */
  resumed: boolean
}

/** waitLoop's answer for an earlier run's ask found ended (expired, withdrawn, used): ask anew. */
const ENDED = -1

/**
 * One `walnut approve` run. A yes to `--screen-pass` also writes the pass that lets this session's task act
 * on this machine's screen while its person uses it: here, so every CLI that runs the loop writes it.
 */
export async function runApprove(args: ApproveArgs, io: ApproveIo): Promise<number> {
  const code = await approveLoop(args, io)
  if (code === APPROVE_EXIT.approved && args.screenPass === true) {
    const wrote = io.writeScreenPass ? (io.writeScreenPass(), true) : (await import('../../providers/screen-gate.js')).writeScreenPass() !== null
    io.say(wrote ? 'This task may act on this machine\'s screen for 30 minutes.'
      : 'No pass was written: this command runs in no Walnut task or session (WALNUT_TASK_DIR, WALNUT_SESSION_ID), so the screen gate has nobody to let through.')
  }
  return code
}

async function approveLoop(args: ApproveArgs, io: ApproveIo): Promise<number> {
  const sleep = io.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const now = io.now ?? Date.now
  const dir = io.tokenDir ?? tokenDir()
  try { sweepTokens(dir) } catch { /* nothing saved yet */ }
  const singleUse = args.singleUse === true
  if (singleUse && !args.detail) { io.say('walnut approve: --single-use needs --detail, the operation context; not asked.'); return APPROVE_EXIT.error }
  // Whose saved asks this run may take up: its session's, else its task terminal's (kept apart: a
  // session's first terminal is keyed by the session id). A run with neither saves none and takes
  // none up (another terminal's would match it).
  const session = args.askerSession ? `s:${args.askerSession}` : args.terminalSession ? `t:${args.terminalSession}` : undefined
  // This run's own id on every read: a re-read after a lost answer is told it used it, another run never.
  let reader: string | undefined = randomBytes(16).toString('hex')

  /** An earlier run's saved ask, taken up again; a string says why it cannot be. */
  const takeUp = (s: SavedApproval): Ask | string => {
    let nonce: string | undefined
    if (singleUse) {
      nonce = envelopeOf(s.envelope)?.nonce
      if (!nonce) return 'the saved request has no single-use envelope: ask again.'
    }
    const expires = Date.parse(s.expiresAt)
    return {
      id: s.id, token: s.waitToken, first: { id: s.id, status: 'pending', what: s.what, mode: 'tap' }, ...(nonce ? { nonce } : {}),
      ...(s.untilBack && Number.isFinite(expires) ? { openUntil: expires } : {}), kept: s, resumed: true,
    }
  }
  // A rerun waits at most its own --timeout: an ask open until the person answers is left open when this run gives up.
  const rerunDeadline = (s: SavedApproval) => {
    const expires = Date.parse(s.expiresAt)
    return Math.min(Number.isFinite(expires) ? expires : Infinity, now() + args.timeoutMs) + 15_000
  }
  const finish = (ask: Ask, code: number): number => {
    // The ask reached its end whichever way this run ended (but still open): its saved request is no use any more.
    if (ask.kept && code !== APPROVE_EXIT.pending) removeToken(ask.kept.id, dir)
    return code
  }
  const saveOf = (asked: ApprovalLite, token: string): SavedApproval => ({
    id: asked.id, waitToken: token, what: args.what, ...(args.detail !== undefined ? { detail: args.detail } : {}),
    detailSha256: sha256Hex(args.detail), singleUse,
    createdAt: asked.createdAt ?? new Date(now()).toISOString(),
    expiresAt: asked.expiresAt ?? new Date(now() + args.timeoutMs).toISOString(),
    ...(singleUse && asked.detail ? { envelope: asked.detail } : {}),
    ...(asked.untilBack ? { untilBack: true as const } : {}),
    ...(session ? { session } : {}),
  })

  /** What an ask is made with: the first one, and the same step asked again (askAgainFor). */
  const askArgs: Record<string, unknown> = {
    what: args.what,
    ...(args.detail ? { detail: args.detail } : {}),
    ...(args.why ? { why: args.why } : {}),
    timeout_ms: args.timeoutMs,
    ...(singleUse ? { single_use: true } : {}),
    ...(args.cwd ? { cwd: args.cwd } : {}),
    ...(args.command ? { command: args.command } : {}),
    ...(args.terminalSession ? { terminal_session: args.terminalSession } : {}),
  }
  /** The answer of an asking call Ctrl-C left running came back after all: the ask it made is withdrawn, as a stopped run's is. */
  const withdrawLate = (r: OpCallResult): void => {
    const a = approvalOf(r)
    const token = ((r.result ?? {}) as { waitToken?: string }).waitToken
    if (a && token) void io.call('approval_cancel', { id: a.id, token, reason: 'the script was stopped' }).catch(() => undefined)
  }
  /**
   * The ask Walnut answered with, checked before this run waits on it: a problem in words (the ask
   * is withdrawn), else its nonce when it is single-use.
   */
  const checkAsked = async (asked: ApprovalLite, tok: string): Promise<{ problem: string } | { nonce?: string }> => {
    if (!isApprovalId(asked.id)) {
      await io.call('approval_cancel', { id: asked.id, token: tok, reason: 'the asker could not read its id' }).catch(() => undefined)
      return { problem: 'Walnut answered with an id this CLI cannot use; not asked.' }
    }
    if (!singleUse) return {}
    const env = envelopeOf(asked.detail)
    // Which check failed, in the record and to the script: one reason for all three read as "not
    // single-use" while the record said single-use (2026-11-23, apr-kCUkpVWwmbBH: a cut answer).
    const problem = asked.singleUse !== true ? 'Walnut did not mark it single-use (an older Walnut?)'
      : !env ? `the answer did not carry its single-use record whole (${typeof asked.detail === 'string' ? asked.detail.length : 0} characters of detail)`
        : env.context !== args.detail ? 'the context Walnut kept differs from this run\'s'
          : null
    if (problem || !env) {
      await io.call('approval_cancel', { id: asked.id, token: tok, reason: `not checked as single-use: ${problem}` }).catch(() => undefined)
      return { problem: `${problem}; withdrawn, not approved.` }
    }
    return { nonce: env.nonce }
  }
  /** An ask open until the person answers is saved, so this same command run again picks it up after this run stops waiting. */
  const keep = (asked: ApprovalLite, tok: string, openUntil: number | undefined): SavedApproval | undefined => {
    if (openUntil === undefined || !session) return undefined
    try {
      const kept = saveOf(asked, tok)
      saveToken(kept, dir)
      return kept
    } catch (err) {
      io.say(`walnut approve: could not save the request (${err instanceof Error ? err.message : String(err)}); it is withdrawn if this command stops waiting.`)
      return undefined
    }
  }
  const openUntilOf = (asked: ApprovalLite): number | undefined => {
    const expires = Date.parse(asked.expiresAt ?? '')
    return asked.untilBack && Number.isFinite(expires) ? expires : undefined
  }

  /**
   * The leader that keeps `ask` is away, and the box that leads this host meanwhile said it cannot
   * answer it and takes the step asked again (OpCallResult.askAgain). The same step is asked there,
   * as one call however often its answer is lost (askOnce), naming `ask` and proving this run held
   * its wait token (supersedes.ts): the leader withdraws `ask` on that proof when it is back.
   * The new ask, which this run then waits on in place of `ask`; or null when nothing took it (the
   * lead moved on, the leader is back and holds `ask` itself, the new ask failed its checks): the
   * run goes on waiting on the ask it has, as before.
   */
  const askAgainFor = async (ask: Ask, deadline: number, stop: { interrupted: boolean; wake: Promise<unknown> }): Promise<Ask | null> => {
    const made = await askOnce({
      call: io.call, name: 'approval_request', who: 'walnut approve', say: io.say, sleep, now, deadline, stop, late: withdrawLate,
      // "Nobody takes it now" ends the try at once: only an answer lost on the way is sent again.
      settled: (r) => r.noAnswerNow !== undefined,
      args: { ...askArgs, supersedes: ask.id, supersedes_proof: supersedesProofOf(ask.token) },
    })
    const asked = made ? approvalOf(made) : undefined
    const tok = made ? ((made.result ?? {}) as { waitToken?: string }).waitToken : undefined
    if (!made || !made.ok || !asked || !tok || keptOnHost(made) !== null) return null
    const checked = await checkAsked(asked, tok)
    if ('problem' in checked) {
      io.say(`walnut approve: this step was asked again while your Mac does not answer, but ${checked.problem} Still waiting on ${ask.id}.`)
      return null
    }
    const openUntil = openUntilOf(asked)
    const kept = keep(asked, tok, openUntil)
    // The old ask's saved request is no use any more: this run holds the new one.
    if (ask.kept) removeToken(ask.kept.id, dir)
    io.say(`walnut approve: your Mac does not answer, so this step was asked again on the cloud companion (id ${asked.id}, in place of ${ask.id}). Answer it on your phone.`)
    return { id: asked.id, token: tok, first: asked, ...(checked.nonce ? { nonce: checked.nonce } : {}), ...(openUntil !== undefined ? { openUntil } : {}), ...(kept ? { kept } : {}), resumed: false }
  }

  const finishSingleUse = async (ask: Ask, rec: ApprovalLite): Promise<number> => {
    const problem = singleUseProblem(rec, { id: ask.id, detail: args.detail!, nonce: ask.nonce, now: now() })
    if (problem) {
      io.say(`walnut approve: ${problem}; not approved, do not run. Ask again.`)
      return APPROVE_EXIT.error
    }
    const r = await io.call('approval_consume', { id: ask.id, token: ask.token, digest: rec.digest, detail: args.detail })
    const body = (r.result ?? {}) as { approval?: ApprovalLite; used?: unknown }
    if (!r.ok || body.used !== true || body.approval?.id !== ask.id) {
      // No retry: a consume whose answer was lost may have spent it. Ask again, never run.
      io.say(`walnut approve: could not use the approval (${r.ok ? 'Walnut did not mark it used' : r.message ?? 'no answer'}); not approved, ask again.`)
      return APPROVE_EXIT.error
    }
    io.say(`Approved ${how(rec)}; used once.`)
    if (args.json) io.out(JSON.stringify({ approval: body.approval, used: true }))
    return APPROVE_EXIT.approved
  }
  const record = (a: ApprovalLite) => (singleUse ? JSON.stringify({ approval: a, used: false }) : JSON.stringify(a))
  const again = (ask: Ask) => `run this same command again${args.approvalId ? ` with --approval ${ask.id}` : ''} to go on (it picks this ask up)`

  /**
   * `auto`: an earlier run's ask this run found by itself; one found ended answers ENDED, and this run asks anew.
   * `ask` is changed in place when this run asks the step again (askAgainFor): the caller's `finish` then ends the new one.
   */
  const waitLoop = async (ask: Ask, deadline: number, found = false): Promise<number> => {
    let auto = found
    // Asked again at most once in a run: a second "ask again" is waited out like any lost answer.
    let askedAgain = false
    let interrupted = false
    let signal: string | undefined
    let wake: () => void = () => undefined
    const interruptedP = new Promise<null>((resolve) => { wake = () => resolve(null) })
    const stop = io.onInterrupt?.((sig) => { interrupted = true; signal = sig; wake() })
    let last: ApprovalLite = ask.first
    // Open until the person answers, and saved for the next run: this run may stop waiting and leave it.
    const stays = () => !!ask.kept && ask.openUntil !== undefined && now() < ask.openUntil
    // Walnut away for a moment (a deploy restarts it): the same approval is waited on again.
    const away = waitThroughRestart({ who: 'walnut approve', say: io.say, sleep, now, deadline, stop: interruptedP })
    try {
      while (!interrupted) {
        const r = await Promise.race([io.call('approval_wait', { id: ask.id, token: ask.token, wait_ms: 12_000, ...(reader ? { reader } : {}) }), interruptedP])
        if (interrupted || r === null) break
        // A Walnut older than this CLI (a rollback) takes no `reader`: the run reads without it, as before.
        if (!r.ok && reader && definiteRefusal(r) && /\breader\b/.test(r.message ?? '')) { reader = undefined; continue }
        const a = approvalOf(r)
        if (r.ok && a) {
          away.answered()
          last = a
          const read = (r.result ?? {}) as { used?: unknown; stale?: unknown }
          if (a.status === 'approved') {
            // A yes the person gave long before this read (an earlier run's ask, ANSWER_TAKE_MS, the
            // server's clock): not taken now; a run that found the ask by itself asks anew.
            if (read.stale === true) {
              if (auto) return ENDED
              io.say(`walnut approve: the person approved this more than ${Math.round(ANSWER_TAKE_MS / 60_000)} minutes ago and it was not used then; not approved, ask again.`)
              return APPROVE_EXIT.error
            }
            if (singleUse) return await finishSingleUse(ask, a)
            // Another run of the same command took this answer first (one approval lets one run through).
            if (read.used !== true) {
              if (auto) return ENDED
              io.say('walnut approve: this approval was already used by another run; not approved, ask again.')
              return APPROVE_EXIT.error
            }
            io.say(`Approved ${how(a)}.`)
            if (args.json) io.out(JSON.stringify(a))
            return APPROVE_EXIT.approved
          }
          if (a.status === 'denied') {
            io.say(`Denied ${how(a)}.`)
            if (args.json) io.out(record(a))
            return APPROVE_EXIT.denied
          }
          if (a.status === 'expired' || a.status === 'canceled') {
            if (auto) return ENDED
            io.say(a.status === 'expired' ? 'No answer in time: not approved.' : 'The approval was withdrawn: not approved.')
            if (args.json) io.out(record(a))
            return APPROVE_EXIT.timeout
          }
        } else if (definiteRefusal(r)) {
          if (auto) return ENDED
          // A definite refusal (used already, unknown id, bad token): never approved. This run's own
          // new ask is withdrawn, never left on his devices with nothing waiting on it.
          if (!ask.resumed) await io.call('approval_cancel', { id: ask.id, token: ask.token, reason: 'the asking command could not read its answer' }).catch(() => undefined)
          io.say(`walnut approve: ${r.message ?? 'refused'}; not approved.`)
          return r.code === 'approval_used' ? APPROVE_EXIT.denied : APPROVE_EXIT.error
        } else {
          if (r.askAgain === true && !askedAgain) {
            askedAgain = true
            const next = await askAgainFor(ask, deadline, { get interrupted() { return interrupted }, wake: interruptedP })
            if (interrupted) break
            if (next) {
              // This run's own ask from here on: found ended it is the end, and Ctrl-C withdraws it.
              delete ask.nonce; delete ask.openUntil; delete ask.kept
              Object.assign(ask, next)
              last = next.first
              auto = false
              away.answered()
              continue
            }
          }
          // Ctrl-C during the pause withdraws at once, as it does mid-wait.
          await away.lost(r.message)
          if (interrupted) break
        }
        if (now() >= deadline) {
          // Asked, not answered yet: the ask stays on the person's devices, and the next run picks it up.
          if (stays() && last.status === 'pending') {
            io.say(`walnut approve: not answered yet; the ask stays open until the person answers. Now end your turn with one plain sentence on what you wait for, never the agent-ack line: Walnut tells this session the answer; then ${again(ask)}.`)
            if (args.json) io.out(JSON.stringify({ id: ask.id, status: 'pending' }))
            return APPROVE_EXIT.pending
          }
          // Nothing could take it up later (its own clock, or its request could not be saved): it ends with this run.
          if (!ask.resumed && last.status === 'pending' && ask.openUntil !== undefined) {
            await io.call('approval_cancel', { id: ask.id, token: ask.token, reason: 'the asking command stopped waiting and could not keep it' }).catch(() => undefined)
          }
          io.say('No answer in time: not approved.')
          if (args.json) io.out(record({ ...last, status: 'expired' }))
          return APPROVE_EXIT.timeout
        }
      }
    } finally {
      stop?.()
    }
    // Stopped by a tool's timeout or a supervisor (SIGTERM): the ask is the person's to answer and
    // stays open; an earlier run's ask stays whatever stopped this one. Ctrl-C on a run's own ask withdraws it.
    if (stays() && (ask.resumed || signal !== 'SIGINT')) {
      io.say(`Stopped waiting; approval ${ask.id} stays open until the person answers. Walnut tells this session the answer; ${again(ask)}.`)
      return APPROVE_EXIT.pending
    }
    await io.call('approval_cancel', { id: ask.id, token: ask.token, reason: 'the script was stopped' }).catch(() => undefined)
    io.say('Stopped: the approval was withdrawn.')
    return APPROVE_EXIT.interrupted
  }

  if (args.approvalId) {
    if (!isApprovalId(args.approvalId)) { io.say(`walnut approve: ${JSON.stringify(args.approvalId)} is not an approval id.`); return APPROVE_EXIT.error }
    const saved = loadToken(args.approvalId, dir)
    if (!saved) { io.say(`walnut approve: no saved request ${args.approvalId} on this machine: ask again.`); return APPROVE_EXIT.error }
    if (saved.what !== args.what || saved.detailSha256 !== sha256Hex(args.detail) || saved.singleUse !== singleUse) {
      io.say('walnut approve: the request changed since it was asked: ask again.')
      return APPROVE_EXIT.error
    }
    const ask = takeUp(saved)
    if (typeof ask === 'string') { io.say(`walnut approve: ${ask}`); return APPROVE_EXIT.error }
    io.say(`Waiting for approval: ${args.what}`)
    io.say(`  Answer it on your Mac or phone (Approve or Deny, on any device you are signed in on). Id ${ask.id}, asked before.`)
    return finish(ask, await waitLoop(ask, rerunDeadline(saved)))
  }

  // The same command run again (it gave up waiting, or a tool's timeout stopped it) picks up the ask
  // it left open, never a second one (2026-11-29: asks no longer end on a clock).
  const earlier = args.requestOnly ? undefined : findSavedAsk({ what: args.what, detail: args.detail, singleUse, session, now: now() }, dir)
  if (earlier) {
    const ask = takeUp(earlier)
    if (typeof ask !== 'string') {
      io.say(`Waiting for approval: ${args.what}`)
      io.say(`  Asked before (id ${ask.id}) and still open: answer it on your Mac or phone (Approve or Deny, on any device you are signed in on).`)
      const code = await waitLoop(ask, rerunDeadline(earlier), true)
      if (code !== ENDED) return finish(ask, code)
    }
    // It ended unanswered (expired, withdrawn) or cannot be used: asked anew below.
    removeToken(earlier.id, dir)
  }

  // Asked once, however often the answer is lost on the way: every copy is the same call, which
  // Walnut answers with the same ask (lib/wait-through-restart.ts askOnce, approvals/ask-again.ts).
  // Ctrl-C while it asks sends nothing more.
  let wakeAsk: () => void = () => undefined
  const askStop = { interrupted: false, wake: new Promise<void>((resolve) => { wakeAsk = resolve }) }
  const offAsk = io.onInterrupt?.(() => { askStop.interrupted = true; wakeAsk() })
  const created = await askOnce({
    call: io.call, name: 'approval_request', who: 'walnut approve', say: io.say, sleep, now, deadline: now() + args.timeoutMs,
    settled: (r) => !!r.message?.includes(HELD_MARK), ...(offAsk ? { stop: askStop } : {}),
    late: withdrawLate,
    args: { ...askArgs, ...(args.requestOnly ? { request_only: true } : {}) },
  }).finally(() => offAsk?.())
  if (!created) {
    io.say('Stopped before Walnut answered the ask: not approved. If Walnut\'s answer still comes, the ask it made is withdrawn.')
    return APPROVE_EXIT.interrupted
  }
  // The leader away: this host kept a note of the step, and tells this session when to take it
  // again; nothing was asked, so nothing is pending on the person's devices. Asked later: 4.
  const keptHere = keptOnHost(created)
  if (keptHere !== null) {
    io.say(`walnut approve: not asked yet: ${awayAskWords(keptHere || undefined)}`)
    if (args.json) io.out(JSON.stringify({ status: 'held', ...(keptHere ? { held: keptHere } : {}) }))
    return APPROVE_EXIT.pending
  }
  const asked = approvalOf(created)
  const tok = ((created.result ?? {}) as { waitToken?: string }).waitToken
  if (!created.ok && created.message?.includes(HELD_MARK)) {
    // Not now (the person is away, or another single-use ask is on his devices): Walnut holds it
    // and tells this session when to take the step again (held-asks.ts). Asked, not answered: 4.
    io.say(`walnut approve: not asked yet: ${created.message}`)
    // No approval id (nothing was asked): a --json reader tells it from --request-only's by its status.
    const heldId = /\((held-[\w-]+)\)/.exec(created.message)?.[1]
    if (args.json) io.out(JSON.stringify({ status: 'held', ...(heldId ? { held: heldId } : {}) }))
    return APPROVE_EXIT.pending
  }
  if (!created.ok || !asked || !tok) {
    // Walnut could not answer for the whole of the ask's time (the leader away): nobody was asked,
    // so nobody refused. Said as that, never as "not approved", which reads as the person's no.
    if (!created.ok && created.noAnswerNow) io.say(`walnut approve: not asked: Walnut cannot take the ask now (${created.message ?? created.noAnswerNow}). Nobody approved or denied it: run this command again later.`)
    else io.say(`walnut approve: could not ask for approval: ${created.message ?? 'no answer from Walnut'}`)
    return APPROVE_EXIT.error
  }
  const id = asked.id
  const checked = await checkAsked(asked, tok)
  if ('problem' in checked) {
    io.say(`walnut approve: ${checked.problem}`)
    return APPROVE_EXIT.error
  }
  const nonce = checked.nonce
  if (args.requestOnly) {
    try {
      saveToken(saveOf(asked, tok), dir)
    } catch (err) {
      await io.call('approval_cancel', { id, token: tok, reason: 'the asker could not save its request' }).catch(() => undefined)
      io.say(`walnut approve: could not save the request (${err instanceof Error ? err.message : String(err)}); withdrawn.`)
      return APPROVE_EXIT.error
    }
    io.out(args.json ? JSON.stringify({ id, status: 'pending' }) : id)
    io.say(`Asked for approval ${id}. Now end your turn with one plain sentence on what you wait for, never the agent-ack line: Walnut tells this session the answer; then rerun the same command with --approval ${id} to go on.`)
    return APPROVE_EXIT.pending
  }
  const openUntil = openUntilOf(asked)
  // Open until the person answers: saved, so this same command run again picks it up after this run stops waiting.
  const kept = keep(asked, tok, openUntil)
  const ask: Ask = { id, token: tok, first: asked, ...(nonce ? { nonce } : {}), ...(openUntil !== undefined ? { openUntil } : {}), ...(kept ? { kept } : {}), resumed: false }
  io.say(`Waiting for approval: ${args.what}`)
  io.say(kept
    ? `  Answer it on your Mac or phone (Approve or Deny, on any device you are signed in on). Id ${id}; this command waits ${Math.round(args.timeoutMs / 1000)}s, and the ask stays open after that until it is answered.`
    : `  Answer it on your Mac or phone (Approve or Deny, on any device you are signed in on). Id ${id}; gives up in ${Math.round(args.timeoutMs / 1000)}s.`)
  return finish(ask, await waitLoop(ask, now() + args.timeoutMs + 15_000))
}
