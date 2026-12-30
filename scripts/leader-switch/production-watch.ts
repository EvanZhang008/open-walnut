/**
 * Rehearsal (b): what a change of the other machine's production means, from the snapshots of real/snapshot.sh and
 * the list of real/written-since.sh (pure; real-world.ts runs the scripts and acts on the answers).
 *
 *   classifyProcs / compareSnapshots   each process change, by parent chain and program path, never by name;
 *   knownWrittenPatterns / sortWritten the host's own component files, listed apart;
 *   updateShapePatterns / judgeUpdate  a production self-update during the run (the lead's option A,
 *                                      rq-76b4421a28ce): the run is voided, never a pass, and never an ABORT.
 */
import path from 'node:path'

/** One process of a production snapshot (real/snapshot.sh). */
export interface SnapProc { pid: number; tick: string; chain: number[]; program: string; kind: string; cmd: string }

export const parseSnapshot = (snap: string): SnapProc[] => snap.split('\n').map((l) => l.trim()).filter(Boolean).flatMap((l) => {
  const f = l.split(' ')
  if (f.length < 6 || !/^\d+$/.test(f[0]!) || !/^\d+$/.test(f[1]!)) return []
  return [{ pid: Number(f[0]), tick: f[1]!, chain: f[2] === '-' ? [] : f[2]!.split(',').map(Number), program: f[3] === '-' ? '' : f[3]!, kind: f[4]!, cmd: f.slice(5).join(' ') }]
})

/**
 * What a change of each production process means (the lead's rule, rq-e1646c6ae427), by its parents and its
 * program, never its name:
 *   daemon-worker   its parent chain is under the machine's production daemon (a `<...>/versions/<id>/daemon
 *                   --service`) AND its program is under that daemon's own version directory (the daemon's query
 *                   embed worker: warmed and reaped by the daemon itself, about every 22 minutes): logged only;
 *   daemon-session  its parent chain is under that daemon AND it is a session CLI (`turn`): logged only;
 * On a Mac only (`mac`: the Mac judge's own snapshots; every other mode keeps the four classes above and below, so a git or an
 * MCP server appearing there is still an ABORT):
 *   pipeline        the Mac's own land and deploy tool (`walnut-cloud`, by its script path) running one of its verbs that
 *                   never touch the production (PIPELINE_VERBS: land, push, push-landed, deep, gate, live, serve, link-relay,
 *                   follow), and everything it runs (its git push, hooks, scans, `walnut tools call`): logged only. Not a
 *                   process of the production: its name holds "walnut", which is why the snapshot lists it as a service;
 *   deploy          the tool running a deploy verb (`deploy`, `deploy-landed`, any `deploy...`), or the deploy queue's own script
 *                   (`bash .../scripts/deploy-committed.sh`: a land's call, or the queue's runner), and everything below it: a
 *                   deploy of the Mac's production under way, never logged only (the Mac judge makes it a VOID with a deploy
 *                   shape, an ABORT without one; a deploy still building when the run ends is a broken freeze, not nothing);
 *   helper          a short-lived helper by its program: git and its remote helpers (any push, the production's data
 *                   sync among them), and the MCP server of an agent session (`walnut-core ... mcp-server`): logged only;
 *   the tool with any other verb (or none) is `other`.
 * On a Mac whose production is known (`production`: the pids holding its ports 3456, 3457, 3491 at a gate), the production is
 * those holders, their start chain (each holder's ancestors) and the desktop program Walnut.app (`service`: a change ABORTs), and
 * any process of the production's own shape outside a holder's tree (PRODUCTION_SHAPES: another server, a restarted daemon):
 *   production-child  below a holder or the production daemon, everything but what stays the production there (productionBelow):
 *                   its ssh -L forwards, shells, gh, git (the data sync, git http-backend), its Claude Code sessions, its mcp and
 *                   embed children, host_exec jobs. A busy server's children always come and go (run c7a0ba): logged only. Its
 *                   resident components stay `service` (PRODUCTION_RESIDENT: walnut-net, walnut-activity, the plugin-job runner, a
 *                   `--session-host`, a second server), and so does any process of the production's own shape but the server's
 *                   helpers. A holder with another pid is a holder gone: an ABORT. Walnut.app's own helpers (isAppHelper) too;
 *   other-work      outside the holders' trees, a Walnut-shaped process of a kind otherWorkKind recognises by its own command
 *                   line (another task's host_exec job, this run's own, an ssh control master, the pipeline tool's trunk-follow,
 *                   a Walnut CLI call, a Walnut terminal session), or below one, or a macOS tool with no write or run option (systemToolOf: run 0a66ee's
 *                   find of a LaunchAgent; the process only, not what runs below it), or a Claude Code process outside them (its own
 *                   program: run c7a0ba's ugrep whose arguments named open-walnut), or one below the person's own Claude session
 *                   (`sessions`). Logged only, and the Mac judge names each in a NOTE. Any other Walnut-shaped process stays
 *                   `service` (a change ABORTs: only what is proved to be other work is let through). Without a known production
 *                   nothing is production-child or other-work (nothing is loosened);
 *   service         the production daemon itself, its boot script, walnut-net, a production server: any change ABORTs;
 *   other           anything else listed: any change ABORTs.
 * A process of the production's own shape (the server, the daemon, Walnut.app, walnut-net, the launcher) is never
 * pipeline, deploy or helper, whatever its parents: a deploy that starts a new server is still a change of the production.
 */
