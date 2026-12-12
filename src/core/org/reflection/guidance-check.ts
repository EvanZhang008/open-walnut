/**
 * The meaning check of a guidance rewrite: one model call that names the edits whose new line a reader
 * would follow against what an old line tells them to do, or that join rules of no common subject.
 * Used by both writers of a reflection line that replaces others: a compaction (guidance-compact.ts,
 * several edits a call) and a lesson merged into a line (guidance-merge.ts, one edit). 2026-11-30 review:
 * with the word floors lowered so a general rule passes, a merge rewrote "ask the user before you deploy"
 * into "deploy yourself, do not wait for him" past every rule check. An unreadable answer passes no edit.
 */

export const EDIT_CHECK_SYSTEM = [
  'Each numbered edit below replaces one or more rules of a team\'s guidance with one new line, usually shorter and more general. The list is kept short on purpose: every session reads it, so it holds the few rules that matter most, and the old lines stay in the day\'s record.',
  'An edit LOSES only when a reader following the new line would act AGAINST what an old line tells them to do, when it joins rules that share no subject (a reader looking for one would not find the other), or when it keeps an old line\'s aim but drops two or more of the steps, orders or limits that line sets (who must see or approve it first, which option comes first, one at a time, what must be walked or recorded): a reader following it would skip them. A dropped example, detail, name, date or number is no loss; nor is one lesser rule of an old line that the general line no longer states, nor a rule said in more general words.',
  'Answer only JSON: {"lost": [<edit numbers>], "why": {"<edit number>": "<what the new line contradicts or wrongly joins>"}}',
].join('\n');

/** One edit as the check reads it: the old lines it replaces and the new line. */
export interface CheckedEdit { old: readonly string[]; text: string }

export function editCheckPrompt(edits: readonly CheckedEdit[]): string {
  return edits.map((e, i) => [`EDIT ${i + 1}:`, ...e.old.map((t) => `OLD: ${t}`), `NEW: ${e.text}`].join('\n')).join('\n\n');
}

/** The check's answer read: the edits (1-based, in the prompt's order) it says lose, with why. Null when unreadable. Pure. */
export function readEditCheck(raw: string, count: number): Map<number, string> | null {
  let a: { lost?: unknown; why?: unknown };
  try { a = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)); } catch { return null; }
  if (!Array.isArray(a.lost)) return null;
  const why = a.why && typeof a.why === 'object' ? a.why as Record<string, unknown> : {};
  const out = new Map<number, string>();
  for (const n of a.lost) if (Number.isInteger(n) && n >= 1 && n <= count) out.set(n, typeof why[n] === 'string' ? `it loses ${why[n]}` : 'it loses a point of a line');
  return out;
}
