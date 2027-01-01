/**
 * The Markdown a WYSIWYG editor saves, with the file's own bytes kept on every
 * line the user did not edit.
 *
 * Every surface that saves `editor.storage.markdown.getMarkdown()` (a vault note,
 * the home notes panel, a task or memory field, a Markdown file in the Files
 * panel) goes through `markdownKeepingSource` instead: tiptap-markdown does not
 * round-trip byte for byte, so the raw serializer output rewrites lines nobody
 * touched (`|---|` becomes `| --- |`, `#` becomes `\#`, blank lines go). See
 * markdownKeepingSource for how, and tests/web/markdown-save-keeps-source.test.ts
 * for the guard that keeps every saving surface on this path.
 */
import { createDocument, type Editor } from '@tiptap/core';
import type { Node as Doc } from '@tiptap/pm/model';
import { normalizeForEditor } from './notes-content-preprocess';
import { entityRefsToMarkdownLinks } from '@/utils/markdown';
import { keepUntouchedSource } from '@/utils/markdown-keep-source';
import { log } from '@/utils/log';
import { hiddenDifference } from './hidden-source';
import { piecesOf } from './note-pieces';
import { shownDifference } from './shown-difference';
import { sourceAroundEdits, sourceWithEdits, type Markdown } from './source-blocks';
import { inSpareTime } from './spare-time';
import { settleRawText, waitingRawText } from './unsaved-words';

/** `body` as the editor's parser gets it: normalized on the way in (an orphan checkbox), or `- [ ]` alone would not parse as one. */
export const readable = (body: string): string => normalizeForEditor(entityRefsToMarkdownLinks(body));

/** The document `body` loads as, of blocks no other document has: the parse setContent runs. */
export function loadDocument(ed: Editor, body: string): Doc {
  return createDocument(ed.storage.markdown.parser.parse(readable(body)), ed.schema, ed.options.parseOptions);
}

/** The same document, only to be compared or written: blocks read before are the same objects, so it never goes in the editor. */
const read = (ed: Editor, body: string): Doc => piecesOf(ed).doc(readable(body));

/** The Markdown the editor would make of `body` with nobody touching it: the same
 *  parse setContent runs, then the serializer. */
export function serializeUntouched(ed: Editor, body: string): string {
  return piecesOf(ed).spell(read(ed, body));
}

interface KeepCache {
  /** serializeUntouched(seed), computed once per seed: the base of the merge by lines. */
  seed: string;
  untouched: string | null;
  /** The last document saved and what it became, so a save and the draft or
   *  no-op check around it do not build the same text twice. */
  doc?: Doc;
  text?: string;
}
const caches = new WeakMap<Editor, KeepCache>();
/**
 * The document an editor's last text was built from. A load drops two spaces in a row
 * and a space last; this document still has them, so the next save does not take them
 * for an edit.
 */
const lastBuilt = new WeakMap<Editor, { body: string; doc: Doc }>();

/** How many texts each way of saving made since the page was loaded. */
export const saves = { byLines: 0, byBlocks: 0, aroundEdits: 0, respelled: 0 };

function cacheOf(ed: Editor, seed: string): KeepCache {
  let c = caches.get(ed);
  if (!c || c.seed !== seed) {
    let untouched: string | null = null;
    try { untouched = serializeUntouched(ed, seed); } catch { /* no merge base */ }
    caches.set(ed, c = { seed, untouched });
  }
  return c;
}

/** serializeUntouched(ed, seed), cached per editor and seed; null when it throws. */
export const untouchedMarkdown = (ed: Editor, seed: string): string | null => cacheOf(ed, seed).untouched;

/** The document in the editor's own spelling (`getMarkdown()`, letter for letter), with only the block typed in written again. No text for a note: what nobody touched may be spelled another way in it. */
export const quickMarkdown = (ed: Editor): string => piecesOf(ed).spell(ed.state.doc);

/** The first edit was made: what a save or a page that goes will ask of the source is read between the keys. */
export function readAhead(ed: Editor, written: string | null): void {
  const seed = sourceOf(ed, written);
  if (seed !== null) inSpareTime(piecesOf(ed).ahead(readable(seed), ed.state.doc), () => ed.isDestroyed);
}

/**
 * The text an editor's document is of. A save takes from it what the document does not hold: comments, link
 * definitions, blank lines, which mark a list has. So it is the text that was last PUT IN the editor, whoever put
 * it in: the note as it was read, words still on their way that are shown again, a merge, the raw view's text
 * (which is the note, byte for byte). It is not what the caller last read or wrote: that is the base of a merge,
 * and what tells whether anything changed, and it is often another text than the one on the screen.
 *   - A save that is out, or failed: nothing changes.
 *   - A save that landed: what it wrote was made from this text and the edits, so it takes its place. Not when
 *     another text was put in meanwhile (typed in the raw view while the save was out): that one stays.
 *   - A merge: put in like any other text, and the source from then on.
 */
interface Source {
  text: string;
  /** What was made of it for the caller, newest last: how a text that landed is known. One too old to be here leaves `text` as it is, which is right too, only with more edits over it. */
  made: string[];
  /** Typed in the raw view. */
  typed: boolean;
}
const sources = new WeakMap<Editor, Source>();
const MADE_KEPT = 20;

/** `text` is what is put in the editor: called by everything that puts a text in one. `typed`: in the raw view. */
export function setSource(ed: Editor, text: string, typed = false): void { sources.set(ed, { text, made: [], typed }); }

