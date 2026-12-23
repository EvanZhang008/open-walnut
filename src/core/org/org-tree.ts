/**
 * The org above the work: who the user's main agent talks to.
 *
 *   Main (the main agent, one Ask Walnut task)
 *     └ a project            the main agent talks to its lead (its VP)
 *         ├ lead             a hidden task Walnut makes on the project's first contact
 *         └ team             an open top-level task of the project
 *             └ worker       its subtasks (parent_task_id), as everywhere else
 *
 * Nothing new is stored for the shape: it is DERIVED from what the board already
 * has (projects, parent links, phases), so a task moved on the board is moved in
 * the org too, and a new task falls under its project's lead by itself. The
 * stored facts are `org_role` on the two kinds of org node, the main agent and a
 * project lead, and `org_leads` on a lead: the other projects the user put under
 * it in the org chart (one VP leading several projects, each still its own
 * project with its own tasks). Such a project's contact is that lead.
 *
 * Pure and shared: the server builds `GET /api/v1/org` and the main agent's
 * update notes from it, the browser draws the org chart from the same function
 * (`@open-walnut/org-tree`), so the two can never disagree about who reports to
 * whom.
 */

import type { DirectorChoice, OrgRole, TaskPhase } from '../types.js';
import { askProjectDisplay } from '../sessions/ask-list.js';
import { fallbackUserState, storedUserState, type UserState, type UserStatus } from '../user-status.js';
import { isDirector } from './org-directors.js';
import { isInboxProject, projectOrInbox } from '../inbox-project.js';
// The team's news (its tasks' own words) rides the same import for the web (@open-walnut/org-tree).
export * from './team-news.js';
export * from './instructions-author.js';
// And the CEO's and a VP's default core instructions, which the editors show.
export * from './core-instructions.js';
// And who is a Director under a VP (2026-11-20).
export * from './org-directors.js';
// And the ORG rules' format and limits, which the Memory & instructions panel checks as you type (2026-12-11).
export * from './org-rules.js';

/** The fields the org reads off a task. */
export interface OrgTaskLike {
  id: string;
  title: string;
  project?: string;
  phase: TaskPhase;
  parent_task_id?: string;
  org_role?: OrgRole;
  router_area_id?: string;
  router_links?: readonly string[];
  router_paused?: boolean;
  /** A task listed among the routers because it routes by itself (Task.self_router). */
  self_router?: { links: readonly string[]; name?: string } | null;
  /** A lead only: the other projects it leads (Task.org_leads). */
  org_leads?: readonly string[];
  /** A lead only: the name the user gave it (Task.org_name). */
  org_name?: string;
  /** A plugin's own task (Task.plugin_only): never org work. */
  plugin_only?: string;
  walnut_agent?: boolean;
  created_at?: string;
  updated_at?: string;
  completed_at?: string;
  session_id?: string;
  exec_session_id?: string;
  /** The one status the user sees (src/core/user-status.ts); the counts read it. */
  user_status?: Pick<UserStatus, 'state' | 'snoozed' | 'source' | 'transient'>;
  /** The user's Director choice (Task.director); absent = auto. */
  director?: DirectorChoice;
}

/** By the user's status (src/core/user-status.ts), the same numbers every surface shows. */
export interface OrgCounts {
  /** Open tasks, the node itself included. */
  open: number;
  /** Working: its session is running a turn. */
  running: number;
  /** Needs you: waits on a decision or approval only the user can give. */
  needsYou: number;
  /** To read: finished, or answered the user, with nothing asked (2026-11-02). */
  toRead: number;
  /** Waiting: on another task, a time, the machine, a lead, or not started. */
  waiting: number;
}

export interface OrgTaskNode {
  kind: 'task';
  id: string;
  title: string;
  project: string;
  phase: TaskPhase;
  /** The user's status of this task alone. */
  userState: UserState;
  hasSession: boolean;
  /** A Director under its VP (isDirector): its choice, else whether it leads open workers. */
  director: boolean;
  workers: OrgTaskNode[];
  /** Over this task and every worker below it. */
  counts: OrgCounts;
}

