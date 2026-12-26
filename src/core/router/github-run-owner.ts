/**
 * A GitHub Actions run notice names its own owner: a run a task started for its own change carries
 * that task's id in its run title (the iOS fleet's `iOS fleet run <task id>-<time>-<pid>`, made by
 * ios-native/tests/fleet/github-run.sh), or the task tagged the run (`ci-run:<run URL>`). Walnut reads
 * the run itself and hands such a mail to that task before any router is woken for it; every other
 * run notice (a push to main, a run naming no task) goes to the router as before, which then reads
 * the run's facts (what started it, its title) in its router_context.
 *
 * Why (2026-12-16): the router handed three "Run failed: iOS fleet run - main" mails to the main CI
 * task. All three were runs one task dispatched by hand to test its own change, and their titles
 * named it; "main" in the subject is only the branch the workflow ran on.
 *
 * A run in which nothing failed is handed to nobody here: its open jobs only never got a machine (the
 * run was cancelled while they waited, or GitHub gave up looking for one), and GitHub still mails "Run
 * failed". The router decides it with that said (2026-12-26: four "Run failed: Push gate" mails in one
 * day, each for one build that got no machine, each woke a task that found nothing to do).
 */
import type { ExecFn } from '../pull-requests/providers.js';
import { awakeTimeoutSignal } from '../../lib/awake-deadline.js';
import type { RouterItem, RouterSource } from './types.js';
import { routerKey } from './store.js';

/** What a GitHub Actions run notice says about itself, read from its sender, subject and body. */
export interface GithubRunNotice {
  /** owner/name */
  repo: string;
  /** failed, cancelled, succeeded, ... (the subject's own word) */
  outcome: string;
  workflow: string;
  branch: string;
  sha: string;
  runId?: string;
  runUrl?: string;
}

/** What GitHub says about the run: who started it and its title (the workflow's run-name). */
export interface GithubRunFacts {
  runId: string;
  url: string;
  /** push, workflow_dispatch, pull_request, schedule, ... */
  event: string;
  branch: string;
  title: string;
  /** The workflow's own name, as a notice's subject gives it ('' when GitHub did not say). */
  workflow: string;
  /** The whole commit the run tested. */
  sha: string;
  /** Who started it (a person, or a bot such as the repository's own CI dispatcher). */
  actor: string;
  /** Only on an ended run in which no job failed: its jobs that never got a machine. */
  neverRan?: string;
}

export interface GithubRunOwner {
  taskId: string;
  /** How the run names it. */
  by: 'title' | 'tag';
}

const GITHUB_SENDER_RE = /^notifications@github\.com$/i;
// "[owner/name] Run failed: iOS fleet run - main (1fd97d2)"; a workflow name may hold " - ", a branch holds no space.
const RUN_SUBJECT_RE = /^\[([\w.-]+\/[\w.-]+)\]\s+Run\s+([a-z][a-z ]*?):\s+(.+)\s+-\s+(\S+)\s+\(([0-9a-f]{7,40})\)\s*$/i;
const RUN_URL_RE = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/actions\/runs\/(\d{1,20})/gi;
// Walnut's two task id forms: a UUID (plugin and imported tasks) and generateId()'s `<base36 time>-<4 hex>`.
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const SHORT_ID_RE = /\b[0-9a-z]{6,12}-[0-9a-f]{4}\b/gi;
/** Events whose run title is the starter's own words: a push's title is a commit message, a pull request's its title. */
export const TITLE_NAMES_OWNER_EVENTS: ReadonlySet<string> = new Set(['workflow_dispatch', 'repository_dispatch']);

/** The notice, when sender and subject are a GitHub Actions run's; the body adds its run id. */
export function githubRunNotice(sender: string | undefined, subject: string | undefined, body?: string): GithubRunNotice | null {
  if (!sender || !GITHUB_SENDER_RE.test(sender.trim())) return null;
  const m = RUN_SUBJECT_RE.exec((subject ?? '').trim());
  if (!m) return null;
  const [, repo, outcome, workflow, branch, sha] = m as unknown as [string, string, string, string, string, string];
  const notice: GithubRunNotice = { repo, outcome: outcome.toLowerCase(), workflow: workflow.trim(), branch, sha: sha.toLowerCase() };
  for (const url of (body ?? '').matchAll(RUN_URL_RE)) {
    if (url[1]!.toLowerCase() !== repo.toLowerCase()) continue;
    return { ...notice, runId: url[2]!, runUrl: `https://github.com/${repo}/actions/runs/${url[2]}` };
  }
  return notice;
}

