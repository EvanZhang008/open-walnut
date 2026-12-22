/**
 * A model's names are its own.
 *
 * 2026-12-15, a review: the app's stylesheets and code select on the app's own
 * names, and model output kept every `class`, `id`, `name` and `data-*` it wrote.
 * A reply with `<span data-session-gone="true">` hid the composer on a phone
 * (`.session-panel:has([data-session-gone='true']) .session-panel-input`), and a
 * `<div data-prompt-pending="true" data-prompt-tool="…">` set the phone bar's
 * subtitle. A clip holds paint and clicks in a reply's box; a selector outside
 * the box that matches an element inside it is a different door.
 *
 * So every name model markup writes is renamed into a namespace no app rule
 * uses (`wnm-`), and a reply's `<style>` is renamed the same way
 * (rich-css-scope.ts), so its own classes, ids, radios and labels keep working
 * together. The names the render pipeline itself writes before the sanitizer
 * (links, image blocks, code-block frames: the app's handlers find them by name)
 * stay as written; a model writing one of them gets that pipeline element.
 *
 * Dependency-free: the CSS scoper and the tests in the no-DOM tier import it.
 */

export const MODEL_NAME_PREFIX = 'wnm-';

/** The hosts rendered model markup sits in (globals.css clips them): app code that looks
 *  for its own controls by tag (a text box, a menu) skips what is inside one. */
export const MODEL_MARKUP_HOSTS = '.markdown-body, .wn-model-html';

/**
 * Roles the app reads as "an overlay is open" (a menu, a dialog: keys belong to it, page
 * find and undo stand aside), so model markup keeps none of them, nor `aria-modal`; the
 * element keeps its content and every other role. (`<dialog>` itself is forbidden by the
 * sanitize calls.) Guard: tests/web/markdown/model-names.test.ts lists every role the app
 * selects on.
 */
export const OVERLAY_ROLES: ReadonlySet<string> = new Set(['dialog', 'alertdialog', 'menu', 'menubar', 'listbox']);

/** Classes the pipeline writes before the sanitizer (markdown.ts, id-links.ts, code-block.ts). */
const PIPELINE_CLASS = new Set([
  'file-link', 'letter-link', 'thread-link', 'thread-link-missing', 'task-link', 'task-link-code',
  'session-link', 'project-link', 'source-link', 'inline-image', 'inline-image-path', 'inline-image-block',
  'md-para',
]);
/**
 * The app's generic button classes, kept only beside `md-code-btn` (the code-block frame's
 * buttons, code-block.ts renderCodeBlockFrame): elsewhere `.btn` is what the app's own
 * cards select on (`.ask-card-answer:has(> .btn)`), so a model's `class="btn"` is renamed.
 */
export const CODE_BUTTON_CLASSES: ReadonlySet<string> = new Set(['btn', 'btn-ghost', 'btn-sm']);
/** The code-block frame (`md-code`, `md-code-head`, …) and a fence's `language-…`. */
const PIPELINE_CLASS_RE = /^(?:md-code(?:-[\w-]+)?|language-[^\s]+)$/;

/** Data attributes the pipeline writes before the sanitizer, or in the sanitizer's own hooks. */
const PIPELINE_DATA = new Set([
  'data-task-id', 'data-session-id', 'data-project', 'data-source', 'data-source-name',
  'data-file-path', 'data-rel-path', 'data-cwd', 'data-file-line', 'data-file-end-line',
  'data-letter-id', 'data-thread-link', 'data-lightbox-src', 'data-ink',
  'data-md-code-action', 'data-md-code-key', 'data-long', 'data-open', 'data-empty',
  'data-find-skip', 'data-hl', 'data-hl-open',
]);

export function isPipelineClass(name: string): boolean {
  return PIPELINE_CLASS.has(name) || PIPELINE_CLASS_RE.test(name);
}

export function isPipelineData(attr: string): boolean {
  return PIPELINE_DATA.has(attr.toLowerCase());
}

/** A class a model wrote, as it lands in the page. */
export function modelClass(name: string): string {
  return isPipelineClass(name) ? name : MODEL_NAME_PREFIX + name;
}

/** An id (or a `name`) a model wrote, as it lands in the page. */
export function modelId(name: string): string {
  return MODEL_NAME_PREFIX + name;
}

/** A `data-*` attribute name a model wrote, as it lands in the page. */
export function modelDataAttr(attr: string): string {
  return isPipelineData(attr) ? attr : `data-${MODEL_NAME_PREFIX}${attr.slice(5)}`;
}

/** Attributes whose value is a list of ids (a label's `for`, ARIA relations, table headers). */
const ID_LIST_ATTRS = new Set([
  'for', 'form', 'list', 'headers', 'aria-labelledby', 'aria-describedby', 'aria-controls',
  'aria-owns', 'aria-flowto', 'aria-details', 'aria-errormessage', 'aria-activedescendant',
]);
/** Attributes whose value is a `#fragment` (a link inside the reply, an SVG `<use>`, an image map). */
const FRAGMENT_ATTRS = new Set(['href', 'xlink:href', 'usemap']);

