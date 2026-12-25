/**
 * The rule that covers a pain which shows none (2026-12-25: 93 of one lead's 163 pains showed no rule, while its guidance
 * said most of them). pain-rule.ts follows a pain's own lesson to the line it became; that trail is gone once the line was
 * reworded a few times, deleted, or never was (its finding had no lesson, as a line said it already). So once a day the
 * model reads those pains beside the rules that stand now and names the one that covers each, by meaning. A pain nothing
 * covers keeps showing none, which is what its lead needs to see, and is asked about again a week later.
 */
import fsp from 'node:fs/promises';
import { USER_FILE } from '../../../constants.js';
import { log } from '../../../logging/index.js';
import type { Task } from '../../types.js';
import { answerObject } from './answer-json.js';
import type { CallModel } from './judge.js';
import type { PainEntry } from './pains.js';
import { readPainsFile, updatePains } from './pains-store.js';
import { USER_RULES } from './pain-rule.js';
import { readGuidanceStrict } from './records.js';
import { localDate, readReflectionState, updateReflectionState } from './state.js';

/** After the nightly note's own step (nightly.ts), local time. */
const AT_HOUR = 20;
const BATCH = 40;
export const COVERAGE_CALLS_MAX = 3;
const ASK_AGAIN_DAYS = 7;

export const COVERAGE_SYSTEM = [
  'PAINS are problems a user complained about to the AI agents that work for him. RULES are what those agents follow now. For each pain, name the one rule that covers it.',
  'A rule covers a pain only when an agent that followed that rule would not have caused it. A rule on a near subject, or one so general that it fits anything, covers nothing: a wrong rule beside a pain hides that nobody took care of it, while a pain with none is handed to someone. When in doubt, leave it out. A fault of a program that no agent\'s behaviour would have prevented has no rule here.',
  'Answer only JSON: {"covered": [{"pain": "P1", "rule": 3}]}, with the pains that a rule covers; an empty list when there are none.',
].join('\n');

/** The rules by number: the team's guidance, then the user's own. Null when either cannot be read: pains read beside half the rules would look uncovered. */
async function rulesNow(nodeId: string): Promise<Array<NonNullable<PainEntry['rule']>> | null> {
  const guidance = await readGuidanceStrict(nodeId);
  const user = await fsp.readFile(USER_FILE, 'utf-8').catch((err: NodeJS.ErrnoException) => (err.code === 'ENOENT' ? '' : null));
  if (!guidance || user === null) return null;
  return [
    ...guidance.map((l) => ({ where: 'guidance.md', text: l.text })),
    ...user.split('\n').filter((l) => /^\s*- \S/.test(l)).map((l) => ({ where: USER_RULES, text: l.trim().slice(2).slice(0, 600) })),
  ];
}

/** The pairs an answer names, each a pain and a rule that were shown; null when it cannot be read. Pure. */
export function readCoverage(raw: string, pains: number, rules: number): Map<number, number> | null {
  let a: { covered?: unknown } | null;
  try { a = JSON.parse(answerObject(raw)) as typeof a; } catch { return null; }
  if (!Array.isArray(a?.covered)) return null;
  const out = new Map<number, number>();
  for (const x of a.covered as Array<{ pain?: unknown; rule?: unknown } | null>) {
    const p = Number(/^P(\d+)$/.exec(String(x?.pain ?? ''))?.[1]);
    if (p >= 1 && p <= pains && Number.isInteger(x?.rule) && (x!.rule as number) >= 1 && (x!.rule as number) <= rules) out.set(p - 1, (x!.rule as number) - 1);
  }
  return out;
}

/** Name the rule of each pain that shows none and waits for no lesson of its own. Answers how many got one. */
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
  const due = read.entries.filter((e) => open(e) && (lost(e) || !((asked[e.id] ?? '') > old))).slice(0, BATCH * (COVERAGE_CALLS_MAX - used));
  if (!due.length) return 0;
  let covered = 0;
  for (let i = 0; i < due.length; i += BATCH) {
    const part = due.slice(i, i + BATCH);
    // Counted before it is asked: a model that is down costs these few calls an evening, never one a pass.
    await updateReflectionState(node.id, (s) => { s.painCalls = { date: today, n: (s.painCalls?.date === today ? s.painCalls.n : 0) + 1 }; }, nowMs);
    const raw = await callModel(COVERAGE_SYSTEM, ['RULES:', ...rules.map((r, n) => `${n + 1}. ${r.text}`), '', 'PAINS:', ...part.map((e, n) => `P${n + 1} ${e.title}${e.rootCause ? ` | cause: ${e.rootCause.slice(0, 300)}` : ''}`)].join('\n'), node.id);
    const got = readCoverage(raw, part.length, rules.length);
    if (!got) throw new Error('the answer could not be read');
    const rule = new Map([...got].map(([p, r]) => [part[p]!.id, rules[r]!]));
    // Only where it is still open: what was written meanwhile, by a person or a complaint, stands.
    const ids = new Set(part.map((e) => e.id));
    if (rule.size || part.some(lost)) await updatePains(node.id, nodeName, (entries) => entries.map((e) => (!ids.has(e.id) || !open(e) ? e
      : rule.has(e.id) ? { ...e, rule: rule.get(e.id)!, ruleFound: true as const } : { ...e, rule: undefined, ruleFound: undefined })), nowMs);
    covered += rule.size;
    await updateReflectionState(node.id, (s) => {
      const have = new Set(read.entries.map((e) => e.id));
      s.painsAsked = Object.fromEntries([...Object.entries(s.painsAsked ?? {}).filter(([id]) => have.has(id)), ...part.map((e) => [e.id, today])]);
    }, nowMs);
  }
  log.task.info('reflection: pains with no rule read beside the rules that stand', { nodeId: node.id, asked: due.length, covered });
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
