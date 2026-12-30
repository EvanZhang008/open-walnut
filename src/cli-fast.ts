/**
 * cli-fast — the slim entry every DATA command runs through.
 *
 * One interface, one rule (design decision 2026-08-20): a command that just
 * asks the local server for data — `tools`, `add`, `tasks`, `done`, `recall`,
 * `projects`, `sessions`, `start` — is one HTTP request (~10ms) and must not
 * pay the full bundle's ~0.5s boot (tsup builds dist/cli.js as one unsplit
 * 6.3MB file that eagerly loads express/sharp/openai/aws-sdk). This entry's
 * static graph is the op registry (zod) + fetch + chalk (~55KB, ~0.1s), and it
 * serves humans and agents alike — there is no separate "agent path".
 *
 * Process-owning or interactive commands (web, mcp, chat, sync, backup, logs,
 * device, lists, subtask, session-server) stay on the full entry: they run for
 * seconds-to-forever, so boot cost is irrelevant there.
 *
 * bin/open-walnut.js routes here by SUBCOMMAND NAME (LITE_COMMANDS below and a
 * mirror list in the bin shim — keep them in sync). Unknown/absent subcommands
 * also fall through to the full CLI so commander can print help / guess hints.
 *
 * Keep this file's imports SLIM. Adding a static import that transitively
 * reaches the web server graph silently re-inflates every call — if you need
 * something heavy, it belongs in the full CLI, not here. WALNUT_CLI_DIRECT=1
 * is also full-CLI-only (the bin shim routes it there): the direct runners
 * drag in core/task-manager, which is exactly what this bundle must not hold.
 */

// First: refuses Node before any other module loads (src/lib/entry-runtime.ts).
import './lib/entry-runtime.js';
import './lib/entry-home.js';
import { formatBuildVersion, getBuildInfo } from './lib/build-info.js';
import { DATA_COMMANDS, parseCommandArgs, usageLine } from './lib/command-flags.js';
import { unknownOption } from './ops/arg-hints.js';
import { cliCallerFromEnv, setProcessCaller } from './lib/caller-name.js';
import { markPracticeRun } from './lib/practice-run.js';

/** Data subcommands served by this entry. Mirrored in bin/open-walnut.js. */
export const LITE_COMMANDS = new Set([
  'tools', 'add', 'tasks', 'done', 'recall', 'projects', 'sessions', 'start',
  'guide', 'peers', 'trigger-check',
]);

const argv = process.argv.slice(2);

// --version / -V: the version plus the commit and date this dist was built from
// (`0.4.5 (3942cf7, 2026-09-24)`), same line the full CLI prints.
if (argv.includes('--version') || argv.includes('-V')) {
  console.log(formatBuildVersion(getBuildInfo()));
  process.exit(0);
}

// Global flags the full CLI accepts before the subcommand; the data commands
// only care about --json.
const json = argv.includes('--json');
const rest = argv.filter((a) => a !== '--json');
const sub = rest.find((a) => !a.startsWith('-'));
const subIdx = sub === undefined ? -1 : rest.indexOf(sub);
const args = subIdx === -1 ? [] : rest.slice(subIdx + 1);
const globals = { json };

// Every request this process sends says it is the CLI (or the hook or check that runs it: lib/caller-name.ts).
const named = cliCallerFromEnv();
setProcessCaller(sub === 'trigger-check' ? 'trigger-check' : named.kind, sub === 'trigger-check' ? { ...(named.task ? { task: named.task } : {}) } : named);

/** This command's own words (src/lib/command-flags.ts); an option it does not have ends here, exit 1. */
function parse(command: keyof typeof DATA_COMMANDS): { args: string[]; value: (long: string) => string | undefined } {
  const spec = DATA_COMMANDS[command];
  if (args.includes('--help') || args.includes('-h')) {
    console.log(usageLine(command, spec));
    process.exit(0);
  }
  const parsed = parseCommandArgs(args, spec);
  if (!parsed.ok) usageError(`${parsed.message}\n${usageLine(command, spec)}`);
  return parsed;
}

/** Missing-argument error in commander's voice, exit 1. */
function usageError(message: string): never {
  console.error(`error: ${message}`);
  process.exit(1);
}

