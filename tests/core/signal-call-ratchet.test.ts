/**
 * Signal-call ratchet: the server never signals a pid it read from the
 * sessions store.
 *
 * A server can hold a copy of another server's sessions store (an ephemeral test
 * server, for example), so signalling a record pid can kill live CLIs it does not
 * own. Every path that ends a CLI (orphan sweep, idle reap, capacity eviction,
 * task completion, terminate, the runner's sweep) therefore asks the owning
 * daemon (src/core/sessions/owner-stop.ts).
 * This test keeps it that way, like event-loop-blocking-ratchet.test.ts does for
 * sync child_process calls.
 *
 * Three tiers, all over the TypeScript AST. Comments never count, and string
 * contents count only in tier 3:
 *
 *  1. RAW signals: `process.kill(pid, sig)` with any signal but the literal 0
 *     (0 is an existence probe), a bare `kill(...)`, and the group helpers
 *     `safeKillProcessGroup` / `killProcessGroup` / `signalProcessGroup`. They
 *     may only appear in the files below that signal a process they spawned
 *     themselves, at most as often as listed. Everywhere else: zero.
 *  2. SESSION-STORE code (the files that read session records): every
 *     kill-shaped call at all, `.kill(` on any object included, is counted
 *     against a per-file budget. The existing ones are session-manager RPCs
 *     (`mgr.kill('idle')` sends the daemon a `stop`) and the owner sweeps.
 *  3. SIGNALS THE CALL SHAPES ABOVE CANNOT SEE: shell text in a string or
 *     template literal that sends a signal (`pkill`, `killall`, `kill` with a
 *     pid or any flag but `-0`, a bare 'kill' command name), `process['kill']`,
 *     and `process.kill` taken as a value (`const k = process.kill`,
 *     `.bind`, `{ kill } = process`, an import of `kill` from 'process',
 *     `globalThis.process.kill(...)`). Budgeted per file in INDIRECT_SIGNAL_BUDGET.
 *
 * What none of the tiers can see: a signal whose command text is assembled
 * from pieces that are not literals (e.g. `[verb, pid].join(' ')` with `verb`
 * computed at runtime), and a signal sent by a program the server runs whose
 * own source is not under src/. Review those by hand.
 *
 * The daemon is exempt: it owns its CLI processes and checks
 * their identity before it signals (daemon-standalone.ts stopSessionProcess).
 *
 * Adding a site fails with instructions. Removing one? Lower the number: the
 * ratchet only tightens. DO NOT raise a number to make a record pid killable:
 * end the process through its daemon instead (stopThroughOwner,
 * sweepOrphansThroughOwner, stopAcpThroughOwner).
 */

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { bootPolicy, type BootJob } from '../../src/core/boot-policy.js';

const repoRoot = path.resolve(__dirname, '../..');

/** The daemon owns its processes and proves their identity before any signal. */
const EXEMPT = new Set([
  'src/providers/daemon-standalone.ts',
]);

/**
 * Files that signal processes THEY spawned (a child, their own daemon, their
 * own server), with the number of raw signal sites each may have.
 */
