// The minimized mark on the Org page: a session opened from its minimized chip returns to the bar
// when another task takes its place (decided 2026-12-15). Home's strip keeps its own marks
// (sessionTaskbar.ts, TaskbarLists.open); this is the same rule for the Org page, whose sessions
// show as the selected node's chat, its free side panel and its pins.
//
// A chip opened from the bar on the Org page leaves the bar with a mark, and keeps the mark until
// the user lets it go: × on its panel there, × on its chip, a Minimize, or Home's strip taking
// it (then Home's own mark rules it). With a mark, the bar follows the page: while the page shows
// the session it is off the bar, and while it does not (another node selected, another task in
// its free panel, the page left: OrgPage reports nothing shown as it goes) it is a chip. So a
// node left and come back to, with its kept panel, never shows the session twice, and a session
// the page stopped showing never vanishes from the bar.

import { removeChip, type TaskbarLists } from './sessionTaskbar';

/** At most this many marks are kept. */
export const ORG_MARKS_MAX = 20;
/** An open from the bar the page never showed comes back to the bar after this long. */
export const ORG_OPEN_GRACE_MS = 15_000;

/** The chip `id` was opened on the Org page: off the bar, with a mark. A Recent one gets none.
 *  A mark pushed out by ORG_MARKS_MAX puts its session back on the chips unless the page shows it
 *  (`shown`, its last report), so none vanishes from the bar. */
export function orgTakeFromBar(
  lists: TaskbarLists,
  marks: readonly string[],
  id: string,
  shown: ReadonlySet<string> = new Set(),
): { lists: TaskbarLists; marks: readonly string[] } {
  const wasChip = lists.chips.includes(id);
  let next = wasChip || lists.recent.includes(id)
    ? { ...lists, chips: removeChip(lists.chips, id), recent: removeChip(lists.recent, id) }
    : lists;
  if (!wasChip) return { lists: next, marks };
  const all = [...marks.filter(m => m !== id), id];
  for (const dropped of all.slice(0, Math.max(0, all.length - ORG_MARKS_MAX))) {
    if (!shown.has(dropped) && !next.chips.includes(dropped)) next = { ...next, chips: [...next.chips, dropped] };
  }
  return { lists: next, marks: all.slice(-ORG_MARKS_MAX) };
}

/** Home's strip shows `onHome`: a session there is Home's, and loses its Org mark. */
export function orgDropMarksOnHome(marks: readonly string[], onHome: ReadonlySet<string>): readonly string[] {
  return marks.some(m => onHome.has(m)) ? marks.filter(m => !onHome.has(m)) : marks;
}

/**
 * The Org page shows `shown` (session ids, every id of each task it shows); `home` is Home's
 * strip. A marked session the page shows is off the bar; one it does not show is a chip; one
 * on Home's strip is Home's now and loses its Org mark. Returns the inputs themselves when
 * nothing changed.
 */
export function orgAfterShownChange(
  lists: TaskbarLists,
  marks: readonly string[],
  shown: ReadonlySet<string>,
  home: ReadonlySet<string>,
): { lists: TaskbarLists; marks: readonly string[] } {
  let chips = lists.chips;
  let recent = lists.recent;
  const kept = marks.filter(m => !home.has(m));
  for (const m of kept) {
    if (shown.has(m)) {
      if (chips.includes(m)) chips = chips.filter(c => c !== m);
    } else {
      if (!chips.includes(m)) chips = [...chips, m];
      if (recent.includes(m)) recent = recent.filter(r => r !== m);
    }
  }
  const sameLists = chips === lists.chips && recent === lists.recent;
  if (sameLists && kept.length === marks.length) return { lists, marks };
  return { lists: sameLists ? lists : { ...lists, chips, recent }, marks: kept.length === marks.length ? marks : kept };
}

/** The user let `id` go (× on its panel or chip, a Minimize): its Org mark goes. */
export function orgForgetMark(marks: readonly string[], id: string): readonly string[] {
  return marks.includes(id) ? marks.filter(m => m !== id) : marks;
}

/** Marks from this device's storage. */
export function parseOrgMarks(raw: string | null): string[] {
  try {
    const value = raw ? (JSON.parse(raw) as unknown) : null;
    if (!Array.isArray(value)) return [];
    return [...new Set(value.filter((v): v is string => typeof v === 'string' && !!v))].slice(-ORG_MARKS_MAX);
  } catch {
    return [];
  }
}
