/**
 * `walnut pass`: the vault for scripts and agents, shared by the Mac's CLI (commands/pass.ts)
 * and the hosts' CLI (providers/wn-cli.ts), which differ only in how they call an op.
 *
 *   walnut pass list [words] [--site <url>] [--json]
 *   walnut pass get <item> --purpose "<why>" [--field password|username|totp|<name>]... [--once] [--json]
 *   walnut pass run --purpose "<why>" --env NAME=<item>[:field] [--env <item>]... [--once] -- <command> [args...]
 *   walnut pass sync-bitwarden [--json]
 *   walnut pass save --purpose "<why>" (--url <site> [--username <u>] [--title <t>] | --item <id>) (--generate [--length N] [--digits] | --password-stdin) [--type api_key --env-name NAME] [--json]
 *
 * An approval covers this task for the person's grant length (`--once`: this use only; `--task`
 * is the default now and kept for older scripts). `get` reveals the plaintext (logged so);
 * `run` never shows it. `sync-bitwarden` asks Walnut to run the Bitwarden sync now (Walnut runs
 * `bw` itself, sources/bitwarden/run.ts); it takes no export: only a person's unlocked window may hand
 * Walnut export text. `save` puts a new login or key into Walnut Passwords, or a new password into an
 * item (agent-save.ts): `--generate` lets Walnut make it, so it is never shown; `--password-stdin` reads
 * one the agent already holds from stdin, never from the command line.
 *
 * `run` gives the command its secrets as environment variables and replaces every one of them
 * in what the command prints with ********, so a secret reaches the command and never the
 * terminal or an agent's context. An item asks the person unless it allows agents; the wait
 * shows on stderr, and Ctrl-C withdraws the ask.
 */
import { unknownOption } from '../../ops/arg-hints.js'
import { ASK_AGAIN_MS, askOnce, definiteRefusal, waitThroughRestart } from '../../lib/wait-through-restart.js'
import { spawn } from 'node:child_process'
import os from 'node:os'

export const PASS_EXIT = { ok: 0, denied: 1, timeout: 2, error: 3, interrupted: 130 } as const

export const PASS_USAGE = [
  'usage: walnut pass list [words] [--site <url>] [--json]',
  '       walnut pass get <item> --purpose "<why>" [--field <name>]... [--once] [--json]',
  '       walnut pass run --purpose "<why>" --env NAME=<item>[:field] [--env <item>]... [--once] -- <command> [args...]',
  '       walnut pass sync-bitwarden [--json]   (Walnut runs bw itself; nothing on stdin)',
  '       walnut pass save --purpose "<why>" (--url <site> [--username <u>] [--title <t>] | --item <id>)',
  '                        (--generate [--length N] [--digits] | --password-stdin) [--type api_key --env-name NAME] [--approval <id>:<token>] [--json]',
  '',
  'Exit: 0 ok; before the command runs, 1 refused or denied, 2 no answer in time, 3 an error,',
  '130 interrupted. Once it runs, run exits with the command\'s own code (128+n for signal n).',
].join('\n')

/** A refusal the person (or their setting) made, as opposed to an error. */
const REFUSED = new Set(['denied', 'agent_never', 'agents_off', 'agent_paused'])
const exitFor = (code: string | undefined) => (code && REFUSED.has(code) ? PASS_EXIT.denied : PASS_EXIT.error)

export interface OpResult { ok: boolean; result?: unknown; message?: string; status?: number; code?: string; /** Walnut could not answer now (wait-through-restart.ts opFailure): no refusal. */ noAnswerNow?: string }
export type PassCall = (name: string, args: Record<string, unknown>) => Promise<OpResult>

