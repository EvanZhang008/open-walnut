/**
 * Where ORG rules and memory live and who reads them (org-rules.ts is the format and the limits).
 *
 *   artifacts/<the node's folder>/org-rules.md   one file per node (paths.ts nodeArtifactsDir)
 *
 * A node is the CEO (Main: its rules reach every session), a VP (a lead: the sessions of every project
 * it leads) or a Director (a task that leads a team: the tasks below it, and itself). The server holds
 * the limits at every write: the 21st item, a fourth sentence or a long item is refused with what to do.
 * A file edited by hand past them is read up to the limit, and org_rules says what was left out.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Task } from '../types.js';
import { nodeArtifactsDir } from '../artifacts/paths.js';
import { withFileLock } from '../../utils/file-lock.js';
import { screenSkillWrite } from '../memory-safety.js';
import { matchIdRef } from '../../lib/id-ref.js';
import { isPluginOnlyTask, orgDisplayTitle, orgNodeNamed, pickLead, pickMain } from './org-tree.js';
import { isDirector } from './org-directors.js';
import {
  orgRuleList, orgRuleProblem, parseOrgRules, renderOrgRules, tidyRuleText,
  type OrgRuleItem, type OrgRuleKind, type OrgRuleLevel, type OrgRuleProblemCode, type OrgRulesDoc,
} from './org-rules.js';

export const ORG_RULES_FILE = 'org-rules.md';
export const orgRulesFileOf = (nodeId: string): string => path.join(nodeArtifactsDir(nodeId), ORG_RULES_FILE);

export class OrgRulesError extends Error {
  constructor(readonly code: OrgRuleProblemCode | 'unknown_node' | 'not_a_node' | 'bad_index' | 'bad_kind' | 'blocked', readonly status: number, message: string) {
    super(message);
  }
}

export interface OrgRuleNode {
  id: string;
  name: string;
  level: OrgRuleLevel;
}

export interface OrgRulesLayer extends OrgRuleNode {
  doc: OrgRulesDoc;
  file: string;
}

/** A node's two lists; empty when it has none. */
export async function readOrgRules(nodeId: string): Promise<OrgRulesDoc> {
  const text = await fsp.readFile(orgRulesFileOf(nodeId), 'utf-8').catch(() => '');
  return parseOrgRules(text);
}

const openWorkers = (task: Task, all: readonly Task[]): number =>
  all.filter((t) => t.parent_task_id === task.id && t.phase !== 'COMPLETE').length;

/** The layer `task` keeps rules for, or null when it is no node (a task that leads no team). */
export function nodeLevelOf(task: Task, all: readonly Task[]): OrgRuleLevel | null {
  if (task.org_role === 'main') return 'ceo';
  if (task.org_role === 'lead') return 'vp';
  if (task.org_role || isPluginOnlyTask(task) || task.walnut_agent) return null;
  return isDirector(task.director, openWorkers(task, all)) ? 'director' : null;
}

const asNode = (task: Task, level: OrgRuleLevel): OrgRuleNode => ({ id: task.id, name: orgDisplayTitle(task), level });

const GLOBAL_WORDS = new Set(['global', 'ceo', 'main', 'org']);

/**
 * The node `ref` names: "global" (or "CEO", "Main") for the CEO, a VP's name, or a task id (whole or
 * its start). A task that leads no team is refused: a Director takes rules, one task alone does not.
 */
export function resolveOrgRuleNode(ref: string, all: readonly Task[]): OrgRuleNode {
  const want = ref.trim();
  if (!want) throw new OrgRulesError('unknown_node', 400, 'Name the node: "global" for the CEO, a VP\'s name, or a task id.');
  const main = GLOBAL_WORDS.has(want.toLowerCase()) ? pickMain(all) : undefined;
  if (GLOBAL_WORDS.has(want.toLowerCase()) && !main) throw new OrgRulesError('unknown_node', 404, 'The org has no CEO yet: open the Org page once to make it.');
  const byId = matchIdRef(all, want);
  const task = main ?? (byId.length === 1 ? byId[0] : undefined) ?? orgNodeNamed(all, want);
  if (!task) throw new OrgRulesError('unknown_node', 404, byId.length > 1 ? `"${want}" names ${byId.length} tasks: give the whole id.` : `No org node "${want}".`);
  const level = nodeLevelOf(task, all);
  if (!level) {
    throw new OrgRulesError('not_a_node', 400, `"${task.title}" leads no team, so it keeps no ORG rules: they live on the CEO ("global"), a VP or a Director. Make it a Director first, or write them on the node above it.`);
  }
  return asNode(task, level);
}

/**
 * The nodes whose rules `task`'s session reads, broadest first: the CEO, the VP of its project (or
 * itself, a VP), then every Director above it down to itself. None for a plugin's task or Walnut's own agents.
 */