const RAW_SIGNAL_BUDGET: Record<string, number> = {
  'src/providers/in-process-daemon.ts': 1,         // a host's one Walnut service ends itself (SIGTERM to its own pid) when its runtime does
  'src/binary/service-entry.ts': 1,                // its own pid at a trial's lifetime
  'src/providers/net-adopt.ts': 1,                 // the walnut-net this server or the one before it spawned, named in its running.json, only after its recorded start time is read again and matches (signalIfSame); never a pid <= 1, never a group
  'src/providers/dir-reclaim.ts': 1,               // the process that holds this server's own production dir: the pid its lock banner tells live, only while the dir's record names this server and the owner check would refuse it
  'src/providers/stop-followers.ts': 1,            // the follower group a service started (an older daemon's at a start, its own at an uninstall), by its recorded pid + start time (stopRecordedServer); never a pid <= 1
  'src/core/diagnostics/local-probes.ts': 1,       // a probe child it started off the loop, by the pid the pool told, at the CLI's exit (the pool's own kill message may die with the process); never a pid <= 1
  'src/core/leader/switch/side.ts': 1,             // a trial or leader server the switch spawned itself that did not answer in time (SIGKILL); its stops go through trial-start/process.ts stopPid
  'src/core/trial-start/process.ts': 1,            // stopPid (SIGTERM, then SIGKILL after the grace) for the servers the leader switch and the restore drill start: the switch's from the home's lock or standby file (a standby's confirmed by its port first), the drill's the child it spawned; never a pid <= 1
  'src/core/leader/switch/flow.ts': 1,             // tests only (WALNUT_LEADER_SWITCH_KILL_AT): the switch command kills itself, as a crash would
  'src/core/plugins/plugin-hosts.ts': 1,           // a plugin script's own sh group on this machine, at its deadline or cap (host-script-core.ts)
  'src/commands/ephemeral-start.ts': 1,            // the ephemeral server's group its launcher spawned (detached), on a failed launch, while the group has a member (endServerThenRemove)
  'src/core/calendar/sources/eventkit.ts': 1,      // its own calendar-write helper's group, at the deadline
  'src/core/companion-build/box-smoke.ts': 1,      // the local daemon of the smoke server it launched (its daemon.pid, checked against its command line)
  'src/core/companion-build/box.ts': 1,            // ends itself so its launcher starts the trial build
  'src/core/cloud-setup/providers/aws.ts': 1,      // its own CLI child's group, on timeout
  'src/core/cloud-setup/providers/cli-exec.ts': 4, // same (one through killChildGroup, for a child started off the event loop)
  'src/core/expose/install-cli.ts': 1,             // its own install shell's group, on timeout or shutdown
  'src/core/health-monitor/custom-metrics.ts': 1,  // its own metric command's group, at the deadline, the output cap or a config change
  'src/core/host-server/host-file-build.ts': 1,    // its own clone build's group, at the deadline
  'src/core/plugin-npm-install.ts': 1,             // its own npm child's group
  'src/core/process-group-kill.ts': 2,             // safeKillProcessGroup itself (refuses pid <= 1), and killChildGroup's use of it for a child started here
  'src/core/stt/engine-llama.ts': 1,               // the llama-server an earlier server spawned from this install (its pidfile, checked against /proc cmdline)
  'src/core/tailscale-install.ts': 1,              // its own brew child's group, on timeout
  'src/core/time-tracking/outside-collector.ts': 1,// its own collector child's group
  'src/integrations/git-bundle-client.ts': 1,      // its own git child's group
  'src/integrations/git-sync.ts': 2,               // its own git children's groups
  'src/integrations/git-children.ts': 1,           // a leader switch's stop ends this server's own git children's groups (quietGitWriters)
  'src/providers/port-scan-core.ts': 1,            // the dev server a person's Stop named, re-proved by a fresh scan (its session's env, its group holding nothing guarded, its start time) right before the signal
  'src/providers/acp-daemon.ts': 7,                // ACP workers the daemon spawned (a straggler only while ps proves it is one; a surviving worker whose pipe failed right after its own spawn)
  'src/providers/acp-worker/own-group.ts': 1,      // an engine's worker ends what its engine left in the group it leads itself, as it exits; a terminal service of the person's is left alone
  'src/providers/daemon-process-groups.ts': 2,     // the daemon's session CLI groups (it spawned them detached): the one signal call, and the kill ladder's use of it; every pid comes from callers in daemon-standalone.ts that prove it first, and a terminal service of the person's in the group is left alone
  'src/providers/daemon-changes.ts': 1,            // the session commit's own git child group (git-commit-core.ts killGroup), at its deadline
  'src/providers/daemon-host-services.ts': 1,      // a task workspace's own setup child group (workspace-core.ts killGroup), moved out of the runtime's body
  'src/providers/daemon-session-owner.ts': 1,      // waitForStoppedProcess: SIGKILL of the group of a CLI this daemon just stopped, still alive after 3 s
  'src/providers/daemon-usage-budget.ts': 1,       // a budget pause's owned CLI group, once the boot id and a surviving member's start time prove it is the group it stopped
  'src/providers/daemon-session-start.ts': 1,      // a respawn's old CLI group: the session this daemon runs, still alive, ended before the sid points at the new pid
  'src/providers/daemon-idle-scan.ts': 1,          // the idle scan's SIGKILL of a dead session CLI's leftover group (MCP children), only off service mode and while that group lives
  'src/providers/daemon-session-stop.ts': 2,       // stopSessionProcess's SIGINT, then SIGTERM only while the pid's identity still proves it is the session's CLI
  'src/providers/daemon-leftover-group.ts': 2,     // a stop's SIGTERM, then SIGKILL, of a CLI's group left without its leader, each only while its pgid file, members' start times and the watched exit prove it the session's own
  'src/providers/acp-engine-sign-in.ts': 1,        // its own detached sign-in or check child's group (agy acp --login, agy acp), at its end or deadline
  'src/providers/acp-engine-install.ts': 1,        // its own detached engine installer's group (its recorded pid, never <= 1), past the install deadline
  'src/providers/codex-model-probe.ts': 1,          // its own detached model-probe child group
  'src/providers/claude-check-core.ts': 3,         // its own probe child (a process.kill wrapper + its two calls)
  'src/providers/daemon-service-cron-host.ts': 1, // its own service daemon (exe under its versions/) and boot supervisor (cmdline names its script), never a CLI
  'src/providers/host-exec-matcher.ts': 1,         // the wait_for matcher ends its own process once the daemon that started it is gone
  'src/providers/daemon-boot-proof.ts': 1,         // the trial daemon it spawned detached, its group only while that leader lives
  'src/providers/host-fix-core.ts': 3,             // its own fix-script child (a process.kill wrapper + its two calls)
  'src/providers/spawn-pool.ts': 4,                // a child its own Worker spawned: kill() and killGroup() of a lost child (its Worker died) and endTarget's
                                                   // SIGTERM of one still running when the pool gives it up (pid > 1), and its SIGKILL after the grace only after
                                                   // the Worker died (nothing else reaps it, so it stays this process's zombie and its pid cannot be reused)
  'src/providers/local-daemon.ts': 1,              // an ISOLATED daemon it manages (refuses the production dir)
  'src/providers/trigger-check-core.ts': 1,        // its own check-script child's group
  'src/providers/vscode-server-core.ts': 2,        // the editor server it launched
  'src/web/routes/git-http.ts': 1,                 // its own git child's group
  'src/web/server.ts': 1,                          // re-raises a fatal signal on itself
};