export interface PassIo {
  call: PassCall
  /** Lines for the person (stderr). */
  say: (line: string) => void
  /** The command's result (stdout). */
  out: (text: string) => void
  onInterrupt?: (fn: () => void) => () => void
  sleep?: (ms: number) => Promise<void>
  /** The clock an ask is sent again by (tests). */
  now?: () => number
  cwd?: string
  /** Runs the command (tests swap it); returns its exit code. */
  runChild?: (cmd: string, args: string[], env: Record<string, string>, secrets: string[]) => Promise<number>
  /** All of stdin (tests swap it): `save --password-stdin`. */
  readStdin?: () => Promise<string>
}

export interface EnvSpec { name?: string; item: string; field?: string }

export type ParsedPass =
  | { ok: true; kind: 'list'; query?: string; site?: string; json: boolean }
  | { ok: true; kind: 'get'; item: string; fields: string[]; purpose: string; task: boolean; once?: boolean; json: boolean }
  | { ok: true; kind: 'run'; env: EnvSpec[]; purpose: string; task: boolean; once?: boolean; cmd: string; args: string[] }
  | { ok: true; kind: 'sync-bitwarden'; json: boolean }
  | { ok: true; kind: 'save'; args: Record<string, unknown>; stdin: boolean; json: boolean }
  | { ok: false; error: string }

/** `NAME=item:field`, `NAME=item`, `item` (an API key's own env var). A colon inside an item name needs the NAME= form and :field. */
export function parseEnvSpec(raw: string): EnvSpec | null {
  const s = raw.trim()
  if (!s) return null
  const eq = /^([A-Za-z_][A-Za-z0-9_]*)=(.+)$/.exec(s)
  const rest = eq ? eq[2] : s
  const colon = rest.lastIndexOf(':')
  const field = colon > 0 && /^[a-z_][a-z0-9_ -]*$/i.test(rest.slice(colon + 1)) && !/^\/\//.test(rest.slice(colon + 1)) ? rest.slice(colon + 1) : undefined
  const item = field ? rest.slice(0, colon) : rest
  return { ...(eq ? { name: eq[1] } : {}), item, ...(field ? { field } : {}) }
}