export function orgRuleNodesFor(task: Task, all: readonly Task[]): OrgRuleNode[] {
  // Walnut's own agents (the reflection, a router) read none; Main and the VPs are walnut_agent tasks too.
  if (isPluginOnlyTask(task) || (task.walnut_agent && task.org_role !== 'main' && task.org_role !== 'lead')) return [];
  const out: OrgRuleNode[] = [];
  const seen = new Set<string>();
  const add = (t: Task | undefined, level: OrgRuleLevel) => {
    if (!t || seen.has(t.id)) return;
    seen.add(t.id);
    out.push(asNode(t, level));
  };
  const main = pickMain(all);
  if (main && main.phase !== 'COMPLETE') add(main, 'ceo');
  if (task.org_role === 'main') return out;
  if (task.org_role === 'lead') { add(task, 'vp'); return out; }
  if (task.org_role) return out;
  const project = (task.project ?? '').trim();
  if (project) add(pickLead(all, project), 'vp');
  // Up the parent chain; a corrupted loop stops at the first task seen twice.
  const byId = new Map(all.map((t) => [t.id, t]));
  const chain: Task[] = [];
  const walked = new Set<string>();
  for (let t: Task | undefined = task; t && !walked.has(t.id) && chain.length < 32; t = t.parent_task_id ? byId.get(t.parent_task_id) : undefined) {
    walked.add(t.id);
    chain.push(t);
  }
  for (const t of chain.reverse()) if (!t.org_role && nodeLevelOf(t, all) === 'director') add(t, 'director');
  return out;
}

/** The layers that hold anything, for `task`'s session (org-rules-hint.ts) and org_rules. */
export async function orgRuleLayersFor(task: Task, all: readonly Task[]): Promise<OrgRulesLayer[]> {
  const nodes = orgRuleNodesFor(task, all);
  const docs = await Promise.all(nodes.map((n) => readOrgRules(n.id)));
  return nodes.map((n, i) => ({ ...n, doc: docs[i]!, file: orgRulesFileOf(n.id) })).filter((l) => l.doc.rules.length || l.doc.memory.length);
}

export type OrgRuleWrite =
  | { action: 'add'; kind: OrgRuleKind; text: string; source?: string }
  | { action: 'edit'; kind: OrgRuleKind; n: number; text?: string; source?: string }
  | { action: 'delete'; kind: OrgRuleKind; n: number };


/**
 * Change one item of `node`'s lists, under the file's lock: add one, edit item `n` (1-based: its words,
 * its source or both; a source of "" takes it off), or delete item `n`. Every limit is checked here, the
 * one door every writer goes through (the route, the op, the Org page). Returns the lists after it.
 */
export async function writeOrgRule(node: OrgRuleNode, change: OrgRuleWrite, by: string, nowMs = Date.now()): Promise<OrgRulesDoc> {
  if (change.kind !== 'rule' && change.kind !== 'memory') throw new OrgRulesError('bad_kind', 400, '`kind` is "rule" or "memory".');
  const file = orgRulesFileOf(node.id);
  return withFileLock(file, async () => {
    const doc = parseOrgRules(await fsp.readFile(file, 'utf-8').catch(() => ''));
    const list = orgRuleList(doc, change.kind);
    const index = change.action === 'add' ? undefined : change.n - 1;
    if (index !== undefined && (!Number.isInteger(index) || index < 0 || index >= list.length)) {
      throw new OrgRulesError('bad_index', 400, `${node.name} has ${list.length} ${change.kind === 'rule' ? 'rules' : 'memories'}: n is 1 to ${list.length}.`);
    }
    if (change.action === 'delete') {
      list.splice(index!, 1);
    } else {
      const was = index === undefined ? undefined : list[index];
      const text = change.text !== undefined ? change.text : was?.text ?? '';
      const source = change.source !== undefined ? change.source : was?.source;
      const problem = orgRuleProblem(doc, change.kind, text, source, index);
      if (problem) throw new OrgRulesError(problem.code, 400, problem.message);
      const tidy = tidyRuleText(text);
      // Every session reads these as rules: no instruction-override or credential text, as a skill.
      const blocked = screenSkillWrite(`${tidy} ${source ?? ''}`, 'ORG rule');
      if (blocked) throw new OrgRulesError('blocked', 400, blocked);
      const src = source !== undefined ? tidyRuleText(source) : '';
      const item: OrgRuleItem = { text: tidy, ...(src ? { source: src } : {}), at: new Date(nowMs).toISOString(), by };
      if (index === undefined) list.push(item);
      else list[index] = item;
    }
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, renderOrgRules(node.name, doc), 'utf-8');
    await fsp.rename(tmp, file);
    return doc;
  });
}