/** Code that reads session records: every kill-shaped call is budgeted here. */
function isSessionStoreFile(rel: string): boolean {
  return /^src\/core\/session-[^/]*\.ts$/.test(rel)
    || rel.startsWith('src/core/sessions/')
    || /^src\/providers\/(claude-code-session|remote-session-manager|session-[^/]*)\.ts$/.test(rel)
    || /^src\/web\/routes\/sessions[^/]*\.ts$/.test(rel);
}

const SESSION_STORE_BUDGET: Record<string, number> = {
  // this.killOrphanedProcesses (the owner sweep) + mgr.kill('idle') (daemon RPC)
  'src/core/session-health-monitor.ts': 2,
  // mgr.kill() on a registered session manager (daemon RPC)
  'src/core/sessions/session-lifecycle.ts': 1,
  // the transport's and live sessions' kill() (daemon RPCs) + the owner sweep
  'src/providers/claude-code-session.ts': 5,
  // its own host-probe child
  'src/providers/session-host.ts': 1,
  // retiring a live plan session (ClaudeCodeSession.kill: daemon RPC)
  'src/web/routes/sessions.ts': 1,
};

/**
 * Tier 3 sites allowed per file: shell signals in command text, and indirect
 * uses of process.kill. Each one ends a process the file itself launched and
 * identified.
 */
const INDIRECT_SIGNAL_BUDGET: Record<string, number> = {
  // STOP_SCRIPT's `kill -TERM -"$pgid"` (then -KILL) on a detached run a newer Walnut here listed, only while
  // `ps -o lstart` shows the pid still started when the listed one did (a reused pid is left alone)
  'src/providers/detached-registry.ts': 1,
  // Names the member `kill` a leader may call on a session its host runs, once for a native session
  // and once for an ACP one; the host's session ends its CLI through its own process manager, as on
  // the leader today
  'src/core/session-channel/host-calls.ts': 2,
  // The leader's stand-in for a session its host runs forwards the member `kill` to that host by name
  // (the call host-calls.ts allows); the host's session ends its own CLI there, so nothing signals here
  'src/providers/remote-judged-session.ts': 1,
  // `kill -TERM "$PID"` on the daemon in its own dir, after `ps` proved the pid's command and start time
  'src/providers/daemon-start-cmd.ts': 1,
  // the type check guard's refusal names `kill <pid>` as the session's way out: words for the model about the one
  // type check it proved is the session's own (a child of its CLI pid); the hook itself signals nothing
  'src/providers/typecheck-guard-hook.ts': 1,
  // `kill "$p"` (then -9) on the trial daemon it started itself: `$!` of its own background job, in its throwaway dir, only while it has not exited
  'src/providers/daemon-trial-cmd.ts': 1,
  // the update runner's watch: `kill -TERM`/`-KILL "$cp"` on the try it started itself (`$!`) once it ran past
  // its time, and `kill "$cwp"` on that watch (its own `$!`) when the try is over
  'src/providers/daemon-net-update-io.ts': 2,
  // `kill -TERM "$tg_c"` on the cron supervisor's daemon, the pid in its own daemon.pid, proved a child of the
  // supervisor pid the boot script recorded (t_childof), so the supervisor starts it again from the new script
  'src/providers/daemon-update-tail.ts': 1,
  // the service launcher's own sh: `kill -TERM`/`-KILL "$c_pid"` on the daemon it started itself (`$!` of its own
  // job) or adopted after its pid AND start time matched launcher/service.pid, and on its own bounded helper (`$!`)
  'src/providers/service-launcher-script.ts': 1,
  // `kill -TERM <pid>` on one dtach terminal master: the pid its own child recorded (else the socket's lsof owner),
  // proved by start time and argv (`<dtach> -A <this socket>`), the start time re-checked in the same script
  'src/web/terminal/dtach-master.ts': 1,
  // the pattern-kill guard's own text: the awk that recognises pkill/killall and the refusal it prints; it signals nothing
  'src/providers/pattern-kill-guard-hook.ts': 4,
  // the kill guard's own text: the names of its PATH shims, the sh that checks a kill an AGENT's shell asked for and
  // then sends that same one, and the `unset -f kill` of an app's env; this process writes the files and signals nothing
  'src/providers/kill-guard-core.ts': 5,
  // the Stop hook's transcript scan and its time box, both background jobs of the hook's own sh: the scan ends
  // its timer (`kill $wd`) when it finishes first, the hook ends the scan (`kill $sc`) when the timer wakes first;
  // each pid is `$!` of a job that same script started a moment before, never one read from a record
  'src/providers/stop-unanswered-hook.ts': 2,
};