export function parsePassArgv(argv: readonly string[]): ParsedPass {
  const [sub, ...rest] = argv
  if (sub === 'sync-bitwarden') {
    const bad = rest.find((a) => a !== '--json')
    if (bad) return { ok: false, error: unknownOption(bad, PASS_USAGE) }
    return { ok: true, kind: 'sync-bitwarden', json: rest.includes('--json') }
  }
  if (sub === 'save') return parseSave(rest)
  if (sub !== 'list' && sub !== 'get' && sub !== 'run') return { ok: false, error: sub ? `unknown command: pass ${sub}` : 'missing command' }
  const words: string[] = []
  const fields: string[] = []
  const env: EnvSpec[] = []
  let purpose = ''
  let site: string | undefined
  let task = false
  let once = false
  let json = false
  let i = 0
  for (; i < rest.length; i++) {
    const a = rest[i]
    const val = () => { const v = rest[++i]; if (v === undefined) throw new Error(`${a} needs a value`); return v }
    try {
      if (a === '--') { i++; break }
      else if (a === '--purpose' || a === '-p') purpose = val()
      else if (a.startsWith('--purpose=')) purpose = a.slice(10)
      else if (a === '--field' || a === '-f') fields.push(val())
      else if (a === '--site') site = val()
      else if (a === '--env' || a === '-e') { const e = parseEnvSpec(val()); if (!e) return { ok: false, error: 'empty --env' }; env.push(e) }
      else if (a === '--task') task = true
      else if (a === '--once') once = true
      else if (a === '--json') json = true
      else if (a.startsWith('-')) return { ok: false, error: unknownOption(a, PASS_USAGE) }
      else if (sub === 'run') return { ok: false, error: 'put the command after --' }
      else words.push(a)
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  }
  if (sub === 'list') return { ok: true, kind: 'list', ...(words.length ? { query: words.join(' ') } : {}), ...(site ? { site } : {}), json }
  if (purpose.trim().length < 4) return { ok: false, error: '--purpose "<why>" is required: the person reads it before approving' }
  if (sub === 'get') {
    if (words.length !== 1) return { ok: false, error: 'name one item (quote a name with spaces)' }
    return { ok: true, kind: 'get', item: words[0], fields: fields.length ? fields : ['password'], purpose, task, ...(once ? { once } : {}), json }
  }
  const cmd = rest[i]
  if (!cmd) return { ok: false, error: 'missing the command after --' }
  if (!env.length) return { ok: false, error: 'give at least one --env NAME=<item>' }
  return { ok: true, kind: 'run', env, purpose, task, ...(once ? { once } : {}), cmd, args: rest.slice(i + 1) }
}

function parseSave(rest: readonly string[]): ParsedPass {
  const args: Record<string, unknown> = {}
  const gen: { length?: number; digits?: boolean } = {}
  let generate = false
  let stdin = false
  let json = false
  const named: Record<string, string> = { '--purpose': 'purpose', '-p': 'purpose', '--url': 'url', '--username': 'username', '--title': 'title', '--item': 'item', '--type': 'type', '--env-name': 'envName' }
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]
    if (named[a]) {
      const v = rest[++i]
      if (v === undefined) return { ok: false, error: `${a} needs a value` }
      args[named[a]] = v
    } else if (a === '--generate') generate = true
    else if (a === '--digits') { generate = true; gen.digits = true }
    else if (a === '--length') {
      const n = Number(rest[++i])
      if (!Number.isInteger(n) || n < 4) return { ok: false, error: '--length needs a whole number of 4 or more' }
      gen.length = n
    } else if (a === '--password-stdin') stdin = true
    else if (a === '--approval') {
      const v = rest[++i] ?? ''
      const at = v.indexOf(':')
      if (at < 1 || at === v.length - 1) return { ok: false, error: '--approval needs <requestId>:<waitToken>' }
      args.approval = { id: v.slice(0, at), token: v.slice(at + 1) }
    } else if (a === '--json') json = true
    else if (a === '--password' || a.startsWith('--password=')) return { ok: false, error: 'never put a password on the command line: pipe it with --password-stdin, or use --generate' }
    else return { ok: false, error: unknownOption(a, PASS_USAGE) }
  }
  if (String(args.purpose ?? '').trim().length < 4) return { ok: false, error: '--purpose "<why>" is required: the person reads it' }
  if (generate && stdin) return { ok: false, error: 'give --generate or --password-stdin, not both' }
  if (gen.length !== undefined && !generate) return { ok: false, error: '--length goes with --generate or --digits' }
  if (args.item && (args.url || args.title || args.type || args.envName)) return { ok: false, error: '--url, --title, --type and --env-name are for a new item; --item changes a saved one' }
  if (!args.item && !generate && !stdin) return { ok: false, error: 'give --generate (Walnut makes the password) or --password-stdin' }
  if (generate) args.generate = gen
  return { ok: true, kind: 'save', args, stdin, json }
}

async function readAll(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const c of process.stdin) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c)))
  return Buffer.concat(chunks).toString('utf8')
}

interface Released { item: { id: string; title: string; envName?: string }; values: Record<string, string> }

function errLine(r: OpResult): string {
  return (r.message ?? 'no answer from Walnut').replace(/^Walnut API error \([a-z0-9_]+\):\s*/, '')
}