// The program is one async function, not top-level await: dist/cli-fast.js is
// CommonJS so bun can load it from bytecode (scripts/build-cli-fast.mjs), and a
// CommonJS module cannot await at its top level. tests/scripts/cli-fast-build-ratchet.test.ts
// keeps it that way.
async function main(): Promise<void> {
  // An option before the command name belongs to no command here (--json is taken off above).
  if (subIdx > 0) usageError(unknownOption(rest[0], ['--json', '--version', '--help']));
  // A practice session's calls say so (lib/practice-run.ts), before any of them is made.
  if (sub && LITE_COMMANDS.has(sub)) await markPracticeRun();
  switch (sub) {
    case 'tools': {
      const { runTools } = await import('./commands/tools.js');
      await runTools(args, globals);
      break;
    }
    case 'guide': {
      parse('guide');
      const { runGuide } = await import('./commands/guide.js');
      await runGuide(globals);
      break;
    }
    case 'peers': {
      // Peer messaging always rides the agent gateway (attribution, throttling,
      // refusal semantics live daemon-side) — same code the remote shim runs.
      // --json must sit between the subcommand and the target (send treats
      // anything after the target as message text).
      const { runWalnutCli } = await import('./providers/wn-cli.js');
      const argv = args.length > 0 && json
        ? ['peers', args[0], '--json', ...args.slice(1)]
        : ['peers', ...args];
      process.exit(await runWalnutCli(argv));
      break;
    }
    case 'add': {
      const { args: [title], value } = parse('add');
      if (!title) usageError("missing required argument 'title'");
      const { runAdd } = await import('./commands/add.js');
      await runAdd(title, {
        priority: value('--priority') ?? 'none',
        list: value('--list'),
        project: value('--project'),
        due: value('--due'),
      }, globals);
      break;
    }
    case 'tasks': {
      const { value } = parse('tasks');
      const { runTasks } = await import('./commands/tasks.js');
      await runTasks({
        status: value('--status'),
        project: value('--project'),
      }, globals);
      break;
    }
    case 'done': {
      const { args: [id] } = parse('done');
      if (!id) usageError("missing required argument 'id'");
      const { runDone } = await import('./commands/done.js');
      await runDone(id, globals);
      break;
    }
    case 'recall': {
      const { args: [query] } = parse('recall');
      if (!query) usageError("missing required argument 'query'");
      const { runRecall } = await import('./commands/recall.js');
      await runRecall(query, globals);
      break;
    }
    case 'trigger-check': {
      const [template, params] = args;
      if (!template) usageError("missing required argument 'template'");
      if (template.startsWith('-')) usageError(`${unknownOption(template, ['--json'])}\nusage: walnut trigger-check <template> ['{params}']`);
      const { runTriggerCheck } = await import('./commands/trigger-check.js');
      await runTriggerCheck(template, params);
      break;
    }
    case 'projects': {
      parse('projects');
      const { runProjects } = await import('./commands/projects.js');
      await runProjects(globals);
      break;
    }
    case 'sessions': {
      parse('sessions');
      const { runSessions } = await import('./commands/sessions.js');
      await runSessions(globals);
      break;
    }
    case 'start': {
      const { args: [taskId], value } = parse('start');
      if (!taskId) usageError("missing required argument 'task_id'");
      const { runStart } = await import('./commands/start.js');
      await runStart(taskId, {
        message: value('--message'),
      }, globals);
      break;
    }
    default: {
      // Shouldn't happen (the bin shim routes only LITE_COMMANDS here), but a
      // graceful fallback to the full CLI beats a dead end. The import path goes
      // through a variable ON PURPOSE: a literal './cli.js' gets inlined by the
      // bundler and balloons this bundle right back to 6.3MB.
      const fullEntry = './cli.js';
      await import(/* @vite-ignore */ fullEntry);
    }
  }
}

// The import no longer waits for the program, so its failure is answered here
// the way bin/open-walnut.js answered a failed import: loud, exit 70, never 0.
main().catch((err: unknown) => {
  process.stderr.write(`walnut: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(70);
});