/** Every string in `text` shaped like a Walnut task id, UUIDs first, each once; a UUID's own pieces are not listed again. */
export function taskIdsIn(text: string): string[] {
  const found: string[] = [];
  let rest = text;
  for (const m of text.matchAll(UUID_RE)) {
    found.push(m[0].toLowerCase());
    rest = rest.replace(m[0], ' ');
  }
  for (const m of rest.matchAll(SHORT_ID_RE)) found.push(m[0].toLowerCase());
  return [...new Set(found)];
}

// ── Reading the run from GitHub ──

const GH_TIMEOUT_MS = 8_000;
const FETCH_TIMEOUT_MS = 6_000;
const FACTS_TTL_MS = 24 * 3600_000;
const MISS_TTL_MS = 10 * 60_000;
const CACHE_MAX = 500;
const runCache = new Map<string, { facts: GithubRunFacts | null; at: number }>();
const workflowCache = new Map<string, { name: string | null; at: number }>();

export interface GithubRunReadDeps {
  exec?: ExecFn;
  fetch?: typeof fetch;
  now?: () => number;
  /** Tests: where gh is; default the pull request watch's lookup. */
  gh?: () => string;
}

function factsOf(raw: unknown, repo: string, runId: string): GithubRunFacts | null {
  if (!raw || typeof raw !== 'object') return null;
  const run = raw as Record<string, unknown>;
  if (String(run.id ?? '') !== runId || typeof run.event !== 'string') return null;
  const str = (v: unknown) => typeof v === 'string' ? v.slice(0, 500) : '';
  const login = (v: unknown) => str((v as { login?: unknown } | null)?.login);
  return {
    runId, url: `https://github.com/${repo}/actions/runs/${runId}`,
    // A run's `name` is its run-name (its title) when the workflow sets one: the workflow's own name is read apart.
    event: run.event, branch: str(run.head_branch), title: str(run.display_title), workflow: '',
    sha: str(run.head_sha).toLowerCase(), actor: login(run.triggering_actor) || login(run.actor),
  };
}

/** Asks GitHub one path, with gh when it answers, else the public API; the parsed answer or null. */
async function askGithub(path: string, deps: GithubRunReadDeps): Promise<unknown> {
  const gh = await import('../pull-requests/providers.js');
  const out = await (deps.exec ?? gh.realGhExec)((deps.gh ?? gh.ghBinary)(), ['api', path], { timeoutMs: GH_TIMEOUT_MS, env: gh.ghEnv() })
    .catch(() => null);
  if (out && out.code === 0) {
    try { return JSON.parse(out.stdout); } catch { /* the public API below */ }
  }
  try {
    const res = await (deps.fetch ?? fetch)(`https://api.github.com/${path}`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'open-walnut-router' },
      signal: awakeTimeoutSignal(FETCH_TIMEOUT_MS),
    });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

const ENDED_WELL: ReadonlySet<unknown> = new Set(['success', 'skipped', 'neutral']);

/**
 * The jobs that never got a machine, when they are all that kept an ended run from success; '' when a
 * job failed, or was cancelled once it ran (one over its time limit ends as cancelled too), or when
 * GitHub did not list every job.
 */
export function jobsNeverRan(raw: unknown): string {
  const { jobs, total_count: total } = (raw ?? {}) as { jobs?: Array<Record<string, unknown>>; total_count?: unknown };
  if (!Array.isArray(jobs) || total !== jobs.length) return '';
  const open = jobs.filter((job) => !ENDED_WELL.has(job.conclusion));
  const never = open.every((job) => job.conclusion === 'cancelled' && !job.runner_id && Array.isArray(job.steps) && !job.steps.length);
  return never ? open.map((job) => String(job.name ?? 'a job')).join(', ').slice(0, 500) : '';
}

/** The workflow's own name (the one a run notice's subject carries), kept a day; null when GitHub did not say. */
async function workflowName(repo: string, workflowId: unknown, deps: GithubRunReadDeps, now: number): Promise<string | null> {
  if (typeof workflowId !== 'number' && !(typeof workflowId === 'string' && /^\d{1,20}$/.test(workflowId))) return null;
  const key = `${repo.toLowerCase()}#${workflowId}`;
  const cached = workflowCache.get(key);
  if (cached && now - cached.at < (cached.name !== null ? FACTS_TTL_MS : MISS_TTL_MS)) return cached.name;
  const raw = await askGithub(`repos/${repo}/actions/workflows/${workflowId}`, deps) as { name?: unknown } | null;
  const name = raw && typeof raw.name === 'string' ? raw.name.slice(0, 500) : null;
  workflowCache.set(key, { name, at: now });
  while (workflowCache.size > CACHE_MAX) workflowCache.delete(workflowCache.keys().next().value!);
  return name;
}