/** One password_use, waiting for the person when it asks; null when it was not released. */
async function useItem(io: PassIo, args: { item: string; fields: string[]; purpose: string; task: boolean; once?: boolean; use: 'reveal' | 'env'; command?: string }, stop: { interrupted: boolean; wake: Promise<null> }): Promise<{ released?: Released; exit?: number }> {
  const sleep = io.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  // Asked once, however often the answer is lost on the way: every copy is the same call, which
  // Walnut answers with the same ask (lib/wait-through-restart.ts askOnce, approvals/ask-again.ts).
  const first = await askOnce({
    call: io.call, name: 'password_use', who: 'walnut pass', say: io.say, sleep, ...(io.now ? { now: io.now } : {}), deadline: (io.now ?? Date.now)() + ASK_AGAIN_MS, stop,
    // Its answer came back after Ctrl-C after all: the ask it made is withdrawn, as a stopped wait's is.
    late: (r) => {
      const b = (r.result ?? {}) as { status?: string; requestId?: string; waitToken?: string }
      if (b.status === 'pending' && b.requestId && b.waitToken) void io.call('password_cancel', { id: b.requestId, token: b.waitToken }).catch(() => undefined)
    },
    args: {
      item: args.item, fields: args.fields, purpose: args.purpose, use: args.use,
      // Absent: an approval covers this task for the person's grant length.
      ...(args.once ? { scope: 'once' } : args.task ? { scope: 'task' } : {}),
      ...(io.cwd ? { cwd: io.cwd } : {}), ...(args.command ? { command: args.command } : {}),
    },
  })
  if (!first) {
    io.say('Stopped before Walnut answered: nothing was released. If Walnut\'s answer still comes, the ask it made is withdrawn.')
    return { exit: PASS_EXIT.interrupted }
  }
  if (!first.ok) {
    io.say(`walnut pass: ${errLine(first)}`)
    return { exit: exitFor(first.code) }
  }
  const b = (first.result ?? {}) as { status?: string; requestId?: string; waitToken?: string; item?: { title?: string } }
  if (b.status === 'released') return { released: first.result as Released }
  if (b.status !== 'pending' || !b.requestId || !b.waitToken) {
    io.say('walnut pass: unexpected answer from Walnut')
    return { exit: PASS_EXIT.error }
  }
  io.say(`Waiting for approval to use ${b.item?.title ?? args.item}: answer it on your Mac or phone.`)
  // Whether the ask was really withdrawn: with Walnut away the cancel does not arrive.
  const withdraw = async (): Promise<boolean> => (await io.call('password_cancel', { id: b.requestId, token: b.waitToken }).catch(() => undefined))?.ok === true
  const STILL_SHOWN = 'The ask could not be withdrawn (Walnut did not answer): it may still show on your devices, and nothing waits on it.'
  // Walnut away for a moment (a deploy restarts it): the same ask is waited on again; the
  // approval's own expiry ends the wait.
  const away = waitThroughRestart({ who: 'walnut pass', say: io.say, sleep, stop: stop.wake })
  const now = io.now ?? Date.now
  // Since when Walnut says it cannot answer (the leader away): waited ASK_AGAIN_MS, like the ask,
  // never for as long as the leader stays away (a wait has no clock of its own here).
  let cannotAnswerSince: number | null = null
  while (!stop.interrupted) {
    const r = await Promise.race([io.call('password_wait', { id: b.requestId, token: b.waitToken, wait_ms: 12_000 }), stop.wake])
    if (r === null || stop.interrupted) break
    if (r.ok) {
      away.answered()
      cannotAnswerSince = null
      const w = (r.result ?? {}) as { status?: string; answeredBy?: string }
      if (w.status === 'released') {
        io.say(`Approved${w.answeredBy ? ` on ${w.answeredBy}` : ''}.`)
        return { released: r.result as Released }
      }
      if (w.status === 'expired' || w.status === 'canceled') {
        io.say(w.status === 'expired' ? 'No answer in time: not released.' : 'The ask was withdrawn: not released.')
        return { exit: PASS_EXIT.timeout }
      }
      continue
    }
    if (definiteRefusal(r)) {
      io.say(`walnut pass: ${errLine(r)}`)
      return { exit: exitFor(r.code) }
    }
    if (r.noAnswerNow) {
      cannotAnswerSince ??= now()
      if (now() - cannotAnswerSince >= ASK_AGAIN_MS) {
        const gone = await withdraw()
        io.say(`walnut pass: Walnut cannot answer now (${errLine(r)}): stopped waiting, nothing was released. ${gone ? 'The ask was withdrawn.' : STILL_SHOWN} Run this command again later.`)
        return { exit: PASS_EXIT.timeout }
      }
    }
    // A failure with no code (a dropped link, this host's server restarting) neither counts nor
    // starts the time again: only an answer does.
    await away.lost(errLine(r))
  }
  io.say(await withdraw() ? 'Stopped: the ask was withdrawn.' : `Stopped. ${STILL_SHOWN}`)
  return { exit: PASS_EXIT.interrupted }
}

