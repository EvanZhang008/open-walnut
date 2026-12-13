import { listedProjects } from './test-run.js';
import { getStoreProjects, derivedFromTasks, getProjectMetadata } from './task-manager.js';
import type { FrozenTask } from './task-cache-rows.js';
import { INBOX_PROJECT, isInboxProject } from './inbox-project.js';

const MAX_PROJECTS = 20;
const MAX_TITLES_PER_LINE = 3;
const MAX_TITLE_CHARS = 40;
// Budgets, retuned 2026-09-23: at 4000/200 the real store (52 projects) sat
// AGAINST the cap — tail projects fell out of the digest entirely and the
// summary's "current focus" sentence was cut mid-clause. Sized from the
// window itself: 20 project rows (~90 chars) each carrying a full 2-3
// sentence summary (~350 chars) is ~9000. The extra ~5000 chars cost ~1.2K
// input tokens on cheap classification models (haiku / Jev), which is noise
// next to the misfiles they prevent.
const MAX_DIGEST_CHARS = 9500;
const MAX_SUMMARY_CHARS = 350;
/** Per-project summary budget when riding inside a choice-question criteria. */
const MAX_CRITERIA_SUMMARY_CHARS = 160;

/** Inbox is rendered under this label; it is NOT a selectable project name. */
export const INBOX_LABEL = INBOX_PROJECT;

export interface ProjectDigest {
  digest: string;
  /** Canonical project names the model may pick from. Never includes Inbox. */
  projects: string[];
  /**
   * Canonical name → flattened summary, for EVERY registry project — unlike
   * the digest text, which lists only the top-{@link MAX_PROJECTS} by open
   * count. A Jev choice question offers all projects as options, so an option
   * outside the digest window used to be a bare name with zero evidence (the
   * "Fun" failure: a hobby task stayed Inbox because the model knew nothing
   * about a project called Fun). Criteria builders append these.
   */
  summaries: Record<string, string>;
}

interface ProjectDetails {
  name: string;
  openCount: number;
  titles: string[];
}

/**
 * Every task's part of the digest, worked out once per state of the task store (derivedFromTasks)
 * instead of a slim projection and sort of every task per digest (30 to 60 ms of JS on the user's
 * 8.9k tasks, 2026-12-12): per project (by its trimmed lower-case name, spelled as its most recently
 * updated task spells it) the open count and the most recently updated titles, and the Inbox's.
 */
const TASK_DIGEST = Symbol('quick-task digest: projects of the tasks');
interface TaskDigest {
  projects: readonly Readonly<ProjectDetails>[];
  inbox: Readonly<ProjectDetails>;
}
function digestOfTasks(all: readonly FrozenTask[]): TaskDigest {
  // Most recently updated first, as listTasksSlim ordered them (the titles kept are the newest).
  const tasks = all.filter((t) => !t.title.startsWith('.metadata') && !t.plugin_only)
    .sort((a, b) => (a.updated_at === b.updated_at ? 0 : (a.updated_at ?? '') < (b.updated_at ?? '') ? 1 : -1));
  const byKey = new Map<string, ProjectDetails>();
  const inbox: ProjectDetails = { name: INBOX_LABEL, openCount: 0, titles: [] };
  for (const task of tasks) {
    let details = inbox;
    if (!isInboxProject(task.project)) {
      const name = task.project!.trim();
      const key = name.toLowerCase();
      details = byKey.get(key) ?? { name, openCount: 0, titles: [] };
      byKey.set(key, details);
    }
    if (task.phase !== 'COMPLETE') details.openCount += 1;
    addTitle(details.titles, task.title);
  }
  return { projects: [...byKey.values()], inbox };
}

function truncateTitle(title: string): string {
  return Array.from(title).slice(0, MAX_TITLE_CHARS).join('');
}

function addTitle(titles: string[], title: string): void {
  if (titles.length < MAX_TITLES_PER_LINE) titles.push(truncateTitle(title));
}

function appendTitles(prefix: string, titles: string[]): string {
  return titles.length > 0
    ? `${prefix}: ${titles.map((title) => `"${title}"`).join('; ')}`
    : prefix;
}

