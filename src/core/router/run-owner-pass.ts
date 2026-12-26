/**
 * The wake's first step (wake.ts): each pending item that names its own owner goes to that task
 * before the router is woken, decided by its area's router (the ledger row says it was the run's
 * own title or tag). Today one kind names its owner: a GitHub Actions run notice
 * (github-run-owner.ts). A run notice nobody has to see (every job that did not pass was only
 * cancelled, or its task waited for the run and read its result) is left in the mailbox here, so it
 * starts no turn, the router's own included. Anything it cannot settle in time stays pending for the router.
 */
import type { RouterItem, RouterSource } from './types.js';
import { routerKey } from './store.js';
import {
  githubRunNotice, githubRunOwner, githubRunRoute, rememberRunFacts, whyRunNeedsNobody,
  type GithubRunOwnerDeps, type OwnerTask,
} from './github-run-owner.js';
import type { RouteItemInput, RouteItemResult } from './service.js';
import type { RouterItemContent } from './source-registry.js';
import { setAwakeTimeout } from '../../lib/awake-deadline.js';
import { log } from '../../logging/index.js';

/** How long one wake spends on it: the rest go to the router as before. */
export const RUN_OWNER_PASS_BUDGET_MS = 30_000;
/** The longest one body read may take; a body still missing is read again next wake. */
export const RUN_OWNER_READ_MS = 8_000;
/** Wakes a run notice with no run link in its body is looked at before it is left to the router alone. */
export const RUN_OWNER_TRIES = 3;

export interface RunOwnerPassDeps extends Partial<GithubRunOwnerDeps> {
  resolve?: (source: RouterSource) => Promise<RouterItem>;
  /** The delivery's read (a body the cache lacks is fetched first). */
  read?: (source: RouterSource) => Promise<RouterItemContent>;
  route?: (input: RouteItemInput) => Promise<RouteItemResult>;
  now?: () => number;
  /** Tests: the body read's deadline; default RUN_OWNER_READ_MS. */
  readMs?: number;
}

/** Sources settled as naming no owner (not a run notice, or a run naming no one): never looked at again. */
const looked = new Set<string>();
const LOOKED_MAX = 5000;
/** Run notices whose body gave no run link yet, by how many wakes looked. */
const tries = new Map<string, number>();

function remember(key: string): void {
  tries.delete(key);
  looked.add(key);
  if (looked.size > LOOKED_MAX) looked.delete(looked.values().next().value!);
}

function tried(key: string): void {
  const n = (tries.get(key) ?? 0) + 1;
  if (n >= RUN_OWNER_TRIES) { remember(key); return; }
  tries.set(key, n);
  if (tries.size > LOOKED_MAX) tries.delete(tries.keys().next().value!);
}

export function clearRunOwnerPass(): void { looked.clear(); tries.clear(); }

/** `work`, or undefined once `ms` passed (the work itself goes on unobserved; its source has its own deadline). */
async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: { clear(): void } | undefined;
  try {
    return await Promise.race([work.catch(() => undefined), new Promise<undefined>((resolve) => { timer = setAwakeTimeout(() => resolve(undefined), Math.max(0, ms)); })]);
  } finally { timer?.clear(); }
}

async function defaultTasks(query: { ids?: string[]; tagsAny?: string[] }): Promise<OwnerTask[]> {
  const { queryTasksSlim } = await import('../task-manager.js');
  return (await queryTasksSlim(query)).map((task) => ({ id: task.id, org_role: task.org_role }));
}

function bodyText(content: RouterItemContent | undefined): string {
  if (!content?.body) return '';
  return content.body.text ?? content.body.html ?? '';
}

/** Settles the items among `sources` that name their owner or need nobody; returns how many it settled. */
export async function routeNamedOwners(areaId: string, routerTaskId: string, sources: readonly RouterSource[], deps: RunOwnerPassDeps = {}): Promise<number> {
  const now = deps.now ?? Date.now;
  const until = now() + RUN_OWNER_PASS_BUDGET_MS;
  const registry = await import('./source-registry.js');
  const resolve = deps.resolve ?? registry.resolveRouterItem;
  const read = deps.read ?? registry.readRouterItemForDelivery;
  const ownerDeps: GithubRunOwnerDeps = {
    ...deps,
    tasksByIds: deps.tasksByIds ?? ((ids) => defaultTasks({ ids })),
    tasksTagged: deps.tasksTagged ?? ((tag) => defaultTasks({ tagsAny: [tag] })),
  };
  let routed = 0;
  for (const source of sources) {
    if (now() > until) break;
    const key = `${areaId}\u0000${routerKey(source)}`;
    if (looked.has(key)) continue;
    let item: RouterItem;
    try { item = await resolve(source); } catch { continue; }
    if (!githubRunNotice(item.sender, item.subject)) { remember(key); continue; }
    const content = await within(read(source), Math.min(deps.readMs ?? RUN_OWNER_READ_MS, until - now()));
    const notice = githubRunNotice(item.sender, item.subject, bodyText(content) || item.preview);
    // No body yet, or no run link in it: read again on the next wakes, a few times.
    if (!notice?.runId) { tried(key); continue; }
    const found = await githubRunOwner(notice, ownerDeps).catch(() => ({ owner: undefined, facts: undefined }));
    if (found.facts) rememberRunFacts(source, found.facts);
    const route = deps.route ?? (await import('./service.js')).routeItem;
    const nobody = await whyRunNeedsNobody(notice, found, ownerDeps).catch(() => undefined);
    if (nobody) {
      try {
        const result = await route({ source, reason: nobody, byTaskId: routerTaskId, notRouted: true, keepInMail: true });
        if (result.fresh) routed += 1;
        log.task.info('router: a GitHub run notice needs nobody; left in the mailbox', { areaId, message: source.message, runId: notice.runId, reason: nobody.slice(0, 200) });
      } catch { /* refused: the router decides it as before */ }
      remember(key);
      continue;
    }
    if (!found.owner) {
      // Said once per item, so a run notice the router decided alone can be told apart from one GitHub never answered.
      log.task.info('router: a GitHub run notice names no owner here; its router decides it', {
        areaId, message: source.message, runId: notice.runId, answered: !!found.facts,
        ...(found.facts ? { event: found.facts.event, workflow: found.facts.workflow, title: found.facts.title.slice(0, 120) } : {}),
      });
      // GitHub did not answer: asked again next wake (its miss is cached for 10 minutes).
      if (found.facts) remember(key);
      continue;
    }
    const { reason, text } = githubRunRoute(notice, found.owner, found.facts);
    try {
      const result = await route({ source, taskId: found.owner.taskId, reason, text, byTaskId: routerTaskId });
      remember(key);
      if (result.fresh) routed += 1;
    } catch {
      // Refused (the router paused, the area changed): the router decides it as before.
      remember(key);
    }
  }
  return routed;
}
