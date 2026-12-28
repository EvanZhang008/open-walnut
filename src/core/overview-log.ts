/**
 * Skill history logs — the append-only progress trail of a skill
 * (skills/<category>/<name>/history/log.md). NOTE: `category` here is the SKILL
 * grouping directory (work/, personal/, projects/, …) — unrelated to the task
 * model, which has no categories (Project is the only grouping layer).
 *
 * Convention (memory/skill/history unification):
 * - skills/<category>/<name>/SKILL.md = the living curated doc — edited in place.
 * - skills/<category>/<name>/history/log.md = timestamped progress entries —
 *   append-only, written via THIS module only.
 *
 * The caller (a session's own on-stop summary) provides the entry text; this module
 * owns file targeting, size-based rotation, and naming. Archives are never edited.
 * A `left-out.md` beside a log is from the project skill upkeep retired 2026-12-28:
 * lines its rewrites took out of a SKILL.md. Nothing writes it now; it stays on disk.
 *
 * Rotation: when log.md + the new entry would exceed ROTATE_LIMIT, log.md is
 * renamed to log.<yyyymmdd>-<seq>.md (date-stamped volume names double as the
 * time index) and a fresh log.md starts with a link to the previous volume.
 *
 * Search: volumes are plain md under skills/ — covered by the search index's
 * skill kind; no separate index.
 */
import { isInboxProject } from './inbox-project.js';
import fs from 'node:fs';
import path from 'node:path';
import { GLOBAL_SKILLS_DIR } from '../constants.js';
import { log } from '../logging/index.js';

/** Rotate when the current volume would exceed this (bytes). */
export const OVERVIEW_LOG_ROTATE_LIMIT = 48 * 1024;

const CURRENT_LOG = 'log.md';

function validateSegment(kind: string, value: string): void {
  if (!value || value.includes('..') || value.includes('/') || value.includes('\\')) {
    throw new Error(`Invalid ${kind} "${value}": must be a simple name without path separators.`);
  }
}

export function skillDir(category: string, name: string): string {
  validateSegment('category', category);
  validateSegment('skill name', name);
  return path.join(GLOBAL_SKILLS_DIR, category, name);
}

export function skillHistoryDir(category: string, name: string): string {
  return path.join(skillDir(category, name), 'history');
}

/** True when the skill exists (SKILL.md present). */
export function hasSkillDir(category: string, name: string): boolean {
  try {
    return fs.existsSync(path.join(skillDir(category, name), 'SKILL.md'));
  } catch {
    return false;
  }
}

export function overviewDir(category: string): string {
  return skillDir(category, 'overview');
}

export function overviewHistoryDir(category: string): string {
  return skillHistoryDir(category, 'overview');
}

/** True when the category has an overview skill (SKILL.md exists). */
export function hasOverview(category: string): boolean {
  return hasSkillDir(category, 'overview');
}

/** Next archive volume name for today: log.<yyyymmdd>-<seq>.md */
function nextVolumeName(historyDir: string, now: Date): string {
  const stamp = now.toISOString().slice(0, 10).replace(/-/g, '');
  let seq = 1;
  while (fs.existsSync(path.join(historyDir, `log.${stamp}-${seq}.md`))) seq++;
  return `log.${stamp}-${seq}.md`;
}

export interface OverviewLogAppendResult {
  file: string;
  rotated: boolean;
  archivedVolume?: string;
}

/**
 * Append one timestamped entry to a skill's history log, rotating by size
 * first when needed. Throws when the skill doesn't exist.
 */