const RAW_HELPERS = new Set(['safeKillProcessGroup', 'killProcessGroup', 'signalProcessGroup', 'killChildGroup']);

/** Shell text that sends a signal. `kill -0` is an existence probe and does not count. */
const SHELL_SIGNAL = /\b(?:pkill|killall)\b|\bkill\s+(?!-0\b)[-$"'`(%\d]/;
/** A literal that ends in a kill command whose pid is concatenated on: `'kill -9 ' + pid`. */
const SHELL_SIGNAL_TAIL = /\bkill\s+(?:(?!-0\b)-[-A-Za-z0-9]*\s+)?$/;
/** A literal that is only the command name, as in spawn('kill', [pid]). */
const KILL_COMMAND = /^(?:\/(?:usr\/)?bin\/)?(?:kill|pkill|killall)$/;

/** `process`, `globalThis.process` or `global.process` (not a field named process, like a child handle). */
function isProcessObject(node: ts.Expression): boolean {
  if (ts.isIdentifier(node)) return node.text === 'process';
  return ts.isPropertyAccessExpression(node) && node.name.text === 'process'
    && ts.isIdentifier(node.expression) && (node.expression.text === 'globalThis' || node.expression.text === 'global');
}

/** Tier 3: shell signals in literals and process.kill used any way but a direct call. */
export function findIndirectSignalSites(fileName: string, text: string): string[] {
  const out: string[] = [];
  if (!/kill/i.test(text)) return out;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.ES2022, true);
  const at = (node: ts.Node, what: string) => {
    out.push(`${fileName}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} ${what}`);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      // The key of `obj['kill']` is a property name, not a command (the element access is judged below).
      const isKey = ts.isElementAccessExpression(node.parent) && node.parent.argumentExpression === node;
      if (!isKey && (SHELL_SIGNAL.test(node.text) || SHELL_SIGNAL_TAIL.test(node.text) || KILL_COMMAND.test(node.text))) at(node, 'shell signal');
    } else if (ts.isTemplateExpression(node)) {
      // Each substitution stands in as `$`, so `kill ${pid}` reads as `kill $`.
      const whole = node.head.text + node.templateSpans.map((s) => '$' + s.literal.text).join('');
      if (SHELL_SIGNAL.test(whole)) at(node, 'shell signal');
    } else if (ts.isElementAccessExpression(node) && isProcessObject(node.expression)) {
      const key = node.argumentExpression;
      if ((ts.isStringLiteral(key) || ts.isNoSubstitutionTemplateLiteral(key)) && key.text === 'kill') at(node, "process['kill']");
    } else if (ts.isPropertyAccessExpression(node) && node.name.text === 'kill' && isProcessObject(node.expression)) {
      const directCall = ts.isCallExpression(node.parent) && node.parent.expression === node;
      // A direct `process.kill(...)` belongs to tier 1; `globalThis.process.kill(...)` is its blind spot.
      if (!directCall) at(node, 'process.kill as a value');
      else if (!ts.isIdentifier(node.expression)) at(node, `${node.expression.getText(sf)}.kill(`);
    } else if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name)
        && node.initializer && isProcessObject(node.initializer)) {
      for (const el of node.name.elements) {
        const key = el.propertyName ?? el.name;
        if ((ts.isIdentifier(key) || ts.isStringLiteral(key)) && key.text === 'kill') at(el, '{ kill } = process');
      }
    } else if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)
        && /^(?:node:)?process$/.test(node.moduleSpecifier.text)) {
      const named = node.importClause?.namedBindings;
      if (named && ts.isNamedImports(named)) {
        for (const el of named.elements) {
          if ((el.propertyName ?? el.name).text === 'kill') at(el, "import { kill } from 'process'");
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

function isKillShaped(name: string): boolean {
  // `kill`, `killTree`, `safeKillProcessGroup`, `signalProcessGroup`; not `skill`, `sweepKilledGcPacks`.
  return name === 'kill' || /^kill[A-Z]/.test(name) || /[a-z]Kill[A-Z]/.test(name) || name === 'signalProcessGroup';
}

function isZeroLiteral(node: ts.Expression | undefined): boolean {
  return !!node && ts.isNumericLiteral(node) && node.text === '0';
}

export interface SignalSites { raw: string[]; killShaped: string[] }

/** Every raw signal site and every kill-shaped call site in one file's text. */
export function findSignalSites(fileName: string, text: string): SignalSites {
  const sites: SignalSites = { raw: [], killShaped: [] };
  if (!/kill|signalProcessGroup/i.test(text)) return sites;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.ES2022, true);
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee) ? callee.text
        : ts.isPropertyAccessExpression(callee) ? callee.name.text
          : null;
      if (name && isKillShaped(name)) {
        const isProcessKill = ts.isPropertyAccessExpression(callee)
          && ts.isIdentifier(callee.expression) && callee.expression.text === 'process' && name === 'kill';
        const probe = isProcessKill
          ? isZeroLiteral(node.arguments[1])
          : name === 'kill' && node.arguments.length === 1 && isZeroLiteral(node.arguments[0]);
        if (!probe) {
          const where = `${fileName}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} ${callee.getText(sf).replace(/\s+/g, '')}(`;
          sites.killShaped.push(where);
          if (isProcessKill || RAW_HELPERS.has(name) || (name === 'kill' && ts.isIdentifier(callee))) sites.raw.push(where);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return sites;
}

/** Every .ts file under src/, tracked or not (a new file must not slip past). */
function sourceFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) out.push(full);
    }
  };
  walk(path.join(repoRoot, 'src'));
  return out;
}