export interface OrgNodeRef {
  id: string;
  title: string;
  phase: TaskPhase;
  hasSession: boolean;
  /** A lead the user named (Task.org_name): "<name> VP" wherever the org is shown. */
  name?: string;
}

export interface OrgProjectNode {
  kind: 'project';
  /** '' = the Inbox (a real project named Inbox since 2026-11-21: the org keeps the node's key
   *  and value it always had, so a pin, a saved row and a thread about it still find it). */
  project: string;
  /** The project's lead, once Walnut has made one. */
  lead?: OrgNodeRef;
  /** It has work: the main agent talks to it through its lead, made on first contact. */
  needsLead: boolean;
  /** Who the main agent talks to now: always the lead, an org node. Absent = a lead is still to be made.
   *  Never a plain team (2026-11-25: a project of one team handed that task to the Org page as its
   *  VP, and opening the row tried to start it as one: "could not start: ... is not Main or a VP"). */
  contactId?: string;
  /** Led by another project's lead (its `org_leads`): that lead's own project. */
  vp?: string;
  teams: OrgTaskNode[];
  counts: OrgCounts;
}

export interface OrgTree {
  main?: OrgNodeRef;
  /** `self`: a task that routes by itself (Task.self_router): no area, never paused by Walnut. */
  routers?: Array<OrgNodeRef & { areaId?: string; links: readonly string[]; paused: boolean; self?: true }>;
  projects: OrgProjectNode[];
  counts: OrgCounts;
}

const ZERO: OrgCounts = { open: 0, running: 0, needsYou: 0, toRead: 0, waiting: 0 };

/** The main agent or a project lead: the org's own nodes, never work. */
export function isOrgNode(task: { org_role?: string }): boolean {
  return task.org_role === 'main' || task.org_role === 'lead' || task.org_role === 'router';
}

/** What the UI calls the main agent and a project's lead (2026-10-26, the user: "change main agent
 *  as CEO, and change name of Lead to VP"). The ids, the prompts and the code keep "Main" and
 *  "lead"; a VP's task is titled with it (vpTaskTitle). */
export const CEO_LABEL = 'CEO';
export const VP_LABEL = 'VP';

/** The title Walnut gives the task of a VP it makes: "<project> VP" (2026-11-02, the user: "after
 *  we rename it from lead to vp, why the task name still walnut lead"). Older builds wrote
 *  "<project> lead"; vp-title-migration.ts renames the open ones. */
export function vpTaskTitle(project: string): string {
  return `${project.trim()} ${VP_LABEL}`;
}

/** The most the user's own instructions for the CEO or a VP may hold (Task.org_instructions). */
export const ORG_INSTRUCTIONS_MAX = 4000;

/** A task's title as the UI shows it: Main is the CEO, a lead the name the user gave it on the
 *  Org page as "<name> VP", else its title, an older build's "<project> lead" as "<project> VP"
 *  (a title the user wrote stays as written). */
export function orgDisplayTitle(task: { title: string; project?: string; org_role?: string; org_name?: string }): string {
  if (task.org_role === 'main') return CEO_LABEL;
  if (task.org_role === 'lead' && task.org_name?.trim()) return `${task.org_name.trim()} ${VP_LABEL}`;
  if (task.org_role === 'lead') return task.title.replace(/ lead$/i, () => ` ${VP_LABEL}`);
  if (task.org_role === 'router') return task.org_name?.trim() || task.title;
  return task.project && task.title.trim().toLowerCase() === task.project.trim().toLowerCase()
    ? askProjectDisplay(task.title) : task.title;
}

/** Hidden from the task lists (the board, the dashboard): the chat slot and the org chart show them. */
export function isHiddenOrgNode(task: { org_role?: string }): boolean {
  return isOrgNode(task);
}