/** `url(#id)` in an SVG paint or a style (a gradient, a clip path, a marker). */
const URL_FRAGMENT_RE = /(url\(\s*)(['"]?)#/gi;

export function renameUrlFragments(value: string): string {
  return value.replace(URL_FRAGMENT_RE, (_m, open: string, q: string) => `${open}${q}#${MODEL_NAME_PREFIX}`);
}

/**
 * Rename every name on one element of model markup. Run once per element (the
 * sanitizer's afterSanitizeAttributes hook): a name already prefixed is not a
 * reason to skip, since the reply's `<style>` prefixes every selector name once.
 */
export function renameModelNames(el: Element): void {
  const set: Array<[string, string]> = [];
  const drop: string[] = [];
  for (const { name, value } of [...el.attributes]) {
    const low = name.toLowerCase();
    let next = value;
    if (low === 'class') {
      const tokens = value.split(/\s+/).filter(Boolean);
      const codeButton = tokens.includes('md-code-btn');
      next = tokens.map((t) => (codeButton && CODE_BUTTON_CLASSES.has(t) ? t : modelClass(t))).join(' ');
    }
    else if (low === 'id' || low === 'name') next = value === '' ? value : modelId(value);
    else if (ID_LIST_ATTRS.has(low)) next = value.split(/\s+/).filter(Boolean).map(modelId).join(' ');
    else if (FRAGMENT_ATTRS.has(low)) next = /^#./.test(value) ? `#${modelId(value.slice(1))}` : value;
    else if (low === 'aria-modal' || (low === 'role' && value.toLowerCase().split(/\s+/).some((r) => OVERLAY_ROLES.has(r)))) {
      drop.push(name);
      continue;
    } else if (low.startsWith('data-')) {
      const renamed = modelDataAttr(low);
      if (renamed !== low) {
        drop.push(name);
        set.push([renamed, value]);
      }
      continue;
    } else if (/url\(/i.test(value)) next = renameUrlFragments(value);
    if (next !== value) set.push([name, next]);
  }
  // Every old name goes before any new one is written: `data-x` and a written
  // `data-wnm-x` on one element must not overwrite each other's value.
  for (const name of drop) el.removeAttribute(name);
  for (const [name, value] of set) el.setAttribute(name, value);
}

/** Where a CSS identifier ends, from `i` (escapes included), in `s`. */
function identEnd(s: string, i: number): number {
  while (i < s.length) {
    const ch = s[i]!;
    if (ch === '\\') { i += 2; continue; }
    if (/[\w-]/.test(ch) || ch.charCodeAt(0) > 0x7f) { i++; continue; }
    break;
  }
  return i;
}

/** Can an identifier start at `i`? (`-` then a name char, a name char, or an escape.) */
function identStarts(s: string, i: number): boolean {
  const ch = s[i];
  if (ch === undefined) return false;
  if (ch === '\\') return true;
  if (ch === '-') return s[i + 1] !== undefined && /[A-Za-z_\\-]|[^\x00-\x7f]/.test(s[i + 1]!);
  return /[A-Za-z_]/.test(ch) || ch.charCodeAt(0) > 0x7f;
}

/** `[name OP value]` with the value renamed where the operator reads its start. */
function renameAttrSelector(inner: string): string {
  const m = /^(\s*)([\w-]+(?:\|[\w-]+)?)(\s*)(?:([~|^$*]?=)(\s*)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s\]]+)(.*))?$/s.exec(inner);
  if (!m) return inner;
  const [, lead, rawName, gap, op, gap2, rawValue, rest] = m;
  const low = rawName!.toLowerCase();
  const name = low.startsWith('data-') ? modelDataAttr(low) : rawName!;
  if (!op) return `${lead}${name}${gap}`;
  const quote = rawValue![0] === '"' || rawValue![0] === "'" ? rawValue![0] : '';
  const value = quote ? rawValue!.slice(1, -1) : rawValue!;
  let renamed = value;
  const startsWithValue = op === '=' || op === '^=' || op === '|=';
  if (low === 'class' && (op === '~=' || op === '=')) renamed = value.split(/\s+/).map((v) => (v ? modelClass(v) : v)).join(' ');
  else if (low === 'class' && startsWithValue) renamed = MODEL_NAME_PREFIX + value;
  else if ((low === 'id' || low === 'name' || low === 'for') && (startsWithValue || op === '~=')) renamed = MODEL_NAME_PREFIX + value;
  else if ((low === 'href' || low === 'usemap') && startsWithValue && /^#./.test(value)) renamed = `#${MODEL_NAME_PREFIX}${value.slice(1)}`;
  else if (ID_LIST_ATTRS.has(low) && (op === '=' || op === '~=')) renamed = value.split(/\s+/).map((v) => (v ? MODEL_NAME_PREFIX + v : v)).join(' ');
  else if (ID_LIST_ATTRS.has(low) && op === '^=') renamed = MODEL_NAME_PREFIX + value;
  return `${lead}${name}${gap}${op}${gap2}${quote}${renamed}${quote}${rest}`;
}

/**
 * A selector with every class, id and data attribute it names renamed the way
 * renameModelNames renames them in the markup. Strings stay as written.
 */
export function renameSelectorNames(sel: string): string {
  let out = '';
  let i = 0;
  while (i < sel.length) {
    const ch = sel[i]!;
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < sel.length && sel[j] !== ch) j += sel[j] === '\\' ? 2 : 1;
      out += sel.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (ch === '\\') { out += sel.slice(i, i + 2); i += 2; continue; }
    if (ch === '[') {
      let j = i + 1;
      while (j < sel.length && sel[j] !== ']') {
        if (sel[j] === '"' || sel[j] === "'") {
          const q = sel[j];
          j++;
          while (j < sel.length && sel[j] !== q) j += sel[j] === '\\' ? 2 : 1;
        }
        j++;
      }
      out += `[${renameAttrSelector(sel.slice(i + 1, j))}${j < sel.length ? ']' : ''}`;
      i = j + 1;
      continue;
    }
    if ((ch === '.' || ch === '#') && identStarts(sel, i + 1)) {
      const end = identEnd(sel, i + 1);
      const name = sel.slice(i + 1, end);
      out += ch === '.' ? `.${name.includes('\\') ? MODEL_NAME_PREFIX + name : modelClass(name)}` : `#${MODEL_NAME_PREFIX}${name}`;
      i = end;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}
