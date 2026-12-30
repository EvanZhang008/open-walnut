/**
 * The Inbox is a real project: every task has one.
 *
 * Until 2026-11-21 a task with no project (`project: ''`) "lived in the Inbox", which had no
 * registry row, no name of its own and no settings. The user asked for every task to have a
 * project ("我觉得我们应该所有东西都应该有一个 project"), so the Inbox is now an ordinary
 * registry row named `Inbox`: local (never claimed by a sync service), never renamed or
 * deleted, its settings editable like any project's. Every write files a missing or empty
 * project there (task-db's taskToRow is the backstop), and the boot migration
 * (inbox-migration.ts) moves the rows an older build left empty.
 *
 * Pure and browser-safe: the web reads it through `@open-walnut/core`.
 */

/** The Inbox project's name (its registry key). */
export const INBOX_PROJECT = 'Inbox';

/**
 * True when `project` names the Inbox: the project itself (any case, as every project name
 * is), or the empty value an older build, an older client or a saved view still sends.
 */
export function isInboxProject(project: string | null | undefined): boolean {
  const name = (project ?? '').trim();
  return name === '' || name.toLowerCase() === 'inbox';
}

/** One project? Case-insensitive (as the registry's COLLATE NOCASE), and '' is the Inbox. */
export function sameProject(a: string | null | undefined, b: string | null | undefined): boolean {
  return projectOrInbox(a).toLowerCase() === projectOrInbox(b).toLowerCase();
}

/** A project's key wherever tasks are matched to their lead: its name folded, and '' for the Inbox
 *  whatever it is called ('' from an older row, or its name `Inbox`). */
export function projectKey(project: string | null | undefined): string {
  return isInboxProject(project) ? '' : (project ?? '').trim().toLowerCase();
}

/**
 * The keys of every project a lead leads: its own, and the ones the user put under it
 * (Task.org_leads). Read by whatever matches a task to its lead by project: the status line's lead,
 * a Brief's team and who may answer for a task (ask-answer.ts standsAbove), so none refuses a lead
 * another names. The Inbox is a project like any other here: led by the lead it was given to. A
 * blank name on the lead is no project, never the Inbox. Empty for a task that is no lead. A lead
 * whose own project went under another VP still holds it here until it closes; which of the two
 * leads it NOW is org-tree.ts pickLead. Pure.
 */
export function ledProjectKeys(lead: { project?: string; org_role?: string; org_leads?: readonly string[] }): ReadonlySet<string> {
  if (lead.org_role !== 'lead') return new Set();
  return new Set([lead.project, ...(lead.org_leads ?? [])].filter((p) => !!p?.trim()).map(projectKey));
}

/** Whether `lead` leads `project` (ledProjectKeys). */
export function leadsProject(lead: { project?: string; org_role?: string; org_leads?: readonly string[] }, project: string | null | undefined): boolean {
  return ledProjectKeys(lead).has(projectKey(project));
}

/**
 * The project as the frozen /api/v1 says it (docs/reference/api-v1.md): `""` for the Inbox, as
 * before it was a project, so an installed phone app that shows one fixed Inbox entry and
 * filters on `""` keeps working. Writes and filters there take both.
 */
export function v1ProjectName(project: string | null | undefined): string {
  return isInboxProject(project) ? '' : (project ?? '').trim();
}

/** The project a write files `project` into: the Inbox (its own spelling) for a missing, empty
 *  or differently cased one, else the name trimmed. */
export function projectOrInbox(project: string | null | undefined): string {
  return isInboxProject(project) ? INBOX_PROJECT : (project ?? '').trim();
}