function scan(): { byFile: Map<string, SignalSites>; indirect: Map<string, string[]> } {
  const byFile = new Map<string, SignalSites>();
  const indirect = new Map<string, string[]>();
  for (const full of sourceFiles()) {
    const rel = path.relative(repoRoot, full).split(path.sep).join('/');
    if (EXEMPT.has(rel)) continue;
    const text = fs.readFileSync(full, 'utf8');
    const sites = findSignalSites(rel, text);
    if (sites.killShaped.length > 0) byFile.set(rel, sites);
    const hidden = findIndirectSignalSites(rel, text);
    if (hidden.length > 0) indirect.set(rel, hidden);
  }
  return { byFile, indirect };
}

describe('signal-call ratchet', () => {
  const { byFile, indirect } = scan();

  it('raw signals only appear where a file signals a process it spawned itself', () => {
    const violations: string[] = [];
    for (const [file, sites] of byFile) {
      const allowed = RAW_SIGNAL_BUDGET[file] ?? 0;
      if (sites.raw.length > allowed) {
        violations.push(
          `${file}: ${sites.raw.length} raw signal site(s), budget ${allowed}:\n    ${sites.raw.join('\n    ')}\n`
          + '  A pid read from the sessions store proves nothing about who owns the process '
          + '(a server with a copied store would kill live CLIs it does not own). End a CLI through its daemon '
          + '(src/core/sessions/owner-stop.ts). Signalling a child THIS code spawned? Add it to RAW_SIGNAL_BUDGET with a reason.',
        );
      }
    }
    expect(violations, violations.join('\n\n')).toEqual([]);
  });

  it('session-store code gains no new kill-shaped call', () => {
    const violations: string[] = [];
    for (const [file, sites] of byFile) {
      if (!isSessionStoreFile(file)) continue;
      const allowed = SESSION_STORE_BUDGET[file] ?? 0;
      if (sites.killShaped.length > allowed) {
        violations.push(
          `${file}: ${sites.killShaped.length} kill-shaped call(s), budget ${allowed}:\n    ${sites.killShaped.join('\n    ')}\n`
          + '  Session-store code ends a CLI only through its daemon: stopThroughOwner, sweepOrphansThroughOwner, '
          + 'stopAcpThroughOwner, or a session manager RPC. Never a pid from a record.',
        );
      }
    }
    expect(violations, violations.join('\n\n')).toEqual([]);
  });

  it('no shell signal or indirect process.kill outside the files that end their own processes', () => {
    const violations: string[] = [];
    for (const [file, sites] of indirect) {
      const allowed = INDIRECT_SIGNAL_BUDGET[file] ?? 0;
      if (sites.length > allowed) {
        violations.push(
          `${file}: ${sites.length} indirect signal site(s), budget ${allowed}:\n    ${sites.join('\n    ')}\n`
          + '  A `kill`/`pkill` in a command, or process.kill reached any way but a direct call, is still a signal. '
          + 'End a CLI through its daemon (src/core/sessions/owner-stop.ts). Ending a process THIS code launched and '
          + 'identified? Add it to INDIRECT_SIGNAL_BUDGET with a reason.',
        );
      }
    }
    expect(violations, violations.join('\n\n')).toEqual([]);
  });

  it('budgets are still accurate (the ratchet only tightens)', () => {
    const stale: string[] = [];
    for (const [file, allowed] of Object.entries(INDIRECT_SIGNAL_BUDGET)) {
      const actual = indirect.get(file)?.length ?? 0;
      if (actual < allowed) stale.push(`${file}: INDIRECT_SIGNAL_BUDGET says ${allowed}, only ${actual} remain: lower it to ${actual}.`);
    }
    for (const [file, allowed] of Object.entries(RAW_SIGNAL_BUDGET)) {
      const actual = byFile.get(file)?.raw.length ?? 0;
      if (actual < allowed) stale.push(`${file}: RAW_SIGNAL_BUDGET says ${allowed}, only ${actual} remain: lower it to ${actual}.`);
    }
    for (const [file, allowed] of Object.entries(SESSION_STORE_BUDGET)) {
      const actual = byFile.get(file)?.killShaped.length ?? 0;
      if (actual < allowed) stale.push(`${file}: SESSION_STORE_BUDGET says ${allowed}, only ${actual} remain: lower it to ${actual}.`);
    }
    expect(stale, stale.join('\n')).toEqual([]);
  });

  it('the scan sees the session store at all (a broken walker would pass everything)', () => {
    expect(byFile.get('src/core/session-health-monitor.ts')?.killShaped.length).toBeGreaterThan(0);
    expect(byFile.get('src/core/process-group-kill.ts')?.raw.length).toBe(2);
    expect(isSessionStoreFile('src/core/session-tracker.ts')).toBe(true);
    expect(isSessionStoreFile('src/core/sessions/owner-stop.ts')).toBe(true);
    expect(indirect.get('src/providers/daemon-start-cmd.ts')).toHaveLength(1);
  });
});