/** A task a plugin keeps to its own view (Task.plugin_only): no general surface shows or counts it. */
export function isPluginOnlyTask(task: { plugin_only?: string }): boolean {
  return typeof task.plugin_only === 'string' && task.plugin_only.length > 0;
}

/** Hidden from the task lists: an org node (shown by the org chart and the chat slot) or a
 *  plugin's own task (shown only by that plugin). */
export function isHiddenFromTaskLists(task: { org_role?: string; plugin_only?: string }): boolean {
  return isOrgNode(task) || isPluginOnlyTask(task);
}

/** Same rule as caller-placement's isAskTask (pinned equal by a test): a conversation, not work. */
function isAskLike(task: { walnut_agent?: boolean; project?: string }): boolean {
  return task.walnut_agent === true || /^ask /i.test((task.project ?? '').trim());
}

/** A task the org counts: open work, not a conversation, not an org node, not a plugin's own
 *  task, not a legacy sentinel. */
export function isOrgMember(task: OrgTaskLike): boolean {
  return task.phase !== 'COMPLETE' && isOrgWork(task);
}

/** Work the org would count while it is open, finished or not (the lock-screen card counts the
 *  finished ones, core/push/work-card.ts). */
export function isOrgWork(task: Pick<OrgTaskLike, 'org_role' | 'plugin_only' | 'walnut_agent' | 'project' | 'title'>): boolean {
  return !isOrgNode(task)
    && !isPluginOnlyTask(task)
    && !isAskLike(task)
    && !task.title.startsWith('.metadata');
}

/** A project's key in the org: its name folded, and '' for the Inbox whatever it is called
 *  ('' from an older row, or its name `Inbox`). */
export function projectKey(project: string | undefined): string {
  return isInboxProject(project) ? '' : (project ?? '').trim().toLowerCase();
}

/** A project as the org names it: its name, and '' for the Inbox (see projectKey). */
function orgProjectName(project: string | undefined): string {
  return isInboxProject(project) ? '' : (project ?? '').trim();
}

/** An Org node's key: the CEO, or a VP by its project. The Org page's row keys are the same
 *  strings (a watched task shows under the row of its node, org-pins.ts). */
export const ORG_MAIN_NODE = 'main';
export const orgProjectNode = (project: string | undefined): string => `project:${projectKey(project)}`;

function hasSession(task: OrgTaskLike): boolean {
  return !!(task.session_id || task.exec_session_id);
}

function refOf(task: OrgTaskLike): OrgNodeRef {
  const name = task.org_name?.trim();
  return { id: task.id, title: task.title, phase: task.phase, hasSession: hasSession(task), ...(name ? { name } : {}) };
}

// The user's state orders the work, as it counts it (a snoozed NEED_ACTION task is not first).
const STATE_RANK: Record<UserState, number> = { needs: 0, read: 1, working: 2, waiting: 3, done: 4 };

function compareWork(a: OrgTaskNode, b: OrgTaskNode, at: Map<string, string>): number {
  const rank = STATE_RANK[a.userState] - STATE_RANK[b.userState];
  if (rank) return rank;
  const ta = at.get(a.id) ?? '';
  const tb = at.get(b.id) ?? '';
  if (ta !== tb) return ta < tb ? 1 : -1;
  return a.id < b.id ? -1 : 1;
}

function add(into: OrgCounts, from: OrgCounts): void {
  into.open += from.open;
  into.running += from.running;
  into.needsYou += from.needsYou;
  into.toRead += from.toRead;
  into.waiting += from.waiting;
}

/** The user's status of a task: the stored one, else what its phase alone says (a task not yet derived). */
export function userStateOf(t: Pick<OrgTaskLike, 'phase' | 'user_status'>): UserState {
  if (t.phase === 'COMPLETE') return 'done';
  return t.user_status ? storedUserState(t.user_status) : fallbackUserState(t.phase);
}

function ownCounts(state: UserState): OrgCounts {
  return {
    open: 1,
    running: state === 'working' ? 1 : 0,
    needsYou: state === 'needs' ? 1 : 0,
    toRead: state === 'read' ? 1 : 0,
    waiting: state === 'waiting' ? 1 : 0,
  };
}

