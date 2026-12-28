/**
 * Test runs on the user's own Walnut stay off the user's board.
 *
 * 2026-10-27: an acceptance run for the Org chart's "+ New VP / + New project" made 9 tasks
 * and 6 projects on the live server; they sat on the user's board and Org page while it ran,
 * and its cleanup left 3 session records with no task. The rule to test on `dev:ephemeral`
 * lived only in prompts. Now a request that says it is a test run (header `x-walnut-test-run`)
 * makes test objects on a real install:
 *
 * - a task it creates is kept off every general surface the way a plugin's own task is
 *   (`plugin_only` = TEST_RUN_OWNER: board, task lists, Org and its counts, search, the
 *   Brief, the phone), born local (never synced) and unpinned; a subtask of a test task is
 *   one too, whoever files it;
 * - a project it creates carries `metadata.test_run` and is left out of every project list;
 * - the sweep (test-run-sweep.ts) deletes both, with the tasks' sessions, once idle.
 *
 * Who says so: the web app under browser automation (`navigator.webdriver`, so every
 * Playwright run marks itself), a page opened with `?walnut-test-run=<label>`, the `walnut`
 * CLI with `WALNUT_TEST_RUN=<label>` in its env, the iOS app in the Simulator or under
 * XCTest, a UI test or a Maestro flow (ios-native/Shared/TestRunMark.swift), or any client sending the header. The test
 * window itself still sees test objects (the server hands them to it unmarked), so a UI
 * check can find what it made.
 *
 * On a real install a test run only reads, unless its label says it means that Walnut
 * (`production:<label>`): every other write of it is refused at the doors a request comes in by
 * (web/middleware/test-run.ts, web/ws/handler.ts, and on the companion a host's relayed call,
 * leader/backup-gateway.ts), so a new route needs no guard of its own. A host keeps nothing of a
 * `production:` one either while the leader is away: its journal has no label, so the write goes to the
 * companion that leads, or is refused (daemon-standalone.ts, replica/dispatch.ts, replica/ws-writes.ts). Why
 * (2026-12-27): two batches of test calls reached the user's Walnut in a day, 1,324 clips to his
 * speech engine and 49 thread_create calls of a practice session (lib/practice-run.ts), each
 * from a script whose author never meant it to go there.
 *
 * Throwaway servers (an ephemeral child, the test runner, a data home in a temp or task dir)
 * ignore the marker: everything there is a test object already, and their own tests must
 * see what they create. `WALNUT_TEST_RUN_MARK=1` turns it on there (this feature's tests),
 * `=0` off anywhere.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { PRACTICE_LABEL } from '../lib/practice-run.js';
import { parseTestRunLabel } from '../lib/test-run-label.js';

export { parseTestRunLabel };

export const TEST_RUN_HEADER = 'x-walnut-test-run';
/** The `plugin_only` owner of a test task. Never a plugin id: those start with [a-z0-9]. */
export const TEST_RUN_OWNER = '@test-run';
/** The key a test project carries in its registry metadata. */
export const TEST_RUN_PROJECT_KEY = 'test_run';

/** A test run's scope: its label, and whether the request it came from is still open. */
interface TestRunScope { label: string; live: () => boolean }

const ambient = new AsyncLocalStorage<TestRunScope>();

/** The header a command puts on a request it sends itself: `WALNUT_TEST_RUN=<label>` in its environment, or nothing. */
export function ownTestRunHeader(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const label = parseTestRunLabel(env.WALNUT_TEST_RUN);
  return label ? { [TEST_RUN_HEADER]: label } : {};
}

/** What a label opens with when its check means the user's own Walnut. */
export const ON_PRODUCTION = 'production:';

/** The same label, saying so. */
export function onProduction(label: string): string {
  return label.startsWith(ON_PRODUCTION) ? label : `${ON_PRODUCTION}${label}`.slice(0, 60);
}

/** Whether a test run may write on the user's own Walnut: its label says it means to. */
export function meansProduction(label: string): boolean {
  return label.startsWith(ON_PRODUCTION) && label.trim().length > ON_PRODUCTION.length;
}

export const TEST_RUN_CODE = 'test_run';

/** Why a test run's write was refused, and what to do instead: read by the script's author or its agent. */
export function heldOffMessage(label: string): string {
  const why = label.startsWith(PRACTICE_LABEL)
    ? 'This call comes from a Claude Code run inside a Walnut session with that session taken out of its environment, so it reads as a practice run'
    : `This call says it is a test run ("${label}")`;
  return `${why}, and this is the user's own Walnut: nothing was done. Run it against a throwaway Walnut (bun run dev:ephemeral). `
    + `Only a check that must write here says so in its label: ${ON_PRODUCTION}<label>, in the ${TEST_RUN_HEADER} header or as WALNUT_TEST_RUN for the walnut command.`;
}

/**
 * Whether this server refuses such writes: the user's own install. `WALNUT_TEST_RUN_MARK=1` alone (the
 * tests of what a test run makes) does not turn it on; `WALNUT_TEST_RUN_GUARD=1` does.
 */
