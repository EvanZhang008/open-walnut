/**
 * What each string of a budget line may hold (key, send, click and until lines, and the counts of
 * lines a cap held back; client-budgets.ts and click-latency.ts): one fixed set or one strict
 * pattern per field, so a line is checked field by field and a field added later with no entry here
 * fails tests/web/budget-line-frame.test.ts, which builds each kind of line from entries and a page
 * that answer every string with the person's words. A record of numbers (`steps`, `parts`, `by`) is
 * checked by its values and by its keys (`steps.<key>`).
 *
 * PRE_EXISTING are strings these lines carried before the fields of frame-timing.ts and
 * page-shape.ts: code text (a phase's name, a callback's name or the start of its source, a
 * clicked control's tag and classes, the focused box's tag and classes). They are listed, not held
 * to a pattern here.
 */
import { DROP_ORDER } from './line-fit';
import { FIELD_KINDS, FIELD_PLACES, ROUTES, TEXT_CLASSES } from './page-shape';
import { KEY_CLASSES } from './input-latency-monitor';
import { TOP_SCRIPT } from './frame-timing';
import { API_ANSWER, WS_EVENT } from './frame-work';
import { AFTER_TIMER } from './timer-origin';
import { BUDGET_NAMES, CLICK_PARTS } from '../../../src/core/usage-watch/client-budgets';

type Rule = ReadonlySet<string> | RegExp | 'number' | 'boolean' | 'null';

const set = (...xs: readonly string[]): ReadonlySet<string> => new Set(xs);

/** An until line cut short before it filled, by how (`left`, `hidden`): a flag. */
const CUT_SHORT: readonly Rule[] = ['boolean'];

/** A budget line's kind (its message), as the caps count them: a budget's name and how it ended. */
const LINE_KIND = new RegExp(`^(?:${BUDGET_NAMES.join('|')}) (?:over budget|filled late|never ready|left before shown)$`);

/**
 * Each leaf by its path: an object's key after a dot, a list's item as `[]`; a record of numbers'
 * values as `x.*` and its keys as `x.<key>`.
 */
export const LINE_FIELDS: Readonly<Record<string, readonly Rule[]>> = {
  ms: ['number'], budget: ['number'], frame: ['number'], paint: ['number'], queuedMs: ['number'], domMutations: ['number'],
  'budget.*': ['number'], 'budget.<key>': [set('paint', 'settled')],
  // A send's own message drawn in the chat, from the press (useSessionSend.ts): beside its steps.
  ownWords: ['number'],
  // A measure's steps (its mark() names, an until's commit, present and paint): code words.
  'steps.*': ['number'], 'steps.<key>': [/^[a-z][A-Za-z]{0,23}$/],
  'parts.*': ['number'], 'parts.<key>': [set('delay', 'handlers', 'toFrame', ...CLICK_PARTS)],
  paintMs: ['number'], settledMs: ['number'], longFrames: ['number'], longestFrameMs: ['number'], cut: ['boolean'], capped: ['boolean'],
  // An until line (a page switch, Cmd+N): its pages by name only (page-switch-latency.ts switchData).
  from: [set(...ROUTES, 'home', 'other')], to: [set(...ROUTES, 'home', 'other')],
  filled: ['number', 'null'], longestFrame: ['number'], left: CUT_SHORT, hidden: CUT_SHORT, waitedMs: ['number'],
  // The count of lines a cap held back, by kind.
  count: ['number'], 'by.*': ['number'], 'by.<key>': [LINE_KIND],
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
  'wsEvents[]': [WS_EVENT], 'apiAnswers[]': [API_ANSWER], 'afterTimers[]': [AFTER_TIMER],
  'dropped[]': [set(...DROP_ORDER)], dropped: [set('all')],
};

/** Strings these lines held before (see the header), by path. */
export const PRE_EXISTING: ReadonlySet<string> = new Set(['slowCallbacks[]', 'activePhases[]', 'endedPhases[]', 'target', 'action', 'active']);

/** Every leaf of a line with its path (a record of numbers: each value as `x.*`, each key as `x.<key>`). */
export function lineLeaves(line: unknown, path = ''): Array<[string, unknown]> {
  if (Array.isArray(line)) return line.flatMap((x) => lineLeaves(x, `${path}[]`));
  if (line && typeof line === 'object') {
    const entries = Object.entries(line as Record<string, unknown>);
    const numbersOnly = path !== '' && entries.every(([, v]) => typeof v === 'number') && !(`${path}.${entries[0]?.[0]}` in LINE_FIELDS);
    if (numbersOnly) return entries.flatMap(([k, v]): Array<[string, unknown]> => [[`${path}.<key>`, k], [`${path}.*`, v]]);
    return entries.flatMap(([k, v]) => lineLeaves(v, path ? `${path}.${k}` : k));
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