/** The one main agent: an open one first, then the newest. */
export function pickMain<T extends OrgTaskLike>(tasks: readonly T[]): T | undefined {
  let best: T | undefined;
  for (const t of tasks) {
    if (t.org_role !== 'main') continue;
    if (!best || better(t, best)) best = t;
  }
  return best;
}

/** The words that name Main, whatever its task is titled: its role and the UI's name for it. */
const MAIN_NAMES = ['main', 'main agent', CEO_LABEL.toLowerCase()];

/** A VP's name with each role word it is called by: "<name> VP", and an older build's "<name> lead"
 *  (read only: Walnut titles a VP with vpTaskTitle). */
function withRoleWords(name: string): string[] {
  return [VP_LABEL, 'lead'].map((word) => [name, word].join(' '));
}

/** One way to write a node's name: case, spacing and a leading "the" do not matter. */
function nodeNameKey(name: string | undefined): string {
  return (name ?? '').trim().toLowerCase().replace(/\s+/g, ' ').replace(/^the /, '');
}

/** `name` is one of the words that always name Main: no VP may go by it (org-node-edit.ts). */
export function namesMain(name: string): boolean {
  return MAIN_NAMES.includes(nodeNameKey(name));
}

/**
 * Every name an org node answers to (lowercase, as `orgNodeNamed` compares): Main by "Main",
 * "Main agent", "CEO" and its title; a VP by the name the user gave it (bare, "<name> VP",
 * "<name> lead"), the name the Org page shows, its title and "<project> VP" / "<project> lead".
 * Empty for any other task. A bare project name is not one of them: org_send reads that as the
 * project first (resolveOrgContact).
 */
export function orgNodeNames(task: OrgTaskLike): string[] {
  const names = new Set<string>();
  const add = (n: string | undefined) => { const k = nodeNameKey(n); if (k) names.add(k); };
  if (task.org_role === 'main') {
    for (const n of MAIN_NAMES) add(n);
    add(task.title);
  } else if (task.org_role === 'lead') {
    const own = task.org_name?.trim();
    if (own) { add(own); for (const n of withRoleWords(own)) add(n); }
    add(orgDisplayTitle(task));
    add(task.title);
    const project = (task.project ?? '').trim();
    if (project) for (const n of withRoleWords(project)) add(n);
  }
  return [...names];
}

/**
 * The org node `want` names (orgNodeNames): Main (the one pickMain picks), or the one open VP
 * that answers to it. A name two open VPs share names neither; a VP the user named outranks
 * one whose title or project merely reads the same.
 * 2026-11-11: a VP answering Main's note sent org_send to "Main" and was told
 * unknown_contact, because only a VP's user-given name was looked up.
 */
export function orgNodeNamed<T extends OrgTaskLike>(tasks: readonly T[], want: string): T | undefined {
  const key = nodeNameKey(want);
  if (!key) return undefined;
  const main = pickMain(tasks);
  if (main && orgNodeNames(main).includes(key)) return main;
  const leads = tasks.filter((t) => t.org_role === 'lead' && t.phase !== 'COMPLETE' && orgNodeNames(t).includes(key));
  if (leads.length <= 1) return leads[0];
  const named = leads.filter((t) => {
    const own = t.org_name?.trim();
    return !!own && [own, ...withRoleWords(own)].some((n) => nodeNameKey(n) === key);
  });
  return named.length === 1 ? named[0] : undefined;
}

/** The best of some leads: an open one first, then the oldest (stable across reads). */
function bestLead<T extends OrgTaskLike>(leads: readonly T[]): T | undefined {
  let best: T | undefined;
  for (const t of leads) {
    if (!best) { best = t; continue; }
    const open = (x: T) => (x.phase === 'COMPLETE' ? 1 : 0);
    if (open(t) !== open(best)) { if (open(t) < open(best)) best = t; continue; }
    if ((t.created_at ?? '') < (best.created_at ?? '')) best = t;
  }
  return best;
}