export async function testRunsHeldOff(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  if (env.WALNUT_TEST_RUN_GUARD === '1') return true;
  return env.WALNUT_TEST_RUN_MARK === undefined && await isRealInstall(env);
}

let markingCache: boolean | undefined;

/**
 * Whether this server is the user's own install, not a throwaway one (an ephemeral child, the
 * test runner, a data home in a temp or task dir, a fake HOME): the semantic lane's "is this a
 * real install" test, without its own opt-in flag. Decided once per process. Shared with the
 * automated-client rule (sessions/automated-client.ts).
 */
export async function isRealInstall(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  if (markingCache !== undefined) return markingCache;
  const [{ semanticLaneDecision }, { IS_EPHEMERAL, WALNUT_HOME }] = await Promise.all([
    import('./search/semantic-default.js'),
    import('../constants.js'),
  ]);
  const decision = semanticLaneDecision({
    env: { ...env, WALNUT_SEARCH_V2_SEMANTIC: undefined },
    isEphemeral: IS_EPHEMERAL,
    walnutHome: WALNUT_HOME,
  });
  markingCache = decision.reason === 'default';
  return markingCache;
}

let lastMarking: boolean | undefined;

/** Whether this server turns test-run requests into test objects (see the file comment). */
export async function testRunMarkingEnabled(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  const flag = env.WALNUT_TEST_RUN_MARK;
  const on = flag === '1' ? true : flag === '0' ? false : await isRealInstall(env);
  if (env === process.env) lastMarking = on;
  return on;
}

/**
 * testRunMarkingEnabled's last answer for this process, for a reader that cannot wait
 * (host-server/alone-api.ts); unasked, true, as automated-client.ts automatedClientIsAgentNow.
 */
export function testRunMarkingNow(): boolean {
  return lastMarking ?? true;
}

/**
 * Run `fn` as part of the test run `label` (no-op scope when label is undefined). `live` says
 * whether the request is still open: a timer or a scheduler armed inside the request inherits
 * the scope, and must not stamp the real work it does after the answer went out (a routine's
 * fire, a sync pull), or the sweep would delete it.
 */
export function withTestRun<T>(label: string | undefined, fn: () => T, live: () => boolean = () => true): T {
  return label ? ambient.run({ label, live }, fn) : fn();
}

/** The test run the current request belongs to, while that request is open. */
export function ambientTestRun(): string | undefined {
  const scope = ambient.getStore();
  return scope && scope.live() ? scope.label : undefined;
}

export function isTestRunTask(task: { plugin_only?: string } | null | undefined): boolean {
  return task?.plugin_only === TEST_RUN_OWNER;
}

/**
 * Run `fn` for `task` as it is replayed here: what it makes beside a test task (its new project) is a test
 * object too, as when the call ran here. The records that bring a task from another machine carry no label.
 */
export function asItsTestRun<T>(task: { plugin_only?: string } | null | undefined, fn: () => T): T {
  return withTestRun(isTestRunTask(task) ? 'replayed' : undefined, fn);
}

export function isTestRunProject(record: { metadata?: Record<string, unknown> } | null | undefined): boolean {
  const mark = record?.metadata?.[TEST_RUN_PROJECT_KEY];
  return mark !== undefined && mark !== null && mark !== false;
}

/** The metadata a project made by test run `label` is born with. */
export function testRunProjectMetadata(label: string): Record<string, unknown> {
  return { [TEST_RUN_PROJECT_KEY]: { label, at: new Date().toISOString() } };
}

/**
 * The registry rows a list may show: a test project is left out, except to a test run's own
 * request and while `inUse` says real work lives in it (a task the user filed there later).
 */
export function listedProjects<R extends { metadata?: Record<string, unknown> }>(
  projects: Record<string, R>,
  inUse: (name: string) => boolean = () => false,
): Record<string, R> {
  if (ambientTestRun() !== undefined) return projects;
  return Object.fromEntries(
    Object.entries(projects).filter(([name, rec]) => !isTestRunProject(rec) || inUse(name)),
  );
}

/**
 * What a test window is served instead of a test task: the same task without the marker,
 * so its own filters treat it as ordinary work. Every other task passes through.
 */
export function unmarkForTestViewer<T extends { plugin_only?: string }>(task: T): T {
  if (!isTestRunTask(task)) return task;
  const { plugin_only: _owner, ...rest } = task;
  return rest as T;
}

/**
 * The tasks a phone's list shows: never a plugin's own task, a test task only to a test run's
 * own request, unmarked (2026-11-09: the phone app under automation marks its requests, and must
 * find the test task it is driving, as a test window does).
 */
export function phoneListedTasks<T extends { plugin_only?: string }>(
  tasks: readonly T[], testViewer: boolean = ambientTestRun() !== undefined,
): T[] {
  return (testViewer ? tasks.map(unmarkForTestViewer) : tasks).filter((t) => !t.plugin_only);
}

export function resetTestRunForTesting(): void {
  markingCache = undefined;
}
