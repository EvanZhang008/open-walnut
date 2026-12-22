/**
 * buildOrgTree as trunk had it before it picked a project's lead from the leads alone (commit
 * 6bef91a1c1, src/core/org/org-tree.ts): the reference tests/core/org/org-tree-lead-pool.test.ts
 * holds the tree to, field by field. Here pickLead reads every task of the board, once a project.
 * Its private helpers are copied as they were; the exported ones come from the module. Kept as it
 * was: a change to the tree's rules is made in the module and copied here by hand, so the two are
 * compared on the same rules, its picks still over the whole board (the test reads this file's text
 * for that). The file may go once a change to the rules would have to be made in both: the lasting
 * guard is the test's second case, which needs no copy.
 */
import type { UserState } from '../../../src/core/user-status.js'
import { isInboxProject, projectOrInbox } from '../../../src/core/inbox-project.js'
import { isDirector } from '../../../src/core/org/org-directors.js'
import {
  isOrgMember, isPluginOnlyTask, pickLead, pickMain, projectKey, userStateOf,
  type OrgCounts, type OrgNodeRef, type OrgProjectNode, type OrgTaskLike, type OrgTaskNode, type OrgTree,
} from '../../../src/core/org/org-tree.js'

const ZERO: OrgCounts = { open: 0, running: 0, needsYou: 0, toRead: 0, waiting: 0 };

function orgProjectName(project: string | undefined): string {
  return isInboxProject(project) ? '' : (project ?? '').trim();
}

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


function ownCounts(state: UserState): OrgCounts {
  return {
    open: 1,
    running: state === 'working' ? 1 : 0,
    needsYou: state === 'needs' ? 1 : 0,
    toRead: state === 'read' ? 1 : 0,
    waiting: state === 'waiting' ? 1 : 0,
  };
}

function vpOf(lead: OrgTaskLike, project: string): string | undefined {
  return projectKey(lead.project) !== projectKey(project) ? projectOrInbox(lead.project) : undefined;
}

export function buildOrgTreeBeforeLeadPool(all: readonly OrgTaskLike[]): OrgTree {
  // A task kept to a plugin's own view, or a test run's (src/core/test-run.ts), is in no part of
  // the tree: not a member, and not a lead that keeps an empty project on the chart.
  const tasks = all.filter((t) => !isPluginOnlyTask(t));
  const members = tasks.filter(isOrgMember);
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
    const picked = pickLead(tasks, project);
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
  for (const t of tasks) {
    if (t.org_role !== 'lead' || t.phase === 'COMPLETE') continue;
    for (const name of [t.project ?? '', ...(t.org_leads ?? [])]) {
      const key = projectKey(name);
      if (teamsByProject.has(key) || projects.some((p) => projectKey(p.project) === key)) continue;
      const lead = pickLead(tasks, name);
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