/** Does this lead lead `project` for another project (its `org_leads`)? */
export function leadsAlso(task: OrgTaskLike, project: string): boolean {
  // Its own fields first: a key is two new strings, and pickLead asks this of every task of the board.
  if (task.org_role !== 'lead' || !task.org_leads?.length) return false;
  const key = projectKey(project);
  return projectKey(task.project) !== key && task.org_leads.some((p) => projectKey(p) === key);
}

/** A project's OWN lead (its project is this one), whoever leads it now. */
export function pickOwnLead<T extends OrgTaskLike>(tasks: readonly T[], project: string): T | undefined {
  const key = projectKey(project);
  return bestLead(tasks.filter((t) => t.org_role === 'lead' && projectKey(t.project) === key));
}

/** A project's lead: the lead the user put it under (org_leads), else its own. */
export function pickLead<T extends OrgTaskLike>(tasks: readonly T[], project: string): T | undefined {
  return bestLead(tasks.filter((t) => leadsAlso(t, project))) ?? pickOwnLead(tasks, project);
}

/**
 * The lead that took `lead`'s own project over, when the user put that project under another VP:
 * `lead` then leads nothing (what it led moved with it, org-store.ts moveProjectNow) and is on its
 * way out. Undefined while it still leads its project or another one.
 */
export function successorOf<T extends OrgTaskLike>(tasks: readonly T[], lead: OrgTaskLike): T | undefined {
  if (lead.org_role !== 'lead' || lead.org_leads?.length) return undefined;
  const project = projectOrInbox(lead.project);
  const now = pickLead(tasks, project);
  return now && now.id !== lead.id && leadsAlso(now, project) ? now : undefined;
}

function better(a: OrgTaskLike, b: OrgTaskLike): boolean {
  const done = (x: OrgTaskLike) => (x.phase === 'COMPLETE' ? 1 : 0);
  if (done(a) !== done(b)) return done(a) < done(b);
  return (a.created_at ?? '') > (b.created_at ?? '');
}

/** The project whose lead leads `project`, when that is another project's lead (the Inbox's as `Inbox`). */
function vpOf(lead: OrgTaskLike, project: string): string | undefined {
  return projectKey(lead.project) !== projectKey(project) ? projectOrInbox(lead.project) : undefined;
}

/** The trees built so far, on globalThis (a test runner may load this module twice). */
const TREE_BUILDS = Symbol.for('open-walnut.orgTreeBuilds');
const builds = globalThis as { [TREE_BUILDS]?: number };
/** Tests: the trees built so far in this process (a send builds one, tests/core/send-before-store-ratchet.test.ts). */
export function _orgTreeBuildsForTest(): number { return builds[TREE_BUILDS] ?? 0; }

