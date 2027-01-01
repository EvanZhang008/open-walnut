/**
 * Link ratchet: a feature reaches another host through `link(host)`
 * (src/core/hosts/link.ts), never by building an SSH target and dialling, and
 * never by running ssh itself. Callers depend only on having a connection, so the
 * transport (direct SSH or the companion) stays hidden behind the link.
 * Before the link layer ~25 call sites built their own `{hostname, user, port}`,
 * some without `shell_setup`, and the pool kept whichever target dialled first.
 *
 * Five tiers, all over the TypeScript AST (comments and strings never count):
 *  1. `getDaemonConnection`: only the transports below may call it or take it as
 *     a value (`dependencies.connect ?? getDaemonConnection` is a dial too).
 *  2. `spawn('ssh', ...)` (child_process or pty): only the SSH transports below.
 *  3. Importing `remote-sh.js` (ssh one-shots): only the files below, which are
 *     the SSH transport's own bootstrap (deploy, daemon dir, control master).
 *  4. `ssh` or `scp` handed to a process by any route: the first argument of any
 *     call (`execFile('ssh', ...)`, `run('scp', ...)`, `spawn(opts.bin ?? 'ssh')`),
 *     a constant holding it (`const SSH = 'ssh'`), the value of a `command` / `cmd`
 *     / `bin` / `file` / `program` field, parameter default or assignment, the
 *     first word of an argv array (`['ssh', host]`, `['/usr/bin/env', 'ssh']` too),
 *     or a shell line given to a call that starts with it (`` exec(`ssh ${h} true`) ``,
 *     `spawn('sh', ['-c', 'ssh ...'])`). 2026-11-16: plugin hosts.run returned
 *     `{ command: 'ssh', argv }` and spawned that, which tier 2 never saw, and every
 *     run to a host on the host network (no SSH route) failed.
 *  5. Sending `exec.run` or `exec.script` (a command on a host) yourself: a command
 *     on another host goes through host_exec (host-exec.ts) or, for a plugin's
 *     script, host-script.ts; both dial with link().
 *
 * A new site fails with instructions. Removing one? Take it off the list: the
 * ratchet only tightens. A new route (the companion relay) goes inside link.ts.
 *
 * And a door row is never dialled (host-transports.ts: `<key>.walnut-door.invalid` names nothing):
 * every file on the lists above, and every file that asks for a host's SSH route (`linkTarget`,
 * `hostHasSshRoute`, `sshDestination`, `sshTargetOf`, `resolveTerminalRoute`, `hostRouteFields`),
 * says in DOOR_STOP how a door row stops there, and the stop it names is read in its source. A new
 * one fails until it says so. The behaviour itself: tests/core/hosts/door-row-never-dialed.test.ts.
 *
 * And the leading machine's own row is never dialled or managed (hosts/own-host-row.ts,
 * hosts/this-machine-row.ts): a leader switch leaves `hosts.<its own host_key>` in the new leader's config for the
 * switch back, and a part that walks `config.hosts` to dial, warm, install, probe or count its rows must leave that row
 * out. Every file that walks `config.hosts` is in OWN_ROW_AWARE (and uses the one rule, read in its source) or in
 * WALKS_NO_DIAL (with why it dials and manages nothing). A new walk fails until it says which.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import ts from 'typescript'
import { SSH_PROCESS_ALLOWED, SSH_SPAWN_ALLOWED } from '../../helpers/ssh-route-files.js'

const repoRoot = path.resolve(__dirname, '../../..')

/** Files that may call getDaemonConnection, and why. */
const DIAL_ALLOWED: Record<string, string> = {
  'src/core/hosts/link.ts': 'the link layer',
  'src/web/local-daemon-lane.ts': 'the local lane, an injected pool over loopback only',
  'src/core/hosts/host-connect-action.ts': 'a person\'s Connect now starts the dial before it answers, with linkTarget\'s target',
}

/** What remote-sh.js says about an error: a file that imports these alone reads a failure and runs nothing. */
const REMOTE_SH_ERRORS = new Set(['isSshTransportFailure', 'RemoteCommandError'])
/** Files that may import remote-sh.js (ssh one-shots), and why. */
const REMOTE_SH_ALLOWED: Record<string, string> = {
  'src/providers/daemon-connection.ts': 'the SSH route',
  'src/providers/daemon-file-slot.ts': 'the SSH route: daemon deploy',
  'src/providers/daemon-file-fetch.ts': 'the SSH route: daemon deploy (the host downloads the file itself)',
  'src/providers/remote-daemon-dir.ts': 'the SSH route: daemon dir',
  'src/providers/remote-fold-prewarm.ts': 'the SSH route: prewarm before the daemon answers',
  'src/providers/remote-isolation.ts': 'the SSH route: a test server\'s isolated daemon scripts',
  'src/providers/ssh-control-master.ts': 'the SSH route: control master',
  'src/providers/ssh-client-options.ts': 'the SSH route: asks this computer\'s own ssh client which options it takes (ssh -G dials nothing)',
  'src/providers/upload-resume.ts': 'the SSH route: chunked deploy upload',
  'src/providers/walnut-file-delta.ts': 'the SSH route: the walnut file sent as a delta',
  'src/core/host-server/install.ts': 'installing a host server over SSH',
}