/**
 * The replica wall (docs/plan/walnut-replica-servers-impl.md, WP4): a host
 * replica's sessions are COPIES of the Mac's, so no path may reach a process
 * from one there. Every pid probe in session code, and each funnel every stop
 * goes through (owner-stop.ts), asks sessions/replica-process-guard.ts first.
 * The other kill-shaped calls in session code are session-manager RPCs to a
 * daemon; each file is listed with why it never runs on a host replica, and
 * with the boot-policy jobs that reason leans on (each must be off on a host).
 */
const REPLICA_GUARDS = ['refuseProcessAction', 'processActionsRefused'];
const STOP_FUNNELS = ['stopThroughOwner', 'stopAcpThroughOwner', 'sweepOrphansThroughOwner'];
/** The pid-probe helpers (src/utils/process.ts): each is a `process.kill(pid, 0)` one call away, so a call to one is a probe site. */
const PROBE_HELPERS = ['isProcessAlive', 'isProcessAliveAsync'];
const REPLICA_UNREACHABLE: Record<string, { why: string; offOnHost: BootJob[] }> = {
  'src/core/session-health-monitor.ts': { why: 'the health monitor and its reapers are off on a replica (boot policy)', offOnHost: ['session-health-monitor'] },
  'src/core/sessions/session-lifecycle.ts': {
    why: 'a registered session manager: a replica starts no session and registers none',
    offOnHost: ['local-daemon', 'session-auto-recover', 'session-reconcile'],
  },
  'src/providers/claude-code-session.ts': { why: 'the runner\'s own live sessions: a replica runs none (no local daemon)', offOnHost: ['local-daemon'] },
  'src/providers/session-host.ts': { why: 'its own host-probe child, not a session process', offOnHost: [] },
  'src/web/routes/sessions.ts': { why: 'retiring a live plan session of this server: a replica has none; stops away are needs_leader', offOnHost: ['local-daemon'] },
};

/**
 * Functions (by name) whose body has a `process.kill(` call or a call to a
 * pid-probe helper, and whether that body asks a replica guard first.
 */