function capDigest(lines: string[]): string {
  const output: string[] = [];
  for (const line of lines) {
    const candidate = [...output, line].join('\n');
    if (candidate.length > MAX_DIGEST_CHARS) {
      while (output.length > 0 && `${output.join('\n')}\n…`.length > MAX_DIGEST_CHARS) {
        output.pop();
      }
      output.push('…');
      break;
    }
    output.push(line);
  }
  return output.join('\n');
}

/**
 * Flat project digest for the fast-model placement prompts (quick-task parse,
 * session-organize): one line per project — name, open count, up to 3 example
 * titles, plus the maintained project summary when present.
 *
 * Inbox (tasks with no project) is rendered LAST and is deliberately absent from
 * `projects`: it's the default, never something the model "picks".
 */
export async function buildProjectDigest(): Promise<ProjectDigest> {
  // Both calls share task-manager initialization; keep them sequential so the
  // first cold request cannot race the project seeding transaction.
  // A test run's projects (test-run.ts) are never offered to a person typing a task.
  const storeProjects = listedProjects(await getStoreProjects());
  const byTasks = await derivedFromTasks(TASK_DIGEST, digestOfTasks, { minimal: true });

  const projects: string[] = [];
  const canonicalNames = new Map<string, string>();
  const detailsByProject = new Map<string, ProjectDetails>();

  const ensureProjectEntry = (rawName: string): ProjectDetails => {
    const name = rawName.trim();
    const key = name.toLowerCase();
    const canonical = canonicalNames.get(key) ?? name;
    if (!canonicalNames.has(key)) {
      canonicalNames.set(key, canonical);
      projects.push(canonical);
    }
    let details = detailsByProject.get(canonical);
    if (!details) {
      details = { name: canonical, openCount: 0, titles: [] };
      detailsByProject.set(canonical, details);
    }
    return details;
  };

  // Registry rows first, so a claimed-but-quiet project still gets listed with
  // its canonical spelling (the registry is the source of truth for spelling).
  // The Inbox's own registry row is not a pick: it is the default, rendered last.
  for (const name of Object.keys(storeProjects)) {
    if (!isInboxProject(name)) ensureProjectEntry(name);
  }

  // The derivation is shared: its counts and titles are copied into this call's own entries.
  const inbox: ProjectDetails = { name: INBOX_LABEL, openCount: byTasks.inbox.openCount, titles: [...byTasks.inbox.titles] };
  for (const group of byTasks.projects) {
    const details = ensureProjectEntry(group.name);
    details.openCount += group.openCount;
    for (const title of group.titles) addTitle(details.titles, title);
  }

  const ordered = [...detailsByProject.values()]
    .sort((a, b) => b.openCount - a.openCount || a.name.localeCompare(b.name))
    .slice(0, MAX_PROJECTS);

  // One metadata read per project, shared by the digest text (top window) and
  // the exported summaries map (every project).
  const rawSummaries = new Map<string, string>();
  for (const name of projects) {
    try {
      const meta = await getProjectMetadata(name);
      const summary = typeof meta?.summary === 'string' ? meta.summary.trim() : '';
      if (summary) rawSummaries.set(name, summary);
    } catch { /* summary is enrichment only — digest works without it */ }
  }

  const lines: string[] = [];
  for (const project of ordered) {
    lines.push(appendTitles(`- ${project.name} (${project.openCount} open tasks)`, project.titles));
    // The maintained project summary (project-summary.ts) beats raw titles
    // for "does this note/session belong here?" judgment — ride it along.
    const summary = rawSummaries.get(project.name);
    if (summary) {
      lines.push(`  about: ${Array.from(summary).slice(0, MAX_SUMMARY_CHARS).join('')}`);
    }
  }
  if (inbox.openCount > 0) {
    lines.push(appendTitles(`- ${INBOX_LABEL} — no project (${inbox.openCount} open tasks)`, inbox.titles));
  }

  const summaries: Record<string, string> = {};
  for (const [name, summary] of rawSummaries) {
    summaries[name] = Array.from(summary.replace(/\s+/g, ' ')).slice(0, MAX_CRITERIA_SUMMARY_CHARS).join('');
  }

  return { digest: capDigest(lines), projects, summaries };
}