/** Build the whole org from the task list. */
export function buildOrgTree(all: readonly OrgTaskLike[]): OrgTree {
  builds[TREE_BUILDS] = (builds[TREE_BUILDS] ?? 0) + 1;
  // A task kept to a plugin's own view, or a test run's (src/core/test-run.ts), is in no part of
  // the tree: not a member, and not a lead that keeps an empty project on the chart.
  const tasks = all.filter((t) => !isPluginOnlyTask(t));
  const members = tasks.filter(isOrgMember);
  // Only a lead can lead a project (pickLead reads no other task): picked from these, the tree costs
  // one pass of the board, not one a project.
  const leads = tasks.filter((t) => t.org_role === 'lead');
  const byId = new Map(members.map((t) => [t.id, t]));
  const at = new Map(members.map((t) => [t.id, t.updated_at ?? t.created_at ?? '']));
  const children = new Map<string, OrgTaskLike[]>();
  const roots: OrgTaskLike[] = [];
  for (const t of members) {
    const parent = t.parent_task_id ? byId.get(t.parent_task_id) : undefined;
    if (parent && parent.id !== t.id) {
      const list = children.get(parent.id);
      if (list) list.push(t);
      else children.set(parent.id, [t]);
    } else {
      roots.push(t);
    }
  }

  const placed = new Set<string>();
  const nodeOf = (t: OrgTaskLike): OrgTaskNode => {
    placed.add(t.id);
    const userState = userStateOf(t);
    const counts = ownCounts(userState);
    const workers: OrgTaskNode[] = [];
    for (const c of children.get(t.id) ?? []) {
      if (placed.has(c.id)) continue;
      const child = nodeOf(c);
      add(counts, child.counts);
      workers.push(child);
    }
    workers.sort((a, b) => compareWork(a, b, at));
    return {
      kind: 'task', id: t.id, title: t.title, project: orgProjectName(t.project), phase: t.phase,
      userState, hasSession: hasSession(t), director: isDirector(t.director, workers.length), workers, counts,
    };
  };

  const teamsByProject = new Map<string, { project: string; teams: OrgTaskNode[] }>();
  const placeRoot = (t: OrgTaskLike) => {
    const node = nodeOf(t);
    const key = projectKey(t.project);
    const bucket = teamsByProject.get(key) ?? { project: orgProjectName(t.project), teams: [] };
    bucket.teams.push(node);
    teamsByProject.set(key, bucket);
  };
  for (const t of roots) placeRoot(t);
  // A corrupted parent loop has no root; break it at its first member.
  for (const t of members) if (!placed.has(t.id)) placeRoot(t);

  const projects: OrgProjectNode[] = [];
  const total: OrgCounts = { ...ZERO };
  for (const { project, teams } of teamsByProject.values()) {
    teams.sort((a, b) => compareWork(a, b, at));
    const counts: OrgCounts = { ...ZERO };
    for (const team of teams) add(counts, team.counts);
    add(total, counts);
    const picked = pickLead(leads, project);
    // A completed lead talks to no one; the next contact reopens it.
    const lead = picked && picked.phase !== 'COMPLETE' ? picked : undefined;
    // Every project is a VP's (2026-11-21, the Inbox too): one of one team has no VP until its
    // first contact makes one, as one of several does; its task is never drawn as that VP.
    const needsLead = teams.length > 0;
    const contactId = lead?.id;
    const vp = lead ? vpOf(lead, project) : undefined;
    projects.push({
      kind: 'project', project, needsLead, teams, counts,
      ...(lead ? { lead: refOf(lead) } : {}),
      ...(contactId ? { contactId } : {}),
      ...(vp ? { vp } : {}),
    });
  }
  // A lead whose project has no open work right now still leads it, and so does
  // every project put under it.
  for (const t of leads) {
    if (t.phase === 'COMPLETE') continue;
    for (const name of [t.project ?? '', ...(t.org_leads ?? [])]) {
      const key = projectKey(name);
      if (teamsByProject.has(key) || projects.some((p) => projectKey(p.project) === key)) continue;
      const lead = pickLead(leads, name);
      if (!lead || lead.phase === 'COMPLETE') continue;
      const project = projectKey(lead.project) === key ? orgProjectName(lead.project) : orgProjectName(name);
      const vp = vpOf(lead, project);
      projects.push({
        kind: 'project', project, needsLead: false, teams: [], counts: { ...ZERO }, lead: refOf(lead), contactId: lead.id,
        ...(vp ? { vp } : {}),
      });
    }
  }
  projects.sort((a, b) => {
    if (!a.project !== !b.project) return a.project ? -1 : 1; // the Inbox last
    return b.counts.needsYou - a.counts.needsYou
      || b.counts.running - a.counts.running
      || b.counts.open - a.counts.open
      || a.project.localeCompare(b.project);
  });

  const main = pickMain(tasks);
  const routers = [
    ...tasks.filter((task) => task.org_role === 'router' && task.phase !== 'COMPLETE').map((task) => ({
      ...refOf(task), areaId: task.router_area_id, links: task.router_links ?? [], paused: task.router_paused !== false,
    })),
    ...tasks.filter((task) => task.self_router && !task.org_role && task.phase !== 'COMPLETE' && !task.plugin_only).map((task) => ({
      ...refOf(task), ...(task.self_router!.name ? { name: task.self_router!.name } : {}),
      links: task.self_router!.links ?? [], paused: false, self: true as const,
    })),
  ];
  return { ...(main ? { main: refOf(main) } : {}), ...(routers.length ? { routers } : {}), projects, counts: total };
}

