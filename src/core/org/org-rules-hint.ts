/**
 * The `org-rules` message hint (hints/hint-registry.ts): the ORG rules and memory of every node above
 * a session's task (org-rules-store.ts orgRuleNodesFor), at its start, after a compaction, and when
 * they change. A session with none above it hears nothing; one told some hears when the last is gone.
 *
 * Its size: every rule is said whole, broadest layer first (the ORG rules must always arrive complete:
 * until 2026-12-23 a rule could be named only by its count, and was then taken as told). The memory
 * takes what is left of ORG_RULES_HINT_ROOM (org-rules.ts, so the Org page names it; limited since
 * 2026-12-11 to save context), a list past it named by its count and file. An item longer than the write's limit (a hand edit) is cut
 * (org-rules.ts readableItems). The identity a session record keeps is a short digest, never the text.
 */
import { createHash } from 'node:crypto';
import type { Task } from '../types.js';
import { screenDocumentForPrompt } from '../memory-safety.js';
import { ORG_RULES_HINT_ROOM, ORG_RULES_MAX, readableItems, type OrgRuleItem } from './org-rules.js';
import type { OrgRulesLayer } from './org-rules-store.js';

/** Characters past which a list of memories is only named. */
export { ORG_RULES_HINT_ROOM };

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
function blocks(s: OrgRulesState, hidden: string[] = []): string[] {
  const list = (head: string, items: OrgRuleItem[]) => [head, ...items.map((i, n) => `${n + 1}. ${itemText(i)}`)].join('\n\n');
  let used = HEAD.length;
  // Rules are always said whole (2026-12-23: a session heard only that its VP has 20 of them). Memory gives
  // way: a layer's list said whole while it fits the room, else named by its count and file.
  const fit = (l: OrgRulesState['layers'][number], kind: 'rules' | 'memory'): string => {
    const items = l[kind];
    if (!items.length) return '';
    const whole = list(`${l.name}, ${kind}:`, items);
    const shown = kind === 'rules' || used + whole.length + 2 <= ORG_RULES_HINT_ROOM ? whole
      : `${l.name}, ${kind}: ${items.length} items, not shown here for room; read them with org_rules (${l.file}).`;
    if (shown !== whole) hidden.push(whole);
    used += shown.length + 2;
    return shown;
  };
  // Every layer's rules first, broadest first, so the memory takes only what is left after them.
  const rules = s.layers.map((l) => fit(l, 'rules'));
  const out: string[] = [HEAD];
  s.layers.forEach((l, i) => {
    if (rules[i]) out.push(rules[i]!);
    const memory = fit(l, 'memory');
    if (memory) out.push(memory);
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
  // A list only named counts by its words too: a change behind the name is told as any other.
  const hidden: string[] = [];
  const shown = blocks(s, hidden);
  return createHash('sha256').update([...shown, ...hidden].join('\n\n')).digest('hex').slice(0, 16);
}

/**
 * The whole text, or null when none apply and the session was told none (`told` is its last identity).
 */
export function orgRulesText(s: OrgRulesState, told?: string): string | null {
  if (!s.layers.length) return told ? ORG_RULES_GONE_TEXT : null;
  // The file can be edited by hand: screened as the team guidance is, block by block.
  return screenDocumentForPrompt(blocks(s).join('\n\n'), 'ORG rules');
}