export type ProcClass = 'service' | 'daemon-worker' | 'daemon-session' | 'pipeline' | 'deploy' | 'helper' | 'production-child' | 'other-work' | 'other'
/** The classes whose change is logged, never an ABORT ('pipeline', 'helper', 'production-child' and 'other-work' are only ever given on a Mac: classifyProcs `mac`). */
export const LOG_ONLY: ReadonlySet<ProcClass> = new Set(['daemon-worker', 'daemon-session', 'pipeline', 'helper', 'production-child', 'other-work'])
/**
 * Which snapshots are classified: a Mac's (the Mac judge) adds the classes of the Mac's own pipeline and helpers; with `production`
 * (the pids that held a production port at a gate) also production-child and other-work.
 */
/** When the first gate was read (epoch seconds, the clock of the processes' ticks) and the pids that listened then. */
export interface FirstGate { seconds: number; listening: ReadonlySet<number> }
export interface ClassifyOptions {
  mac?: boolean
  production?: ReadonlySet<number>
  /** This run's task id: a host_exec job of its own task folder is named as the run's own (otherWorkKind). */
  runTask?: string
  /** The pids of the person's own Claude sessions (the snapshot's `turn` lines, which the Mac judge drops before it classifies). */
  sessions?: ReadonlySet<number>
  /**
   * The first gate. With it and `production`, a Walnut-worded process of no known kind counts as the production only when it had run for
   * LASTING_S by then, or listened on a port then (a tunnel the production uses, however young). Without it, always.
   */
  first?: FirstGate
}
/**
 * The production is what keeps running. A command that only names Walnut (a script over the repository, `gh run view -R .../open-walnut`)
 * comes and goes every few seconds: on 2026-12-25 the real Mac showed two within half a minute, and each would have ended a run. No list
 * of such commands is ever complete, so one is judged by its age, and the production's own programs (PRODUCTION_SHAPES, PRODUCTION_RESIDENT,
 * LEADS_TO_PRODUCTION) at any age.
 */
export const LASTING_S = 600
/**
 * Walnut's command line by every name it starts under (package.json's bin, its script, its source) and its commands that serve
 * (src/commands/index.ts, aliases too). mac-judge-other-work.test.ts reads both files, so a new name or alias fails there.
 */
const WALNUT_CLI = String.raw`(?:cli\.(?:js|ts)|(?:open-)?walnut(?:\.js)?)`
const SERVE_VERB = '(?:web|serve|host-server|session-server)'
/**
 * What replaces the production or serves beside it under another name, counted at any age: a deploy's own scripts started by hand, an update
 * of the app, the server or the daemon, and a server or daemon run from the repository or a release.
 */
const LEADS_TO_PRODUCTION = new RegExp([
  String.raw`(?:^|[/\s])(?:scripts/(?:dev-prod|deploy-web)\.sh|web-swap\.mjs|publish-serve-root-dist\.mjs|apply-update\.sh)(?:\s|$)`,
  String.raw`(?:^|[/\s])${WALNUT_CLI}(?: --?\S+)* (?:(?:daemon )?update|${SERVE_VERB})(?:\s|$)`,
  String.raw`/daemon-(?:darwin|linux)-\S+ --service(?:\s|$)`,
].join('|'))

