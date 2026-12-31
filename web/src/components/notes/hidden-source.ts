/**
 * What a note's source has that the editor does not show (comments, tags, link definitions), and whether a
 * text made from that source still has it right: the half of the check before a save that comparing
 * documents cannot do (editor-keep-source.ts), since a document holds none of it.
 *
 *   - Nothing hidden is there more often than in the source.
 *   - A tag stands around the words it stood around, or around what is left of them: no word that was
 *     outside comes in, and none that is still there falls out. Words typed inside it are fine. A picture
 *     counts as a word, and a tag left with nothing in it is fine only when its words are gone too.
 * Something hidden may be missing: the edit can have removed it with its block.
 */
import type { Token } from './source-blocks';

/** A tag and its end tag. `inline`: both in one block, so no other block can be moved in or out of it. */
interface Pair { tag: string; words: string[]; inline: boolean }
interface Hidden { counts: Map<string, number>; pairs: Pair[]; words: Map<string, number> }

const HTML = /<!--[\s\S]*?-->|<\/?[a-z][^\s>/]*(?:"[^"]*"|'[^']*'|[^'">])*>/gi;
const VOID = /^<(?:area|br|col|embed|hr|img|input|link|meta|source|track|wbr)\b|\/>$/i;
/** Tags of what the editor shows: no part of the hidden text. */
const SHOWN = /^<\/?(?:u|img|br)\b/i;
/** What the parser itself puts in for `[ ]`. */
const CHECKBOX = /^<input class="task-list-item-checkbox"/;
const DEFINITION = /^[ \t>]*\[[^\]]+\]:/;
/** Tokens whose lines hold something other than a definition. */
const LEAVES = new Set(['inline', 'fence', 'code_block', 'html_block', 'hr', 'table_open']);

const add = (map: Map<string, number>, key: string): void => { map.set(key, (map.get(key) ?? 0) + 1); };
const nameOf = (tag: string): string => /^<\/?([a-z][^\s>/]*)/i.exec(tag)![1]!.toLowerCase();

function hiddenOf(tokens: Token[], source: string): Hidden {
  const out: Hidden = { counts: new Map(), pairs: [], words: new Map() };
  const shown: string[] = [];
  const open: Array<{ tag: string; from: number; block: Token }> = [];
  const text = (t: string): void => { for (const w of t.match(/[\p{L}\p{N}]+/gu) ?? []) { shown.push(w); add(out.words, w); } };
  const html = (h: string, block: Token): void => {
    // The indent of a later line is its place's.
    const tag = h.replace(/\r?\n[ \t]*/g, '\n');
    // What the editor shows and writes itself (an underline, a sized picture, a break) is in the document, which is compared apart.
    if (SHOWN.test(tag)) return;
    add(out.counts, tag);
    if (tag.startsWith('<!--') || VOID.test(tag)) return;
    if (!tag.startsWith('</')) { open.push({ tag, from: shown.length, block }); return; }
    for (let i = open.length - 1; i >= 0; i--) {
      if (nameOf(open[i]!.tag) !== nameOf(tag)) continue;
      const o = open.splice(i)[0]!;
      out.pairs.push({ tag: o.tag, words: shown.slice(o.from), inline: o.block === block });
      return;
    }
  };
  const taken = new Set<number>();
  for (const t of tokens) {
    if (t.map && LEAVES.has(t.type)) for (let i = t.map[0]; i < t.map[1]; i++) taken.add(i);
    if (t.type === 'html_block') {
      let at = 0;
      for (const m of t.content.matchAll(HTML)) { text(t.content.slice(at, m.index)); html(m[0], t); at = m.index! + m[0].length; }
      text(t.content.slice(at));
    } else if (t.type === 'inline') {
      for (const c of t.children ?? []) { if (c.type === 'html_inline') { if (!CHECKBOX.test(c.content)) html(c.content, t); } else if (c.type === 'text' || c.type === 'code_inline') text(c.content); else if (c.type === 'image') { const w = 'image' + String(c.attrs?.find((a: [string, string]) => a[0] === 'src')?.[1] ?? ''); shown.push(w); add(out.words, w); } }
    } else if (t.type === 'fence' || t.type === 'code_block') text(t.content);
  }
  source.split(/\r\n|\r|\n/).forEach((line, i) => { if (!taken.has(i) && DEFINITION.test(line)) add(out.counts, line.replace(/^[ \t>]+/, '').trimEnd()); });
  return out;
}

/** One word, or most of one that was changed. */
function related(a: string, b: string): boolean {
  const most = Math.min(a.length, b.length);
  let p = 0; while (p < most && a[p] === b[p]) p++;
  let q = 0; while (q < most - p && a[a.length - 1 - q] === b[b.length - 1 - q]) q++;
  return (p + q) * 2 > Math.max(a.length, b.length) || p + q === most;
}

function sameWords(was: Pair, is: Pair, before: Map<string, number>, now: Map<string, number>): boolean {
  // Left with nothing in it: only when its words were taken out of the note, never while they stand beside it.
  if (!is.words.length) return was.words.every((w) => (now.get(w) ?? 0) < (before.get(w) ?? 0));
  if (!was.words.length) return !is.inline;
  if (!is.words.some((w) => was.words.some((v) => related(v, w)))) return false;
  if (!is.inline) return true;
  const count = (map: Map<string, number>, w: string): number => map.get(w) ?? 0;
  const [mine, theirs] = [new Set(was.words), new Set(is.words)];
  // A word from outside may also have come in joined to one of its own (`milk` and `Ctrl`: `milkCtrl`).
  const fresh = is.words.filter((w) => !mine.has(w));
  if (fresh.length) for (const [w, n] of before) if (!mine.has(w) && count(now, w) < n && fresh.some((f) => f.includes(w))) return false;
  return is.words.every((w) => mine.has(w) || count(now, w) > count(before, w)) && was.words.every((w) => theirs.has(w) || count(now, w) < count(before, w));
}

/** Null when everything hidden in `made` is as it was in `source`, else what is not, by kind only. */
export function hiddenDifference(tokens: (body: string) => Token[], source: string, made: string): string | null {
  if (source === made) return null;
  const [was, is] = [hiddenOf(tokens(source), source), hiddenOf(tokens(made), made)];
  for (const [what, n] of is.counts) if (n > (was.counts.get(what) ?? 0)) return `hidden: a ${what.startsWith('<!--') ? 'comment' : what.startsWith('<') ? 'tag' : 'definition'} more often than in the source`;
  const left = new Map<string, Pair[]>();
  for (const p of was.pairs) left.set(p.tag, [...(left.get(p.tag) ?? []), p]);
  const key = (p: Pair): string => p.words.join(' ');
  const take = (p: Pair, fits: (own: Pair) => boolean): boolean => { const own = left.get(p.tag) ?? [], i = own.findIndex(fits); if (i >= 0) own.splice(i, 1); return i >= 0; };
  // The tags whose words are as they were first: a changed one is held against what is left.
  const changed = is.pairs.filter((p) => !take(p, (own) => key(own) === key(p)));
  return changed.every((p) => take(p, (own) => sameWords(own, p, was.words, is.words))) ? null : 'hidden: a tag around other words';
}
