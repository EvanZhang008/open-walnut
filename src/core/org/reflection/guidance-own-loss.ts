/**
 * What the reflection's own merges and compactions leave out of a team guidance (2026-12-24 audit: within half an hour
 * they dropped five rules of two leads, and only the day's record held the old lines; guidance-lost.ts names what a
 * rewrite by anyone else dropped). A line said shorter may let a lesser rule go, since the list is kept short on
 * purpose, but never without a word: each rule no line says any more is kept word for word in guidance-more.md, as a
 * node's own rewrite is, and named to the node once in that night's record (nightly.ts), so it costs no message of its own.
 *
 * A rule named so and in the file again was put back by the lead: the next edit's check is told of it (own-rewrites.ts keptAgain), so
 * the reflection and the lead never trade the same rule back and forth.
 */
import { log } from '../../../logging/index.js';
import type { Task } from '../../types.js';
import { readOrgRules } from '../org-rules-store.js';
import { clausesLeft, LIMITS_UNREAD_MAX, lostInMeaningOrNull, lostWords } from './guidance-lost.js';
import type { TidyDeps } from './guidance-tidy.js';
import { normalizeForQuote, type CallModel } from './judge.js';
import { reflectionModelDown } from './model-health.js';
import { appendDayNote, readGuidanceStrict, withoutDropped } from './records.js';
import { checkCached, checkStepOf, verdictOf } from './step-gate.js';
import { localDate, OWN_DROPPED_KEPT_MS, readReflectionState, SET_ASIDE_MAX, updateReflectionState, type ReflectionState } from './state.js';

/**
 * After a pass's merges and compactions: which rules of the lines they replaced, and of the lessons they took in, no line
 * says now. The model reads it by meaning, once for all of the pass. Answers the rules kept beside.
 */
export async function weighOwnLosses(node: Task, nodeName: string, deps: Pick<TidyDeps, 'checkStep'> & { callModel: CallModel }, nowMs: number): Promise<string[]> {
  const state = await readReflectionState(node.id, nowMs);
  const was = state.ownRewrote ?? [];
  if (!was.length) return [];
  const lines = await readGuidanceStrict(node.id);
  if (!lines) return [];
  const org = await readOrgRules(node.id).then((d) => [...d.rules, ...d.memory].map((r) => r.text)).catch(() => [] as string[]);
  const file = [...lines.map((l) => l.text), ...org];
  const inFile = new Set(file.map(normalizeForQuote));
  const listed = new Set((state.setAside ?? []).map((x) => normalizeForQuote(x.text)));
  // A line his changed rules went against is not asked for again, nor one whose new line he deleted himself; what the
  // step check holds is kept beside the file, never named as one to put back (guidance-lost.ts does the same).
  const aligned = new Set((state.alignLog ?? []).map((a) => normalizeForQuote(a.line)));
  const his = new Set(state.userRemoved ?? []);
  const heldTold = new Set(state.linesHeldTold ?? []);
  const out: Array<{ text: string; held: boolean }> = [];
  for (const w of was) {
    const k = normalizeForQuote(w.text);
    if (inFile.has(k) || aligned.has(k) || his.has(k) || (w.into && his.has(w.into))) continue;
    const held = heldTold.has(k) || await checkCached(node.id, w.text, checkStepOf(deps), nowMs).then((g) => verdictOf(g) === 'held', () => false);
    for (const c of clausesLeft([w.text], file)) {
      const text = withoutDropped(c, state.droppedOnPurpose ?? []);
      if (text && !listed.has(normalizeForQuote(text))) { listed.add(normalizeForQuote(text)); out.push({ text, held }); }
    }
  }
  const clauses = out.map((x) => x.text);
  let lost = clauses.length ? await lostInMeaningOrNull(clauses, file, deps.callModel, node.id) : [];
  if (!lost) {
    // Asked again on later passes, a few times at most; then all of it is kept: nothing is lost to an answer no one can
    // read. A model that is down for everyone counts no try.
    const tries = await updateReflectionState(node.id, (s) => (s.ownLossUnread = (s.ownLossUnread ?? 0) + (reflectionModelDown() ? 0 : 1)), nowMs);
    log.task.warn('reflection: what its own rewrite dropped could not be read', { nodeId: node.id, rules: clauses.length, tries, next: tries < LIMITS_UNREAD_MAX ? 'asked again on a later pass' : 'every rule is kept' });
    if (tries < LIMITS_UNREAD_MAX) return [];
    lost = clauses.map((text) => ({ text }));
  }
  const gone = lost.map((l) => l.text);
  const named = lost.filter((l) => !out.find((x) => x.text === l.text)?.held).map((l) => l.text);
  const at = new Date(nowMs).toISOString();
  const weighed = new Set(was.map((x) => `${x.at}\n${x.text}`));
  await updateReflectionState(node.id, (s) => {
    s.ownRewrote = (s.ownRewrote ?? []).filter((x) => !weighed.has(`${x.at}\n${x.text}`));
    if (!s.ownRewrote.length) delete s.ownRewrote;
    delete s.ownLossUnread;
    if (!gone.length) return;
    s.setAside = [...(s.setAside ?? []), ...lost.map(({ text, part }) => ({ at, text, ...(part ? { part } : {}), ...(named.includes(text) ? { untold: true as const } : {}) }))].slice(-SET_ASIDE_MAX);
    s.ownDropped = [...(s.ownDropped ?? []).filter((x) => Date.parse(x.at) > nowMs - OWN_DROPPED_KEPT_MS && !named.includes(x.text)), ...named.map((text) => ({ at, text }))].slice(-100);
  }, nowMs);
  if (gone.length) {
    log.task.info('reflection: rules its own rewrite dropped are kept beside the guidance', { nodeId: node.id, rules: gone.length });
    await appendDayNote(node.id, nodeName, localDate(nowMs), `Dropped by the reflection's own rewrite: ${gone.length} rule${gone.length === 1 ? '' : 's'} no line of the guidance says any more ${gone.length === 1 ? 'stands' : 'stand'} word for word in guidance-more.md: ${lost.map((l) => `"${l.text.slice(0, 120)}"${l.part ? ` (gone of it: "${l.part}")` : ''}`).join('; ')}.`, nowMs).catch(() => {});
  }
  return gone;
}

/** The rules an own rewrite dropped that the node was not told of yet, for tonight's note ('' for none). Pure. */
export function ownLossText(aside: ReflectionState['setAside'], guidanceFile: string, moreFile: string, form: string): string {
  const own = (aside ?? []).filter((x) => x.untold);
  if (!own.length) return '';
  const one = own.length === 1;
  return [
    `To make room or take a lesson in, the reflection said lines of your team guidance shorter, and no line says ${one ? 'this rule' : `these ${own.length} rules`} any more. ${one ? 'It is' : 'They are'} kept word for word in ${moreFile}:`,
    ...own.map((x) => `- ${lostWords(x)}`),
    `Say again in ${guidanceFile}, shorter or in another line, the ones that still hold: one you put back is not dropped again. One you do not need: leave it, or end its line in ${moreFile} with ${form}.`,
  ].join('\n');
}
