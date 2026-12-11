// ORG rules and memory (src/core/org/org-rules.ts): routes in src/web/routes/org-rules-v1.ts.
import { z } from 'zod';
import { defineOp } from './registry.js';
import type { OpCall } from './core.js';
import { withOutcome } from './outcome.js';
import { objOf, pick, receiptBase } from './org-answer-shapes.js';
import { OwnRefusalError, badInput } from './own-refusal.js';
import { ORG_RULE_CHARS_MAX, ORG_RULE_SENTENCES_MAX, ORG_RULES_MAX } from '../core/org/org-rules.js';

const LIMITS_WORDS = `At most ${ORG_RULES_MAX} rules and ${ORG_RULES_MAX} memories a node, each 1 to ${ORG_RULE_SENTENCES_MAX} sentences and at most ${ORG_RULE_CHARS_MAX} characters.`;

type LayerBody = Record<string, unknown> & { node?: { id?: string; name?: string; level?: string }; rules?: unknown[]; memory?: unknown[]; over?: number; file?: string };

/** A list as its numbered lines ("1. words (source: x)"): what an agent needs to name an item by n and its words. */
const lineOf = (raw: unknown): string => {
  const it = objOf(raw);
  return `${String(it.text ?? '')}${it.source ? ` (source: ${String(it.source)})` : ''}`;
};
const lines = (items: unknown): string[] => (Array.isArray(items) ? items : []).map((raw, i) => `${i + 1}. ${lineOf(raw)}`);
const spaced = (s: string): string => s.replace(/\s+/g, ' ').trim();

/**
 * Item n's revision when it is exactly the line `was` (as org_rules showed it, with or without its
 * "n. "): the server then refuses any other version under its lock. Another line is refused here.
 */
async function revOf(call: OpCall, at: string, kind: string, n: number, was: string): Promise<string> {
  const now = await call('GET', `/org/rules?node=${at}`) as LayerBody;
  const item = (kind === 'rule' ? now?.rules : now?.memory)?.[n - 1];
  const rev = objOf(item).rev;
  if (item === undefined || typeof rev !== 'string' || spaced(was).replace(/^\d+\.\s+/, '') !== spaced(lineOf(item))) {
    throw new OwnRefusalError('changed', `Item ${n} is no longer the line you gave (was): the list changed since. Read it again with org_rules and use its new number.`, { status: 409 });
  }
  return rev;
}
const listsOf = (l: Record<string, unknown>) => ({ rules: lines(l.rules), memory: lines(l.memory), ...(l.over ? { over: l.over } : {}) });
const shortRules = (result: unknown): Record<string, unknown> => {
  const r = objOf(result);
  const layer = (l: Record<string, unknown>) => ({ ...(l.node ? { node: pick(l.node, ['id', 'name', 'level']) } : {}), ...listsOf(l), ...(l.file ? { file: l.file } : {}) });
  return {
    ...receiptBase(r),
    ...(Array.isArray(r.layers) ? { layers: r.layers.map((l) => layer(objOf(l))) } : layer(r)),
  };
};

const count = (l: LayerBody): string => `${l.node?.name ?? 'a node'}: ${l.rules?.length ?? 0} rules, ${l.memory?.length ?? 0} memories`;

defineOp({
  name: 'org_rules',
  title: 'Read the ORG rules and memory',
  description:
    'The ORG rules and memory: short lists the user keeps on the CEO (global: every session), each VP (the sessions of its '
    + 'projects) and each Director (the tasks below it). Rules are what every session under the node must do; memory is what '
    + `the org learned, each with its source. ${LIMITS_WORDS} `
    + 'With `node` ("global", a VP\'s name or a task id) it reads that node\'s lists; with `task`, the lists that task\'s sessions '
    + 'read, broadest first; with neither, the ones your own session reads. Your session is told them at its start and after '
    + 'a compaction already: read them here to see a node\'s numbers before org_rule_write.',
  input: {
    node: z.string().min(1).optional().describe('"global" for the CEO, a VP\'s name, or a task id'),
    task: z.string().min(1).optional().describe('A task id: the lists its sessions read'),
  },
  handler: async ({ node, task }, call) => {
    const q = node ? `node=${encodeURIComponent(String(node))}` : task ? `task=${encodeURIComponent(String(task))}` : '';
    const body = await call('GET', `/org/rules?${q}`) as LayerBody & { layers?: LayerBody[] };
    if (node) return withOutcome(body ?? {}, `${count(body)}.`, 'Change one with org_rule_write (n is its number here).');
    const layers = body?.layers ?? [];
    return withOutcome(body ?? {}, layers.length ? `${layers.map(count).join('; ')}.` : 'No ORG rules or memory apply here.',
      'Read one node with node; change one with org_rule_write.');
  },
  // The items as numbered lines, their words and source only: who wrote one and when stays in the UI.
  answer: { kind: 'content', shape: ({ result }) => shortRules(result) },
  routes: [{ method: 'GET', path: '/org/rules' }],
  tags: { readonly: true, remote: 'allow' },
});