const baseOf = (x: string) => x.slice(x.lastIndexOf('/') + 1)
/** The words that can name the program or its script: the program, and the first three words of the command (`bash <script> ...`). */
const nameWords = (p: SnapProc) => [p.program, ...p.cmd.split(' ').slice(0, 3)].filter(Boolean)
/** The production's own programs: the server's binary, Walnut.app, walnut-net, the launcher script, and a daemon of a version directory. */
const PRODUCTION_SHAPES: readonly RegExp[] = [/\/walnut-(darwin|linux)-(arm64|x64)$/, /\/Walnut\.app\/Contents\//, /(^|\/)walnut-net(-[0-9][0-9.]*)?$/, /(^|\/)walnut-launcher\.sh$/, /\/versions\/[^/]+\/daemon$/]
/**
 * What Walnut.app starts and ends by itself all the time, never the production: its page, GPU and crash processes and its helper
 * (Contents/Frameworks, Contents/Helpers: a page opened or closed starts or ends one), and its main binary asked one question by the
 * server or the app (the calendar, a protected file, the update's status). `--app-core` is none: the app keeps it for its whole life. By the command: lsof may name the framework the
 * app loads as its program. `--desktop-update-bridge restart` replaces the app. The app, `--session-host` and the
 * server's resident programs (walnut-activity, wherever it ships) are not among them.
 */
const isAppHelper = (p: SnapProc) => (/^\S*\/Walnut\.app\/Contents\/(?:Frameworks|Helpers)\//.test(p.cmd) && !PRODUCTION_RESIDENT(p)) ||
  /^\S*\/Walnut\.app\/Contents\/MacOS\/Walnut --(?:calendar-bridge|reader-bridge|desktop-update-bridge (?:status|probe))( |$)/.test(p.cmd)
/** The desktop program itself (Walnut.app's main binary, not its --session-host helpers, which are in a holder's start chain). */
const isDesktopApp = (p: SnapProc) => (/\/Walnut\.app\/Contents\/MacOS\/Walnut$/.test(p.program) || /^\S*\/Walnut\.app\/Contents\/MacOS\/Walnut( |$)/.test(p.cmd)) && !isAppHelper(p) && !/ --session-host( |$)/.test(` ${p.cmd} `)
/** Whether any of these words (a program path, the first words of a command) is a production program. */
export const productionShapedWords = (words: readonly string[]): boolean => words.some((w) => PRODUCTION_SHAPES.some((re) => re.test(w)))
const isProductionShaped = (p: SnapProc) => productionShapedWords(nameWords(p))
/** `walnut-cloud`, the Mac's land and deploy tool, by the path of its script (the installed copy or its link). */
const PIPELINE_SCRIPT = /\/\.local\/(share\/walnut-clouddev|bin)\/walnut-cloud$/
/** The tool's verbs that never touch the production (the rest of its verbs, and a deploy above all, are not logged only). */
export const PIPELINE_VERBS: ReadonlySet<string> = new Set(['land', 'push', 'push-landed', 'deep', 'gate', 'live', 'serve', 'link-relay', 'follow'])
const DEPLOY_VERB = /^deploy/
/** The deploy queue's script, which a land runs (`bash scripts/deploy-committed.sh <sha>`) and the queue's runner is (`bash <repo>/scripts/deploy-committed.sh`). */
const DEPLOY_SCRIPT = /(^|\/)scripts\/deploy-committed\.sh$/
/** Whether a command line starts a deploy of the Mac's production: the tool with a deploy verb, or the deploy queue's script. */
export function isDeployRootCmd(cmd: string): boolean {
  const w = cmd.split(' ')
  const i = w.findIndex((x, n) => n < 3 && PIPELINE_SCRIPT.test(x))
  if (i >= 0) return DEPLOY_VERB.test(w[i + 1] ?? '')
  return /(^|\/)(ba)?sh$/.test(w[0] ?? '') && DEPLOY_SCRIPT.test(w[1] ?? '')
}
/** The tool's verb of a process that runs it (`bash <script> <verb> ...`), '' when it runs no verb, null when it is not the tool. */
function pipelineVerb(p: SnapProc): string | null {
  const w = p.cmd.split(' ')
  const i = w.findIndex((x, n) => n < 3 && PIPELINE_SCRIPT.test(x))
  if (i >= 0) return w[i + 1] ?? ''
  return PIPELINE_SCRIPT.test(p.program) ? '' : null
}
/**
 * What a process of other work is, by its own command line, or null when it is no kind this knows (then it is no other work by
 * itself: classifyProcs keeps an unrecognised Walnut-shaped process a change of the production). `runTask`: this run's task id; a host_exec job of a task
 * folder that is this task's (the id, or the id and a suffix: a worktree's folder) is the run's own job (its S2 to S7 steps), any
 * other folder's another task's; with no `runTask` a task folder's job is no kind (null).
 */
export function otherWorkKind(cmd: string, runTask?: string): string | null {
  const folder = /\/\.local\/state\/open-walnut\/tasks\/([0-9a-z][0-9a-z-]*)\//.exec(cmd)?.[1]
  // With no run task known, a task folder's job may be the run's own or anything else's: no kind (review r3 #9).
  if (folder && !runTask) return null
  if (folder && runTask) return folder === runTask || folder.startsWith(`${runTask}-`) ? `this run's own host_exec job (task ${folder.slice(0, 8)})` : `another task's host_exec job (task ${folder.slice(0, 8)})`
  // A host_exec job's own shell (src: the line that puts PATH first), whoever's: its wrapper ends before it, so nothing above it names its task.
  if (runTask && /^(?:\S*\/)?(?:ba)?sh -c if \[ -n "\$\{WALNUT_HOST_EXEC_PATH_FIRST:-\}" \]/.test(cmd)) return 'a host_exec job'
  if (/^ssh: \S.*\[mux\]$/.test(cmd.trim())) return 'an ssh control master ([mux])'
  const verb = /(?:^|\s)\S*\/walnut-cloud (\S+)/.exec(cmd)?.[1]
  if (verb && !DEPLOY_VERB.test(verb)) return `walnut-cloud ${verb} (the Mac's own pipeline)`
  const tool = /(?:^|\s|\/)walnut tools call (?:--\S+ )*([A-Za-z0-9_.-]+)/.exec(cmd)?.[1]
  if (tool) return `a Walnut CLI call (walnut tools call ${tool})`
  if (/(^|\/)walnut-dtach( |$)/.test(cmd)) return 'a Walnut terminal session (walnut-dtach)'
  return null
}

/**
 * A tool of macOS itself with no option that writes a file or runs a program, by its own program (a sealed system folder and one of
 * these names): another program's step, never the production, whose programs are none of these (PRODUCTION_SHAPES). The snapshot
 * lists one when an argument names a Walnut path (a scheduled job unrelated to Walnut may run /usr/bin/find over
 * ~/.local/state/open-walnut/tasks, and its exit must not ABORT the run). Not named: awk, sort -o, uniq's output, diff -l, file -C (review
 * r1), mdls -plist (r2); find only with none of its acting primaries (-delete, -exec, -ok, -fprint, -fls ...) in its whole command (a
 * command the snapshot cut, SNAPSHOT_CUT, is not known whole: no tool); none with --libxo (its encoder loads a library). A shell's
 * redirection is the shell's, not the tool's: this proves nothing about files (written-since.sh reads those).
 * Its program must be the one lsof read: one equal to its first command word may be that word itself (lsof read nothing: the process
 * was gone, or the word was set to look like a tool), and stays a change. pgrep and pkill may be one file; pkill only signals, and a
 * holder it ended is a change of its own.
 * Shells, interpreters and runners of other programs are none. Only the process itself is let through, never what runs below it.
 */
const SYSTEM_TOOL_FOLDER = /^\/(?:usr\/bin|bin|usr\/sbin|sbin)\/([^/]+)$/
export const SYSTEM_TOOL_NAMES: ReadonlySet<string> = new Set(['find', 'grep', 'egrep', 'fgrep', 'du', 'df', 'ls', 'stat', 'wc', 'head', 'tail', 'cat', 'cut', 'tr', 'mdfind', 'lsof', 'ps', 'pgrep', 'md5', 'cmp', 'readlink'])
/** find's primaries that write, delete or run a program. */
const FIND_ACTS = /(?:^|\s)-(?:delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)(?:\s|$)/
/** The mark mac-judge.ts snapshotFromRows ends a cut command with (SNAPSHOT_CUT; here to keep this file free of that import). */
const CUT_MARK = / <cut>$/
/** The name of a tool of macOS with no write or run option (SYSTEM_TOOL_NAMES) a process runs as its own program, else null. */
export const systemToolOf = (p: { program: string; cmd: string }): string | null => {
  const m = SYSTEM_TOOL_FOLDER.exec(p.program)
  if (!m || !SYSTEM_TOOL_NAMES.has(m[1]!)) return null
  if (p.program === p.cmd.split(' ')[0]) return null
  if (CUT_MARK.test(p.cmd) || /(?:^|\s)--libxo/.test(p.cmd)) return null
  if (m[1] === 'find' && FIND_ACTS.test(p.cmd)) return null
  return m[1]!
}

const GIT_PROGRAM = /^(git|git-remote-[a-z]+)$/
const isHelperProgram = (p: SnapProc) => GIT_PROGRAM.test(baseOf(p.program || p.cmd.split(' ')[0] || '')) || (baseOf(p.program) === 'walnut-core' && /(^| )mcp-server( |$)/.test(p.cmd))

/** The binary's own `mcp`, by its first arguments. */
const ownMcp = (a: string[]) => a[0] === 'mcp' || (/^\/\$bunfs\/root\/[^/]+$/.test(a[0] ?? '') && a[1] === 'mcp')
const SERVER_BINARY = /\/walnut-(darwin|linux)-(arm64|x64)$/
/**
 * A helper the server's binary runs, by its first arguments only: a script of the runtime as argv[1] (its embed worker,
 * `<binary> .../runtime/<v>/dist/...`), or its own `mcp` (`<binary> mcp`, `<binary> /$bunfs/root/<name> mcp`). A runtime folder
 * or the word mcp elsewhere in the arguments (a second server's `--log`, `--profile mcp`) makes no helper (review r2). One question to
 * the binary is one too, with nothing after it: `--version`, `--json store-formats` (the server asks both after each start).
 */
const serverHelper = (p: SnapProc) => {
  if (!SERVER_BINARY.test(p.program)) return false
  const a = p.cmd.trim().split(/\s+/).slice(1)
  if (/^\/\S*\/runtime\/[^/]+\/dist\/\S+$/.test(a[0] ?? '')) return true
  if (/^(?:\/\$bunfs\/root\/[^/ ]+ )?(?:--version|--json store-formats)$/.test(a.join(' '))) return true
  return ownMcp(a)
}
/**
 * A program of the server's own binary (or its command line under any name) that no production is, whatever is above it, or null: a session's tool process
 * (`mcp`, below the agent that asked), and the throwaway server of a test (`web --ephemeral` and its child, a copy of the data in a temp
 * folder, a port of its own). Both came by themselves on the person's Mac with no deploy (2026-12-25). A port given makes it a server.
 */
const TEST_SERVER = /^\S+(?: \S+)? (?:web|serve)(?: \S+)* --(?:_ephemeral-child|ephemeral)(?: |$)/
const CLI_FILE = new RegExp(`(?:^|/)${WALNUT_CLI}$`)
export const sideProgram = (p: { program: string; cmd: string }): string | null => {
  const [first = '', ...a] = p.cmd.trim().split(/\s+/)
  // lsof read no program (the process was gone by then): the command's own first word says which it is.
  const binary = SERVER_BINARY.test(p.program || first)
  if (binary && ownMcp(a)) return "an agent session's `walnut mcp`"
  const server = binary || CLI_FILE.test(first) || (/(?:^|\/)(?:bun|node)$/.test(first) && CLI_FILE.test(a[0] ?? ''))
  return server && TEST_SERVER.test(p.cmd) && !/ --port(?: |=)/.test(p.cmd) ? "a test's throwaway server (web --ephemeral)" : null
}
/**
 * The production's own resident components, which never count as a holder's short-lived child: walnut-net (any version),
 * walnut-activity, the plugin-job runner, a `--session-host`, and the server's binary without runtime or mcp arguments (a second server).
 */
export const PRODUCTION_RESIDENT = (p: SnapProc): boolean =>
  /(^|\/)walnut-net(-[0-9][0-9.]*)?$/.test(p.program) || /(^|\/)walnut-activity[^/]*$/.test(p.program) ||
  (baseOf(p.program) === 'walnut-core' && / plugin-job( |$)/.test(` ${p.cmd} `)) || / --session-host( |$)/.test(` ${p.cmd} `) ||
  (SERVER_BINARY.test(p.program) && !serverHelper(p) && sideProgram(p) === null)
/**
 * Below a holder or the production daemon, what stays the production (`service`: a change ABORTs): its resident components
 * (PRODUCTION_RESIDENT, a second server among them) and any process of the production's own shape but the server's helpers. All
 * else it runs is logged only (production-child): the reverse of a list of known short-lived kinds, which missed the server's own
 * git (its data sync's fetch and push, git http-backend: review r3 #1).
 */
const productionBelow = (p: SnapProc) => PRODUCTION_RESIDENT(p) || (isProductionShaped(p) && !serverHelper(p) && sideProgram(p) === null)
/** A process of Claude Code's own program (its versions folder): it runs its tools under that name (run c7a0ba: ugrep). */
const isClaudeCode = (p: SnapProc) => /\/claude\/versions\/[^/]+$/.test(p.program)

export function classifyProcs(procs: SnapProc[], o: ClassifyOptions = {}): Map<number, ProcClass> {
  const daemons = new Map(procs.filter((p) => /\/versions\/[^/]+\/daemon$/.test(p.program) && / --service( |$)/.test(` ${p.cmd} `)).map((p) => [p.pid, path.dirname(p.program)]))
  // A Mac: the pipeline's own roots by their verb, and what runs under them (a snapshot lists a parent before the child's chain names it).
  const roots = o.mac ? procs.filter((p) => !isProductionShaped(p)).map((p) => ({ pid: p.pid, verb: pipelineVerb(p) })).filter((r) => r.verb !== null) : []
  const deploys = new Set([...roots.filter((r) => DEPLOY_VERB.test(r.verb!)).map((r) => r.pid), ...(o.mac ? procs.filter((p) => !isProductionShaped(p) && isDeployRootCmd(p.cmd)).map((p) => p.pid) : [])])
  const pipeline = new Set(roots.filter((r) => PIPELINE_VERBS.has(r.verb!)).map((r) => r.pid))
  const under = (p: SnapProc, set: ReadonlySet<number>) => set.has(p.pid) || p.chain.some((a) => set.has(a))
  // A Mac whose production is known: the production is the holders of its ports, their start chain (each holder's ancestors) and
  // Walnut.app (a process of the production's own shape elsewhere stays `service`); below a holder is production-child; another
  // Walnut-shaped process is other work only when proved so (otherWork, systemToolOf), else it stays `service`.
  const holders = o.mac && o.production?.size ? procs.filter((p) => o.production!.has(p.pid)) : []
  const holderPids = new Set(holders.map((p) => p.pid))
  // The production itself: the holders, their start chain and the desktop program (any change of these ABORTs).
  const core = new Set<number>(holders.length ? [...holders.flatMap((p) => [p.pid, ...p.chain]), ...procs.filter(isDesktopApp).map((p) => p.pid)] : [])
  // Outside the holders' trees: the processes of a recognised kind of other work and what runs below them.
  const workRoots = new Set<number>(core.size ? procs.filter((p) => !core.has(p.pid) && (otherWorkKind(p.cmd, o.runTask) !== null || isClaudeCode(p))).map((p) => p.pid) : [])
  const otherWork = (p: SnapProc) => under(p, workRoots) || p.chain.some((a) => o.sessions?.has(a))
  const out = new Map<number, ProcClass>()
  for (const p of procs) {
    if (daemons.has(p.pid)) { out.set(p.pid, 'service'); continue }
    const d = p.chain.map((a) => daemons.get(a)).find((x) => x !== undefined)
    if (d !== undefined && p.program.startsWith(`${d}/`)) out.set(p.pid, 'daemon-worker')
    else if (d !== undefined && p.kind === 'turn') out.set(p.pid, 'daemon-session')
    // Below the production daemon, with the production known: the same rule as below a holder (review r3 #8).
    else if (d !== undefined && o.mac && core.size && !productionBelow(p)) out.set(p.pid, 'production-child')
    else if (o.mac && !isProductionShaped(p) && under(p, deploys)) out.set(p.pid, 'deploy')
    else if (core.has(p.pid)) out.set(p.pid, 'service')
    else if (core.size && isAppHelper(p)) out.set(p.pid, 'production-child')
    else if (core.size && p.chain.some((a) => holderPids.has(a))) out.set(p.pid, productionBelow(p) ? 'service' : 'production-child')
    else if (o.mac && !isProductionShaped(p) && under(p, pipeline)) out.set(p.pid, 'pipeline')
    else if (o.mac && !isProductionShaped(p) && pipelineVerb(p) === null && isHelperProgram(p)) out.set(p.pid, 'helper')
    else if (core.size && p.kind === 'service' && !isProductionShaped(p) && (otherWork(p) || systemToolOf(p) !== null)) out.set(p.pid, 'other-work')
    else if (core.size && sideProgram(p) !== null) out.set(p.pid, 'other-work')
    else if (core.size && o.first !== undefined && p.kind === 'service' && !isProductionShaped(p) && !PRODUCTION_RESIDENT(p) && !LEADS_TO_PRODUCTION.test(p.cmd) && !o.first.listening.has(p.pid) && Number(p.tick) > o.first.seconds - LASTING_S) out.set(p.pid, 'other-work')
    else out.set(p.pid, p.kind === 'service' ? 'service' : 'other')
  }
  return out
}

/** One process that ends the run (compareSnapshots `aborted`): came (`+`) or went (`-`), by pid and start tick, with its program and class. */
export interface ProcChange { sign: '+' | '-'; pid: number; tick: string; program: string; cls: ProcClass }

/**
 * Every change between two snapshots (a process gone or new, by pid and start tick: a pid that changed is both),
 * each with its class; `abort` names the ones that end the run (every class but the log-only ones), `aborted` the same as records.
 */
export function compareSnapshots(before: string, after: string, o: ClassifyOptions & { logOnly?: { gone: ReadonlySet<string>; added: ReadonlySet<string>; why: string }; sessionsAfter?: ReadonlySet<number> } = {}): { lines: string[]; abort: string[]; aborted: ProcChange[] } {
  const a = parseSnapshot(before)
  const b = parseSnapshot(after)
  const ca = classifyProcs(a, o)
  // `sessions` are the first snapshot's; `sessionsAfter`, when given, the second's (each snapshot its own: a pid is reused).
  const cb = classifyProcs(b, o.sessionsAfter ? { ...o, sessions: o.sessionsAfter } : o)
  const key = (p: SnapProc) => `${p.pid} ${p.tick}`
  const inB = new Set(b.map(key))
  const inA = new Set(a.map(key))
  const changes = [
    ...a.filter((p) => !inB.has(key(p))).map((p) => ({ sign: '-', p, cls: ca.get(p.pid)! })),
    ...b.filter((p) => !inA.has(key(p))).map((p) => ({ sign: '+', p, cls: cb.get(p.pid)! })),
  ]
  // The caller's own logged-only processes (pid and start tick: the gone ones of `before`, the new ones of `after`), with its reason.
  const excused = (c: (typeof changes)[number]) => (c.sign === '-' ? o.logOnly?.gone : o.logOnly?.added)?.has(key(c.p)) === true
  const quiet = (c: (typeof changes)[number]) => LOG_ONLY.has(c.cls) || excused(c)
  const line = (c: (typeof changes)[number]) => `${c.sign} ${c.p.pid} ${c.p.tick} [${c.cls}${excused(c) ? `, logged only: ${o.logOnly!.why}` : LOG_ONLY.has(c.cls) ? ', logged only' : ', ABORT'}] ${c.p.cmd}`
  const aborting = changes.filter((c) => !quiet(c))
  return { lines: changes.map(line), abort: aborting.map(line), aborted: aborting.map((c) => ({ sign: c.sign as '+' | '-', pid: c.p.pid, tick: c.p.tick, program: c.p.program || c.p.cmd.split(' ')[0] || '?', cls: c.cls })) }
}

/**
 * The files of the other machine's own host components (its credential and telemetry agents) that its account
 * writes all the time: a host fact, so the list is not in this repo but in a file given by `--real-known-written`
 * (the lead's list, rq-e1646c6ae427). One glob a line (`#` starts a note); `*` matches within one folder name only;
 * each must be an absolute path under /tmp with no `..`, else the whole file is refused. Only regular files match.
 */
export function knownWrittenPatterns(text: string): RegExp[] {
  return text.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((g) => {
    if (!g.startsWith('/tmp/') || g.split('/').includes('..') || /[?[\]{}\\\s]/.test(g)) throw new Error(`a known-written pattern must be a plain glob under /tmp/ (only * as a wildcard): ${g}`)
    return new RegExp(`^${g.split('*').map((x) => x.replace(/[.+^$()|/]/g, '\\$&')).join('[^/]*')}$`)
  })
}
/** written-since.sh's `<type> <path>` lines, sorted into known and unknown source (and its own notes). */
export interface Written { known: string[]; update: string[]; unknown: string[]; notes: string[] }
export function sortWritten(out: string, known: readonly RegExp[], update?: { shape: UpdateShape; ctx: UpdateCtx }): Written {
  const r: Written = { known: [], update: [], unknown: [], notes: [] }
  for (const l of out.split('\n').map((x) => x.trimEnd()).filter(Boolean)) {
    if (l.startsWith('written-since:')) { r.notes.push(l); continue }
    const type = l.slice(0, l.indexOf(' '))
    const file = l.slice(l.indexOf(' ') + 1)
    if (type === 'f' && known.some((re) => re.test(file))) r.known.push(file)
    else if (type === 'f' && update && update.shape.files.some((g) => matchUpdateFile(file, g, update.ctx))) r.update.push(file)
    else r.unknown.push(`${file}${type === 'f' ? '' : ` (type ${type})`}`)
  }
  return r
}


/**
 * What the files written there say once the run is over. An update's own files with no update judged (the daemon is
 * replaced only after the run ended, so no process change was seen) are evidence that a production self-update
 * began: the part is void under rule A, never a fail. A file of unknown source stays one (it fails the part), and so
 * does an update's file when an update was judged and was not the production's own (aborted).
 */
export const UPDATE_BEGAN_REASON = 'a production self-update began during this part (its files appeared, the daemon was not yet replaced): void, not a fail'
export function judgeWritten(w: Written, update: { voided: boolean } | null): { unknown: string[]; updateBegan: string[] } {
  const unknown = [...w.unknown, ...w.notes]
  if (update?.voided) return { unknown, updateBegan: [] }
  if (!update) return { unknown, updateBegan: [...w.update] }
  return { unknown: [...unknown, ...w.update.map((f) => `${f} (an update's file, with no update judged one)`)], updateBegan: [] }
}


/**
 * The shape of the production's own update (the patterns are a host fact, outside this repo: `--real-production-update
 * <file>`). One `<kind> <glob>` a line (`#` starts a note):
 *   script  <glob>   the updater's shell script (run as `<sh> <script>`);
 *   program <glob>   the updater's own program (run as `<program> walnut daemon update ... --scope cron ...`);
 *   file    <glob>   a file it writes.
 * Globs are absolute under /tmp/ with no `..`: `*` matches within one name, a final `/**` anything below, `{uid}` is
 * this account's uid there, `{new}` a folder name that was not there before the run (its parent listed at the start).
 * Anything else refuses the whole file.
 */
export interface UpdateShape { scripts: string[]; programs: string[]; files: string[] }
export interface UpdateCtx { uid: string; before: Map<string, string[] | null> }

export function updateShapePatterns(text: string): UpdateShape {
  const r: UpdateShape = { scripts: [], programs: [], files: [] }
  for (const l of text.split('\n').map((x) => x.trim()).filter((x) => x && !x.startsWith('#'))) {
    const [kind, g, ...more] = l.split(/\s+/)
    const plain = g ? g.replace(/\{uid\}|\{new\}/g, 'x').replace(/\/\*\*$/, '/x') : ''
    if (more.length || !g || !g.startsWith('/tmp/') || g.split('/').includes('..') || /[?[\]{}\\]|\*\*/.test(plain)) throw new Error(`a production-update line must be "<script|program|file> <plain glob under /tmp/>" (only *, a final /**, {uid}, {new}): ${l}`)
    if (kind === 'script') r.scripts.push(g)
    else if (kind === 'program') r.programs.push(g)
    else if (kind === 'file') r.files.push(g)
    else throw new Error(`a production-update line must start with script, program or file: ${l}`)
  }
  return r
}

const esc = (x: string) => x.replace(/[.+^$()|/\\]/g, '\\$&')
/** A glob as a regular expression; `{new}` captures its name. */
function globRe(g: string, uid: string): RegExp {
  const deep = g.endsWith('/**')
  const body = (deep ? g.slice(0, -3) : g).split(/(\{uid\}|\{new\}|\*)/).map((x) => x === '{uid}' ? esc(uid) : x === '{new}' ? '([^/]+)' : x === '*' ? '[^/]*' : esc(x)).join('')
  return new RegExp(`^${body}${deep ? '/.+' : ''}$`)
}
/** The folders whose names `{new}` must not be one of (each listed at the start of the run). */
export const newParents = (shape: UpdateShape, uid: string): string[] => [...new Set(shape.files.filter((g) => g.includes('/{new}')).map((g) => g.slice(0, g.indexOf('/{new}')).replaceAll('{uid}', () => uid)))]
export function matchUpdateFile(file: string, g: string, ctx: UpdateCtx): boolean {
  const m = globRe(g, ctx.uid).exec(file)
  if (!m) return false
  if (!g.includes('{new}')) return true
  const parent = g.slice(0, g.indexOf('/{new}')).replaceAll('{uid}', () => ctx.uid)
  const was = ctx.before.get(parent)
  // Not listed at the start: no file there can be shown to be new.
  if (was === undefined) return false
  return !(was ?? []).includes(m[1]!)
}
const matchGlob = (s: string, g: string, uid: string) => globRe(g, uid).test(s)

/** The production as it stood before the run: its daemon, the folder of its versions, walnut-net's folder, its boot script. */
function productionOf(procs: SnapProc[]) {
  const daemons = procs.filter((p) => /\/versions\/[^/]+\/daemon$/.test(p.program) && / --service( |$)/.test(` ${p.cmd} `))
  const daemon = daemons.length === 1 ? daemons[0]! : null
  const versions = daemon ? path.dirname(path.dirname(daemon.program)) : ''
  const nets = daemon ? procs.filter((p) => p.chain.includes(daemon.pid) && /\/net\/bin$/.test(path.dirname(p.program))) : []
  const netBin = nets.length ? path.dirname(nets[0]!.program) : ''
  const boot = daemon ? procs.filter((p) => daemon.chain.includes(p.pid) && p.cmd.split(' ').some((w) => /\/daemon-boot\.sh'?$/.test(w))) : []
  return { daemon, versions, nets, netBin, boot }
}

export interface UpdateVerdict {
  /** Every change is the production's own update (with `final`: it is over, a new daemon and walnut-net run). */
  shape: boolean
  /** What breaks the shape, each one. */
  why: string[]
  daemonBefore: string
  daemonAfter: string
}

/**
 * Whether every production change from `before` through `later` (the snapshots in order) is the production updating
 * itself: (1) the only processes gone are its `daemon --service` and walnut-net; (2) the new ones of those kinds run a
 * program under the daemon's `versions/` folder or walnut-net's folder, under the same daemon-boot.sh that is still
 * there; (3) every other new process is the updater (`<sh> <script>`, or `<program> walnut daemon update ... --scope
 * cron`). Only this account's processes are listed (snapshot.sh). A process is judged by its first snapshot; the
 * daemon's own workers and sessions are logged only. `final` (the update is over) also wants the old daemon gone and
 * exactly one new daemon and one walnut-net running. The files (4) are sortWritten's.
 */
export function judgeUpdate(before: string, later: string[], shape: UpdateShape, uid: string, final: boolean): UpdateVerdict {
  const b = parseSnapshot(before)
  const home = productionOf(b)
  const why: string[] = []
  const v = (p: string) => /\/versions\/([^/]+)\/daemon$/.exec(p)?.[1] ?? '?'
  if (!home.daemon) return { shape: false, why: ['no one production daemon (versions/<id>/daemon --service) before the run'], daemonBefore: '?', daemonAfter: '?' }
  const key = (p: SnapProc) => `${p.pid} ${p.tick}`
  const last = parseSnapshot(later[later.length - 1] ?? before)
  const lastKeys = new Set(last.map(key))
  const bKeys = new Set(b.map(key))
  const cb = classifyProcs(b)
  // (1)
  const gone = b.filter((p) => !lastKeys.has(key(p)) && !LOG_ONLY.has(cb.get(p.pid)!))
  for (const p of gone) if (p.pid !== home.daemon.pid && !home.nets.some((n) => n.pid === p.pid)) why.push(`gone, not the daemon or walnut-net: ${key(p)} ${p.cmd}`)
  if (final && !gone.some((p) => p.pid === home.daemon!.pid)) why.push('the production daemon was not replaced')
  // (2), (3): each new process by its first snapshot.
  const bootLeft = home.boot.filter((p) => lastKeys.has(key(p)))
  if (!home.boot.length) why.push('no daemon-boot.sh above the production daemon before the run')
  else if (bootLeft.length !== home.boot.length) why.push('daemon-boot.sh itself changed')
  const underBoot = (p: SnapProc) => bootLeft.some((x) => p.chain.includes(x.pid))
  const isDaemon = (p: SnapProc) => path.dirname(path.dirname(p.program)) === home.versions && /\/daemon$/.test(p.program) && / --service( |$)/.test(` ${p.cmd} `) && underBoot(p)
  const isNet = (p: SnapProc) => !!home.netBin && path.dirname(p.program) === home.netBin && underBoot(p)
  const isUpdater = (p: SnapProc) => {
    if (shape.programs.some((g) => matchGlob(p.program, g, uid))) return p.cmd.startsWith(`${p.program} walnut daemon update `) && ` ${p.cmd} `.includes(' --scope cron ')
    const w = p.cmd.split(' ').filter(Boolean)
    return /^\/(usr\/)?bin\/(ba|da)?sh$/.test(p.program) && w.length === 2 && /^(\/(usr\/)?bin\/)?(ba|da)?sh$/.test(w[0]!) && shape.scripts.some((g) => matchGlob(w[1]!, g, uid))
  }
  const seen = new Set<string>()
  for (const snap of later) {
    const procs = parseSnapshot(snap)
    const c = classifyProcs(procs)
    for (const p of procs) {
      if (bKeys.has(key(p)) || seen.has(key(p))) continue
      seen.add(key(p))
      if (LOG_ONLY.has(c.get(p.pid)!)) continue
      if (!isDaemon(p) && !isNet(p) && !isUpdater(p)) why.push(`new, not the update's shape: ${key(p)} ${p.cmd}`)
    }
  }
  const newDaemons = last.filter((p) => !bKeys.has(key(p)) && isDaemon(p))
  if (final) {
    if (newDaemons.length !== 1) why.push(`${newDaemons.length} new production daemon(s) running after it (one wanted)`)
    const nets = last.filter((p) => !bKeys.has(key(p)) && isNet(p))
    if (nets.length !== 1) why.push(`${nets.length} new walnut-net(s) running after it (one wanted)`)
  }
  return { shape: why.length === 0, why, daemonBefore: v(home.daemon.program), daemonAfter: newDaemons.length === 1 ? v(newDaemons[0]!.program) : '?' }
}

/** The new daemon and walnut-net of a snapshot (pid and start tick, for "the same for 2 minutes"). */
export function productionKeys(before: string, snap: string): string {
  const home = productionOf(parseSnapshot(before))
  const procs = parseSnapshot(snap)
  return procs.filter((p) => (/\/versions\/[^/]+\/daemon$/.test(p.program) && path.dirname(path.dirname(p.program)) === home.versions && / --service( |$)/.test(` ${p.cmd} `)) || (!!home.netBin && path.dirname(p.program) === home.netBin)).map((p) => `${p.pid} ${p.tick}`).sort().join(',')
}

/** The `{new}` names the update's files were written under (its new runtime versions). */
export function newNamesOf(files: string[], shape: UpdateShape, uid: string): string[] {
  const out = new Set<string>()
  for (const g of shape.files.filter((x) => x.includes('{new}'))) for (const f of files) { const m = globRe(g, uid).exec(f); if (m) out.add(m[1]!) }
  return [...out].sort()
}
