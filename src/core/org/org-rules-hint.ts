/**
 * The `org-rules` message hint (hints/hint-registry.ts): the ORG rules and memory of every node above
 * a session's task (org-rules-store.ts orgRuleNodesFor), at its start, after a compaction, and when
 * they change (then only what changed). A session with none above it hears nothing.
 *
 * Never cut: each list holds at most ORG_RULES_MAX items of at most ORG_RULE_CHARS_MAX characters, the
 * server's limit at every write (org-rules.ts), so the text is bounded by the layers a task has.
 */
import type { Task } from '../types.js';
import { screenDocumentForPrompt } from '../memory-safety.js';
import { ORG_RULES_MAX, readableItems, type OrgRuleItem, type OrgRuleKind } from './org-rules.js';
import type { OrgRulesLayer } from './org-rules-store.js';

export interface OrgRulesState {
  layers: Array<{ name: string; file: string; rules: OrgRuleItem[]; memory: OrgRuleItem[]; over: number }>;
}

export async function orgRulesFor(task: Task | undefined | null): Promise<OrgRulesState | null> {
  if (!task) return null;
  // Read on demand: the hint registry loads this file, and the org's modules must not load with it.
  const [{ orgTaskView }, { orgRuleLayersFor }] = await Promise.all([import('./org-store.js'), import('./org-rules-store.js')]);
  const layers = await orgRuleLayersFor(task, await orgTaskView());
  return layers.length ? { layers: layers.map(stateLayer) } : null;
}

function stateLayer(l: OrgRulesLayer): OrgRulesState['layers'][number] {
  const rules = readableItems(l.doc.rules);
  const memory = readableItems(l.doc.memory);
  return { name: l.name, file: l.file, rules: rules.items, memory: memory.items, over: rules.over + memory.over };
}

const itemText = (i: OrgRuleItem): string => `${i.text}${i.source ? ` (source: ${i.source})` : ''}`;
const HEAD = 'ORG rules and memory, set for the org above this task, broadest first. Follow every rule; the user\'s own newer words win. Memory is what the org learned: use it before you repeat a mistake.';
const listHead = (name: string, kind: OrgRuleKind): string => `${name}, ${kind === 'rule' ? 'rules' : 'memory'}:`;

/** One row per item, as the identity and the change text compare them. */
function rows(s: OrgRulesState): Array<{ layer: string; kind: OrgRuleKind; row: string }> {
  return s.layers.flatMap((l) => (['rule', 'memory'] as const).flatMap((kind) =>
    (kind === 'rule' ? l.rules : l.memory).map((i) => ({ layer: l.name, kind, row: `${listHead(l.name, kind)} ${itemText(i)}` }))));
}

export function orgRulesIdentity(s: OrgRulesState): string {
  return rows(s).map((r) => r.row).join('\n');
}

export function orgRulesText(s: OrgRulesState): string {
  const out = [HEAD];
  for (const l of s.layers) {
    for (const kind of ['rule', 'memory'] as const) {
      const items = kind === 'rule' ? l.rules : l.memory;
      if (!items.length) continue;
      out.push(listHead(l.name, kind), ...items.map((i, n) => `${n + 1}. ${itemText(i)}`));
    }
    if (l.over) out.push(`(${l.over} more in ${l.file} are past the limit of ${ORG_RULES_MAX} a list and not in force.)`);
  }
  // The file can be edited by hand: screened as the team guidance is.
  return screenDocumentForPrompt(out.join('\n'), 'ORG rules');
}

/** A row that left is named by its start: the session holds its whole text. */
const GONE_SHOWN = 80;

/** What a session already told `told` (an earlier identity) reads when they change: only the rows new or gone. */
export function orgRulesChangeText(s: OrgRulesState, told: string): string {
  const whole = orgRulesText(s);
  const had = new Set(told.split('\n').filter(Boolean));
  const now = rows(s);
  const added = now.filter((r) => !had.has(r.row));
  const nowSet = new Set(now.map((r) => r.row));
  const gone = [...had].filter((r) => !nowSet.has(r));
  if (!added.length && !gone.length) return whole;
  const out = ['ORG rules and memory changed. Only what changed is below; every other item you hold stays in force.'];
  if (added.length) out.push('New or reworded:', ...added.map((r) => `- ${r.row}`));
  if (gone.length) out.push('No longer in force (a reworded one is above), by its start:', ...gone.map((r) => `- ${r.length > GONE_SHOWN ? `${r.slice(0, GONE_SHOWN)}...` : r}`));
  const text = screenDocumentForPrompt(out.join('\n'), 'ORG rules');
  return text.length < whole.length * 0.7 ? text : whole;
}