defineOp({
  name: 'org_rule_write',
  title: 'Add, edit or delete an ORG rule or memory',
  description:
    'Adds, edits or deletes one item of a node\'s ORG rules or memory (org_rules reads them). '
    + `${LIMITS_WORDS} The server refuses an item past a limit and says what to do: fold it into one already there, or say it shorter. `
    + 'Write only what the user asked for (his words as he gave them, said as the rule they set), or a learning his lead asked you to '
    + 'record, at the narrowest node it covers: global for every session, a VP for its projects, a Director for its team. '
    + 'A memory names its source (a path or URL to the proof). Every session under the node reads it from its next start.',
  input: {
    node: z.string().min(1).describe('"global" for the CEO, a VP\'s name, or a task id of a VP or Director'),
    kind: z.enum(['rule', 'memory']).describe('A rule (what to do) or a memory (what the org learned)'),
    action: z.enum(['add', 'edit', 'delete']).optional().describe('Default add'),
    n: z.number().int().min(1).optional().describe('The item\'s number in org_rules (edit, delete)'),
    text: z.string().optional().describe('Its words: 1 to 3 sentences (add; edit to reword)'),
    source: z.string().optional().describe('A memory\'s proof: a path or URL ("" takes it off on edit); a rule has none'),
    was: z.string().optional().describe('Edit, delete: item n\'s line exactly as org_rules showed it; refused if that item changed since'),
  },
  handler: async ({ node, kind, action, n, text, source, was }, call) => {
    const at = encodeURIComponent(String(node));
    const act = action ?? 'add';
    let body: LayerBody;
    if (act === 'add') {
      if (!text) throw badInput('Give the words: text.');
      body = await call('POST', `/org/rules/${at}`, { kind, text, ...(source !== undefined ? { source } : {}) }) as LayerBody;
    } else {
      if (!n) throw badInput(`Name the item to ${act}: n, its number in org_rules.`);
      const path = `/org/rules/${at}/${kind}/${n}`;
      const rev = was !== undefined ? await revOf(call, at, String(kind), Number(n), String(was)) : undefined;
      body = act === 'delete'
        ? await call('DELETE', `${path}${rev !== undefined ? `?rev=${rev}` : ''}`) as LayerBody
        : await call('PUT', path, { ...(text !== undefined ? { text } : {}), ...(source !== undefined ? { source } : {}), ...(rev !== undefined ? { rev } : {}) }) as LayerBody;
    }
    const done = act === 'add' ? 'Added' : act === 'edit' ? 'Changed' : 'Deleted';
    return withOutcome(body ?? {}, `${done}. ${count(body ?? {})}.`, 'Running sessions under the node are told with their next message, new ones at their start; nothing else to do.');
  },
  answer: {
    kind: 'receipt',
    shape: ({ result }) => {
      const r = objOf(result);
      return { ...receiptBase(r), ...(r.node ? { node: pick(r.node, ['id', 'name', 'level']) } : {}), ...listsOf(r) };
    },
  },
  routes: [
    { method: 'GET', path: '/org/rules' },
    { method: 'POST', path: '/org/rules/:node' },
    { method: 'PUT', path: '/org/rules/:node/:kind/:n' },
    { method: 'DELETE', path: '/org/rules/:node/:kind/:n' },
  ],
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
});
