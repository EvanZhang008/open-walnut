/**
 * A save of the user's own text that only rewords it (`wording_only` on memory_write and org_node_edit):
 * its marks are kept with the text, so every server that compares a session with that text leaves the
 * reworded lines unsaid (instruction-changes.ts does the same for Walnut's own text).
 *
 *  - USER.md: one `wording_only:` line of its frontmatter. It travels with every copy of the file (the
 *    companion's, a host's) and no prompt shows it (bounded-memory.ts preambleProse). A save that
 *    rewrites the file without it keeps the marks it had.
 *  - A role's instructions: Task.org_instructions `wording`.
 *
 * That a sentence only says the same in other words is the author's word, not judged here: a rule put in the
 * place of another one counts as its rewording, no running session is told of it, and the save's answer lists
 * it. One added or removed in the same save is told as ever (instruction-diff.ts wordingMarksOf). Losing marks (the
 * newest SAVED_MARKS_MAX are kept, an older Walnut drops them, a file saved with Windows line endings
 * holds none) only tells a rewording once more, and the answer says what sessions are really told.
 */
import { hasCollapsedFrontmatter } from '../bounded-memory.js';
import type { WordingMark } from './instruction-changes.js';
import { savedWordingOf, wordingMarksOf, type SavedWording } from './instruction-diff.js';
import { markText, readMark, standingOf } from './instruction-wording.js';

export const SAVED_MARKS_MAX = 50;

/**
 * The marks kept beside `now`, the text's lines after a save, as text: `kept` and then `added`, the newest
 * SAVED_MARKS_MAX. One whose older wording stands in `now` is spent: somebody put it back.
 */
export function joinMarks(kept: readonly string[] | undefined, added: readonly WordingMark[], now: readonly string[]): string[] {
  const standing = standingOf(now);
  return [...(kept ?? []), ...added.map(markText)].filter((m) => { const mark = readMark(m); return !!mark && !standing.has(mark[0]); })
    .slice(-SAVED_MARKS_MAX);
}

const FRONTMATTER_RE = /^(\s*---\n)([\s\S]*?\n)?(---[ \t]*(?:\n|$))/;
const YAML_RE = /^\s*[A-Za-z_][\w.-]*:(?:\s|$)/;
const KEY_RE = /^wording_only:[ \t]*(.*)\n/m;

const marksText = (raw: string): string[] => {
  const line = KEY_RE.exec(FRONTMATTER_RE.exec(raw.replace(/\r\n/g, '\n'))?.[2] ?? '')?.[1] ?? '';
  return line.split(/\s+/).filter((m) => readMark(m));
};

/** The marks USER.md carries. */
export const fileMarks = (raw: string): WordingMark[] => marksText(raw).map((m) => readMark(m)!);

/** `raw` carrying exactly `marks` in its frontmatter (given one when it has none; none is added for no marks). */
function withFileMarks(raw: string, marks: readonly string[]): string {
  const line = marks.length ? `wording_only: ${marks.join(' ')}\n` : '';
  const m = FRONTMATTER_RE.exec(raw);
  // Between two rules ("---") a person's prose may stand: only YAML is frontmatter.
  if (m && YAML_RE.test(m[2] ?? 'empty:')) return `${m[1]}${(m[2] ?? '').replace(KEY_RE, '')}${line}${m[3]}${raw.slice(m[0].length)}`;
  // A frontmatter an editor flattened into a heading is healed by the memory store: a second one above it would not be.
  if (!line || raw.includes('\r\n') || hasCollapsedFrontmatter(raw)) return raw;
  return `---\n${line}---\n\n${raw}`;
}

/**
 * The text of a USER.md save with its marks: those the file had, and those of this save when its author
 * said it only rewords (`had`, `now`: the lines sessions read before and after).
 */
export function saveUserWording(before: string, after: string, lines: (raw: string) => string[], wordingOnly: boolean): { text: string; saved?: SavedWording } {
  if (before === after) return { text: after };
  const [had, now] = [lines(before), lines(after)];
  const marks = joinMarks([...new Set([...marksText(before), ...marksText(after)])], wordingOnly ? wordingMarksOf(had, now) : [], now);
  // A text that carries marks loses the spent ones too.
  const text = marks.length || marksText(after).length ? withFileMarks(after, marks) : after;
  // Said from what the file really carries: some files take no marks (withFileMarks).
  return { text, ...(wordingOnly ? { saved: savedWordingOf(had, now, fileMarks(text)) } : {}) };
}

const NAMED_MAX = 80;
const named = (lines: readonly string[]) => lines.map((l) => `"${l.trim().length > NAMED_MAX ? `${l.trim().slice(0, NAMED_MAX - 3)}...` : l.trim()}"`).join('; ');

/** What a save marked "wording only" did, for its answer: the lines no running session is told, and those it still is. */
export function savedWordingNote({ silenced, told }: SavedWording): string {
  return (silenced.length
    ? `Running sessions are not told ${silenced.length} line(s) this save only reworded: ${named(silenced)}.`
    : 'wording_only left nothing unsaid.')
    + (told.length ? ` Still told, as they add, remove or change a rule or their marks could not be kept: ${named(told)}.` : '');
}
