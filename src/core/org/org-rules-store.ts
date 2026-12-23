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
import { createHash } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { tasksByIdOf } from '../task-tree-index.js';
import type { Task } from '../types.js';
import { nodeArtifactsDir } from '../artifacts/paths.js';
import { withFileLock } from '../../utils/file-lock.js';
import { screenSkillWrite } from '../memory-safety.js';
import { matchIdRef } from '../../lib/id-ref.js';
import { isOrgMember, isPluginOnlyTask, orgDisplayTitle, orgNodeNamed, pickLead, pickMain } from './org-tree.js';
import { isDirector } from './org-directors.js';
import {
  orgRuleList, orgRuleProblem, parseOrgRules, renderOrgRules, tidyRuleText,
  type OrgRuleItem, type OrgRuleKind, type OrgRuleLevel, type OrgRuleProblemCode, type OrgRulesDoc,
} from './org-rules.js';

export const ORG_RULES_FILE = 'org-rules.md';
export const orgRulesFileOf = (nodeId: string): string => path.join(nodeArtifactsDir(nodeId), ORG_RULES_FILE);

export class OrgRulesError extends Error {
  constructor(readonly code: OrgRuleProblemCode | 'unknown_node' | 'not_a_node' | 'bad_index' | 'bad_kind' | 'blocked' | 'changed', readonly status: number, message: string) {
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

/** The file's text; '' when there is none. Any other failure throws: an unread file is never an empty one. */
async function readFileText(file: string): Promise<string> {
  try {
    return await fsp.readFile(file, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw err;
  }
}

/** A node's two lists; empty when it has none. Throws when the file is there and cannot be read. */
export async function readOrgRules(nodeId: string): Promise<OrgRulesDoc> {
  return parseOrgRules(await readFileText(orgRulesFileOf(nodeId)));
}

/**
 * The task list's index: tasks by id and each task's open org workers, as the Org tree counts them
 * (isOrgMember). Kept per list: orgTaskView answers the same frozen list until the store changes, so a
 * session's every send (the hint's identity) costs no walk of the whole board.
 */
interface TaskIndex { byId: ReadonlyMap<string, Task>; workers: Map<string, number> }
const indexes = new WeakMap<readonly Task[], TaskIndex>();
function indexOf(all: readonly Task[]): TaskIndex {
  let ix = indexes.get(all);
  if (ix) return ix;
  const byId = tasksByIdOf(all);
  const workers = new Map<string, number>();
  for (const t of all) if (t.parent_task_id && t.parent_task_id !== t.id && isOrgMember(t)) workers.set(t.parent_task_id, (workers.get(t.parent_task_id) ?? 0) + 1);
  ix = { byId, workers };
  indexes.set(all, ix);
  return ix;
}

/** The layer `task` keeps rules for, or null when it is no node (a closed task, or one that leads no team). */
export function nodeLevelOf(task: Task, all: readonly Task[]): OrgRuleLevel | null {
  if (task.org_role === 'main') return 'ceo';
  if (task.org_role === 'lead') return 'vp';
  if (task.org_role || isPluginOnlyTask(task) || task.walnut_agent || task.phase === 'COMPLETE') return null;
  // The Org page's own rule, so every node that takes rules is one the user can open there.
  return isDirector(task.director, indexOf(all).workers.get(task.id) ?? 0) ? 'director' : null;
}

const asNode = (task: Task, level: OrgRuleLevel): OrgRuleNode => ({ id: task.id, name: orgDisplayTitle(task), level });

/** `task` as a node that keeps rules, or null. */
export function orgRuleNodeOf(task: Task, all: readonly Task[]): OrgRuleNode | null {
  const level = nodeLevelOf(task, all);
  return level ? asNode(task, level) : null;
}

const GLOBAL_WORDS = new Set(['global', 'ceo', 'main', 'org']);
/** A task id's start names it only from this long: a short word is a VP's name, never a stray id. */
const ID_PREFIX_MIN = 8;

/**
 * The node `ref` names: "global" (or "CEO", "Main") for the CEO, a VP's name, or a task id (whole, or
 * at least ID_PREFIX_MIN of its start). A task that leads no team is refused: a Director takes rules,
 * one task alone does not.
 */
export function resolveOrgRuleNode(ref: string, all: readonly Task[]): OrgRuleNode {
  const want = ref.trim();
  if (!want) throw new OrgRulesError('unknown_node', 400, 'Name the node: "global" for the CEO, a VP\'s name, or a task id.');
  if (GLOBAL_WORDS.has(want.toLowerCase())) {
    const main = pickMain(all);
    if (!main) throw new OrgRulesError('unknown_node', 404, 'The org has no CEO yet: open the Org page once to make it.');
    return asNode(main, 'ceo');
  }
  const named = orgNodeNamed(all, want);
  const byId = named ? [] : matchIdRef(all, want).filter((t) => t.id === want || want.length >= ID_PREFIX_MIN);
  const task = named ?? (byId.length === 1 ? byId[0] : undefined);
  if (!task) throw new OrgRulesError('unknown_node', 404, byId.length > 1 ? `"${want}" names ${byId.length} tasks: give the whole id.` : `No org node "${want}".`);
  const level = nodeLevelOf(task, all);
  if (!level) {
    throw new OrgRulesError('not_a_node', 400, `"${task.title}" leads no open team, so it keeps no ORG rules: they live on the CEO ("global"), a VP or a Director. Make it a Director first, or write them on the node above it.`);
  }
  return asNode(task, level);
}

/**
 * The nodes whose rules `task`'s session reads, broadest first: the CEO, the VP of its project (the
 * Inbox's for a task with none; or itself, a VP), then every open Director above it down to itself.
 * None for a plugin's task or Walnut's own agents (asks included, as for the team guidance). No area
 * check (team.ts managerOf has one): these are the user's own words for his org, and "global" is his.
 */
export function orgRuleNodesFor(task: Task, all: readonly Task[]): OrgRuleNode[] {
  // Main and the VPs are walnut_agent tasks too.
  if (isPluginOnlyTask(task) || (task.walnut_agent && task.org_role !== 'main' && task.org_role !== 'lead')) return [];
  const out: OrgRuleNode[] = [];
  const seen = new Set<string>();
  const add = (t: Task | undefined, level: OrgRuleLevel) => {
    if (!t || seen.has(t.id) || t.phase === 'COMPLETE') return;
    seen.add(t.id);
    out.push(asNode(t, level));
  };
  add(pickMain(all), 'ceo');
  if (task.org_role === 'main') return out;
  if (task.org_role === 'lead') { add(task, 'vp'); return out; }
  if (task.org_role) return out;
  add(pickLead(all, task.project ?? ''), 'vp');
  // Up the parent chain; a corrupted loop stops at the first task seen twice.
  const { byId } = indexOf(all);
  const chain: Task[] = [];
  const walked = new Set<string>();
  for (let t: Task | undefined = task; t && !walked.has(t.id) && chain.length < 32; t = t.parent_task_id ? byId.get(t.parent_task_id) : undefined) {
    walked.add(t.id);
    chain.push(t);
  }
  for (const t of chain.reverse()) if (nodeLevelOf(t, all) === 'director') add(t, 'director');
  return out;
}

/** The layers that hold anything, for `task`'s session (org-rules-hint.ts) and org_rules. */
export async function orgRuleLayersFor(task: Task, all: readonly Task[]): Promise<OrgRulesLayer[]> {
  const nodes = orgRuleNodesFor(task, all);
  const docs = await Promise.all(nodes.map((n) => readOrgRules(n.id)));
  return nodes.map((n, i) => ({ ...n, doc: docs[i]!, file: orgRulesFileOf(n.id) })).filter((l) => l.doc.rules.length || l.doc.memory.length);
}

/**
 * An item's revision: a short digest of its words, its source and when it was written, so an edit or
 * delete names exactly the version its caller saw (the Org page sends it), never the same words deleted
 * and written again since, and never puts the words in a URL.
 */
export const orgRuleRev = (item: OrgRuleItem): string =>
  createHash('sha256').update(`${item.text}\n${item.source ?? ''}\n${item.at ?? ''}`).digest('hex').slice(0, 12);

export type OrgRuleWrite =
  | { action: 'add'; kind: OrgRuleKind; text: string; source?: string }
  | { action: 'edit'; kind: OrgRuleKind; n: number; text?: string; source?: string; rev?: string }
  | { action: 'delete'; kind: OrgRuleKind; n: number; rev?: string };


/**
 * Change one item of `node`'s lists, under the file's lock: add one, edit item `n` (1-based: its words,
 * its source or both; a source of "" takes it off), or delete item `n`. Every limit is checked here, the
 * one door every writer goes through (the route, the op, the Org page). Returns the lists after it.
 */
export async function writeOrgRule(node: OrgRuleNode, change: OrgRuleWrite, by: string, nowMs = Date.now()): Promise<OrgRulesDoc> {
  if (change.kind !== 'rule' && change.kind !== 'memory') throw new OrgRulesError('bad_kind', 400, '`kind` is "rule" or "memory".');
  const file = orgRulesFileOf(node.id);
  return withFileLock(file, async () => {
    // A read that fails (not a missing file) throws: written over, an unread list would be lost.
    const doc = parseOrgRules(await readFileText(file));
    const list = orgRuleList(doc, change.kind);
    const index = change.action === 'add' ? undefined : change.n - 1;
    const outside = index !== undefined && (!Number.isInteger(index) || index < 0 || index >= list.length);
    // The version the caller saw at n (orgRuleRev): any other, or none left at n, is refused, checked
    // under the lock so nothing changes between the check and the write.
    if (change.action !== 'add' && change.rev !== undefined && (outside || change.rev !== orgRuleRev(list[index!]!))) {
      throw new OrgRulesError('changed', 409, `Item ${change.n} is no longer the one you opened: the list changed since. Read it again (org_rules) and use its new number.`);
    }
    if (outside) {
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
