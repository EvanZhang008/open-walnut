/**
 * Whose work a Brief is about. Its own file, with nothing of the status rules in it: the task tree
 * (task-tree-index.ts) reads it, and user-status.ts reads that tree through same-ask.ts, so with it
 * there the two were in one import cycle (tests/core/dynamic-import-cycle-ratchet.test.ts).
 */
import { ledProjectKeys, projectKey } from './inbox-project.js';
import type { OrgRole } from './types.js';

/** The fields the Brief's team is read from. */
export interface BriefTask {
  id: string;
  title: string;
  phase: string;
  project?: string;
  parent_task_id?: string;
  org_role?: string;
  org_leads?: readonly string[];
  /** Kept to a plugin's own view (Task.plugin_only): never part of a team. */
  plugin_only?: string;
  phase_changed_at?: string;
}

/**
 * Whether a task of each org role is its project lead's team. A router lives in the Inbox and stands
 * beside the VPs (org-autostart.ts), so leading the Inbox puts no one above it. Every role is named: a
 * new one does not compile until someone decides it, and one an older build does not know is no one's team.
 */
const IN_PROJECT_TEAM: Record<OrgRole, boolean> = { lead: true, main: false, router: false };

/**
 * The work a Brief is about. A lead's: every task in the projects it leads and every task below
 * it. Main's: the leads and every task below Main. Never the owner itself.
 */
export function briefTeam<T extends BriefTask>(owner: BriefTask, tasks: readonly T[], byIdOf?: Pick<ReadonlyMap<string, T>, 'get'>): T[] {
  // `byIdOf`: the list's own rows by id (task-tree-index.ts), so a read of a Brief team builds no id map of its own.
  const byId = byIdOf ?? new Map(tasks.map((t) => [t.id, t] as const));
  const below = (t: T): boolean => {
    let cur: T | undefined = t;
    for (let hops = 0; cur?.parent_task_id && hops < 12; hops++) {
      if (cur.parent_task_id === owner.id) return true;
      cur = byId.get(cur.parent_task_id);
    }
    return false;
  };
  // The Inbox too, when this lead leads it (inbox-project.ts ledProjectKeys).
  const projects = ledProjectKeys(owner);
  // A plugin's own task (Task.plugin_only) is no one's team: the Brief never names it.
  return tasks.filter((t) => t.id !== owner.id && !t.plugin_only && (
    below(t)
    || (owner.org_role === 'main' ? t.org_role === 'lead' : projects.has(projectKey(t.project)) && (!t.org_role || IN_PROJECT_TEAM[t.org_role as OrgRole] === true))
  ));
}