/**
 * The run as GitHub tells it: with the gh CLI when it is installed and signed in (the person's own
 * GitHub sign-in, private repositories too), else GitHub's public API. Null when neither answers in
 * time; a miss is asked again after 10 minutes, an answer kept a day.
 */
export async function readGithubRun(repo: string, runId: string, deps: GithubRunReadDeps = {}): Promise<GithubRunFacts | null> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^\d{1,20}$/.test(runId)) return null;
  const now = (deps.now ?? Date.now)();
  const key = `${repo.toLowerCase()}#${runId}`;
  const cached = runCache.get(key);
  if (cached && now - cached.at < (cached.facts ? FACTS_TTL_MS : MISS_TTL_MS)) return cached.facts;
  // No gh (it answers missing) or signed out: the public API.
  const raw = await askGithub(`repos/${repo}/actions/runs/${runId}`, deps);
  let facts = factsOf(raw, repo, runId);
  if (facts) {
    const run = raw as { workflow_id?: unknown; status?: unknown; conclusion?: unknown };
    facts = { ...facts, workflow: await workflowName(repo, run.workflow_id, deps, now) ?? '' };
    if (run.status === 'completed' && (run.conclusion === 'failure' || run.conclusion === 'cancelled')) {
      // Every attempt's jobs: one that failed before a rerun found no machine is a failure still.
      const neverRan = jobsNeverRan(await askGithub(`repos/${repo}/actions/runs/${runId}/jobs?filter=all&per_page=100`, deps));
      // Not kept: a rerun has the same run id and may fail for real, and its own notice must read that.
      if (neverRan) { runCache.delete(key); return { ...facts, neverRan }; }
    }
  }
  runCache.set(key, { facts, at: now });
  while (runCache.size > CACHE_MAX) runCache.delete(runCache.keys().next().value!);
  return facts;
}

export function clearGithubRunCache(): void {
  runCache.clear();
  workflowCache.clear();
  noticeFacts.clear();
}

// ── The owner ──

export interface OwnerTask { id: string; org_role?: string | null }

export interface GithubRunOwnerDeps extends GithubRunReadDeps {
  /** The tasks with exactly these ids. */
  tasksByIds(ids: string[]): Promise<OwnerTask[]>;
  /** The tasks carrying this exact tag. */
  tasksTagged(tag: string): Promise<OwnerTask[]>;
}

/**
 * The run GitHub answered is the one the mail describes: its commit, workflow and branch. A mail
 * only claiming to be GitHub's (its From line is all the router sees) cannot borrow a real run's
 * owner unless it copies that run's every fact; even then its text reaches the owner framed as
 * outside data, never as authority.
 */
export function runMatchesNotice(facts: GithubRunFacts, notice: GithubRunNotice): boolean {
  return !!facts.sha && facts.sha.startsWith(notice.sha)
    // The workflow GitHub could not name is no mismatch: its commit and branch still have to agree.
    && (!facts.workflow || facts.workflow.trim().toLowerCase() === notice.workflow.toLowerCase())
    && (!facts.branch || facts.branch === notice.branch);
}

/**
 * The one task a run names (its `ci-run:` tag, or a task id in the title of a run started by hand),
 * with the run's facts. No owner when none or more than one task is named, or for a push's run.
 * A router is never an owner.
 */
