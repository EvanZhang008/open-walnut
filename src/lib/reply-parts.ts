/**
 * A reply as written lined up with the reply as the chat shows it (internal-lines.ts stripInternalLines):
 * which lines Walnut left out and where, for the developer's fold (hiddenLinesOf) and for a chat that draws
 * the hidden runs in place (replyPartsOf, experiment chat_hidden_parts). It only compares the two texts, so
 * any hiding works; the one rule it knows of a hiding is how a kept thread-list line reads as its words
 * (thread-list-lines.ts listLineCut), so the words line up with the line they came from. Pure and shared
 * with the web client.
 */
import { isThreadListLine, listLineCut } from './thread-list-lines.js';

/** A line as two texts are compared: its trailing white space (and a `\r`) does not count. */
const lineKey = (l: string) => l.replace(/\s+$/, '');
/** Past this many cells the middle is compared by set, not by the exact walk (a long rewrite). */
const DIFF_CELLS_MAX = 200_000;

/** One line of a reply as two texts are walked together: a line `shown` keeps, or one it leaves out of `raw`. */
interface ReplyStep { hidden: boolean; line: string }

/**
 * `raw` and `shown` walked together, line by line, in the reply's order: every line of `shown` as
 * it stands (so the kept lines, joined, are `shown` again), and between them the lines of `raw`
 * that `shown` leaves out. Any hiding works, since it only compares the two texts: a line is
 * hidden when no line of `shown` stands for it in the longest run they share. A line whose start
 * alone was cut (a `[Q4]:` tag before the words, an old version tag, a kept list line's id) or a
 * kept list line drawn as its words (listLineCut) gives what it lost as a hidden line right before
 * the line it was cut from, so the words are drawn once and the cut part folds as a thread line.
 */
function replySteps(raw: string, shown: string): ReplyStep[] {
  const rawLines = raw.split('\n');
  const shownLines = shown ? shown.split('\n') : [];
  const a = rawLines.map(lineKey);
  const b = shownLines.map(lineKey);
  const kept = (j: number): ReplyStep => ({ hidden: false, line: shownLines[j] });
  const left = (line: string): ReplyStep => ({ hidden: true, line });
  // The common head and tail first: Walnut hides lines at the end, so the walk is usually empty.
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const midA = a.slice(head, a.length - tail);
  const midB = b.slice(head, b.length - tail);
  const steps: ReplyStep[] = [];
  for (let j = 0; j < head; j++) steps.push(kept(j));
  // What a raw line loses when a shown line stands for it ('' for nothing), null when it does not:
  // the same line, a kept list line as its words (the last line of a reply still streaming in may be
  // its open form), or one the hiding cut only the start of. The list reading comes first: a list
  // line whose words end it would otherwise lose `th-...: waiting |`, its separator left hanging
  // (review listkept r2 L2). The list reading is once per raw line.
  const cuts = new Map<string, { words: string[]; lost: string[] } | null>();
  const listCut = (r: string) => {
    if (!cuts.has(r)) {
      const forms = isThreadListLine(r) ? [listLineCut(r), listLineCut(r, true)] : null;
      cuts.set(r, forms && { words: forms.map((f) => lineKey(f.words)), lost: forms.map((f) => f.lost) });
    }
    return cuts.get(r)!;
  };
  const standsFor = (r: string, sh: string): string | null => {
    if (r === sh) return '';
    if (!sh.trim()) return null;
    const list = listCut(r);
    const at = list ? list.words.indexOf(sh) : -1;
    if (at >= 0) return list!.lost[at];
    return r.endsWith(sh) ? r.slice(0, r.length - sh.length).trim() : null;
  };
  const stands = (r: string, sh: string) => standsFor(r, sh) !== null;
  if (midB.length === 0) for (const l of midA) steps.push(left(l));
  else if (midA.length * midB.length > DIFF_CELLS_MAX) {
    // Too long for the exact walk. Hiding only takes lines out, so the kept lines are raw's own
    // in order: one walk places every hidden line. Only when they are not (a long rewrite) do the
    // kept lines come first, then what no kept line equals.
    const walked: ReplyStep[] = [];
    let j = 0;
    for (const l of midA) {
      const cut = j < midB.length ? standsFor(l, midB[j]) : null;
      if (cut !== null) {
        if (cut) walked.push(left(cut));
        walked.push(kept(head + j++));
      } else walked.push(left(l));
    }
    if (j === midB.length) steps.push(...walked);
    else {
      const have = new Set(midB);
      for (let k = 0; k < midB.length; k++) steps.push(kept(head + k));
      for (const l of midA) if (!have.has(l)) steps.push(left(l));
    }
  } else {
    // The longest common run of lines (classic table, from the end), then one walk from the start.
    const n = midA.length, m = midB.length, w = m + 1;
    const len = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        len[i * w + j] = stands(midA[i], midB[j]) ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < n) {
      const cut = j < m ? standsFor(midA[i], midB[j]) : null;
      if (cut !== null) {
        if (cut) steps.push(left(cut));
        steps.push(kept(head + j));
        i++; j++;
      // Where neither stands for the other, the raw line goes first: a hidden line written right
      // before a line the row shows changed (a rewritten path) stays before it.
      } else if (j < m && len[i * w + j + 1] > len[(i + 1) * w + j]) steps.push(kept(head + j++));
      else steps.push(left(midA[i++]));
    }
    while (j < m) steps.push(kept(head + j++));
  }
  for (let j = b.length - tail; j < b.length; j++) steps.push(kept(j));
  return steps;
}

