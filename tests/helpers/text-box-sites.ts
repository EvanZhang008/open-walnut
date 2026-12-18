/**
 * Every box a person can type into, read off the source of web/src: each `<textarea>`, text
 * `<input>` (and `<MicInput>`, which is one), `<ChatInput>` and `contentEditable` element, with its
 * opening tag. Shared by the guards that hold a rule for every box
 * (tests/web/draft-inputs-ratchet.test.ts, tests/web/key-draws-registry.test.ts).
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../../web/src');

const NON_TEXT_INPUT_TYPES = new Set([
  'checkbox', 'radio', 'file', 'range', 'color', 'hidden', 'submit', 'button', 'reset', 'image',
  'date', 'datetime-local', 'time', 'month', 'week',
]);

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else if (/\.tsx$/.test(entry.name) && !/\.test\.tsx$/.test(entry.name)) out.push(p);
  }
  return out;
}

/** The opening tag starting at `start` (`<name …>`), braces, strings and comments respected. */
export function openingTag(src: string, start: number): string {
  let depth = 0;
  let quote: string | null = null;
  for (let i = start + 1; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === '\\') { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    // A comment between attributes holds prose: its apostrophe opens no string, its `>` ends
    // no tag (2026-10-30: "the move's confirm" hid a ChatInput's draftKey from this scan).
    if (c === '/' && src[i + 1] === '/') { const nl = src.indexOf('\n', i); if (nl < 0) break; i = nl; continue; }
    if (c === '/' && src[i + 1] === '*') { const end = src.indexOf('*/', i + 2); if (end < 0) break; i = end + 1; continue; }
    if (depth > 0 && (c === '"' || c === "'" || c === '`')) { quote = c; continue; }
    if (depth === 0 && (c === '"' || c === "'")) { quote = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '>' && depth === 0) return src.slice(start, i + 1);
  }
  return src.slice(start);
}

/**
 * A tag's own attributes: what sits inside braces (a handler, an element handed in as a prop) is
 * blanked. `type="button"` of a button handed to a search field's `after={...}` read as the
 * field's own type and dropped the field from every list (review r1 B2).
 */
export function ownAttributes(tag: string): string {
  let depth = 0;
  let out = '';
  for (const c of tag) {
    if (c === '{') depth++;
    out += depth > 0 ? ' ' : c;
    if (c === '}') depth--;
  }
  return out;
}

export interface BoxSite { file: string; line: number; tag: string; kind: 'textarea' | 'input' | 'editable' | 'ChatInput' }

export function boxSites(): BoxSite[] {
  const sites: BoxSite[] = [];
  for (const file of walk(ROOT)) {
    const src = fs.readFileSync(file, 'utf8');
    const rel = path.relative(path.resolve(ROOT, '../..'), file);
    const lineOf = (i: number) => src.slice(0, i).split('\n').length;
    // A tag named in a comment (`// the <textarea>`, ` * an <input>`) is prose, not a box.
    const inComment = (i: number) => {
      const head = src.slice(src.lastIndexOf('\n', i - 1) + 1, i);
      return /^\s*(\*|\/\/|\/\*)/.test(head) || /(^|\s)\/\/\s/.test(head);
    };
    // A <MicInput> is an <input> (the mic inside it): its caller's tag carries the draft attributes.
    for (const m of src.matchAll(/<(textarea|input|ChatInput|MicInput)\b/g)) {
      if (inComment(m.index!)) continue;
      const tag = openingTag(src, m.index!);
      const kind = (m[1] === 'MicInput' ? 'input' : m[1]) as BoxSite['kind'];
      if (kind === 'input') {
        const t = /\btype=["']([\w-]+)["']/.exec(ownAttributes(tag))?.[1];
        if (t && NON_TEXT_INPUT_TYPES.has(t)) continue;
      }
      sites.push({ file: rel, line: lineOf(m.index!), tag, kind });
    }
    // contentEditable on any other element.
    for (const m of src.matchAll(/<([A-Za-z][\w.]*)\b[^<>]*?\bcontentEditable\b/g)) {
      if (m[1] === 'textarea' || m[1] === 'input' || inComment(m.index!)) continue;
      const tag = openingTag(src, m.index!);
      if (/contentEditable=\{false\}/.test(tag)) continue;
      sites.push({ file: rel, line: lineOf(m.index!), tag, kind: 'editable' });
    }
  }
  return sites;
}