export function appendSkillHistoryLog(
  category: string,
  name: string,
  text: string,
  source?: string,
  /** Title used in the volume header. Defaults to the category for overview
   *  logs (back-compat with existing volumes) and the skill name otherwise. */
  headerTitle?: string,
): OverviewLogAppendResult {
  // Validate BEFORE hasSkillDir — its try/catch would mask the validation error.
  validateSegment('category', category);
  validateSegment('skill name', name);
  const entryText = (text ?? '').trim();
  if (!entryText) throw new Error('History log entry text is empty.');
  if (!hasSkillDir(category, name)) {
    throw new Error(
      `Skill "${category}/${name}" does not exist (skills/${category}/${name}/SKILL.md). Create it first.`,
    );
  }

  const title = headerTitle ?? (name === 'overview' ? category : name);
  const now = new Date();
  const ts = now.toISOString().slice(0, 16).replace('T', ' ');
  const entry = `## ${ts}${source ? ` — ${source}` : ''}\n\n${entryText}\n\n`;
  const heading = `# ${title} progress log\n\n`;
  const historyDir = skillHistoryDir(category, name);
  fs.mkdirSync(historyDir, { recursive: true });
  const current = path.join(historyDir, CURRENT_LOG);
  let rotated = false;
  let archivedVolume: string | undefined;
  try {
    const size = fs.existsSync(current) ? fs.statSync(current).size : 0;
    // Rotate BEFORE appending so a single volume never exceeds the cap.
    if (size > 0 && size + Buffer.byteLength(entry, 'utf-8') > OVERVIEW_LOG_ROTATE_LIMIT) {
      archivedVolume = nextVolumeName(historyDir, now);
      fs.renameSync(current, path.join(historyDir, archivedVolume));
      fs.writeFileSync(current, `${heading}Previous volume: [${archivedVolume}](./${archivedVolume})\n\n`, 'utf-8');
      rotated = true;
    }
  } catch (err) {
    // A failed rotation never loses the entry: append to the current volume.
    log.memory.warn('skill-history: rotation failed, appending to current volume', {
      category, name, error: err instanceof Error ? err.message : String(err),
    });
  }
  if (!fs.existsSync(current)) fs.writeFileSync(current, heading, 'utf-8');
  fs.appendFileSync(current, entry, 'utf-8');
  return { file: current, rotated, archivedVolume };
}

/**
 * Append one timestamped entry to the category's overview history log.
 * Thin wrapper over appendSkillHistoryLog(category, 'overview', ...).
 */
export function appendOverviewLog(
  category: string,
  text: string,
  source?: string,
): OverviewLogAppendResult {
  if (!hasOverview(category)) {
    // Keep the overview-specific error message (skill_manage/tests rely on it).
    validateSegment('category', category);
    throw new Error(
      `Category "${category}" has no overview skill (skills/${category}/overview/SKILL.md). Create it first.`,
    );
  }
  return appendSkillHistoryLog(category, 'overview', text, source);
}

/** Where a project's curated skill lives: skills/<skillCategory>/<project>/. */
export interface ProjectSkillLocation {
  /** The skill grouping directory (work/, personal/, projects/, …). */
  skillCategory: string;
  /** The skill directory name, i.e. the project name as spelled on disk. */
  name: string;
}

/** Grouping directory a NEW project skill is created under: skills/projects/<proj>/.
 *  Existing project skills stay wherever they already live — resolution is by
 *  name search, so nothing needs moving. */
export const PROJECT_SKILL_CATEGORY = 'projects';

function subdirs(dir: string): string[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

/**
 * Resolve a task project name to its skill directory by NAME SEARCH across every
 * skill grouping directory (case-insensitive). Tasks no longer carry a category,
 * so the skill's grouping dir can't be derived — it has to be looked up.
 * Multiple hits (same project name under two groupings) → the alphabetically
 * first grouping wins, so the choice is stable across runs.
 */
export function resolveProjectSkillDir(project: string): ProjectSkillLocation | null {
  const proj = (project ?? '').trim();
  if (isInboxProject(proj) || proj.includes('/') || proj.includes('\\') || proj.includes('..')) return null;
  const target = proj.toLowerCase();
  for (const skillCategory of subdirs(GLOBAL_SKILLS_DIR)) {
    const hit = subdirs(path.join(GLOBAL_SKILLS_DIR, skillCategory))
      .find((name) => name.toLowerCase() === target);
    if (hit && hasSkillDir(skillCategory, hit)) return { skillCategory, name: hit };
  }
  return null;
}

/**
 * Best-effort routing of a project-scoped progress entry into the skill system.
 * Used by session on-stop summaries and memory/project appends.
 *
 * The project's skill is found by name search (resolveProjectSkillDir). Returns
 * null when the project has no skill — the caller decides (hooks skip silently,
 * the daily log has the entry regardless).
 */
export function appendSkillHistoryForProject(
  project: string,
  text: string,
  source?: string,
): OverviewLogAppendResult | null {
  const proj = (project ?? '').trim();
  if (isInboxProject(proj)) return null;
  try {
    const location = resolveProjectSkillDir(proj);
    if (location) {
      return appendSkillHistoryLog(location.skillCategory, location.name, text, source);
    }
  } catch (err) {
    log.memory.warn('skill-history: project-scoped append failed', {
      project: proj,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return null;
}
