/**
 * The Markdown a WYSIWYG editor saves, with the file's own bytes kept on every
 * line the user did not edit.
 *
 * Every surface that saves `editor.storage.markdown.getMarkdown()` (a vault note,
 * the home notes panel, a task or memory field, a Markdown file in the Files
 * panel) goes through `markdownKeepingSource` instead: tiptap-markdown does not
 * round-trip byte for byte, so the raw serializer output rewrites lines nobody
 * touched (`|---|` becomes `| --- |`, `#` becomes `\#`, blank lines go). See
 * source-blocks.ts for how, and tests/web/markdown-save-keeps-source.test.ts
 * for the guard that keeps every saving surface on this path.
 */
import { createDocument, type Editor } from '@tiptap/core';
import type { Fragment, Node as Doc } from '@tiptap/pm/model';
import { normalizeForEditor } from './notes-content-preprocess';
import { entityRefsToMarkdownLinks } from '@/utils/markdown';
import { keepUntouchedSource } from '@/utils/markdown-keep-source';
import { log } from '@/utils/log';
import { sameDocument, sourceAroundEdits, sourceWithEdits, wordsShown, type Markdown } from './source-blocks';
import { settleRawText } from './unsaved-words';

/** The document `body` loads as: the parse setContent runs. */
export function loadDocument(ed: Editor, body: string): Doc {
  // Normalized on the way in (an orphan checkbox), or `- [ ]` alone would not parse as one.
  const html = ed.storage.markdown.parser.parse(normalizeForEditor(entityRefsToMarkdownLinks(body))) as string;
  return createDocument(html, ed.schema, ed.options.parseOptions);
}

/** The Markdown the editor would make of `body` with nobody touching it: the same
 *  parse setContent runs, then the serializer. */
export function serializeUntouched(ed: Editor, body: string): string {
  return spell(ed, loadDocument(ed, body));
}

const spell = (ed: Editor, content: Doc | Fragment): string => ed.storage.markdown.serializer.serialize(content) as string;

interface KeepCache {
  /** serializeUntouched(seed), computed once per seed. */
  seed: string;
  untouched: string | null;
  /** The last document saved and what it became, so a save and the draft or
   *  no-op check around it do not build the same text twice. */
  doc?: Doc;
  text?: string;
}
const caches = new WeakMap<Editor, KeepCache>();
/**
 * The document each editor's last text stands for: what a seed loads as, or, for a
 * text a save made, the document it was made from. That one still has what a load
 * drops (two spaces in a row, a space last), so the next save does not take it for
 * an edit.
 */
const loaded = new WeakMap<Editor, { body: string; doc: Doc }>();

function documentOf(ed: Editor, body: string): Doc {
  const known = loaded.get(ed);
  if (known?.body === body) return known.doc;
  const doc = loadDocument(ed, body);
  loaded.set(ed, { body, doc });
  return doc;
}

function cacheOf(ed: Editor, seed: string): KeepCache {
  let c = caches.get(ed);
  if (!c || c.seed !== seed) caches.set(ed, c = { seed, untouched: null });
  return c;
}

/** serializeUntouched(ed, seed), cached per editor and seed; null when it throws. */
export function untouchedMarkdown(ed: Editor, seed: string): string | null {
  const c = cacheOf(ed, seed);
  try { c.untouched ??= spell(ed, documentOf(ed, seed)); } catch { /* not readable */ }
  return c.untouched;
}

/**
 * The editor's Markdown with every block the user did not edit in `seed`'s bytes,
 * where `seed` is the body the editor was loaded from (the bytes on disk,
 * frontmatter split off). No seed: the editor's own spelling.
 *
 * Built block by block from the document itself (source-blocks.ts), so the answer
 * never turns on whether a whole text reads back as another one. It did until
 * 2026-12-31: a merge by lines was used only when it loaded and serialized to the
 * editor's text, or to what that text loads and serializes to. Neither holds in a
 * note the serializer spells differently each time (a list next to a list of
 * another kind) while the person has two spaces in a row or a space last, which a
 * load drops: the whole note was then written in the editor's spelling, without
 * its comments and tags.
 */
export function markdownKeepingSource(ed: Editor, seed: string | null | undefined): string {
  settleRawText(ed);
  const spelled = (): string => ed.storage.markdown.getMarkdown() as string;
  if (seed == null) return spelled();
  const c = cacheOf(ed, seed);
  const doc = ed.state.doc;
  if (c.doc === doc) return c.text!;
  const text = built(ed, seed, doc) ?? mergedByLines(ed, seed, spelled());
  c.doc = doc;
  c.text = text;
  loaded.set(ed, { body: text, doc });
  return text;
}

/**
 * The first text that reads as every word shown, once and in order, or as the
 * editor's own spelling reads (some words no Markdown of the serializer's reads back
 * as). Null when none does: a text not shown to be right is never saved, because
 * lost or doubled words are worse than a respelled line.
 */
function built(ed: Editor, seed: string, doc: Doc): string | null {
  const reads = (text: string): string => wordsShown(loadDocument(ed, text));
  const words = wordsShown(doc);
  const tried: Array<{ text: string; words: string }> = [];
  const failed: string[] = [];
  for (const build of [sourceWithEdits, sourceAroundEdits]) {
    try {
      const text = build(markdownOf(ed), seed, documentOf(ed, seed), doc);
      tried.push({ text, words: reads(text) });
      if (tried[tried.length - 1]!.words === words) return text;
    } catch (err) { failed.push(`${build.name}: ${String(err)}`); }
  }
  const own = tried.length ? reads(spell(ed, doc)) : '';
  const right = tried.find((t) => t.words === own);
  if (!right) log.warn('notes', 'an edit could not be put into the source: saved by lines', { failed });
  return right?.text ?? null;
}

function markdownOf(ed: Editor): Markdown {
  return {
    load: (body) => loadDocument(ed, body),
    spell: (content) => spell(ed, content),
    tokens: (body) => {
      const count = (text: string): number => text.split(/\r\n|\r|\n/).length;
      const read = entityRefsToMarkdownLinks(body);
      // A reference written over two lines is a link on one: the lines have to be the source's.
      return ed.storage.markdown.parser.md.parse(normalizeForEditor(count(read) === count(body) ? read : body), {});
    },
  };
}

/** For a source whose blocks cannot be told: the merge by lines, when it loads as what the editor shows. */
function mergedByLines(ed: Editor, seed: string, current: string): string {
  try {
    const kept = keepUntouchedSource(seed, untouchedMarkdown(ed, seed) ?? current, current);
    if (kept === current || sameDocument(loadDocument(ed, kept), loadDocument(ed, current))) return kept;
  } catch { /* the editor's spelling has every word */ }
  return current;
}

/** `content` loads as the document whose Markdown is `currentMd`: an external
 *  content sync that would only re-parse the same document (a save's own bytes
 *  coming back) can be skipped. */
export function loadsAs(ed: Editor, content: string, currentMd: string): boolean {
  try { return serializeUntouched(ed, content) === currentMd; } catch { return false; }
}