/** The project a name points at, case-insensitively; '' or "inbox" is the Inbox. */
export function findProjectNode(tree: OrgTree, name: string): OrgProjectNode | undefined {
  const key = projectKey(name);
  return tree.projects.find((p) => projectKey(p.project) === key);
}

// ── The main agent's update note ──

/** What the main agent was last told, per project key. */
export interface OrgDigestState {
  /** When the counts were last told: the folded part of the note waits DIGEST_FOLD_MS from here. */
  at: string;
  needsYou: Record<string, number>;
  /** OrgAlert keys already told. Absent in a state written before alerts existed. */
  alerts?: string[];
}

export interface OrgDigestLine {
  project: string;
  done: number;
  added: number;
  needsYou: number;
  /** needsYou changed since the last note. */
  needsYouChanged: boolean;
}

/** Projects whose work moved since `prev.at`, busiest first. The state to store next comes with it. */
export function orgDigest(
  tasks: readonly OrgTaskLike[],
  prev: OrgDigestState | undefined,
  now: string,
): { lines: OrgDigestLine[]; next: OrgDigestState } {
  const tree = buildOrgTree(tasks);
  const needsYou: Record<string, number> = {};
  const names = new Map<string, string>();
  for (const p of tree.projects) {
    needsYou[projectKey(p.project)] = p.counts.needsYou;
    names.set(projectKey(p.project), p.project);
  }
  const next: OrgDigestState = { at: now, needsYou };
  if (!prev) return { lines: [], next };

  const done = new Map<string, number>();
  const added = new Map<string, number>();
  for (const t of tasks) {
    if (isOrgNode(t) || isPluginOnlyTask(t) || isAskLike(t) || t.title.startsWith('.metadata')) continue;
    const key = projectKey(t.project);
    if (!names.has(key)) names.set(key, (t.project ?? '').trim());
    if (t.phase === 'COMPLETE' && t.completed_at && t.completed_at > prev.at) done.set(key, (done.get(key) ?? 0) + 1);
    if (t.created_at && t.created_at > prev.at && t.phase !== 'COMPLETE') added.set(key, (added.get(key) ?? 0) + 1);
  }
  const keys = new Set([...done.keys(), ...added.keys(), ...Object.keys(needsYou), ...Object.keys(prev.needsYou)]);
  const lines: OrgDigestLine[] = [];
  for (const key of keys) {
    const now_ = needsYou[key] ?? 0;
    const before = prev.needsYou[key] ?? 0;
    const line: OrgDigestLine = {
      project: names.get(key) ?? key,
      done: done.get(key) ?? 0,
      added: added.get(key) ?? 0,
      needsYou: now_,
      needsYouChanged: now_ !== before,
    };
    if (line.done || line.added || line.needsYouChanged) lines.push(line);
  }
  lines.sort((a, b) => (b.needsYou - a.needsYou) || ((b.done + b.added) - (a.done + a.added)) || a.project.localeCompare(b.project));
  return { lines, next };
}

/** Most project lines one note carries; the rest are counted. */
export const DIGEST_MAX_LINES = 6;

/** One short line per moved project. */
export function formatDigestLine(line: OrgDigestLine): string {
  const parts: string[] = [];
  if (line.done) parts.push(`${line.done} done`);
  if (line.added) parts.push(`${line.added} new`);
  if (line.needsYou) parts.push(`${line.needsYou} waiting on the user`);
  else if (line.needsYouChanged) parts.push('nothing waiting on the user now');
  return `${line.project || 'Inbox'}: ${parts.join(', ')}`;
}