/** Files that send exec.run or exec.script (tier 5), and why. */
const EXEC_RUN_ALLOWED: Record<string, string> = {
  'src/core/hosts/host-exec.ts': 'host_exec: the gate (grant, caps) and the run',
  'src/core/hosts/host-script.ts': 'exec.script: a plugin\'s script (hosts.run), through host_exec\'s dial',
  'src/providers/daemon-net-update-io.ts': 'a daemon update over the host network: the link is the very daemon being replaced',
  'src/providers/local-daemon.ts': 'this machine\'s own daemon, its login session probe over loopback',
  'src/core/leader/switch/peer.ts': 'the leader switch\'s target job on the new leader\'s machine, a fixed walnut command (leader-switch target) over the standby link the user turned on (standby.host), detached so it outlives the old leader\'s stop',
  'src/core/standby/remote-apply.ts': 'the standby copy\'s apply on its host, a fixed walnut command the user turned on (standby.host): a background job, since exec.script stops at 10 minutes and a first batch applies longer; one job id per batch, so it never runs twice',
}

const EXEMPT = new Set(['src/providers/daemon-standalone.ts'])

/** Where a door row stops, each read in its file's source. */
const STOPS = {
  link: ['src/core/hosts/link.ts', /if \(hit\.door\) throw markLinkFailure\(new DoorOnlyHostError\(/],
  dial: ['src/providers/daemon-connection.ts', /if \(daemonLinkKind\(\{ hostKey, via: sshTarget\.via, dialledDirect: false \}, CLOUD_BOX_HOST_ALIAS\) === 'door'\) throw markLinkFailure\(new DoorOnlyHostError\(/],
  ssh: ['src/providers/session-io.ts', /if \(t\.via === 'door'\) throw markLinkFailure\(new DoorOnlyHostError\(/],
  route: ['src/core/hosts/host-status.ts', /export function hostHasSshRoute[^]*?&& !reachedOnlyThroughDoor\(def\)/],
  terminal: ['src/web/terminal/terminal-route.ts', /if \(reachedOnlyThroughDoor\(def\)\) throw markLinkFailure\(new DoorOnlyHostError\(/],
} as const satisfies Record<string, readonly [string, RegExp]>

type DoorStop = { stop: keyof typeof STOPS; why: string } | { own: RegExp; why: string } | { none: string }
/** How a door row stops in each file that reaches a host's SSH route or dials: a STOP it rides, a check of its own, or why it dials nothing. */
const DOOR_STOP: Record<string, DoorStop> = {
  'src/core/hosts/link.ts': { own: /if \(reachedOnlyThroughDoor\(def\)\) return \{ hostname: doorHostname\(host\), via: 'door' \}/, why: 'linkTarget names a door target, and link() refuses it' },
  'src/web/local-daemon-lane.ts': { none: 'loopback to this machine\'s own daemon: never a hosts row' },
  'src/core/hosts/host-connect-action.ts': { own: /if \(reachedOnlyThroughDoor\(def\)\) return refuse\(409/, why: 'Connect refuses it before the dial' },
  'src/providers/daemon-connection.ts': { stop: 'dial', why: 'the dial itself' },
  'src/providers/stream-lane.ts': { stop: 'dial', why: 'the stream lane beside a tunnel the dial made' },
  'src/web/terminal/spawn.ts': { stop: 'terminal', why: 'its pty takes the route resolveTerminalRoute gave' },
  'src/providers/daemon-file-slot.ts': { stop: 'dial', why: 'the daemon deploy, inside the dial' },
  'src/providers/daemon-file-fetch.ts': { stop: 'dial', why: 'the daemon deploy, inside the dial' },
  'src/providers/remote-daemon-dir.ts': { stop: 'dial', why: 'the daemon dir, inside the dial' },
  'src/providers/remote-fold-prewarm.ts': { stop: 'dial', why: 'the prewarm, inside the dial' },
  'src/providers/remote-isolation.ts': { stop: 'dial', why: 'a test server\'s daemon scripts, inside the dial' },
  'src/providers/ssh-control-master.ts': { stop: 'dial', why: 'the control master, inside the dial' },
  'src/providers/upload-resume.ts': { stop: 'dial', why: 'the deploy upload, inside the dial' },
  'src/providers/walnut-file-delta.ts': { stop: 'dial', why: 'the walnut file delta, inside the dial' },
  'src/core/host-server/install.ts': { stop: 'link', why: 'its scripts ride the host\'s link' },
  'src/providers/remote-sh.ts': { stop: 'ssh', why: 'its one-shots take the ssh destination' },
  'src/providers/transfer-core.ts': { stop: 'route', why: 'a direct copy is offered only to a host with an SSH route (transfer/workspace.ts)' },
  'src/web/terminal/host-shell.ts': { stop: 'terminal', why: 'its scripts take the route resolveTerminalRoute gave' },
  'src/core/hosts/ssh-cert-expiry-alert.ts': { own: /&& !reachedOnlyThroughDoor\(def\)\)/, why: 'door rows are filtered out' },
  'src/providers/ssh-client-options.ts': { none: '`ssh -G`: this computer\'s own ssh client, no connection' },
  'src/providers/ssh-credential-evidence.ts': { none: '`ssh -G`: this computer\'s ssh config, no connection' },
  'src/core/hosts/ssh-key-of.ts': { none: '`ssh -G`: this computer\'s ssh config, no connection' },
  'src/core/hosts/ssh-resolve.ts': { none: '`ssh -G`: this computer\'s ssh config, no connection' },
  'src/core/daemon-file-reader.ts': { stop: 'link', why: 'it reads through link(host)' },
  'src/core/hosts/same-daemon-record.ts': { own: /if \(target\.via === 'door'\) return null/, why: 'no record names a door host' },
  'src/core/net/net-adopt.ts': { none: 'compares a host-network member\'s targets over a link already up; a door row is no member' },
  'src/core/session-vscode-uri.ts': { own: /reachedOnlyThroughDoor\(hostDef\) \? doorOnlySentence\(/, why: 'VS Code says the door sentence' },
  'src/providers/claude-code-session.ts': { stop: 'dial', why: 'a session\'s target goes to its manager, whose dial refuses a door target' },
  'src/providers/session-folder-prep.ts': { stop: 'link', why: 'the folder check asks link() (cwd-check.ts)' },
  'src/web/server.ts': { own: /def\.hostname && !reachedOnlyThroughDoor\(def\) \? linkTarget\(/, why: 'the warmup skips a door row' },
  'src/web/terminal/terminal-route.ts': { stop: 'terminal', why: 'the terminal route itself' },
  'src/core/hosts/host-readiness.ts': { stop: 'route', why: 'what needs SSH asks hostHasSshRoute' },
  'src/core/hosts/host-status.ts': { stop: 'route', why: 'hostHasSshRoute itself; its words say the door sentence' },
  'src/core/transfer/workspace.ts': { stop: 'route', why: 'sshTargetOf asks hostHasSshRoute' },
  'src/web/terminal/dtach-lifecycle.ts': { stop: 'route', why: 'its sweep asks hostHasSshRoute' },
  'src/web/terminal/dtach-check.ts': { stop: 'terminal', why: 'it takes the route resolveTerminalRoute gave' },
  'src/core/hosts/found-host-alert.ts': { none: 'hosts found in ~/.ssh/config, never a hosts row: words for a person' },
  'src/core/hosts/host-fixture.ts': { none: 'a test fixture\'s own sshTargetOf: words, no connection' },
  'src/core/session-service-preview.ts': { none: 'hostRouteFields: words (its `via` says door)' },
}
/** Calls that ask for a host's SSH route: every file that makes one is in DOOR_STOP. */
const ROUTE_CALLS = new Set(['linkTarget', 'hostHasSshRoute', 'sshDestination', 'sshTargetOf', 'resolveTerminalRoute', 'hostRouteFields'])

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) sourceFiles(p, out)
    else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

interface Hits { dial: number; sshSpawn: number; remoteSh: number; sshProcess: number; execRun: number; route: number }

const SSH_BIN_RE = /(^|\/)(ssh|scp)$/
const PROCESS_FIELD_RE = /^(cmd|command|bin|binary|file|program|executable)$/i
/** A shell line that runs ssh or scp first: `ssh host true`, `/usr/bin/scp -q a b:c`. */
const SSH_LINE_RE = /^\s*(\S*\/)?(ssh|scp)\s/
const HOST_COMMANDS = new Set(['exec.run', 'exec.script'])
/** Calls that start a process from an argv or a shell line (a helper named `run` included). */
const PROCESS_CALLS = new Set(['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'run', 'runProgram', 'execa', 'fork'])

function scan(file: string): Hits {
  const text = fs.readFileSync(file, 'utf8')
  const hits: Hits = { dial: 0, sshSpawn: 0, remoteSh: 0, sshProcess: 0, execRun: 0, route: 0 }
  if (!/getDaemonConnection|ssh|Ssh|scp|remote-sh|exec\.run|linkTarget|resolveTerminalRoute|hostRouteFields/.test(text)) return hits
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const nameOf = (e: ts.Expression): string | null =>
    ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : null
  const errorsAlone = (n: ts.ImportDeclaration | ts.ExportDeclaration) => {
    const named = ts.isImportDeclaration(n) && !n.importClause?.name ? n.importClause?.namedBindings : undefined
    return !!named && ts.isNamedImports(named) && named.elements.length > 0
      && named.elements.every((e) => REMOTE_SH_ERRORS.has((e.propertyName ?? e.name).text))
  }
  const isRemoteSh = (s: ts.Node | undefined) => !!s && ts.isStringLiteralLike(s) && /(^|\/)remote-sh\.js$/.test(s.text)
  // The value an expression hands on: `x ?? 'ssh'`, `a || 'ssh'`, `c ? 'ssh' : y`, `('ssh')`, `'ssh' as const`.
  const sshValue = (e: ts.Expression | undefined): boolean => {
    if (!e) return false
    if (ts.isStringLiteralLike(e)) return SSH_BIN_RE.test(e.text)
    if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e)) return sshValue(e.expression)
    if (ts.isConditionalExpression(e)) return sshValue(e.whenTrue) || sshValue(e.whenFalse)
    if (ts.isBinaryExpression(e) && (e.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || e.operatorToken.kind === ts.SyntaxKind.BarBarToken)) {
      return sshValue(e.left) || sshValue(e.right)
    }
    return false
  }
  const fieldName = (n: ts.PropertyName | ts.BindingName | ts.Expression): string | null =>
    ts.isIdentifier(n) || ts.isStringLiteralLike(n) ? n.text : ts.isPropertyAccessExpression(n) ? n.name.text : null
  // An argv: its first word, or the word after `env`.
  const sshArgv = (e: ts.Expression): boolean => {
    if (!ts.isArrayLiteralExpression(e) || !e.elements.length) return false
    const [first, second] = e.elements
    if (sshValue(first as ts.Expression)) return true
    return !!second && ts.isStringLiteralLike(first) && /(^|\/)env$/.test(first.text) && sshValue(second as ts.Expression)
  }
  // A shell line, plain or a template, whose first word is ssh or scp.
  const sshLine = (e: ts.Expression): boolean =>
    (ts.isStringLiteralLike(e) && SSH_LINE_RE.test(e.text)) || (ts.isTemplateExpression(e) && SSH_LINE_RE.test(e.head.text + ' '))
  const lineIn = (e: ts.Expression): boolean => sshLine(e) || (ts.isArrayLiteralExpression(e) && e.elements.some((x) => sshLine(x as ts.Expression)))
  const visit = (n: ts.Node): void => {
    // Types never dial: `ReturnType<typeof getDaemonConnection>` and `import('...').X` are fine.
    if (ts.isTypeNode(n)) return
    // Every use of the name, called or passed on; never its import, its declaration or a `typeof`.
    if (ts.isIdentifier(n) && n.text === 'getDaemonConnection') {
      const p = n.parent
      const declared = ts.isImportSpecifier(p) || ts.isExportSpecifier(p) || ts.isFunctionDeclaration(p)
        || (ts.isPropertyAssignment(p) && p.name === n)
      if (!declared) hits.dial++
    }
    if (ts.isCallExpression(n)) {
      const name = nameOf(n.expression)
      if (name === 'spawn' && n.arguments[0] && ts.isStringLiteralLike(n.arguments[0]) && /(^|\/)ssh$/.test(n.arguments[0].text)) hits.sshSpawn++
      if (n.expression.kind === ts.SyntaxKind.ImportKeyword && isRemoteSh(n.arguments[0])) hits.remoteSh++
      const launches = !!name && PROCESS_CALLS.has(name)
      if (sshValue(n.arguments[0]) || (launches && n.arguments.some((a) => sshArgv(a) || lineIn(a)))) hits.sshProcess++
      if (n.arguments.some((a) => ts.isStringLiteralLike(a) && HOST_COMMANDS.has(a.text))) hits.execRun++
      if (name && ROUTE_CALLS.has(name)) hits.route++
    }
    // A constant holding ssh, whatever its name; a field, a default or an assignment by a process name.
    if (ts.isVariableDeclaration(n) && n.initializer && sshValue(n.initializer)) hits.sshProcess++
    if (ts.isPropertyAssignment(n) || ts.isParameter(n)) {
      const name = fieldName(n.name)
      if (n.initializer && ((name && PROCESS_FIELD_RE.test(name) && sshValue(n.initializer)) || (/^(argv|args)$/.test(name ?? '') && sshArgv(n.initializer)))) hits.sshProcess++
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const name = fieldName(n.left)
      if (name && PROCESS_FIELD_RE.test(name) && sshValue(n.right)) hits.sshProcess++
    }
    // A host command named by a field: `{ cmd: 'exec.run' }`, `const C = 'exec.script'`.
    if ((ts.isPropertyAssignment(n) || ts.isVariableDeclaration(n)) && n.initializer && ts.isStringLiteralLike(n.initializer) && HOST_COMMANDS.has(n.initializer.text)) hits.execRun++
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && isRemoteSh(n.moduleSpecifier) && !errorsAlone(n)) hits.remoteSh++
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return hits
}

describe('link ratchet', () => {
  const files = sourceFiles(path.join(repoRoot, 'src')).map((f) => path.relative(repoRoot, f).split(path.sep).join('/'))
    .filter((f) => !EXEMPT.has(f))
  const found = new Map(files.map((f) => [f, scan(path.join(repoRoot, f))]))

  const offenders = (key: keyof Hits, allowed: Record<string, string>) =>
    [...found].filter(([f, h]) => h[key] > 0 && !(f in allowed)).map(([f, h]) => `${f} (${h[key]})`)

  it('only the transports dial a daemon: everything else calls link(host)', () => {
    expect(offenders('dial', DIAL_ALLOWED), 'Call link(host) from src/core/hosts/link.ts instead of getDaemonConnection(host, target): '
      + 'the link builds the target (linkTarget) and picks the route.').toEqual([])
  })

  it('only the SSH route spawns ssh', () => {
    expect(offenders('sshSpawn', SSH_SPAWN_ALLOWED), 'Reach the host through link(host) and a daemon command; '
      + 'running ssh yourself ties the feature to one route.').toEqual([])
  })

  it('only the SSH route runs ssh one-shots (remote-sh.js)', () => {
    expect(offenders('remoteSh', REMOTE_SH_ALLOWED), 'Reach the host through link(host) and a daemon command, not remote-sh.').toEqual([])
  })

  it('only the SSH route hands ssh or scp to a process, by any route', () => {
    expect(offenders('sshProcess', SSH_PROCESS_ALLOWED), 'Reach the host through link(host) and a daemon command (a script: '
      + 'src/core/hosts/host-script.ts runScriptOnHost); an ssh of your own fails for a host on the host network.').toEqual([])
  })

  it('a command on another host goes through host_exec or host-script, never an exec.run of your own', () => {
    expect(offenders('execRun', EXEC_RUN_ALLOWED), 'Run it with src/core/hosts/host-script.ts runScriptOnHost (a script, its '
      + 'stdout and stderr apart) or host-exec.ts execOnHost (a task\'s command under the user\'s grant).').toEqual([])
  })

  it('every allowed file still does what it is allowed for (the lists only shrink)', () => {
    const stale = [
      ...Object.keys(DIAL_ALLOWED).filter((f) => !found.get(f)?.dial),
      ...Object.keys(SSH_SPAWN_ALLOWED).filter((f) => !found.get(f)?.sshSpawn),
      ...Object.keys(REMOTE_SH_ALLOWED).filter((f) => !found.get(f)?.remoteSh),
      ...Object.keys(SSH_PROCESS_ALLOWED).filter((f) => !found.get(f)?.sshProcess),
      ...Object.keys(EXEC_RUN_ALLOWED).filter((f) => !found.get(f)?.execRun),
    ]
    expect(stale, 'Remove these from the allow lists: they no longer need it.').toEqual([])
  })

  it('a door row is never dialled: every file that dials or asks for an SSH route says how a door row stops there', () => {
    const touching = new Set([
      ...Object.keys(DIAL_ALLOWED), ...Object.keys(SSH_SPAWN_ALLOWED), ...Object.keys(REMOTE_SH_ALLOWED), ...Object.keys(SSH_PROCESS_ALLOWED),
      ...[...found].filter(([, h]) => h.route > 0).map(([f]) => f),
    ])
    expect([...touching].filter((f) => !(f in DOOR_STOP)).sort(), 'Say in DOOR_STOP how a door row (host-transports.ts reachedOnlyThroughDoor) stops '
      + 'in these files: ask reachedOnlyThroughDoor or hostHasSshRoute before any dial, go through link(host), or say why nothing is dialled.').toEqual([])
    expect(Object.keys(DOOR_STOP).filter((f) => !touching.has(f)).sort(), 'Remove these from DOOR_STOP: they no longer dial or ask for an SSH route.').toEqual([])
    const read = (f: string) => fs.readFileSync(path.join(repoRoot, f), 'utf8')
    const missing = Object.entries(DOOR_STOP).flatMap(([f, d]) => {
      if ('none' in d) return d.none ? [] : [`${f}: no reason`]
      const [file, re] = 'own' in d ? [f, d.own] : STOPS[d.stop]
      return re.test(read(file)) ? [] : [`${f}: ${file} no longer has ${re}`]
    })
    expect(missing, 'The stop a door row rides is gone from the source: put it back, or say where it stops now.').toEqual([])
  })

  it('sees a dial, an ssh spawn and a remote-sh import when they are there', () => {
    const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'link-ratchet-')), 'probe.ts')
    fs.writeFileSync(tmp, [
      "import { x } from '../providers/remote-sh.js'",
      "import { isSshTransportFailure, RemoteCommandError as Failed } from '../providers/remote-sh.js'",
      "import { RemoteCommandError, runRemoteSh } from '../providers/remote-sh.js'",
      "// getDaemonConnection(host, t) in a comment never counts",
      "const s = 'getDaemonConnection(host, t)'",
      'await dc.getDaemonConnection(host, { hostname: host })',
      'const connect = deps.connect ?? getDaemonConnection',
      "spawn('ssh', args)",
      "pty.spawn('ssh', args)",
      "type C = Awaited<ReturnType<typeof import('../providers/daemon-connection.js').getDaemonConnection>>",
      "await import('./remote-sh.js')",
      "execFile('ssh', ['-G', alias])",
      "run(opts.bin ?? 'scp', args)",
      "function hostRunCommand() { return { command: 'ssh', argv } }",
      "const bin = useSsh ? '/usr/bin/ssh' : 'sh'",
      "if (kind === 'ssh') label = { link: 'ssh' }",
      "await conn.send('exec.run', { command: line })",
      "case 'exec.run': break",
      "const SSH = 'ssh'",
      "const o = { argv: ['ssh', host, cmd] }",
      "execFile('/usr/bin/env', ['ssh', host])",
      "exec(`ssh ${h} true`)",
      "spawn('sh', ['-c', 'ssh devbox uptime'])",
      "o.command = 'scp'",
      "function f(bin = 'ssh') { return bin }",
      "const hint = `Run ssh ${h} yourself`",
      "await conn.send({ cmd: 'exec.script', script })",
      'const t = linkTarget(host, config)',
      'if (!hostHasSshRoute(def)) return null',
    ].join('\n'))
    try {
      // spawn('ssh') counts in tiers 2 and 4; a comparison, a case label, a `link` field and words
      // for a person (not handed to a call) never do.
      expect(scan(tmp)).toEqual({ dial: 2, sshSpawn: 2, remoteSh: 3, sshProcess: 13, execRun: 2, route: 2 })
    } finally {
      fs.rmSync(path.dirname(tmp), { recursive: true, force: true })
    }
  })
})


// ---- the leading machine's own row: never dialled, never managed -------------------------------------------------

/** What a file that walks `config.hosts` asks to leave the own row out: the one rule (own-host-row.ts) or a shape of it (this-machine-row.ts). */
const OWN_ROW_RULE = /\b(isOwnHostRow|ownHostRowsOf|ownRowsOf|ownRowsNow|isOwnRowNow|withoutOwnRows|hostsWithoutOwn)\b/

/** Files that walk `config.hosts` to dial, warm, install, probe, count or offer its rows, and so ask the rule. */
const OWN_ROW_AWARE: Record<string, string> = {
  'src/web/server.ts': 'the warmup lists the row as own (skipped), a tunnel provider change kicks no own row',
  'src/web/system-health-daemons.ts': 'the health\'s host list (GET /api/system/health and every system:health push) leaves it out',
  'src/core/hosts/host-status.ts': 'listStatusHosts, which the host.down gauge, the diagnostics probes, the fix record and the fleet read, leaves it out',
  'src/core/hosts/host-connect-action.ts': 'a person\'s Connect on it is refused as "this computer", and the start gate and a retry go on as for `__local__`',
  'src/core/hosts/joined-twins.ts': 'pickableHosts leaves it out of every list a person or a collector picks from',
  'src/core/hosts/ssh-cert-expiry-alert.ts': 'this machine signs in to no ssh door of its own',
  'src/core/hosts/found-host-alert.ts': 'a found-host card is never raised for it',
  'src/core/host-server/index.ts': 'reconcileAllHostServers names it so the manager gives it the this-computer view, and the tunnel is never placed on it',
  'src/core/routines/clock-placement.ts': 'a clock it held before the switch is taken back by this server',
  'src/core/sessions/external-session-import.ts': 'the import scan reads this machine as `__local__`',
  'src/core/sessions/host-lost.ts': 'it is this machine: never gone, never an "other host"',
  'src/web/routes/files-locate.ts': 'this machine is asked as local',
  'src/web/routes/console-v1.ts': 'the phone lists this machine once',
  'src/web/terminal/dtach-lifecycle.ts': 'its sockets are swept as the local ones, never over ssh to itself',
  'src/core/hosts/this-machine-row.ts': 'the helpers themselves',
}

/** Files that walk `config.hosts` and dial or manage nothing with the row, and why. */
const WALKS_NO_DIAL: Record<string, string> = {
  'src/core/pods/config-change.ts': 'compares the rows of two readings of the config; the own row is one more row, and its caller passes over it as before',
  'src/core/pods/manager.ts': 'the rows of deleted pods, which it removes: only a row a pod joined with has the mark, never a machine of the user\'s',
  'src/commands/demo-ssh-masters.ts': 'the Demo\'s own fixture hosts',
  'src/commands/ephemeral-snapshot.ts': 'turns tunnel flags off in a snapshot copy of the config',
  'src/core/companion-sessions.ts': 'labels in the companion\'s config copy',
  'src/core/diagnostics/local-probes.ts': 'a count for diagnostics',
  'src/core/expose/placement.ts': 'pure: every caller passes hostsWithoutOwn (read below)',
  'src/core/hosts/cloud-box-host.ts': 'finds the cloud box row',
  'src/core/hosts/fleet-cache.ts': 'the fleet cache\'s own store keys',
  'src/core/hosts/found-host-offer.ts': 'offers found rows waiting for a yes: an offer dials nothing',
  'src/core/hosts/found-hosts.ts': 'merges rows found in ~/.ssh/config: no dial',
  'src/core/hosts/new-host-keep.ts': 'what a config write says a new row keeps: no dial',
  'src/core/hosts/host-fixture.ts': 'a test fixture\'s own rows',
  'src/core/hosts/known-host.ts': 'a fingerprint of the rows',
  'src/core/human-inbox/credential-ask.ts': 'matches every existing alias or label in a renewal sentence',
  'src/core/leader/switch/switch-host-needs.ts': 'reads each row by its machine (machineOfHost) for the switch\'s needs: the row stays for the switch back',
  'src/core/leader/switch/switch-link.ts': 'a switch\'s begin refusal checks the standby host is a configured row (beginRefusal needs the own row)',
  'src/core/leader/switch/witness-transport.ts': 'matches the host a witness names against the rows',
  'src/core/net/net-hosts.ts': 'the joined rows themselves',
  'src/core/net/net-mac.ts': 'the joined rows themselves',
  'src/core/net/net-rows.ts': 'the joined rows themselves',
  'src/core/observability/bug-report.ts': 'a bug report lists every row as it is',
  'src/core/plugins/backend-forward.ts': 'labels only',
  'src/core/hosts/shared-marks.ts': 'the names a hand-written shared_hosts may mean; the own row counts as no shared machine whatever is marked (shared-host.ts)',
  'src/core/hosts/shared-host.ts': 'which machines other people use too, by name; the own row is the user\'s own machine unless the user marks it',
  'src/core/plugins/plugin-hosts.ts': 'a plugin names a row from the config; its work goes through link(), which answers the own row with this machine\'s daemon',
  'src/core/replication/config-allowlist.ts': 'which keys of the config copy travel',
  'src/core/replication/search-replica.ts': 'a change key of the keep settings',
  'src/core/routines/executors/claude-code.ts': 'names the configured hosts in an error',
  'src/core/self-repair/host-fix-record.ts': 'disabled rows; its failures come from listStatusHosts, which leaves the own row out',
  'src/core/session-channel/leader-issue.ts': 'the keys a door lets in: the own row is a door row like any other',
  'src/core/session-channel/switch.ts': 'reads each row\'s runs_sessions flag',
  'src/core/session-projection.ts': 'labels only',
  'src/core/session-service-preview.ts': 'matches a preview URL against the rows and the names their machines give',
  'src/core/sessions/mobile-launch.ts': 'reserved alias names; the picker list is pickableHosts with the config',
  'src/core/sessions/subscription-limits.ts': 'reads a file of limits by host',
  'src/core/transfer/in-task.ts': 'checks a named target exists',
  'src/core/usage/session-budget.ts': 'asks the connected daemons only: a row that never connects is never asked',
  'src/providers/host-link-ledger.ts': 'a ledger file\'s own host keys',
  'src/providers/service-launcher-flag.ts': 'a service offer is a config rule between rows, no dial',
  'src/web/routes/browser-pair.ts': 'lists the tunnels of servers running on rows: the own row\'s view is never running',
  'src/web/routes/config.ts': 'validates a config write and compares its host server keys',
  'src/web/routes/host-servers.ts': 'lists every row with its view: the own row\'s view says this computer',
  'src/web/routes/hosts-net.ts': 'the joined rows themselves',
  'src/web/routes/leader-hosts.ts': 'the page\'s own row facts (own-host-row.ts)',
  'src/web/routes/test-host-fixture.ts': 'a test fixture\'s own rows',
}

/** Files under src/ that walk `config.hosts` (Object.entries / keys / values / for-in over an expression naming `hosts`). */
function hostWalks(): string[] {
  const out: string[] = []
  for (const file of sourceFiles(path.join(repoRoot, 'src'))) {
    const text = fs.readFileSync(file, 'utf8')
    if (!/hosts/.test(text)) continue
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    let walks = false
    const names = (e: ts.Node) => /\bhosts(Cfg|Config)?\b/.test(e.getText(sf))
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ts.isIdentifier(n.expression.expression)
        && n.expression.expression.text === 'Object' && ['entries', 'keys', 'values'].includes(n.expression.name.text)
        && n.arguments[0] && names(n.arguments[0])) walks = true
      if (ts.isForInStatement(n) && names(n.expression)) walks = true
      ts.forEachChild(n, visit)
    }
    visit(sf)
    if (walks) out.push(path.relative(repoRoot, file).split(path.sep).join('/'))
  }
  return out.sort()
}

describe('the leading machine\'s own row is never dialled or managed', () => {
  const walks = hostWalks()
  const read = (f: string) => fs.readFileSync(path.join(repoRoot, f), 'utf8')

  it('every walk over config.hosts says what it does with the own row', () => {
    const unsaid = walks.filter((f) => !(f in OWN_ROW_AWARE) && !(f in WALKS_NO_DIAL))
    expect(unsaid, 'A file walks config.hosts. After a leader switch the new leader\'s config holds a row for its OWN machine '
      + '(hosts/own-host-row.ts): a part that dials, warms, installs on, probes or counts its rows must leave that row out '
      + '(withoutOwnRows / ownRowsOf in core/hosts/this-machine-row.ts, which ask the one rule). List the file in OWN_ROW_AWARE when it does, '
      + 'or in WALKS_NO_DIAL with why it dials and manages nothing.').toEqual([])
    expect(Object.keys(OWN_ROW_AWARE).filter((f) => !walks.includes(f)), 'Remove these from OWN_ROW_AWARE: they no longer walk config.hosts.').toEqual([])
    expect(Object.keys(WALKS_NO_DIAL).filter((f) => !walks.includes(f)), 'Remove these from WALKS_NO_DIAL: they no longer walk config.hosts.').toEqual([])
    expect(Object.keys(OWN_ROW_AWARE).filter((f) => f in WALKS_NO_DIAL)).toEqual([])
  })

  it('an aware file really asks the one rule, and says why', () => {
    const silent = Object.keys(OWN_ROW_AWARE).filter((f) => !OWN_ROW_RULE.test(read(f)))
    expect(silent, 'These files are listed as asking the own-row rule but do not (src/core/hosts/this-machine-row.ts).').toEqual([])
    expect(Object.entries({ ...OWN_ROW_AWARE, ...WALKS_NO_DIAL }).filter(([, why]) => !why.trim()).map(([f]) => f)).toEqual([])
  })

  it('there is one predicate: nothing outside own-host-row.ts decides which row is this machine', () => {
    // The rule reads leader_switch.machines for this machine's host_key; a second reader of it that matches rows would be a second rule.
    const readers = sourceFiles(path.join(repoRoot, 'src/core/hosts')).concat(sourceFiles(path.join(repoRoot, 'src/core/host-server')))
      .filter((f) => /\bhostKey\b[^\n]*\bleader_switch\b|\bleader_switch\b[^\n]*\bhost_key\b|machines\.find\(/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(repoRoot, f).split(path.sep).join('/'))
      // The rule itself and its machine list leaf live here (they are the one predicate, not a second reader).
      .filter((f) => f !== 'src/core/hosts/own-host-row.ts' && f !== 'src/core/hosts/machine-rows.ts')
    expect(readers, 'Ask isOwnHostRow / ownHostRowsOf (hosts/own-host-row.ts) instead of reading leader_switch.machines here.').toEqual([])
  })

  it('every pickableHosts call names the config its rows came from, so the own row is left out', () => {
    const bare = sourceFiles(path.join(repoRoot, 'src')).flatMap((file) => {
      const f = path.relative(repoRoot, file).split(path.sep).join('/')
      if (f === 'src/core/hosts/joined-twins.ts') return []
      const text = fs.readFileSync(file, 'utf8')
      if (!/pickableHosts\(/.test(text)) return []
      const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
      const hits: string[] = []
      const visit = (n: ts.Node): void => {
        if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'pickableHosts' && n.arguments.length < 3) hits.push(`${f}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`)
        ts.forEachChild(n, visit)
      }
      visit(sf)
      return hits
    })
    expect(bare, 'pickableHosts(hosts, net, config): pass the config the rows came from, which leaves the leader\'s own row out.').toEqual([])
  })

  it('the tunnel is placed from hosts without the own row, wherever it is read', () => {
    for (const f of ['src/web/routes/expose.ts', 'src/web/expose-runtime.ts', 'src/core/host-server/index.ts']) {
      const text = read(f)
      const calls = text.match(/exposePlace(?:ment|s)\(([^)]*)\)/g) ?? []
      expect(calls.length, f).toBeGreaterThan(0)
      for (const c of calls) expect(/hostsForTunnel|[ (]hosts,/.test(c), `${f}: ${c}`).toBe(true)
      expect(text, f).toMatch(/hostsForTunnel\(config\)/)
    }
    // That one also leaves out what a new machine never said (new-host-keep.ts), from the hosts without the own row.
    expect(read('src/core/hosts/new-host-keep.ts')).toMatch(/export function hostsForTunnel[^\n]*\n  const hosts = hostsWithoutOwn\(config\)\n/)
  })

  it('the link, the warmup and the manager each stop at the own row', () => {
    expect(read('src/core/hosts/link.ts')).toMatch(/isOwnHostRow\(config, key\)/)
    expect(read('src/core/hosts/link.ts')).toMatch(/if \(target === 'own'\) return dc\.getDaemonConnection\(LOCAL_LINK, \{ hostname: LOCAL_LINK \}\)/)
    expect(read('src/core/hosts/host-warmup.ts')).toMatch(/if \(host\.own === true\) return 'skipped'/)
    expect(read('src/web/server.ts')).toMatch(/\.\.\.\(isOwn \? \{ own: true \} : \{\}\)/)
    // A terminal and VS Code of a session recorded on the row: this machine's, never an ssh target built for it.
    expect(read('src/web/terminal/terminal-route.ts')).toMatch(/if \(ownRowsOf\(config\)\.includes\(host\)\) throw new Error\(/)
    expect(read('src/web/terminal/spawn.ts')).toMatch(/const record = await localIfOwnRow\(recorded\)/)
    expect(read('src/web/terminal/dtach-check.ts')).toMatch(/const record = await localIfOwnRow\(recorded\)/)
    expect(read('src/web/terminal/session-of.ts')).toMatch(/localIfOwnRow\(record\)/)
    expect(read('src/core/session-vscode-uri.ts')).toMatch(/!ownRowsOf\(config!\)\.includes\(recordedHost!\)/)
    // The manager reads the own row from the config and only sets its view: it sends nothing to any host for it.
    const manager = read('src/core/host-server/manager.ts')
    const at = manager.indexOf('deps.ownRows?.().catch')
    expect(at).toBeGreaterThan(0)
    expect(manager.slice(at, at + 400)).toMatch(/includes\(hostKey\)\) \{\n\s*if \(enabled\) notEligible\(hostKey, 'this-computer', LEADS_HERE\)\n\s*else setOff\(hostKey\)\n\s*return/)
  })

  it('the checks of the own row are armed in the push for `__local__`, and only the checks', () => {
    const text = read('src/core/routines/trigger-push.ts')
    expect(text).toMatch(/const checkHosts = aliases\.includes\('__local__'\) \? \[\.\.\.aliases, \.\.\.await \(await import\('\.\.\/hosts\/this-machine-row\.js'\)\)\.ownRowsNow\(\)\] : aliases;/)
    // The clocks are placed by the aliases alone: a clock held under the row would be taken back every round.
    expect(text).toMatch(/placeClocksForHost\(service, alias,/)
    expect(text).not.toMatch(/placeClocksForHost\([^)]*checkHosts/)
  })

  it('a lookup of the daemon pool by a session record\'s host name is listed: the pool holds this machine\'s daemon as `__local__` only', () => {
    // The class: getConnectedDaemonConnection / isDaemonConnected asked with the host a session record (or a session's own host
    // field) names. For the own row that name finds no connection. A session never keeps the row's name (startHostOf at every start,
    // resume and attach, and the switch moved the rest), so these find the daemon; a record some other writer left on the row is not
    // found by name here, which docs/reference/leader-switch-hosts.md says. A new lookup of this class is a new place to decide.
    const listed: Record<string, number> = {
      'src/core/human-inbox/item-status.ts': 1,
      'src/core/session-health-monitor.ts': 2,
      'src/core/sessions/auto-recover-env.ts': 1,
      'src/core/sessions/away-send-read.ts': 1,
      'src/core/sessions/engine-switch.ts': 1,
      'src/core/sessions/org-own-folder.ts': 1,
      'src/core/sessions/resend-already-ran.ts': 1,
      'src/core/sessions/session-rewind.ts': 1,
      'src/core/sessions/session-supervision.ts': 1,
      'src/core/sessions/task-start.ts': 1,
      'src/providers/claude-code-session.ts': 3,
    }
    const found: Record<string, number> = {}
    const call = /(?:getConnectedDaemonConnection|isDaemonConnected)\((?:[^()]|\([^()]*\))*\)/g
    const bySession = /\b(?:record|row|session|rec|target|old|anchor|input)\.host\b|cliHostOf\(|execHostOf\(|\._host\b|normalizeHost\(/
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(repoRoot, dir), { withFileTypes: true })) {
        const rel = path.join(dir, e.name)
        if (e.isDirectory()) { walk(rel); continue }
        if (!/\.tsx?$/.test(e.name)) continue
        const hits = (read(rel).match(call) ?? []).filter((c) => bySession.test(c)).length
        if (hits) found[rel] = hits
      }
    }
    walk('src')
    expect(found).toEqual(listed)
  })

  it('a check keeps the name of the host row it was saved with: the own row is read as `__local__` where it is looked up, never rewritten in the job', () => {
    // Rewritten, a check a leader saved on its own row would run on the other machine after a switch back (2026-12-04 review).
    const text = read('src/core/routines/routines-core.ts')
    expect(text).not.toMatch(/check\.host\s*=[^=]/)
    expect(text).toMatch(/unique\.map\(asLocalIfOwnRow\)/)
  })

  it('a session starts, resumes and attaches on this machine when its host is the own row: no ssh target is built for the row', () => {
    // Every place that builds the target of a session's host asks startHostOf first (this-machine-row.ts), within the lines above it.
    const lines = read('src/providers/claude-code-session.ts').split('\n')
    const sites = lines.flatMap((l, i) => (/linkTarget\((execHost|data\.host|resumeHost)/.test(l) ? [i] : []))
    expect(sites.length).toBeGreaterThanOrEqual(5)
    for (const i of sites) {
      expect(lines.slice(Math.max(0, i - 25), i + 1).join('\n'), `claude-code-session.ts:${i + 1}`).toMatch(/startHostOf\(/)
    }
    expect(read('src/core/sessions/task-launch-plan.ts')).toMatch(/if \(startHostOf\(config, host\) === undefined\) host = ''/)
  })
})
