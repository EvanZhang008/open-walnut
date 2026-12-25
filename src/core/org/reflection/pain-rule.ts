/**
 * The rule of a pain whose own lesson had to wait (2026-12-24, the user's lead: a pain about notes that only grow showed
 * the rule "check how a thing works before you say it"). The complaint that opened it found the guidance full, so the
 * pain had no rule; the next complaint filed under it came with a lesson of its own, on another point, and that one filled
 * the place. Its own lesson went into the guidance half an hour later and was never written back: 63 pains of one lead
 * showed no rule for the same reason.
 *
 * Such a pain keeps its lesson (pains.ts `lesson`) and takes no other complaint's rule while it waits. Once a day the
 * pain gets the line that lesson stands in now: added, merged into another, or said by one already. A pain someone
 * changed by hand keeps the rule they wrote, and so does one whose rule stands anywhere the reflection does not write.
 */
import fsp from 'node:fs/promises';
import { USER_FILE } from '../../../constants.js';
import { log } from '../../../logging/index.js';
import type { Task } from '../../types.js';
import { BACKFILL_OWN_WORDS_DAYS } from './guidance-merge.js';
import { normalizeForQuote } from './judge.js';
import type { PainEntry } from './pains.js';
import { readPainsFile, updatePains } from './pains-store.js';
import { readDayEntries, readGuidance, withoutDropped } from './records.js';
import { localDate, readReflectionState, type ReflectionState } from './state.js';
import { orgSkills } from './team-guidance-hint.js';

type Known = Pick<ReflectionState, 'mergedLessons' | 'coveredBy' | 'askFirst' | 'removed' | 'stepHeld' | 'droppedOnPurpose'>;
/** What says a rule besides the guidance: the user's rules and the org skills, by where they stand. */
export interface Source { where: string; text: string }

/** The keys a lesson may stand under: as it was, rewritten to ask first, or less what was dropped on purpose. */
const keysOf = (lesson: string, s: Partial<Known>): string[] => {
  const key = normalizeForQuote(lesson);
  return [...new Set([key, normalizeForQuote(s.askFirst?.[key] ?? ''), normalizeForQuote(withoutDropped(lesson, s.droppedOnPurpose ?? []))])].filter(Boolean);
};

/** Where a lesson stands now, or undefined while it waits or what said it is gone. Pure. */
export function lessonStands(lesson: string, state: Partial<Known>, lines: readonly string[], besides: readonly Source[] = [], depth = 0): NonNullable<PainEntry['rule']> | undefined {
  const keys = keysOf(lesson, state);
  const into = (state.mergedLessons ?? []).filter((m) => keys.includes(m.lesson)).map((m) => m.line);
  const words = keys.map((k) => state.coveredBy?.[k]).find(Boolean) ?? '';
  const by = words.startsWith('same:') ? '' : normalizeForQuote(words);
  const line = lines.find((l) => keys.includes(normalizeForQuote(l))) ?? lines.find((l) => into.includes(normalizeForQuote(l))) ?? (by ? lines.find((l) => normalizeForQuote(l).includes(by)) : undefined);
  if (line) return { where: 'guidance.md', text: line };
  const src = by ? besides.find((s) => normalizeForQuote(s.text).includes(by)) : undefined;
  if (src) return { where: src.where, text: words };
  return !by && words && depth < 3 ? lessonStands(words.slice('same:'.length), state, lines, besides, depth + 1) : undefined;
}

/** A lesson no pass will place any more: deleted by someone, dropped on purpose or held by the step check. Pure. */
export const lessonOver = (lesson: string, s: Partial<Known>): boolean =>
  !withoutDropped(lesson, s.droppedOnPurpose ?? []) || keysOf(lesson, s).some((k) => !!s.removed?.includes(k) || !!s.stepHeld?.includes(k));

/** A rule the reflection wrote in the registry (pain-record.ts ruleWhere, and here), never one a person put there. */
const ownRule = (e: PainEntry): boolean => !e.changedBy && (e.rule?.where === 'guidance.md' || e.rule?.where === USER_RULES || !!e.rule?.where.startsWith('org skill '));
export const USER_RULES = 'USER.md';

/** Give each pain whose own lesson waited the line it stands in now. Answers how many changed. */
export async function settlePainRules(node: Task, nodeName: string, nowMs: number): Promise<number> {
  const read = await readPainsFile(node.id);
  if (read.state !== 'ok') return 0;
  // Pains from before `lesson` was kept: the day records hold the lesson of the complaint that opened each.
  const opened = new Map<string, string>();
  for (let i = 0; i < BACKFILL_OWN_WORDS_DAYS; i++) {
    for (const e of (await readDayEntries(node.id, localDate(nowMs - i * 24 * 3600_000))) ?? []) {
      if (e.pain && 'id' in e.pain && e.pain.isNew && e.rule.kind === 'none' && e.finding?.guidance) opened.set(e.pain.id, e.finding.guidance);
    }
  }
  const state = await readReflectionState(node.id, nowMs);
  const lines = (await readGuidance(node.id)).map((l) => l.text);
  const besides: Source[] = [{ where: USER_RULES, text: await fsp.readFile(USER_FILE, 'utf-8').catch(() => '') },
    ...(await orgSkills(node.id).catch(() => [])).map((k) => ({ where: `org skill ${k.name}`, text: `${k.name}: ${k.description}` }))];
  const next = (e: PainEntry): PainEntry => {
    const lesson = e.lesson ?? opened.get(e.id);
    if (!lesson) return e;
    const rule = !e.rule || ownRule(e) ? lessonStands(lesson, state, lines, besides) : undefined;
    if (rule) return e.lesson || rule.text !== e.rule?.text ? { ...e, rule, ruleFound: undefined, lesson: undefined } : e;
    // It waits for nothing any more, or someone wrote a rule: the next complaint's rule may fill an empty place again.
    return e.lesson && (e.rule || lessonOver(e.lesson, state)) ? { ...e, lesson: undefined } : e;
  };
  if (!read.entries.some((e) => next(e) !== e)) return 0;
  let changed = 0;
  await updatePains(node.id, nodeName, (entries) => entries.map((e) => { const n = next(e); if (n !== e) changed++; return n; }), nowMs);
  log.task.info('reflection: pains given the rule their own lesson became', { nodeId: node.id, changed });
  return changed;
}