export async function runPass(p: Exclude<ParsedPass, { ok: false }>, io: PassIo): Promise<number> {
  if (p.kind === 'list') {
    const r = await io.call('password_list', { ...(p.query ? { q: p.query } : {}), ...(p.site ? { site: p.site } : {}) })
    if (!r.ok) { io.say(`walnut pass: ${errLine(r)}`); return exitFor(r.code) }
    const items = ((r.result ?? {}) as { items?: Array<{ id: string; title: string; sites?: string[]; envName?: string; fields: string[]; access: string; sensitive?: boolean }> }).items ?? []
    if (p.json) { io.out(JSON.stringify(items) + '\n'); return PASS_EXIT.ok }
    if (!items.length) { io.say('No item an agent may ask for matches.'); return PASS_EXIT.ok }
    for (const i of items) {
      const where = [i.sites?.join(', '), i.envName ? `$${i.envName}` : ''].filter(Boolean).join('  ')
      io.out(`${i.title}${where ? `  ${where}` : ''}  [${i.fields.join(', ')}]  ${i.access === 'allow' && !i.sensitive ? 'no ask' : 'asks'}  ${i.id}\n`)
    }
    return PASS_EXIT.ok
  }

  if (p.kind === 'sync-bitwarden') {
    // Walnut runs bw itself; stdin is never read, so a piped export goes nowhere.
    const r = await io.call('password_sync_bitwarden', {})
    if (!r.ok) { io.say(`walnut pass: ${errLine(r)}`); return exitFor(r.code) }
    const b = (r.result ?? {}) as { summary?: string; report?: { ok?: boolean; error?: string } }
    if (p.json) io.out(JSON.stringify(b.report ?? null) + '\n')
    else if (b.report && b.report.ok === false) { io.say(`walnut pass: Bitwarden not synced: ${b.report.error ?? 'unknown'}`); return PASS_EXIT.error }
    else io.out(`Synced from Bitwarden: ${b.summary ?? 'done'}\n`)
    return b.report && b.report.ok === false ? PASS_EXIT.error : PASS_EXIT.ok
  }

  if (p.kind === 'save') {
    const args = { ...p.args }
    if (p.stdin) {
      if (!io.readStdin && process.stdin.isTTY) { io.say('walnut pass: --password-stdin reads a pipe: printf %s "$SECRET" | walnut pass save ...'); return PASS_EXIT.error }
      const v = (await (io.readStdin ?? readAll)()).replace(/\r?\n$/, '')
      if (!v) { io.say('walnut pass: nothing on stdin'); return PASS_EXIT.error }
      args.password = v
    }
    const r = await io.call('password_save', args)
    if (!r.ok) { io.say(`walnut pass: ${errLine(r)}`); return exitFor(r.code) }
    const b = (r.result ?? {}) as { status?: string; item?: { id: string; title: string }; created?: boolean; generated?: boolean; requestId?: string; waitToken?: string }
    if (p.json) { io.out(JSON.stringify({ status: b.status, item: b.item, created: b.created, generated: b.generated, ...(b.requestId ? { requestId: b.requestId, waitToken: b.waitToken } : {}) }) + '\n'); return b.status === 'pending' ? PASS_EXIT.timeout : PASS_EXIT.ok }
    if (b.status === 'pending') {
      io.say(`Waiting for approval to change ${b.item?.title ?? 'the item'}: once the person answered, run the same command again with --approval ${b.requestId}:${b.waitToken}.`)
      return PASS_EXIT.timeout
    }
    io.out(`${b.created ? 'Saved' : 'Changed'} ${b.item?.title ?? ''} ${b.item?.id ?? ''}${b.generated ? ' (Walnut made the password; use it with walnut pass run --env NAME=' + (b.item?.id ?? '<id>') + ')' : ''}\n`)
    return PASS_EXIT.ok
  }

  let interrupted = false
  let wakeFn: () => void = () => undefined
  const wake = new Promise<null>((resolve) => { wakeFn = () => resolve(null) })
  const stop = { get interrupted() { return interrupted }, wake }
  const off = io.onInterrupt?.(() => { interrupted = true; wakeFn() })
  try {
    if (p.kind === 'get') {
      const r = await useItem(io, { item: p.item, fields: p.fields, purpose: p.purpose, task: p.task, once: p.once, use: 'reveal' }, stop)
      if (!r.released) return r.exit ?? PASS_EXIT.error
      if (p.json) io.out(JSON.stringify(r.released.values) + '\n')
      else io.out(p.fields.map((f) => r.released!.values[f]).join('\n') + '\n')
      return PASS_EXIT.ok
    }

    // run: one ask per item, every field it needs at once.
    const byItem = new Map<string, { specs: EnvSpec[]; fields: Set<string> }>()
    for (const e of p.env) {
      const g = byItem.get(e.item) ?? { specs: [], fields: new Set<string>() }
      g.specs.push(e)
      g.fields.add(e.field ?? 'password')
      byItem.set(e.item, g)
    }
    const env: Record<string, string> = {}
    const secrets: string[] = []
    const command = [p.cmd, ...p.args].join(' ').slice(0, 200)
    for (const [item, g] of byItem) {
      const r = await useItem(io, { item, fields: [...g.fields], purpose: p.purpose, task: p.task, once: p.once, use: 'env', command }, stop)
      if (!r.released) return r.exit ?? PASS_EXIT.error
      for (const s of g.specs) {
        const name = s.name ?? r.released.item.envName
        if (!name) { io.say(`walnut pass: ${r.released.item.title} has no env var name: write --env NAME=${item}`); return PASS_EXIT.error }
        const v = r.released.values[s.field ?? 'password']
        env[name] = v
        if (v) secrets.push(v)
      }
    }
    if (interrupted) return PASS_EXIT.interrupted
    const runChild = io.runChild ?? spawnMasked
    return await runChild(p.cmd, p.args, env, secrets)
  } finally {
    off?.()
  }
}

