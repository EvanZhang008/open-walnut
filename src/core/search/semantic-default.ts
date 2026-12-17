/**
 * Whether this server loads the embedding model (the semantic search lane).
 *
 * The model is the largest thing a Walnut server holds: one worker lane of the
 * default model measured +2.2 GB of footprint (2026-10-02), and on a fresh data
 * home the first use also downloads it (614 MB). That is right for the user's
 * own server and wrong for every throwaway one an agent or a test starts: a
 * `dev:ephemeral` server rebuilds its index from the copied data (SQLite files
 * are not copied), so it re-embedded the whole corpus and loaded the model next
 * to the production server on the same Mac, which is exactly the memory the
 * production server's freezes were short of.
 *
 * So the lane is on by default only for a real install. An isolated server
 * (the test runner, an `--_ephemeral-child`, any server whose data home sits in
 * a temp directory or a Walnut task directory, or one started with a HOME that
 * is not the account's own) keeps keyword search and skips the model unless
 * asked: WALNUT_SEARCH_V2_SEMANTIC=1 opts in, =0 opts out anywhere. The STT
 * auto-setup reads the same decision (src/core/stt/auto-setup.ts).
 *
 * Task dirs and a fake HOME since 2026-10-26: git work moved out of /tmp into
 * task directories, so throwaway servers stopped looking like temp homes, and
 * one started with HOME inside a slice clone downloaded a 2.3 GB speech model
 * into that fake HOME.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { taskDirRoot } from '../../lib/task-dir.js';
import { accountInfo, knownAccount, primeAccount } from '../../lib/account.js';
import { execFile } from '../../lib/spawn-off-thread.js';

// The account's home is read ahead, off the thread, as this module loads with the server: the
// first daemon connect asks semanticLaneDecision, and its lookup was a synchronous child there.
// Its `id -P` / getent starts off the event loop (the module's default is node's own, for the process manager).
void primeAccount({ execFile: execFile as never }).catch(() => null);

export type SemanticLaneReason = 'opt-in' | 'opt-out' | 'test-runner' | 'ephemeral' | 'temp-home' | 'task-dir' | 'fake-home' | 'default';

export interface SemanticLaneDecision {
  on: boolean;
  reason: SemanticLaneReason;
}

export interface SemanticLaneInputs {
  env: NodeJS.ProcessEnv;
  /** This process is an `--_ephemeral-child` (src/constants.ts IS_EPHEMERAL). */
  isEphemeral: boolean;
  /** The data home this server runs on (WALNUT_HOME). */
  walnutHome: string;
  /** Temp roots; a data home inside one is a throwaway server. */
  tmpRoots?: string[];
  /** Walnut task-dir roots; a data home inside one is a throwaway server. Default: from env and the account home. */
  taskDirRoots?: string[];
  /** The account's own home (os.userInfo), against which env.HOME is compared. */
  accountHome?: string;
}

// realpath answers are memoized: the decision is read on status requests, and
// the paths it resolves (the data home, the temp roots) are fixed per process.
const realpaths = new Map<string, string>();
function realpathOnce(p: string): string {
  let r = realpaths.get(p);
  if (r === undefined) {
    try { r = fs.realpathSync(p); } catch { r = p; /* absent (yet) */ }
    realpaths.set(p, r);
  }
  return r;
}

/** The OS temp dir and /tmp, each also through its realpath (macOS /tmp is /private/tmp). */
export function defaultTmpRoots(): string[] {
  const roots = new Set<string>();
  for (const r of [os.tmpdir(), '/tmp']) {
    roots.add(path.resolve(r));
    roots.add(realpathOnce(r));
  }
  return [...roots];
}

/** The answer when the entry was not known yet: looked up once, then kept (as before the read ahead). */
let fallbackHome: string | null | undefined;
/**
 * The account's home from the user database, never from $HOME. Bun's
 * os.userInfo().homedir returns $HOME (Node reads the passwd entry), so in the
 * Bun-built release a fake HOME looked like the account's own and the voice
 * model was downloaded into it (2026-10-27, release rehearsal). The entry is
 * lib/account.ts's, read ahead at load (primeAccount); asked before that read
 * finished, it is looked up once and that answer kept until the entry is known:
 * accountInfo() retries a lookup that could not run every 30 s with a spawnSync
 * of up to 5 s, which on the server's thread would freeze every route each time.
 */
function accountHomeDir(): string | null {
  const known = knownAccount();
  if (known) return known.homedir;
  if (fallbackHome !== undefined) return fallbackHome;
  let home: string | null = null;
  try { home = accountInfo().homedir; } catch { /* no entry, or the lookup could not run */ }
  if (!home) { try { home = os.userInfo().homedir || null; } catch { home = null; } }
  fallbackHome = home;
  return home;
}

/** Tests only: forget the kept answer. */
export function resetAccountHomeForTest(): void { fallbackHome = undefined; }

/** The task-dir root for this env and for the account home, plus this session's own task dir. */
export function defaultTaskDirRoots(env: NodeJS.ProcessEnv, accountHome: string | null): string[] {
  const roots = new Set<string>();
  if (accountHome) roots.add(taskDirRoot(env, accountHome));
  if (env.WALNUT_TASK_DIR && path.isAbsolute(env.WALNUT_TASK_DIR)) roots.add(path.resolve(env.WALNUT_TASK_DIR));
  return [...roots];
}

function inside(child: string, root: string): boolean {
  const rel = path.relative(root, child);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

export function semanticLaneDecision(inputs: SemanticLaneInputs): SemanticLaneDecision {
  const flag = inputs.env.WALNUT_SEARCH_V2_SEMANTIC;
  if (flag === '1') return { on: true, reason: 'opt-in' };
  if (flag === '0') return { on: false, reason: 'opt-out' };
  if (inputs.env.VITEST || inputs.env.VITEST_WORKER_ID || inputs.env.NODE_ENV === 'test') {
    return { on: false, reason: 'test-runner' };
  }
  if (inputs.isEphemeral) return { on: false, reason: 'ephemeral' };
  const home = path.resolve(inputs.walnutHome);
  const real = realpathOnce(home);
  for (const root of inputs.tmpRoots ?? defaultTmpRoots()) {
    if (inside(home, root) || inside(real, root)) return { on: false, reason: 'temp-home' };
  }
  const accountHome = inputs.accountHome ?? accountHomeDir();
  for (const root of inputs.taskDirRoots ?? defaultTaskDirRoots(inputs.env, accountHome)) {
    const r = path.resolve(root);
    if (inside(home, r) || inside(real, r) || inside(real, realpathOnce(r))) return { on: false, reason: 'task-dir' };
  }
  const envHome = inputs.env.HOME;
  if (envHome && accountHome && realpathOnce(path.resolve(envHome)) !== realpathOnce(path.resolve(accountHome))) {
    return { on: false, reason: 'fake-home' };
  }
  return { on: true, reason: 'default' };
}

/**
 * Is this server the user's real Walnut, not a test run, an ephemeral child or a throwaway data
 * home (a temp or task dir, a fake HOME)? The semantic lane's own test without its switch: the one
 * answer every "only on the real install" check asks (a letter to the user, fleet secrets, the
 * vault's place, the companion link, the Mac's alerts).
 */
export async function isRealInstall(): Promise<boolean> {
  const { IS_EPHEMERAL, WALNUT_HOME } = await import('../../constants.js');
  return semanticLaneDecision({ env: { ...process.env, WALNUT_SEARCH_V2_SEMANTIC: undefined }, isEphemeral: IS_EPHEMERAL, walnutHome: WALNUT_HOME }).on;
}
