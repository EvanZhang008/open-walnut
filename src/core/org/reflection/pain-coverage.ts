/**
 * The rule that covers a pain which shows none (2026-12-25: 93 of one lead's 163 pains showed no rule, while its guidance
 * said most of them). pain-rule.ts follows a pain's own lesson to the line it became; that trail is gone once the line was
 * reworded a few times, deleted, or never was (its finding had no lesson, as a line said it already). So once a day the
 * model reads those pains beside the rules that stand now and names the one that covers each, by meaning. A pain nothing
 * covers keeps showing none, which is what its lead needs to see, and is asked about again a week later.
 *
 * The same reading says which pains are only about how an agent talks or works (2026-12-25, the user's CEO node: each night's note
 * listed them for a guard no test can be, and a lead marked them by hand). A new one is marked when it is filed
 * (judge.ts `habit`); one from before that, or missed, is read here, once.
 */
import { existsSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { USER_FILE } from '../../../constants.js';
import { log } from '../../../logging/index.js';
import type { Task } from '../../types.js';
import { answerObject } from './answer-json.js';
import type { CallModel } from './judge.js';
import type { PainEntry } from './pains.js';
import { readPainsFile, updatePains } from './pains-store.js';
import { USER_RULES } from './pain-rule.js';
import { guidanceFileOf, readGuidanceStrict } from './records.js';
import { localDate, readReflectionState, updateReflectionState } from './state.js';

/** Before the nightly note (nightly.ts, 19:45), which lists what no rule or guard covers. Local time. */
const AT_HOUR = 19;
const BATCH = 40;
export const COVERAGE_CALLS_MAX = 3;
const ASK_AGAIN_DAYS = 7;

export const COVERAGE_SYSTEM = [
  'PAINS are problems a user complained about to the AI agents that work for him. RULES are what those agents follow now. For each pain, name the one rule that covers it.',
  'A rule covers a pain only when an agent that followed that rule would not have caused it. A rule on a near subject, or one so general that it fits anything, covers nothing: a wrong rule beside a pain hides that nobody took care of it, while a pain with none is handed to someone. When in doubt, leave it out. A fault of a program that no agent\'s behaviour would have prevented has no rule here.',
  'Say too which pains are only about how an agent went about it: what it told or asked him and how, or how it looked into, checked, judged or planned its own work. No program\'s test can check those, so nobody must be asked to write one. Not among them: a pain where the product, a page or a change did the wrong thing, even when an agent also told it badly, and an act that code could have stopped (a deletion, a message sent, money spent).',
  'Answer only JSON: {"covered": [{"pain": "P1", "rule": 3}], "habit": ["P1", "P4"]}, with the pains that a rule covers and the pains about how an agent went about it; an empty list when there are none.',
].join('\n');

/** The rules by number: the team's guidance, then the user's own. Null when either cannot be read: pains read beside half the rules would look uncovered. */
async function rulesNow(nodeId: string): Promise<Array<NonNullable<PainEntry['rule']>> | null> {
  // A lead with no guidance yet has the user's own rules still.
  const guidance = await readGuidanceStrict(nodeId) ?? (existsSync(guidanceFileOf(nodeId)) ? null : []);
  const user = await fsp.readFile(USER_FILE, 'utf-8').catch((err: NodeJS.ErrnoException) => (err.code === 'ENOENT' ? '' : null));
  if (!guidance || user === null) return null;
  return [
    ...guidance.map((l) => ({ where: 'guidance.md', text: l.text })),
    ...user.split('\n').filter((l) => /^\s*- \S/.test(l)).map((l) => ({ where: USER_RULES, text: l.trim().slice(2).slice(0, 600) })),
  ];
}

/** The pairs an answer names, each a pain and a rule that were shown, and the pains about how an agent went about it; null when it cannot be read (`habit` alone null: the answer left it out, which says nothing of any). Pure. */
export function readCoverage(raw: string, pains: number, rules: number): { rule: Map<number, number>; habit: Set<number> | null } | null {
  let a: { covered?: unknown; habit?: unknown } | null;
  try { a = JSON.parse(answerObject(raw)) as typeof a; } catch { return null; }
  if (!Array.isArray(a?.covered)) return null;
  const out = new Map<number, number>();
  const nth = (v: unknown) => { const p = Number(/^P(\d+)$/.exec(String(v ?? ''))?.[1]); return p >= 1 && p <= pains ? p - 1 : -1; };
  for (const x of a.covered as Array<{ pain?: unknown; rule?: unknown } | null>) {
    const p = nth(x?.pain);
    if (p >= 0 && Number.isInteger(x?.rule) && (x!.rule as number) >= 1 && (x!.rule as number) <= rules) out.set(p, (x!.rule as number) - 1);
  }
  return { rule: out, habit: Array.isArray(a.habit) ? new Set(a.habit.map(nth).filter((p) => p >= 0)) : null };
}

/** Name the rule of each pain that shows none and waits for no lesson of its own, and say once of each with no guard whether it is only about how an agent went about it. Answers how many got a rule. */
export async function coverPains(node: Task, nodeName: string, callModel: CallModel, nowMs: number): Promise<number> {
  if (new Date(nowMs).getHours() < AT_HOUR) return 0;
  const read = await readPainsFile(node.id);
  if (read.state !== 'ok') return 0;
  const state = await readReflectionState(node.id, nowMs);
  const today = localDate(nowMs);
  const used = state.painCalls?.date === today ? state.painCalls.n : 0;
  if (used >= COVERAGE_CALLS_MAX) return 0;
  const rules = await rulesNow(node.id);
  if (!rules?.length) return 0;
  const asked = state.painsAsked ?? {};
  const old = localDate(nowMs - ASK_AGAIN_DAYS * 24 * 3600_000);
  const stands = new Set(rules.map((r) => r.text));
  // One matched earlier whose line was reworded or left is open again, and asked about at once.
  const lost = (e: PainEntry) => !!e.ruleFound && !stands.has(e.rule?.text ?? '');
  const open = (e: PainEntry) => (!e.rule || lost(e)) && !e.lesson && !e.changedBy;
  const untold = (e: PainEntry) => e.habit === undefined && !e.test && !e.guard;
  const due = read.entries.filter((e) => untold(e) || (open(e) && (lost(e) || !((asked[e.id] ?? '') > old)))).slice(0, BATCH * (COVERAGE_CALLS_MAX - used));
  if (!due.length) return 0;
  let covered = 0;
  let habits = 0;
  let unreadable = false;
  for (let i = 0; i < due.length; i += BATCH) {
    const part = due.slice(i, i + BATCH);
    // Counted before it is asked: a model that is down costs these few calls an evening, never one a pass.
    await updateReflectionState(node.id, (s) => { s.painCalls = { date: today, n: (s.painCalls?.date === today ? s.painCalls.n : 0) + 1 }; }, nowMs);
    const raw = await callModel(COVERAGE_SYSTEM, ['RULES:', ...rules.map((r, n) => `${n + 1}. ${r.text}`), '', 'PAINS:', ...part.map((e, n) => `P${n + 1} ${e.title}${e.rootCause ? ` | cause: ${e.rootCause.slice(0, 300)}` : ''}`)].join('\n'), node.id);
    const got = readCoverage(raw, part.length, rules.length);
    // The pains after these still get their turn.
    if (!got) { unreadable = true; continue; }
    const rule = new Map([...got.rule].filter(([p]) => open(part[p]!)).map(([p, r]) => [part[p]!.id, rules[r]!]));
    // Only where it is still open: what was written meanwhile, by a person or a complaint, stands.
    const ids = new Set(part.map((e) => e.id));
    const habit = new Map(part.flatMap((e, p) => (got.habit && untold(e) ? [[e.id, got.habit.has(p)] as const] : [])));
    const named = (e: PainEntry): PainEntry => (!ids.has(e.id) || !open(e) ? e
      : rule.has(e.id) ? { ...e, rule: rule.get(e.id)!, ruleFound: true as const } : e.rule ? { ...e, rule: undefined, ruleFound: undefined } : e);
    const told = (e: PainEntry): PainEntry => (habit.has(e.id) && untold(e) ? { ...e, habit: habit.get(e.id)! } : e);
    if (rule.size || habit.size || part.some(lost)) await updatePains(node.id, nodeName, (entries) => entries.map((e) => told(named(e))), nowMs);
    habits += [...habit.values()].filter(Boolean).length;
    covered += rule.size;
    await updateReflectionState(node.id, (s) => {
      const have = new Set(read.entries.map((e) => e.id));
      s.painsAsked = Object.fromEntries([...Object.entries(s.painsAsked ?? {}).filter(([id]) => have.has(id)), ...part.filter(open).map((e) => [e.id, today])]);
    }, nowMs);
  }
  log.task.info('reflection: pains with no rule read beside the rules that stand', { nodeId: node.id, asked: due.length, covered, habit: habits });
  if (unreadable) throw new Error('an answer could not be read');
  return covered;
}

let covering = false;
/** Every node due, apart from the pass, as the count of told-wrong facts is. */
export async function coverAllPains(nodes: readonly Task[], nameOf: (n: Task) => string, callModel: CallModel): Promise<void> {
  if (covering) return;
  covering = true;
  try {
    for (const node of nodes) {
      await coverPains(node, nameOf(node), callModel, Date.now())
        .catch((err) => log.task.warn('reflection: pains with no rule were not read', { nodeId: node.id, error: err instanceof Error ? err.message : String(err) }));
    }
  } finally { covering = false; }
}