/**
 * The lines of `raw` that `shown` leaves out, in their order, as one text: what Walnut hid from a
 * reply (its status lines, a turn-end marker, a tasks line), for a developer who asked to see them
 * folded under the reply (Settings > Advanced, `ui.show_hidden_lines`). The walk is replySteps.
 * Blank lines at either end are dropped; '' when nothing is hidden.
 */
export function hiddenLinesOf(raw: string, shown: string): string {
  if (raw === shown) return '';
  const out = replySteps(raw, shown).filter((s) => s.hidden).map((s) => s.line);
  let s = 0, e = out.length;
  while (s < e && !out[s].trim()) s++;
  while (e > s && !out[e - 1].trim()) e--;
  return out.slice(s, e).join('\n');
}

/** A run of a reply's lines: the words the chat shows, or lines Walnut left out of them. */
export interface ReplyPart { hidden: boolean; text: string }

/**
 * A reply as written, cut where Walnut hides something: the words the chat shows and the lines it
 * leaves out of them, each run in its place (experiment chat_hidden_parts: the hidden runs are drawn
 * where they were written). The shown runs, joined by a line break, are `shown` again, so the reply
 * reads the same with the hidden runs taken out. A hidden run keeps the blank lines inside it and
 * loses the ones at its ends; one that is only blank lines is no run. Pure.
 *
 * `isHidden`: which of the lines `shown` leaves out Walnut hid. A row's words are not always the
 * written reply less its hidden lines: a path in them is rewritten for a remote host, a reply cut
 * per question shows one part of it. A line of `raw` that is neither in `shown` nor hidden is then
 * no run at all, so a changed line is never drawn as a hidden one. Without it every line left out
 * counts (a reply still streaming: its words are its text with Walnut's lines taken out).
 */
export function replyPartsOf(raw: string, shown: string, isHidden?: (line: string) => boolean): ReplyPart[] {
  if (raw === shown) return shown ? [{ hidden: false, text: shown }] : [];
  const parts: ReplyPart[] = [];
  let run: ReplyStep[] = [];
  const flush = () => {
    if (!run.length) return;
    const lines = run.map((s) => s.line);
    if (run[0].hidden) {
      let s = 0, e = lines.length;
      while (s < e && !lines[s].trim()) s++;
      while (e > s && !lines[e - 1].trim()) e--;
      if (e > s) parts.push({ hidden: true, text: lines.slice(s, e).join('\n') });
    } else {
      const last = parts[parts.length - 1];
      // Shown runs with only blank hidden lines between them are one run.
      if (last && !last.hidden) last.text += `\n${lines.join('\n')}`;
      else parts.push({ hidden: false, text: lines.join('\n') });
    }
    run = [];
  };
  for (const step of replySteps(raw, shown)) {
    // A blank line between two hidden lines stays in their run; any other left-out line must be hidden.
    if (step.hidden && isHidden && step.line.trim() && !isHidden(step.line)) continue;
    if (run.length && run[0].hidden !== step.hidden) flush();
    run.push(step);
  }
  flush();
  return parts;
}
