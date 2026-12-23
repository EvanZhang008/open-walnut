/**
 * Team guidance reaches the sessions a node manages (2026-11-19, the user's lead, for the user:
 * "the sessions under a VP read it when they start and after every compaction"): the built-in
 * message hint `team-guidance` (hints/hint-registry.ts) carries the guidance lines of the task's
 * manager (team.ts managerOf), written by its reflection (records.ts). A session whose manager
 * has none hears nothing. Read on the hint's own triggers only, never every turn.
 *
 * The same hint names the org's skills to a session that is no org node (2026-11-19: the org skill
 * registry reached only Main and the VPs, which read its index in their own read-back; a worker had
 * no way to know a skill the reflection wrote for it): one line a skill, read whole with
 * agent_skill_read.
 *
 * The hint's room is 1,800 characters (2026-11-30): at 3,600 a node's guidance had grown to 41 lines and
 * 15.6 KB, of which the sessions read the first 3,600 characters, and every start and compaction carried it.
 * The budget and why is guidance-budget.ts; a list that does not fit is cut with a pointer to the file,
 * and the text never runs past the room, the pointer included.
 *
 * Lines quoting the user's own words have a room of their own beside it (GUIDANCE_QUOTED_ROOM, 2026-12-19, Walnut
 * VP: "引他原话的行不算进 1,800 字的上限"): nobody but him may say them shorter, and on a lead's live file three of
 * them left its other lines 453 over, so its last lesson reached no session. A quoted line past that room is left
 * out of the hint, counted in the pointer, and the node is told (guidance-tidy.ts tellQuotedOver).
 */
import type { Task } from '../../types.js';
import { screenDocumentForPrompt } from '../../memory-safety.js';
import { isPureLeader } from '../pure-leader.js';
import { GUIDANCE_FOR_LEADS } from '../source-check.js';
import { guidanceFileOf, readGuidanceKept, readWaitingKept } from './records.js';
import { GUIDANCE_WAITING_ROOM as WAITING_ROOM, GUIDANCE_QUOTED_ROOM as QUOTED_ROOM, GUIDANCE_SKILLS_ROOM_MIN as SKILLS_ROOM_MIN, GUIDANCE_TEXT_ROOM as TEXT_ROOM, quotesSomeone } from './guidance-budget.js';

export interface TeamGuidanceState {
  /** The managing node's lines; none when it has no manager or the manager wrote none. */
  node?: string;
  lines: string[];
  file?: string;
  /** Lessons that wait for a place in the lines, newest first (guidance-waiting.ts): the newest are read already. */
  waiting?: string[];
  /** The session leads others: its lines are read as a lead reads them (org/source-check.ts GUIDANCE_FOR_LEADS). */
  leads?: true;
  /** The org's skills, for a session that is no org node. */
  skills?: Array<{ name: string; description: string }>;
}

/** The org's skills are read again at most this often: the hint's identity is checked at every send. */
const ORG_SKILLS_TTL_MS = 60_000;
let orgSkillsCache: { at: number; skills: Array<{ name: string; description: string }> } | null = null;

export async function orgSkills(taskId: string): Promise<Array<{ name: string; description: string }>> {
  if (orgSkillsCache && Date.now() - orgSkillsCache.at < ORG_SKILLS_TTL_MS) return orgSkillsCache.skills;
  const { listAgentSkills } = await import('../../sessions/agent-skills.js');
  const skills = (await listAgentSkills('org', taskId).catch(() => [])).map((s) => ({ name: s.name, description: s.description }));
  orgSkillsCache = { at: Date.now(), skills };
  return skills;
}

const isNode = (t: Task): boolean => t.org_role === 'main' || t.org_role === 'lead';

export async function teamGuidanceFor(task: Task | undefined | null): Promise<TeamGuidanceState | null> {
  if (!task) return null;
  // Read on demand: the hint registry loads this file, and the org's modules must not load with it.
  const [{ orgTasks }, { orgDisplayTitle }, { managerOf }] = await Promise.all([
    import('../org-store.js'), import('../org-tree.js'), import('./team.js'),
  ]);
  const manager = managerOf(task, await orgTasks());
  // The file's text as last read while it is unchanged (records.ts readGuidanceKept): a send stats it.
  const lines = manager ? (await readGuidanceKept(manager.id)).map((l) => l.text) : [];
  const skills = isNode(task) || task.walnut_agent ? [] : await orgSkills(task.id);
  // Shown beside the lines only: a manager with none costs a send no second look at the disk.
  const waiting = manager && lines.length ? await readWaitingKept(manager.id).catch(() => []) : [];
  if (!lines.length && !skills.length) return null;
  return {
    lines,
    ...(manager && lines.length ? { node: orgDisplayTitle(manager), file: guidanceFileOf(manager.id) } : {}),
    ...(lines.length && (isNode(task) || isPureLeader(task)) ? { leads: true as const } : {}),
    ...(waiting.length ? { waiting } : {}),
    ...(skills.length ? { skills } : {}),
  };
}

