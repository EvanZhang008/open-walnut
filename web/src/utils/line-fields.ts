/**
 * What each string of a budget line may hold (key, send and click lines, client-budgets.ts and
 * click-latency.ts): one fixed set or one strict pattern per field, so a line is checked field by
 * field and a field added later with no entry here fails tests/web/budget-line-frame.test.ts.
 *
 * PRE_EXISTING are strings these lines carried before the fields of frame-timing.ts and
 * page-shape.ts: code text (a phase's name, a callback's name or the start of its source, a
 * clicked control's tag and classes). They are listed, not held to a pattern here.
 */
import { DROP_ORDER } from './line-fit';
import { FIELD_KINDS, FIELD_PLACES, ROUTES, TEXT_CLASSES } from './page-shape';
import { KEY_CLASSES } from './input-latency-monitor';
import { TOP_SCRIPT } from './frame-timing';

type Rule = ReadonlySet<string> | RegExp | 'number' | 'boolean' | 'null';

const set = (...xs: readonly string[]): ReadonlySet<string> => new Set(xs);

/** Each leaf by its path: an object's key after a dot, a list's item as `[]`, any key of a record of numbers as `*`. */
export const LINE_FIELDS: Readonly<Record<string, readonly Rule[]>> = {
  ms: ['number'], budget: ['number'], 'budget.*': ['number'], frame: ['number'], paint: ['number'], queuedMs: ['number'],
  domMutations: ['number'], 'steps.*': ['number'], 'parts.*': ['number'], paintMs: ['number'], settledMs: ['number'],
  longFrames: ['number'], longestFrameMs: ['number'], cut: ['boolean'], capped: ['boolean'],
  key: [set(...KEY_CLASSES)],
  listWrite: [/^(?:shown|waiting\(\d+ms\))$/],
  draws: [/^[A-Za-z][A-Za-z0-9]{0,59}:\d+(?: [A-Za-z][A-Za-z0-9]{0,59}:\d+){0,7}$/],
  'page.route': [set(...ROUTES, 'home', 'other')], 'page.panels': ['number'], 'page.nodes': [/^(?:<5k|\d{1,2}k|40k\+)$/],
  'page.fullscreen': ['boolean'], 'page.field': [set(...FIELD_KINDS)], 'page.fieldIn': [set(...FIELD_PLACES)],
  'page.text': [set(...TEXT_CLASSES)],
  eventTiming: ['null', set('evicted')], 'eventTiming.delay': ['number'], 'eventTiming.handlers': ['number'], 'eventTiming.presented': ['number'],
  'loafs[].at': ['number'], 'loafs[].ms': ['number'], 'loafs[].blocking': ['number'], 'loafs[].work': ['number'],
  'loafs[].render': ['number'], 'loafs[].styleLayout': ['number'], 'loafs[].style': ['number'], 'loafs[].layout': ['number'],
  'loafs[].presentedAfter': ['number'], 'loafs[].scriptMs': ['number'], 'loafs[].forcedLayout': ['number'],
  'loafs[].scripts': ['number'], 'loafs[].topScript': [TOP_SCRIPT],
  'dropped[]': [set(...DROP_ORDER)], dropped: [set('all')],
};

/** Strings these lines held before (see the header), by path. */
export const PRE_EXISTING: ReadonlySet<string> = new Set(['slowCallbacks[]', 'activePhases[]', 'endedPhases[]', 'target', 'action']);

/** Every leaf of a line with its path (records of numbers as `*`). */
export function lineLeaves(line: unknown, path = ''): Array<[string, unknown]> {
  if (Array.isArray(line)) return line.flatMap((x) => lineLeaves(x, `${path}[]`));
  if (line && typeof line === 'object') {
    const entries = Object.entries(line as Record<string, unknown>);
    const numbersOnly = path !== '' && entries.every(([, v]) => typeof v === 'number') && !(`${path}.${entries[0]?.[0]}` in LINE_FIELDS);
    return entries.flatMap(([k, v]) => lineLeaves(v, path ? `${path}.${numbersOnly ? '*' : k}` : k));
  }
  return [[path, line]];
}

const ok = (rule: Rule, v: unknown): boolean => {
  if (rule === 'number') return typeof v === 'number' && Number.isFinite(v);
  if (rule === 'boolean') return typeof v === 'boolean';
  if (rule === 'null') return v === null;
  if (typeof v !== 'string') return false;
  return rule instanceof RegExp ? rule.test(v) : rule.has(v);
};

/** What in a line no rule allows: a path with no rule, or a value its rule does not take. */
export function lineViolations(line: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const [path, v] of lineLeaves(line)) {
    if (PRE_EXISTING.has(path)) continue;
    const rules = LINE_FIELDS[path];
    if (!rules) out.push(`${path}: no rule`);
    else if (!rules.some((r) => ok(r, v))) out.push(`${path}: ${JSON.stringify(v)}`);
  }
  return out;
}