export function probeSitesAndGuards(fileName: string, text: string): Array<{ fn: string; guarded: boolean }> {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.ES2022, true);
  const out: Array<{ fn: string; guarded: boolean }> = [];
  const isGuardCall = (c: ts.CallExpression) => ts.isIdentifier(c.expression) && REPLICA_GUARDS.includes(c.expression.text);
  const calleeName = (c: ts.CallExpression): string | null => (ts.isIdentifier(c.expression) ? c.expression.text
    : ts.isPropertyAccessExpression(c.expression) ? c.expression.name.text : null);
  const isProcessKill = (c: ts.CallExpression) => (ts.isPropertyAccessExpression(c.expression) && c.expression.name.text === 'kill'
    && ts.isIdentifier(c.expression.expression) && c.expression.expression.text === 'process')
    || PROBE_HELPERS.includes(calleeName(c) ?? '');
  const visit = (node: ts.Node): void => {
    if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && node.body) {
      const firstOwn = (n: ts.Node, pred: (c: ts.CallExpression) => boolean): number => {
        // The first such call in this body (source order), not in a nested function's; -1 when none.
        let at = -1;
        const v = (x: ts.Node): void => {
          if (at !== -1) return;
          if (x !== node.body && (ts.isFunctionDeclaration(x) || ts.isArrowFunction(x) || ts.isFunctionExpression(x) || ts.isMethodDeclaration(x))) return;
          if (ts.isCallExpression(x) && pred(x)) { at = x.getStart(sf); return; }
          ts.forEachChild(x, v);
        };
        v(n);
        return at;
      };
      const kill = firstOwn(node.body, isProcessKill);
      if (kill !== -1) {
        const name = node.name && ts.isIdentifier(node.name) ? node.name.text : '<anonymous>';
        // The guard is asked BEFORE the first kill in source order: one after it (or only after it) guards nothing.
        let guard = -1;
        const g = (x: ts.Node): void => {
          if (guard !== -1 || x.getStart(sf) >= kill) return;
          // A guard in a nested function (a callback defined here) is not asked by this body.
          if (ts.isFunctionDeclaration(x) || ts.isArrowFunction(x) || ts.isFunctionExpression(x) || ts.isMethodDeclaration(x)) return;
          if (ts.isCallExpression(x) && isGuardCall(x)) { guard = x.getStart(sf); return; }
          ts.forEachChild(x, g);
        };
        ts.forEachChild(node.body, g);
        out.push({ fn: name, guarded: guard !== -1 && guard < kill });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

describe('the replica wall: no signal path reachable on a host replica', () => {
  const read = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

  it('counts a guard only when it is asked before the first kill', () => {
    const sites = probeSitesAndGuards('x.ts', [
      'function before(pid: number) { if (processActionsRefused()) return false; process.kill(pid, 0); return true }',
      'function after(pid: number) { process.kill(pid, 0); if (refuseProcessAction("probe")) return false; return true }',
      'function nested(pid: number) { const f = () => processActionsRefused(); process.kill(pid, 0); return f }',
      'function none(pid: number) { process.kill(pid, 0) }',
      // A pid-probe helper is a probe site too, called bare or through its module.
      'async function helper(pid: number) { return isProcessAliveAsync(pid, "claude") }',
      'function viaModule(pid: number) { return proc.isProcessAlive(pid) }',
      'async function helperGuarded(pid: number) { return !processActionsRefused() && await isProcessAliveAsync(pid, "claude") }',
    ].join('\n'));
    expect(sites).toEqual([
      { fn: 'before', guarded: true }, { fn: 'after', guarded: false }, { fn: 'nested', guarded: false }, { fn: 'none', guarded: false },
      { fn: 'helper', guarded: false }, { fn: 'viaModule', guarded: false }, { fn: 'helperGuarded', guarded: true },
    ]);
  });

  it('every boot-policy job a reason above leans on is off on a host replica (and on for the Mac)', () => {
    // The health monitor's reapers (mgr.kill('idle'), a daemon RPC) ask no replica guard: its boot policy keeps them off.
    expect(bootPolicy('session-health-monitor', 'host')).toBe(false);
    const leaned = [...new Set(Object.values(REPLICA_UNREACHABLE).flatMap((r) => r.offOnHost))].sort();
    expect(leaned).toEqual(['local-daemon', 'session-auto-recover', 'session-health-monitor', 'session-reconcile']);
    for (const job of leaned) {
      expect([job, bootPolicy(job, 'host')]).toEqual([job, false]);
      // A job that is off everywhere would make the reason true by accident.
      expect([job, bootPolicy(job, 'mac')]).toEqual([job, true]);
    }
  });

  it('every pid probe in session code asks the replica guard first', () => {
    const files = sourceFiles().map((f) => path.relative(repoRoot, f).split(path.sep).join('/'))
      .filter((rel) => (isSessionStoreFile(rel) || rel === 'src/utils/session-liveness.ts') && !EXEMPT.has(rel));
    const unguarded: string[] = [];
    let probes = 0;
    for (const rel of files) {
      for (const site of probeSitesAndGuards(rel, read(rel))) {
        probes++;
        if (!site.guarded) unguarded.push(`${rel} ${site.fn}`);
      }
    }
    expect(probes).toBeGreaterThanOrEqual(3);
    expect(unguarded, `a process.kill in session code must ask refuseProcessAction() / processActionsRefused() (sessions/replica-process-guard.ts) first:\n${unguarded.join('\n')}`).toEqual([]);
  });

  it('each stop funnel asks the replica guard before it reaches a daemon', () => {
    const sf = ts.createSourceFile('owner-stop.ts', read('src/core/sessions/owner-stop.ts'), ts.ScriptTarget.ES2022, true);
    const guarded = new Map<string, boolean>();
    sf.forEachChild((node) => {
      if (ts.isFunctionDeclaration(node) && node.name && STOP_FUNNELS.includes(node.name.text) && node.body) {
        const first = node.body.statements.slice(0, 3).map((st) => st.getText(sf)).join('\n');
        guarded.set(node.name.text, /refuseProcessAction\(/.test(first));
      }
    });
    expect(Object.fromEntries(guarded)).toEqual(Object.fromEntries(STOP_FUNNELS.map((f) => [f, true])));
  });

  it('every other kill-shaped call in session code is in a file listed with why a replica never runs it', () => {
    const { byFile } = scan();
    const files = [...byFile.keys()].filter((rel) => isSessionStoreFile(rel)).sort();
    expect(files).toEqual(Object.keys(REPLICA_UNREACHABLE).sort());
  });
});

describe('findSignalSites: what counts', () => {
  const sites = (code: string) => findSignalSites('x.ts', code);

  it('a signal to a record pid is raw, in every spelling', () => {
    expect(sites("process.kill(s.pid!, 'SIGTERM')").raw).toHaveLength(1);
    expect(sites('process.kill(-record.pid, "SIGKILL")').raw).toHaveLength(1);
    expect(sites('process.kill(pid)').raw).toHaveLength(1);
    expect(sites('process.kill(pid, sig)').raw).toHaveLength(1);
    expect(sites("safeKillProcessGroup(row.pid, 'SIGINT')").raw).toHaveLength(1);
    expect(sites("killProcessGroup(child)").raw).toHaveLength(1);
    expect(sites("signalProcessGroup(pid, 'SIGKILL')").raw).toHaveLength(1);
    expect(sites("kill(pid, 'SIGTERM')").raw).toHaveLength(1);
  });

  it('an existence probe, a comment, a string or a lookalike name is not a site', () => {
    expect(sites('process.kill(pid, 0)').killShaped).toEqual([]);
    expect(sites("// process.kill(s.pid, 'SIGTERM')\n/* safeKillProcessGroup(p) */").killShaped).toEqual([]);
    expect(sites("const s = \"process.kill(pid, 'SIGTERM')\"").killShaped).toEqual([]);
    expect(sites('skill(); getSkill(x); sweepKilledGcPacks()').killShaped).toEqual([]);
  });

  it('an object .kill is kill-shaped but not raw (a child or a session manager RPC)', () => {
    const s = sites("child.kill('SIGTERM'); mgr.kill('idle'); this.killOrphanedProcesses(rows)");
    expect(s.killShaped).toHaveLength(3);
    expect(s.raw).toEqual([]);
  });
});

describe('findIndirectSignalSites: what counts', () => {
  const sites = (code: string) => findIndirectSignalSites('x.ts', code);

  it('a signal in command text counts, however the command is written', () => {
    expect(sites("exec('pkill -f walnut.sock')")).toHaveLength(1);
    expect(sites("run('killall node')")).toHaveLength(1);
    expect(sites('run(`kill -9 ${pid}`)')).toHaveLength(1);
    expect(sites('run(`kill ${pid}`)')).toHaveLength(1);
    expect(sites("run('kill -TERM \"$PID\"')")).toHaveLength(1);
    expect(sites("run('kill $(cat daemon.pid)')")).toHaveLength(1);
    expect(sites("run('kill -- -' + pgid)")).toHaveLength(1);
    expect(sites("run('kill ' + pid)")).toHaveLength(1);
    expect(sites("run('kill -s TERM ' + pid)")).toHaveLength(1);
    expect(sites("spawn('kill', [String(pid)])")).toHaveLength(1);
    expect(sites("spawn('/bin/kill', ['-9', String(pid)])")).toHaveLength(1);
  });

  it('process.kill reached any way but a direct call counts', () => {
    expect(sites("process['kill'](pid, 'SIGTERM')")).toHaveLength(1);
    expect(sites('const k = process.kill; k(pid)')).toHaveLength(1);
    expect(sites('const k = process.kill.bind(process)')).toHaveLength(1);
    expect(sites('deps({ kill: process.kill })')).toHaveLength(1);
    expect(sites('const { kill } = process')).toHaveLength(1);
    expect(sites('const { kill: k } = globalThis.process')).toHaveLength(1);
    expect(sites("import { kill } from 'node:process'")).toHaveLength(1);
    expect(sites("globalThis.process.kill(pid, 'SIGTERM')")).toHaveLength(1);
  });

  it('an existence probe, prose, a comment or a direct call (tier 1) does not count here', () => {
    expect(sites("run('kill -0 \"$p\" 2>/dev/null && echo 1')")).toEqual([]);
    expect(sites('run(`[ -n "$P" ] && kill -0 ${pid}`)')).toEqual([]);
    expect(sites("log('could not kill the daemon'); log('skill killed nothing')")).toEqual([]);
    expect(sites('// run(`kill -9 ${pid}`)\n/* pkill -f x */')).toEqual([]);
    expect(sites("process.kill(pid, 'SIGTERM'); process.kill(pid, 0); child.kill('SIGTERM')")).toEqual([]);
    expect(sites("this.process.kill('SIGTERM'); const k = this.process.kill")).toEqual([]);
  });
});