// ── masking ──

export const MASK = '********'

const MIN_SECRET = 3

/** The middle of base64(prefix k bytes + s) that only s decides, for k = 0, 1, 2. */
function base64Cores(s: string): string[] {
  const b = Buffer.from(s, 'utf8')
  const out: string[] = []
  for (let k = 0; k < 3; k++) {
    const enc = Buffer.concat([Buffer.alloc(k), b]).toString('base64').replace(/=+$/, '')
    const core = enc.slice(Math.ceil((8 * k) / 6), Math.floor((8 * (k + b.length)) / 6))
    if (core.length >= 6) out.push(core, core.replace(/\+/g, '-').replace(/\//g, '_'))
  }
  return out
}

/**
 * The forms a secret takes in output: as is, URL-encoded, JSON-escaped, inside base64 (an
 * Authorization: Basic header, say), and line by line when it spans lines. A guard against a
 * secret printed by accident, not against a command set on showing it in some other shape.
 */
export function secretForms(secrets: readonly string[]): string[] {
  const out = new Set<string>()
  for (const s of secrets) {
    if (s.length < MIN_SECRET) continue
    out.add(s)
    try { out.add(encodeURIComponent(s)) } catch { /* a lone surrogate: no URL form */ }
    out.add(JSON.stringify(s).slice(1, -1))
    for (const c of base64Cores(s)) out.add(c)
    if (/[\r\n]/.test(s)) {
      out.add(s.replace(/\r?\n/g, '\r\n'))
      for (const line of s.split(/\r?\n/)) if (line.trim().length >= MIN_SECRET) out.add(line)
    }
  }
  return [...out]
}

/**
 * Replace every secret (in each of its forms, secretForms) in a byte stream with MASK, across
 * chunk boundaries: it holds back the last (longest form - 1) bytes until it knows they do not
 * start one. Values shorter than 3 characters are not masked (they would turn ordinary output
 * into stars).
 */
export function createMasker(secrets: readonly string[]): { push: (chunk: Buffer) => Buffer; end: () => Buffer } {
  const needles = secretForms(secrets).map((s) => Buffer.from(s, 'utf8')).sort((a, b) => b.length - a.length)
  const keep = needles.length ? needles[0].length - 1 : 0
  const mask = Buffer.from(MASK)
  let pending = Buffer.alloc(0)
  const scrub = (buf: Buffer, final: boolean): Buffer => {
    const out: Buffer[] = []
    let i = 0
    let start = 0
    const limit = final ? buf.length : Math.max(0, buf.length - keep)
    while (i < limit) {
      const hit = needles.find((n) => buf.length - i >= n.length && buf.compare(n, 0, n.length, i, i + n.length) === 0)
      if (hit) {
        out.push(buf.subarray(start, i), mask)
        i += hit.length
        start = i
      } else i++
    }
    out.push(buf.subarray(start, i))
    pending = Buffer.from(buf.subarray(i))
    return Buffer.concat(out)
  }
  return {
    push: (chunk) => (needles.length ? scrub(Buffer.concat([pending, chunk]), false) : chunk),
    end: () => (needles.length ? scrub(pending, true) : Buffer.alloc(0)),
  }
}

/** Run the command with `env` added, its output masked on the way to `out` and `err`. */
export function spawnMasked(cmd: string, args: string[], env: Record<string, string>, secrets: string[],
  out: NodeJS.WritableStream = process.stdout, errOut: NodeJS.WritableStream = process.stderr): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['inherit', 'pipe', 'pipe'], env: { ...process.env, ...env } })
    let open = 2
    const done = () => { if (--open === 0) finish() }
    const pipe = (from: NodeJS.ReadableStream | null, to: NodeJS.WritableStream) => {
      if (!from) { done(); return }
      const m = createMasker(secrets)
      from.on('data', (c: Buffer) => { const b = m.push(c); if (b.length) to.write(b) })
      from.on('end', () => { const b = m.end(); if (b.length) to.write(b); done() })
    }
    let exit: number | null = null
    const finish = () => { if (exit !== null && open === 0) resolve(exit) }
    pipe(child.stdout, out)
    pipe(child.stderr, errOut)
    const forward = (sig: NodeJS.Signals) => () => { child.kill(sig) }
    const onInt = forward('SIGINT'); const onTerm = forward('SIGTERM')
    process.on('SIGINT', onInt); process.on('SIGTERM', onTerm)
    child.on('error', (err) => {
      process.off('SIGINT', onInt); process.off('SIGTERM', onTerm)
      errOut.write(`walnut pass: cannot run ${cmd}: ${err.message}\n`)
      resolve(127)
    })
    child.on('close', (code, signal) => {
      process.off('SIGINT', onInt); process.off('SIGTERM', onTerm)
      // 'close' comes after both pipes ended, so their masked tails are already written.
      exit = code ?? (signal ? 128 + (os.constants.signals[signal] ?? 1) : 1)
      finish()
    })
  })
}
