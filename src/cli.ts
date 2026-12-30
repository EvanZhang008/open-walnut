// First: refuses Node before any other module loads (src/lib/entry-runtime.ts).
import './lib/entry-runtime.js';
// Then: a process with no HOME gets the account's (src/lib/entry-home.ts), before any module reads it.
import './lib/entry-home.js';
import { Command } from 'commander';
import { registerCommands } from './commands/index.js';
import { outputJson } from './utils/json-output.js';
import { initLogging } from './logging/index.js';
import { writeLogEntry } from './logging/logger.js';
import { formatBuildVersion, getBuildInfo } from './lib/build-info.js';
import { cliCallerFromEnv, setProcessCaller } from './lib/caller-name.js';
import { markPracticeRun } from './lib/practice-run.js';
import type { GlobalOptions } from './core/types.js';

// Version plus the commit and date this dist was built from (dist/build-info.json),
// the same line cli-fast prints. Never hardcode it: that drifted once already
// (0.1.0 while the package shipped 0.3.0).
const packageVersion = formatBuildVersion(getBuildInfo());

const program = new Command();

// Every request this process sends says it is the CLI (lib/caller-name.ts); the server and the MCP
// server it may become name themselves again at their start (web/server.ts, mcp/server.ts).
const named = cliCallerFromEnv();
setProcessCaller(named.kind, named);

const args = process.argv.slice(2);
// A practice session's calls say so (lib/practice-run.ts), before any of them is made. A server this
// becomes drops the label with the rest of a session's own (commands/web.ts forgetInheritedSessionIdentity).
await markPracticeRun();

// Initialize logging early. Not for a host replica (`web --replica`): this makes
// the run dir and prunes its logs, and a replica must first prove its run dir is
// its own (replica/boot-guard.ts); its logger makes the dir at the first flush.
if (!((args.includes('web') || args.includes('serve')) && args.includes('--replica')) && (args[0] !== 'demo' || args.includes('--_child'))) initLogging();

// WALNUT_CLI_DIRECT=1: install the in-process legacy runners for the data
// commands (tests / rollback lever). Only this full entry may load them — the
// slim entry must never see core/task-manager (see commands/direct-registry.ts).
if (process.env.WALNUT_CLI_DIRECT === '1') {
  const { installDirect } = await import('./commands/direct-commands.js');
  installDirect();
}

program
  .name('walnut')
  .version(packageVersion)
  .description('Open Walnut — Personal AI & task manager')
  .option('--json', 'Output as JSON', false);

registerCommands(program);

// Commander gives `walnut logs --json` to the program's own --json, never to the one the command
// declares: the command then printed plain text (2026-12-27). It reaches both.
program.hook('preAction', (_program, command) => {
  if (program.opts<GlobalOptions>().json && command.options.some((o) => o.attributeName() === 'json')) command.setOptionValue('json', true);
});

// Unknown-command guidance. Commander's default for a stray argument is
// "error: too many arguments" — which tells an agent (or a human) nothing about
// where the capability actually lives. Measured cost of that silence
// (2026-08-16 agent eval): an agent asked "which task made commit X" guessed
// `walnut task-for-commit`, got "too many arguments", and burned FIVE turns on
// --help spelunking before finding `walnut tools call`. Point at the catalog.
program.showSuggestionAfterError(true);

/**
 * The handful of things people (and agents) actually type when they guess.
 * Naming the op is not enough — a 2026-08-20 eval watched an agent guess
 * `walnut status`, then `/api/system`, then read `ps aux` and invent
 * "mode=web" from the process list, never once running an op. Printing the
 * exact runnable line ends the guessing in one step.
 */
const GUESS_HINTS: Record<string, string> = {
  status: "walnut tools call walnut_status '{}'",
  version: 'walnut --version',
  info: "walnut tools call walnut_status '{}'",
  health: "walnut tools call walnut_status '{}'",
  diagnos: 'walnut doctor   # build, claude, node, PATH and hosts, paste-ready',
  upgrade: 'walnut update   # is a newer open-walnut published? install it',
  mode: "walnut tools call walnut_status '{}'",
  search: `walnut tools call search '{"q":"..."}'`,
  find: `walnut tools call search '{"q":"..."}'`,
  task: "walnut tools call task_list '{}'",
  list: "walnut tools call task_list '{}'",
  session: "walnut tools call task_list '{}'",
  project: "walnut tools call project_list '{}'",
  commit: `walnut tools call search '{"q":"<sha>"}'   # resolves to the owning task + session`,
  note: `walnut tools call note_search '{"q":"..."}'`,
  memory: `walnut tools call memory_read '{"doc":"global"}'`,
};

program.exitOverride((err) => {
  const stray = process.argv.slice(2).find((a) => !a.startsWith('-'));
  if (err.code === 'commander.excessArguments' && stray) {
    console.error(`Unknown command: ${stray}`);
    console.error('');
    const key = Object.keys(GUESS_HINTS).find((k) => stray.toLowerCase().includes(k));
    if (key) {
      console.error('You probably want:');
      console.error(`  ${GUESS_HINTS[key]}`);
      console.error('');
    }
    console.error('Every Walnut capability is available as an operation:');
    console.error('  walnut tools list              # the full catalog');
    console.error('  walnut tools help <op>         # one op\'s parameters');
    console.error("  walnut tools call <op> '{...}' # run it");
    console.error('');
    console.error('Run `walnut --help` for the human subcommands.');
    process.exit(1);
  }
  process.exit(err.exitCode);
});

// Default action: show dashboard or start web server
program.action(async () => {
  const globals = program.opts<GlobalOptions>();

  try {
    const { runDashboard } = await import('./commands/dashboard.js');
    await runDashboard(globals);
  } catch {
    // Dashboard not yet implemented - placeholder
    if (globals.json) {
      outputJson({ dashboard: 'coming soon' });
    } else {
      console.log('Run `open-walnut web` to start the web GUI, or `open-walnut tools list` to see what the CLI can do.');
    }
  }
});

// A command that fails says why in one line; the stack goes to the log. A server keeps the whole error:
// what reads its output is a service log.
const SERVERS = new Set(['web', 'serve', 'mcp', 'session-server', 'host-server', 'leader']);
try {
  await program.parseAsync(process.argv);
} catch (err) {
  if (SERVERS.has(args.find((a) => !a.startsWith('-')) ?? '') || args.includes('--_child')) throw err;
  writeLogEntry({
    time: new Date().toISOString(), level: 'error', subsystem: 'cli', message: 'command failed',
    command: args.find((a) => !a.startsWith('-')), error: err instanceof Error ? err.stack ?? err.message : String(err),
  });
  console.error(`error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
