/**
 * The `org-rules` message hint (hints/hint-registry.ts): the ORG rules and memory of every node above
 * a session's task (org-rules-store.ts orgRuleNodesFor), at its start, after a compaction, and when
 * they change. A session with none above it hears nothing; one told some hears when the last is gone.
 *
 * Its size: every rule is said in full (the user set the limit, ORG_RULES_MAX of 1 to
 * ORG_RULE_SENTENCES_MAX sentences a node, and a session must follow each one); memory is said while
 * the whole text stays within ORG_RULES_HINT_ROOM, broadest layer first, and a layer that no longer fits
 * is named by its count and file. An item longer than the write's limit (a hand edit) is cut
 * (org-rules.ts readableItems). The identity a session record keeps is a short digest, never the text.
 */
import { createHash } from 'node:crypto';
import type { Task } from '../types.js';
import { screenDocumentForPrompt } from '../memory-safety.js';
import { ORG_RULES_MAX, readableItems, type OrgRuleItem } from './org-rules.js';
import type { OrgRulesLayer } from './org-rules-store.js';

/** Characters the memory may fill, the rules and heads included: every rule is said whatever this says. */
export const ORG_RULES_HINT_ROOM = 6000;

export interface OrgRulesState {
  /** Empty: none apply now (a session told some earlier hears they are gone). */
  layers: Array<{ name: string; file: string; rules: OrgRuleItem[]; memory: OrgRuleItem[]; over: number }>;
}

export async function orgRulesFor(task: Task | undefined | null): Promise<OrgRulesState | null> {
  if (!task) return null;
  // A replica has no node's artifacts folder: it knows nothing of the rules, so it says nothing (never "none apply").
  const { isFollower } = await import('../server-role.js');
  if (isFollower()) return null;
  // Read on demand: the hint registry loads this file, and the org's modules must not load with it.
  const [{ orgTaskView }, { orgRuleLayersFor }] = await Promise.all([import('./org-store.js'), import('./org-rules-store.js')]);
  const layers = await orgRuleLayersFor(task, await orgTaskView());
  return { layers: layers.map(stateLayer) };
}

function stateLayer(l: OrgRulesLayer): OrgRulesState['layers'][number] {
  const rules = readableItems(l.doc.rules);
  const memory = readableItems(l.doc.memory);
  return { name: l.name, file: l.file, rules: rules.items, memory: memory.items, over: rules.over + memory.over };
}

const itemText = (i: OrgRuleItem): string => `${i.text}${i.source ? ` (source: ${i.source})` : ''}`;
const HEAD = 'ORG rules and memory, set for the org above this task, broadest first. Follow every rule; the user\'s own newer words win. Memory is what the org learned: use it before you repeat a mistake.';
export const ORG_RULES_GONE_TEXT = 'ORG rules and memory: none are in force for this task any more; drop the ones you were told.';

/**
 * The text's blocks, one per list, each item apart by a blank line: the injection screen replaces a
 * flagged block alone (memory-safety.ts splits on blank lines), so one bad item never hides the rest.
 */
function blocks(s: OrgRulesState): string[] {
  const list = (head: string, items: OrgRuleItem[]) => [head, ...items.map((i, n) => `${n + 1}. ${itemText(i)}`)].join('\n\n');
  const out: string[] = [HEAD];
  // Every rule first, so the room the memory takes is what is left after them.
  const rules = s.layers.map((l) => (l.rules.length ? list(`${l.name}, rules:`, l.rules) : ''));
  let used = HEAD.length + rules.reduce((n, b) => n + (b ? b.length + 2 : 0), 0);
  s.layers.forEach((l, i) => {
    if (rules[i]) out.push(rules[i]!);
    if (l.memory.length) {
      const whole = list(`${l.name}, memory:`, l.memory);
      const short = `${l.name}, memory: ${l.memory.length} items, not shown here for room; read them in ${l.file}.`;
      const shown = used + whole.length + 2 <= ORG_RULES_HINT_ROOM ? whole : short;
      used += shown.length + 2;
      out.push(shown);
    }
    if (l.over) {
      const note = `(${l.over} items in ${l.file} are past the limit of ${ORG_RULES_MAX} a list or of an item's length: not in force as written.)`;
      used += note.length + 2;
      out.push(note);
    }
  });
  return out;
}

/** What changes the text: a digest, so a session's record never holds the rules themselves ('' for none). */
export function orgRulesIdentity(s: OrgRulesState): string {
  if (!s.layers.length) return '';
  return createHash('sha256').update(blocks(s).join('\n\n')).digest('hex').slice(0, 16);
}

/** The whole text, or null when none apply and the session was told none (`told` is its last identity). */
export function orgRulesText(s: OrgRulesState, told?: string): string | null {
  if (!s.layers.length) return told ? ORG_RULES_GONE_TEXT : null;
  // The file can be edited by hand: screened as the team guidance is, block by block.
  return screenDocumentForPrompt(blocks(s).join('\n\n'), 'ORG rules');
}