/**
 * What changes the hint's text: told again when it changes. The lines the hint shows, not every line of the file, so
 * a session told a list cut short hears the lines it missed once they fit (2026-12-19: a lead's last eight lines came
 * within reach when its quoted lines got their own room, and its running sessions held three).
 */
export function teamGuidanceIdentity(s: TeamGuidanceState): string {
  return [...roleRow(s), ...shownLines(s), ...waitingShown(s), ...(s.skills ?? []).map(skillRow), ...quotedMark(s)].join('\n');
}

/**
 * A list with a line quoting someone was told cut short before such lines had their own room, while its identity
 * (every line of the file) said nothing was missing: this mark changes its identity once, so each session that holds
 * it is told the whole list again. A list with none keeps its identity and is told nothing new.
 */
const QUOTED_MARK = '(lines quoting someone have their own room)';
const quotedMark = (s: TeamGuidanceState): string[] => (s.lines.some(quotesSomeone) ? [QUOTED_MARK] : []);

/**
 * What the lines mean to a session that leads (2026-12-22: a lead told to run no command of its own read "read a
 * cause at its source yourself" in its team's guidance). Outside the lines' room: it takes no lesson's place.
 */
const roleRow = (s: TeamGuidanceState): string[] => (s.lines.length && s.leads ? [GUIDANCE_FOR_LEADS] : []);

/** The rows that fit in `room` (each with its line break); when not all do, the pointer to the rest fits too. */
function fit(rows: string[], room: number, more: (left: number) => string): string[] {
  if (rows.reduce((n, r) => n + r.length + 1, 0) <= room) return rows;
  const out: string[] = [];
  let used = 0;
  for (const [i, row] of rows.entries()) {
    // Room kept for the pointer that follows this row when the next one no longer fits.
    if (used + row.length + 1 + more(rows.length - i - 1).length + 1 > room) return [...out, more(rows.length - i)];
    out.push(row);
    used += row.length + 1;
  }
  return out;
}

const guidanceHead = (node: string | undefined): string => `Team guidance from ${node}: lessons its reflection took from this team's sessions. Follow them; the user's own words win.`;

/** Characters a guidance line takes in the hint: its "- " and its line break. */
const rowCost = (line: string): number => line.length + 3;

/**
 * Characters still free for guidance lines so that every line shows in the hint of a session that is
 * also told the org's skills (the tightest case), or less than 0 when some line already falls out
 * (guidance-merge.ts: a merge never grows the lines past it). Lines quoting someone take none of it:
 * they have their own room (quotedRoomLeft). Pure.
 */
export function guidanceRoomLeft(nodeName: string, lines: readonly string[]): number {
  const room = TEXT_ROOM - SKILLS_ROOM_MIN - guidanceHead(nodeName).length;
  return room - lines.reduce((n, l) => n + (quotesSomeone(l) ? 0 : rowCost(l)), 0);
}

/** Characters still free in the room of the lines quoting someone, less than 0 when one falls out. Pure. */
export function quotedRoomLeft(lines: readonly string[]): number {
  return QUOTED_ROOM - lines.reduce((n, l) => n + (quotesSomeone(l) ? rowCost(l) : 0), 0);
}

/**
 * The quoted lines the hint leaves out, by their place in the file (1-based): in file order, each that no longer
 * fits the room left in GUIDANCE_QUOTED_ROOM. Pure; the node is told of them (guidance-tidy.ts tellQuotedOver).
 */
export function quotedLinesCut(lines: readonly string[]): number[] {
  let left = QUOTED_ROOM;
  const cut: number[] = [];
  for (const [i, l] of lines.entries()) {
    if (!quotesSomeone(l)) continue;
    if (rowCost(l) <= left) left -= rowCost(l);
    else cut.push(i + 1);
  }
  return cut;
}

/**
 * The guidance rows the hint shows, in file order, and the characters of the main room they use: a quoted row
 * goes against GUIDANCE_QUOTED_ROOM (quotedLinesCut leaves out what no longer fits), every other row against
 * `room`, up to the first that no longer fits; the pointer to the rest takes main room.
 */
function fitGuidance(lines: readonly string[], room: number, more: (left: number) => string): { rows: string[]; mainUsed: number } {
  const cut = new Set(quotedLinesCut(lines).map((n) => n - 1));
  const shown = lines.map((l, i) => !cut.has(i) && quotesSomeone(l));
  let used = 0;
  for (const [i, l] of lines.entries()) {
    if (quotesSomeone(l)) continue;
    if (used + rowCost(l) > room) break;
    shown[i] = true;
    used += rowCost(l);
  }
  // The pointer fits too: the last main rows shown give way to it.
  const omitted = () => shown.filter((x) => !x).length;
  for (let i = lines.length - 1; omitted() && used + more(omitted()).length + 1 > room && i >= 0; i--) {
    if (!shown[i] || quotesSomeone(lines[i]!)) continue;
    shown[i] = false;
    used -= rowCost(lines[i]!);
  }
  const rows = lines.flatMap((l, i) => (shown[i] ? [`- ${l}`] : []));
  if (omitted()) { rows.push(more(omitted())); used += more(omitted()).length + 1; }
  return { rows, mainUsed: used };
}