/**
 * Something in the org that newly needs the user, found on the session records
 * (org-store.ts orgAlerts): an agent asking the user a question, a tool waiting
 * for approval, a session that failed. Counts going up and down are not alerts.
 */
export interface OrgAlert {
  /** One per occurrence (a new prompt or a new failure is a new key), so each is told once. */
  key: string;
  project: string;
  /** Named with every title, so a session can link the task (2026-10-30: an alert without it became a link to nothing). */
  taskId: string;
  title: string;
  /** `machine`: stopped by the machine in a project with no lead; told to Main as background,
   *  never under "Needs the user now" (org-store.ts orgAlerts). */
  kind: 'question' | 'permission' | 'error' | 'machine';
  tool?: string;
  /** machine only: what stopped it (session-error-kind.ts infraStopCause). */
  cause?: 'host' | 'restart' | 'process';
}

/**
 * Count-only moves (done, new, what waits on the user) reach the main agent at
 * most this often, folded into one note; an alert rides the next message. On
 * 2026-10-24 Main carried 18 notes in ten hours, most of them a count of tasks
 * handed back moving by one.
 */
export const DIGEST_FOLD_MS = 30 * 60_000;

export interface OrgNotePlan {
  /** 'none' = nothing to say now; 'alerts' = only what newly needs the user; 'full' = the folded counts too. */
  kind: 'none' | 'alerts' | 'full';
  /** The alerts to tell: the ones not told before, at most `maxAlerts`. */
  alerts: OrgAlert[];
  /** Fresh alerts past `maxAlerts`: counted now, named on a later message (they stay untold). */
  more: number;
  /** The state to store once the note is told. */
  next: OrgDigestState;
}

/** What the next message into the main agent carries, given the last state told and what stands now. */
export function planOrgNote(
  prev: OrgDigestState,
  digest: { lines: readonly OrgDigestLine[]; next: OrgDigestState },
  alerts: readonly OrgAlert[],
  nowMs: number,
  foldMs = DIGEST_FOLD_MS,
  maxAlerts = DIGEST_MAX_LINES,
): OrgNotePlan {
  // A state from before alerts existed told none of them: what needs the user at that
  // moment is the baseline, as everything is on a first message.
  const told = new Set(prev.alerts ?? alerts.map((a) => a.key));
  const fresh = alerts.filter((a) => !told.has(a.key));
  const shown = fresh.slice(0, maxAlerts);
  const unshown = new Set(fresh.slice(maxAlerts).map((a) => a.key));
  // Recorded as told: what is current, minus what this note only counts.
  const keys = alerts.map((a) => a.key).filter((k) => !unshown.has(k));
  const more = fresh.length - shown.length;
  const foldDue = digest.lines.length > 0 && !(nowMs - Date.parse(prev.at) < foldMs);
  if (foldDue) return { kind: 'full', alerts: shown, more, next: { ...digest.next, alerts: keys } };
  const kept: OrgDigestState = { at: prev.at, needsYou: prev.needsYou, alerts: keys };
  return { kind: fresh.length ? 'alerts' : 'none', alerts: shown, more, next: kept };
}

/** One short line per alert. */
export function formatAlertLine(alert: OrgAlert): string {
  if (alert.kind === 'machine') {
    const by = alert.cause === 'host' ? 'its host went away' : alert.cause === 'restart' ? 'Walnut restarted' : 'its process stopped';
    return `${alert.project || 'Inbox'}: "${alert.title}" (${alert.taskId}) stopped because ${by}; Walnut resumes it once that clears (restart it if it has not)`;
  }
  const what = alert.kind === 'question' ? 'asks the user a question'
    : alert.kind === 'permission' ? `waits for the user to approve ${alert.tool || 'a tool'}`
      : 'stopped on an error';
  return `${alert.project || 'Inbox'}: "${alert.title}" (${alert.taskId}) ${what}`;
}
