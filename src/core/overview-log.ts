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
 * MECHANICS ARE CODE, CONTENT IS AI: callers (task hooks, background review,
 * the Personal AI, session on-stop summaries) provide entry text; this module owns
 * file targeting, size-based rotation, and naming. AI never picks filenames
 * and never edits archives.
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

/** Next archive volume name for today: <base>.<yyyymmdd>-<seq>.md */
function nextVolumeName(historyDir: string, base: string, now: Date): string {
  const stamp = now.toISOString().slice(0, 10).replace(/-/g, '');
  let seq = 1;
  while (fs.existsSync(path.join(historyDir, `${base}.${stamp}-${seq}.md`))) seq++;
  return `${base}.${stamp}-${seq}.md`;
}

/**
 * Append `entry` to `<base>.md` of a history dir, rotating by size first when needed, so one volume
 * never exceeds the cap. `heading` opens a new volume. A failed rotation never loses the entry.
 */
function appendToVolume(
  historyDir: string, base: string, heading: string, entry: string, now: Date, logCtx: Record<string, unknown>,
): { file: string; rotated: boolean; archivedVolume?: string } {
  fs.mkdirSync(historyDir, { recursive: true });
  const current = path.join(historyDir, `${base}.md`);
  let rotated = false;
  let archivedVolume: string | undefined;
  try {
    const size = fs.existsSync(current) ? fs.statSync(current).size : 0;
    if (size > 0 && size + Buffer.byteLength(entry, 'utf-8') > OVERVIEW_LOG_ROTATE_LIMIT) {
      archivedVolume = nextVolumeName(historyDir, base, now);
      fs.renameSync(current, path.join(historyDir, archivedVolume));
      fs.writeFileSync(current, `${heading}\n\nPrevious volume: [${archivedVolume}](./${archivedVolume})\n\n`, 'utf-8');
      rotated = true;
    }
  } catch (err) {
    log.memory.warn('skill-history: rotation failed, appending to current volume', {
      ...logCtx, file: `${base}.md`, error: err instanceof Error ? err.message : String(err),
    });
  }
  if (!fs.existsSync(current)) fs.writeFileSync(current, `${heading}\n\n`, 'utf-8');
  fs.appendFileSync(current, entry, 'utf-8');
  return { file: current, rotated, archivedVolume };
}

export interface OverviewLogAppendResult {
  file: string;
  rotated: boolean;
  archivedVolume?: string;
}

/**
 * Append one timestamped entry to a skill's history log, rotating by size
 * first when needed. Throws when the skill doesn't exist — callers decide
 * whether that's skip-silently (hooks) or an error surfaced to the model
 * (skill_manage / file tools).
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
  return appendToVolume(skillHistoryDir(category, name), 'log', `# ${title} progress log`, entry, now, { category, name });
}

/** The file of a skill's history dir that holds the lines a rewrite of its SKILL.md body left out. */
export const SKILL_LEFT_OUT_FILE = 'left-out.md';

/**
 * Keep the lines a rewrite takes out of a skill's SKILL.md body, word for word and in order, under the
 * time of the rewrite, in `history/left-out.md` (rotated like the progress log). Called BEFORE the
 * body is written: the user and agents write that body too, and a line a model's rewrite drops is
 * otherwise kept nowhere (2026-12-15, the class of the task note's folded entries). Throws when it
 * cannot keep them; the caller then leaves the body as it was.
 */
export function keepSkillLinesLeftOut(
  category: string, name: string, lines: string[], source: string, now: Date = new Date(),
): { file: string } {
  validateSegment('category', category);
  validateSegment('skill name', name);
  if (!lines.length) throw new Error('No lines to keep.');
  if (!hasSkillDir(category, name)) throw new Error(`Skill "${category}/${name}" does not exist.`);
  const entry = `## Left out ${now.toISOString()} — ${source}\n${lines.join('\n')}\n\n`;
  const heading = `# Lines left out of ${name === 'overview' ? category : name}'s SKILL.md\n\n`
    + '(Walnut keeps this file: every line a rewrite by Walnut took out of the SKILL.md body, word for word and in order, under the time of the rewrite. Walnut only adds to it.)';
  const { file } = appendToVolume(skillHistoryDir(category, name), SKILL_LEFT_OUT_FILE.replace(/\.md$/, ''), heading, entry, now, { category, name });
  return { file };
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
