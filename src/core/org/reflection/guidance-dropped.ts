/**
 * The rules a node dropped from its team guidance on purpose, each with its reason: never put back, never named again,
 * never taught again (2026-12-24, the user's lead: it took a rule out because it went against the user's own words, and
 * the next pass kept the sentence beside the guidance again). The node says it in guidance-more.md, on a line that
 * stands there or a new one (records.ts parseDropped):
 *
 *   - <the rule, word for word: a whole line, or one rule of it> (dropped on purpose: <why>)
 *
 * Read at each pass's start, before what a rewrite lost is named, and again before the file is written. A rule written
 * in guidance.md again is a rule again. The user's own lines are his to withdraw: a mark on one is not taken. The day's
 * record says each mark taken, and each not taken with its reason. What a mark takes out: records.ts withoutDropped.
 */
import fsp from 'node:fs/promises';
import { log } from '../../../logging/index.js';
import type { Task } from '../../types.js';
import { quotesSomeone } from './guidance-budget.js';
import { droppedLessons } from './guidance-merge.js';
import { normalizeForQuote } from './judge.js';
import { appendDayNote, parseDropped, readGuidance, ruleKey, rulesOf, waitingFileOf, withoutDropped } from './records.js';
import { localDate, readReflectionState, updateReflectionState, type ReflectionState } from './state.js';

export type DroppedRule = NonNullable<ReflectionState['droppedOnPurpose']>[number];

/** Rules remembered per node. */
export const DROPPED_MAX = 300;

/**
 * Take the marks in guidance-more.md. Answers every rule dropped on purpose. A pass calls it twice; its last call, which
 * writes the file anew (`file`: the text it read), also says the marks not taken and lets go of the rules guidance.md
 * says again.
 */
export async function takeDropped(node: Pick<Task, 'id'>, nodeName: string, nowMs: number, end?: { file: string; last: true }): Promise<DroppedRule[]> {
  const marks = parseDropped(end?.file ?? await fsp.readFile(waitingFileOf(node.id), 'utf-8').catch(() => ''));
  const state = await readReflectionState(node.id, nowMs);
  const had = state.droppedOnPurpose ?? [];
  if (!marks.length && !had.length) return [];
  const said = new Set((await readGuidance(node.id)).flatMap((l) => rulesOf(l.text).map(ruleKey)));
  // Rule by rule: one of a marked line written in guidance.md again is a rule again, and the others stay dropped.
  const less = (d: DroppedRule): DroppedRule[] => {
    const all = rulesOf(d.text);
    const left = all.filter((x) => !said.has(ruleKey(x)));
    return left.length === all.length ? [d] : left.length ? [{ ...d, text: left.join('').trim(), line: d.line ?? d.text }] : [];
  };
  const kept = end ? had.flatMap(less) : had;
  const known = new Set(had.map((d) => ruleKey(d.line ?? d.text)));
  const fresh: DroppedRule[] = [];
  const refused: string[] = [];
  const his = marks.some((m) => !known.has(ruleKey(m.text))) ? await hisRules(node.id, state, nowMs) : new Set<string>();
  for (const m of marks) {
    if (known.has(ruleKey(m.text))) continue;
    known.add(ruleKey(m.text));
    const [d] = less({ at: new Date(nowMs).toISOString(), text: m.text, why: m.why });
    if (!d) refused.push(`"${m.text.slice(0, 200)}" (guidance.md still says it: take it out there first, then mark it)`);
    else if (quotesSomeone(m.text) || rulesOf(m.text).some((x) => his.has(ruleKey(x)))) refused.push(`"${m.text.slice(0, 200)}" (the user's own words or line: his to withdraw)`);
    else fresh.push(d);
  }
  const notes = [
    ...(fresh.length ? [`Dropped on purpose, never put back: ${fresh.map((d) => `"${d.text.slice(0, 200)}" (${d.why || 'no reason given'})`).join('; ')}.`] : []),
    ...(end && refused.length ? [`Not taken as dropped on purpose: ${refused.join('; ')}.`] : []),
  ];
  if (notes.length) await appendDayNote(node.id, nodeName, localDate(nowMs), notes.join(' '), nowMs).catch(() => {});
  if (!fresh.length && kept.length === had.length && kept.every((d, i) => d === had[i])) return had;
  return updateReflectionState(node.id, (s) => {
    const all = [...kept, ...fresh].slice(-DROPPED_MAX);
    if (all.length) s.droppedOnPurpose = all; else delete s.droppedOnPurpose;
    // Kept beside the guidance or waiting to be named once more: not any more. His own stay whole.
    const rest = <T extends { text: string; his?: boolean }>(list: readonly T[]): T[] => list.flatMap((x) => { const text = x.his || quotesSomeone(x.text) ? x.text : withoutDropped(x.text, fresh); return text ? [{ ...x, text }] : []; });
    const aside = rest(s.setAside ?? []);
    if (aside.length) s.setAside = aside; else delete s.setAside;
    if (s.lostTold) s.lostTold = rest(s.lostTold);
    log.task.info('reflection: guidance rules dropped on purpose', { nodeId: node.id, taken: fresh.map((d) => d.text.slice(0, 200)), refused: refused.length, before: had.length, now: all.length });
    return all;
  }, nowMs);
}

/** Every rule of a line of the user's own, or of a waiting lesson that quotes him. */
async function hisRules(nodeId: string, state: ReflectionState, nowMs: number): Promise<Set<string>> {
  const keys = new Set([...(state.limitsRestored ?? []), ...(state.guidanceSeen?.his ?? []).map((x) => x.key)]);
  const texts = [
    ...(state.setAside ?? []).filter((x) => x.his || keys.has(normalizeForQuote(x.text))).map((x) => x.text),
    ...(state.guidanceSeen?.lines ?? []).filter((t) => keys.has(normalizeForQuote(t))),
    ...(await droppedLessons(nodeId, nowMs)).filter((l) => l.own).map((l) => l.text),
  ];
  return new Set([...keys, ...texts].flatMap((t) => rulesOf(t).map(ruleKey)));
}