/** The guidance part of the hint: its head and the rows that fit, with what they spend of the main room. */
function guidancePart(s: TeamGuidanceState): { head: string; rows: string[]; mainUsed: number; shown: string[] } | null {
  if (!s.lines.length) return null;
  const head = guidanceHead(s.node);
  const room = TEXT_ROOM - (s.skills?.length ? SKILLS_ROOM_MIN : 0) - head.length;
  const fitted = fitGuidance(s.lines, room, (n) => `- ... ${n} more in ${s.file}`);
  const shownRows = new Set(fitted.rows);
  return { head, rows: fitted.rows, mainUsed: fitted.mainUsed, shown: s.lines.filter((l) => shownRows.has(`- ${l}`)) };
}

const WAITING_HEAD = 'New lessons, not merged into the lines above yet; follow them too:';
/** The newest waiting lessons that fit their own room (GUIDANCE_WAITING_ROOM), the head included. Pure. */
export function waitingShown(s: Pick<TeamGuidanceState, 'waiting'>): string[] {
  const out: string[] = [];
  let left = WAITING_ROOM - WAITING_HEAD.length - 1;
  for (const l of s.waiting ?? []) {
    if (rowCost(l) > left) continue;
    left -= rowCost(l);
    out.push(l);
  }
  return out;
}

/** The guidance lines the hint shows, in file order. */
const shownLines = (s: TeamGuidanceState): string[] => guidancePart(s)?.shown ?? [];

export function teamGuidanceText(s: TeamGuidanceState): string {
  const out: string[] = [];
  // Characters of the main room spent: the lines quoting someone are in their own room.
  let used = 0;
  const part = guidancePart(s);
  if (part) {
    out.push(part.head, ...roleRow(s), ...part.rows);
    used = part.head.length + part.mainUsed;
    const fresh = waitingShown(s);
    if (fresh.length) out.push(WAITING_HEAD, ...fresh.map((l) => `- ${l}`));
  }
  if (s.skills?.length) {
    const head = 'Org skills: ways of working the org wrote down. Before work one covers, read it through: agent_skill_read name:"<name>".';
    const room = TEXT_ROOM - used - head.length - 1;
    out.push(head, ...fit(s.skills.map((k) => `- ${k.name}: ${k.description}`), room, (n) => `- ... ${n} more: agent_skill_read with no name lists them.`));
  }
  // Both files can be edited by hand (guidance.md, a SKILL.md's description): screened as the skills index is.
  return screenDocumentForPrompt(out.join('\n'), 'team guidance');
}

const skillRow = (k: { name: string; description: string }): string => `skill ${k.name}: ${k.description}`;
/** A line that left the guidance is named by its start: the session holds its whole text. */
const GONE_SHOWN = 60;

/**
 * What a session that was already told `told` (an earlier teamGuidanceIdentity) reads when the lines
 * change: only the lines and skills that are new or reworded, and the start of each that left. The
 * whole text again cost a session about 7.5 KB at every change (2026-11-30: one session read it 14
 * times, 105 KB, between its compactions). The whole text when most of it changed anyway.
 */
export function teamGuidanceChangeText(s: TeamGuidanceState, told: string): string {
  const whole = teamGuidanceText(s);
  const had = new Set(told.split('\n'));
  // Only lines the hint shows: one it leaves out reaches a running session no more than a new one.
  const lines = [...roleRow(s), ...shownLines(s), ...waitingShown(s)].filter((l) => !had.has(l));
  const skills = (s.skills ?? []).filter((k) => !had.has(skillRow(k)));
  const now = new Set([...roleRow(s), ...s.lines, ...(s.waiting ?? []), ...(s.skills ?? []).map(skillRow), ...quotedMark(s)]);
  const gone = [...had].filter((row) => row && !now.has(row));
  if (!lines.length && !skills.length && !gone.length) return whole;
  const start = (row: string) => (row.length > GONE_SHOWN ? `${row.slice(0, GONE_SHOWN)}...` : row);
  const out = [`Team guidance${s.node ? ` from ${s.node}` : ''} changed. Only what changed is below; every other line you hold stays in force.`];
  if (lines.length) out.push('New or reworded lines:', ...lines.map((l) => `- ${l}`));
  if (skills.length) out.push('New or reworded org skills (agent_skill_read name:"<name>"):', ...skills.map((k) => `- ${k.name}: ${k.description}`));
  if (gone.length) out.push('No longer in force (a reworded one is above), by its start:', ...gone.map((row) => `- ${start(row)}`));
  const text = screenDocumentForPrompt(out.join('\n'), 'team guidance');
  return text.length < whole.length * 0.7 ? text : whole;
}