export async function githubRunOwner(notice: GithubRunNotice, deps: GithubRunOwnerDeps): Promise<{ owner?: GithubRunOwner; facts?: GithubRunFacts }> {
  if (!notice.runId || !notice.runUrl) return {};
  const usable = (tasks: OwnerTask[]) => tasks.filter((task) => task.org_role !== 'router').map((task) => task.id);
  const facts = await readGithubRun(notice.repo, notice.runId, deps) ?? undefined;
  // GitHub describes another run than the mail does: nobody is named, the router decides.
  if (facts && !runMatchesNotice(facts, notice)) return {};
  const tags = [...new Set([`ci-run:${notice.runUrl}`, `ci-run:${notice.runUrl.toLowerCase()}`])];
  const tagged = new Set<string>();
  for (const tag of tags) for (const id of usable(await deps.tasksTagged(tag).catch(() => []))) tagged.add(id);
  const named = new Set<string>();
  if (facts && TITLE_NAMES_OWNER_EVENTS.has(facts.event)) {
    const ids = taskIdsIn(facts.title);
    // Exact ids only: a prefix of another task's id names nothing.
    if (ids.length) for (const id of usable(await deps.tasksByIds(ids).catch(() => []))) if (ids.includes(id.toLowerCase())) named.add(id);
  }
  const all = new Set([...tagged, ...named]);
  if (all.size !== 1) return { ...(facts ? { facts } : {}) };
  const taskId = [...all][0]!;
  return { owner: { taskId, by: named.has(taskId) ? 'title' : 'tag' }, ...(facts ? { facts } : {}) };
}

/** The reason and brief a named owner gets with the mail. */
export function githubRunRoute(notice: GithubRunNotice, owner: GithubRunOwner, facts?: GithubRunFacts): { reason: string; text: string } {
  const started = facts ? `started by ${facts.event}${facts.actor ? ` (${facts.actor.slice(0, 60)})` : ''} on ${facts.branch || notice.branch}` : `on ${notice.branch}`;
  const workflow = notice.workflow.slice(0, 80);
  const how = owner.by === 'title' && facts
    ? `its run title "${facts.title.slice(0, 160)}" names this task`
    : `this task tagged the run (ci-run:${notice.runUrl})`;
  const reason = `GitHub run ${notice.runId} of "${workflow}" (${started}): ${how}, so it is this task's own run, not a red on ${notice.branch}.`;
  // The workflow name and run title are the run's own words, quoted and cut short.
  const text = `GitHub Actions: the run ${notice.runUrl} of the workflow "${workflow}" ${notice.outcome}, ${started}, commit ${notice.sha}. `
    + `Walnut read the run on GitHub: ${how}, so it is yours. The subject's "${notice.branch}" is only the branch the workflow ran on.`;
  return { reason: reason.slice(0, 500), text };
}

// ── Facts the router reads for a notice it decides itself ──

const noticeFacts = new Map<string, GithubRunFacts>();

/**
 * Kept by the wake's pass for a run notice it did not hand on, so router_context can show it. In
 * memory only: after a restart an item shows its facts again once the next wake's pass looked.
 */
export function rememberRunFacts(source: RouterSource, facts: GithubRunFacts): void {
  noticeFacts.set(routerKey(source), facts);
  while (noticeFacts.size > CACHE_MAX) noticeFacts.delete(noticeFacts.keys().next().value!);
}

/** The run's facts for router_context, with what they mean; undefined for any other item. */
export function runFactsForContext(item: Pick<RouterItem, 'source'>): Record<string, string> | undefined {
  const facts = noticeFacts.get(routerKey(item.source));
  if (!facts) return undefined;
  // Its rule stands in runRule, and it may well name a task: the note below would be false.
  if (facts.neverRan) return { ...facts };
  // Facts only, no verdict: a repository's own CI may be dispatched by a bot (workflow_dispatch) and still be the branch's red.
  return {
    ...facts,
    note: 'What GitHub says about this run. Walnut found no single task it names (no ci-run tag, no task id in the title of a run started by hand); the subject\'s branch is where the workflow ran.',
  };
}

/**
 * What the router does with a run in which nothing failed. Walnut's own fixed words, so router_context
 * carries them outside the outside-data envelope (context-frame.ts); the job names stay inside, in githubRun.
 */
export const NEVER_RAN_RULE = 'No job of this GitHub run failed: the jobs in githubRun.neverRan never got a machine (the run was cancelled while they waited, or GitHub gave up looking for one). '
  + 'Nothing was tested there, so there is nothing to fix; a task woken for it only reads that and stops, and a task that started the run itself watches it already. '
  + 'So, before any search and whatever task its title names, this is an automated notice with nothing in it: not_routed. '
  + 'Only when somebody waits for what those jobs make, such as a release or a deploy, hand it to the task that has to start them again, and say so.';

export function runRuleForContext(item: Pick<RouterItem, 'source'>): string | undefined {
  return noticeFacts.get(routerKey(item.source))?.neverRan ? NEVER_RAN_RULE : undefined;
}
