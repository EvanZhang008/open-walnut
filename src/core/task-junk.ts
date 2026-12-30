/**
 * Junk / test-task detection — the single source of truth for "this task is
 * test debris, keep it out of ranked surfaces".
 *
 * Used by BOTH the search index (the task serializer skips junk at insert time
 * and the sweep removes already-indexed junk) and the recent-task ledger
 * (task-ledger.ts). Evidence for why this exists: test projects kept
 * outranking real tasks in task_search (on "which task did
 * X" queries).
 *
 * A task's own words never make it junk: a real task can be named "fix the
 * deploy smoke test". A task a test run made carries its stamp
 * (`plugin_only`, test-run.ts), which the index and the ledger leave out.
 */
import { isInboxProject } from './inbox-project.js';
import type { Task } from './types.js';

/** Exact junk project names that don't match the structural patterns. */
const JUNK_PROJECT_EXACT = new Set(['vc', 'vp', 'personal2', 'e2e-test']);

/**
 * A project is junk when it's test/verify debris:
 *  - `__`-prefixed (E2E fixtures: __TestCat, __dragtest__)
 *  - contains the word "test" or "verify" as a token or CamelCase segment
 *    (Test, Test2, TestCat, Test Category, VerifyCat, UITest-Claude, TestLocal,
 *     GroupTestCat, E2E-Test, `test`)
 *  - an explicit denylist for the rest (VC, VP, Personal2)
 */
export function isJunkProject(project: string | undefined | null): boolean {
  if (isInboxProject(project)) return false; // Inbox is not junk
  const p = project!.trim();
  if (p.startsWith('__')) return true;
  const lower = p.toLowerCase();
  if (JUNK_PROJECT_EXACT.has(lower)) return true;
  // Word/segment match: "test"/"verify" bounded by non-letters OR a case
  // transition (CamelCase). Lowercasing first would merge "UITest" into
  // "uitest" and hide the boundary, so test the raw string.
  return /(^|[^a-zA-Z])(test|verify)/i.test(p) || /(Test|Verify)/.test(p);
}

/** Task-level junk check for ranked surfaces (search index, ledger base). */
export function isJunkTask(task: Pick<Task, 'project'>): boolean {
  return isJunkProject(task.project);
}

/**
 * Tag stamped on the task and session the AI-search flow creates for a query.
 *
 * It lives HERE, in the leaf module that owns "keep this out of ranked
 * surfaces", rather than in the feature that writes it: task-junk.ts imports
 * only ./types.js, while the writing side pulls in the event bus and the search
 * agent, so the dependency has to point this way.
 */
export const SEARCH_ASK_TAG = 'walnut:ai-search-ask';

/**
 * A task (or the session adopted for it) that EXISTS ONLY BECAUSE someone ran a
 * search. Indexing these makes the search feature poison its own results: the
 * row is titled with the user's exact query, so it scores a perfect hit on the
 * highest-weighted field for the very query that created it. Observed taking 3
 * of 8 result slots on one query.
 *
 * Keyed on the tag, not the project: the project name is user-visible and
 * renameable, and `source` is plain 'local' like any other local task.
 */
export function isSearchArtifact(task: Pick<Task, 'tags'>): boolean {
  return task.tags?.includes(SEARCH_ASK_TAG) ?? false;
}