/** The caller shows `content`, and the document is that already. Its comments may be others. Over the raw view's text it says nothing: it may be an older save of this very editor, and what is newer than both is put in (setSource). */
export function sameSource(ed: Editor, content: string): void { if (!sources.get(ed)?.typed) setSource(ed, content); }

/** The text the document is of. `written`: what the caller last showed or saved, for a save that landed; and all there is to go by for an editor nobody said it of. */
export function sourceOf(ed: Editor, written: string | null): string | null {
  const s = sources.get(ed);
  if (!s) return written;
  const landed = written === null ? -1 : s.made.lastIndexOf(written);
  if (landed >= 0) { s.text = written!; s.made.splice(0, landed + 1); }
  return s.text;
}

/** The body to save as the note is left: the raw view's text as it stands, else what every save writes. */
export const leavingMarkdown = (ed: Editor, written: string | null): string => waitingRawText(ed) ?? markdownKeepingSource(ed, written);

/**
 * The editor's Markdown with what the user did not edit in the bytes of its source (sourceOf:
 * the text it was loaded from, frontmatter split off). None: the editor's own spelling.
 *
 * Three ways, the first that is right:
 *   1. The merge by lines (keepUntouchedSource), when it loads and serializes as the
 *      editor's text does.
 *   2. That never holds in a note the serializer spells differently each time (a list
 *      next to a list of another kind) while the person has two spaces in a row or a
 *      space last, which a load drops. Until 2026-12-31 the whole note was then written
 *      in the editor's spelling, without its comments and tags. Such a note is built
 *      block by block (source-blocks.ts), and the result is used only when it loads as
 *      the very document shown (shown-difference.ts), with its comments, tags and
 *      definitions where they were (hidden-source.ts).
 *   3. The editor's own spelling, which has every word shown. It is logged.
 */
export function markdownKeepingSource(ed: Editor, written: string | null | undefined): string {
  settleRawText(ed);
  const seed = sourceOf(ed, written ?? null);
  if (seed === null) return ed.storage.markdown.getMarkdown() as string;
  const c = cacheOf(ed, seed);
  const doc = ed.state.doc;
  if (c.doc === doc) return c.text!;
  const current = quickMarkdown(ed);
  c.text = mergedByLines(ed, seed, c.untouched, current) ?? builtByBlocks(ed, seed, doc) ?? current;
  c.doc = doc;
  const made = sources.get(ed)?.made;
  if (made && made.push(c.text) > MADE_KEPT) made.shift();
  return c.text;
}

/** The merge by lines; null when it does not load as the document whose Markdown is `current`. */
function mergedByLines(ed: Editor, seed: string, untouched: string | null, current: string): string | null {
  if (untouched === null) return null;
  try {
    const kept = keepUntouchedSource(seed, untouched, current);
    if (kept !== current) {
      const loaded = serializeUntouched(ed, kept);
      if (loaded !== current && loaded !== serializeUntouched(ed, current)) return null;
    }
    saves.byLines++;
    return kept;
  } catch { return null; }
}

/** The text built block by block from `seed`; null when none loads as `doc` with everything hidden in place. */
export function builtByBlocks(ed: Editor, seed: string, doc: Doc): string | null {
  let was: Doc | null = null;
  const wrong: string[] = [];
  for (const [way, build] of [['byBlocks', sourceWithEdits], ['aroundEdits', sourceAroundEdits]] as const) {
    try {
      was ??= documentOf(ed, seed, doc);
      const text = build(markdownOf(ed), seed, was, doc);
      const difference = shownDifference(read(ed, text), doc) ?? hiddenDifference(markdownOf(ed).tokens, seed, text);
      if (difference) { wrong.push(`${way}: ${difference}`); continue; }
      saves[way]++;
      if (way === 'aroundEdits') log.info('notes', 'saved with every block from the first edit to the last respelled', { edit: shownDifference(was, doc), wrong, saves: { ...saves } });
      lastBuilt.set(ed, { body: text, doc });
      return text;
    } catch (err) { wrong.push(`${way}: ${err instanceof Error ? err.name : 'threw'}`); }
  }
  saves.respelled++;
  log.warn('notes', 'an edit could not be put into the source: the whole note is respelled', { edit: was && (shownDifference(was, doc) ?? 'spaces only'), wrong, saves: { ...saves } });
  return null;
}

/** What `body` was built from, while `now` still has a block of it; else (`body` was put in the editor again) what it loads as. */
function documentOf(ed: Editor, body: string, now: Doc): Doc {
  const built = lastBuilt.get(ed);
  if (built?.body !== body) return read(ed, body);
  const blocks = new Set<Doc>();
  built.doc.descendants((n) => { if (n.isTextblock) blocks.add(n); });
  let left = false;
  now.descendants((n) => { left ||= blocks.has(n); return !left; }); // an edit leaves every other block the very same object
  return left ? built.doc : read(ed, body);
}

function markdownOf(ed: Editor): Markdown {
  return {
    load: (body) => read(ed, body),
    spell: (content) => ed.storage.markdown.serializer.serialize(content) as string,
    tokens: (body) => {
      const count = (text: string): number => text.split(/\r\n|\r|\n/).length;
      const linked = entityRefsToMarkdownLinks(body);
      // A reference written over two lines is a link on one: the lines have to be the source's.
      return piecesOf(ed).tokens(normalizeForEditor(count(linked) === count(body) ? linked : body));
    },
  };
}

/** `content` loads as the document whose Markdown is `currentMd`: an external
 *  content sync that would only re-parse the same document (a save's own bytes
 *  coming back) can be skipped. */
export function loadsAs(ed: Editor, content: string, currentMd: string): boolean {
  try { return serializeUntouched(ed, content) === currentMd; } catch { return false; }
}
