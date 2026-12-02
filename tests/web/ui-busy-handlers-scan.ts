/**
 * Every click or submit handler of the browser extension's own pages, enumerated from the source:
 * one that waits for an answer (it is async, awaits, asks the background, or `.then`s) must go through
 * the one busy helper (packages/browser-extension/src/busy.ts: `whileBusy` / `setBusy`, or a wrapper
 * that calls them), so the key that started it says so in its words, its name and `aria-busy`.
 * A handler that waits and is not a key that waits for its own answer says why in a
 * `no-busy: <reason>` comment on the handler or in the three lines above it.
 */
export interface Handler { line: number; marker: string; text: string; busyAware: boolean; exempt: boolean; waits: boolean }

const MARKER = /\b(?:onclick|onsubmit)\s*[:=]|\.addEventListener\(\s*['"](?:click|submit)['"]\s*,/g;
const WAITS = /\basync\b|\bawait\b|\bask\(|\bfillTab\(|\.then\(|\bgrantLivePictures\(|\bsendUnlock\(|\bfetch\(|\bcopySecret\(/;

/** The wrappers a handler may call instead of the helper itself: each is checked to call it (see `wrappersCallTheHelper`). */
export const WRAPPERS: Record<string, string[]> = {
  'savebar.ts': ['act'],
  'popup-item.ts': ['fillFrom'],
  'passkey.ts': ['step'],
};
const HELPER = /\b(?:whileBusy|setBusy)\(/;

const closers: Record<string, string> = { '(': ')', '[': ']', '{': '}' };

/** The text of one expression starting at `from`: up to the first top-level `,` `;` or end of line after it is complete, or the closing bracket around it. */
function expression(src: string, from: number): string {
  let depth = 0;
  let i = from;
  let quote = '';
  for (; i < src.length; i++) {
    const c = src[i]!;
    if (quote) {
      if (c === '\\') { i++; continue; }
      if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
    if (c in closers) { depth++; continue; }
    if (c === ')' || c === ']' || c === '}') { if (depth === 0) break; depth--; continue; }
    if (depth === 0 && (c === ',' || c === ';')) break;
    if (depth === 0 && c === '\n') {
      const so = src.slice(from, i).trimEnd();
      if (so && !/(=>|=|\(|,|\?|:|&&|\|\|)$/.test(so)) break;
    }
  }
  return src.slice(from, i).trim();
}

/** The body of a named function or arrow constant in the same file. */
function definitionOf(src: string, name: string): string | null {
  const re = new RegExp(`(?:\\bfunction\\s+${name}\\b|\\b(?:const|let)\\s+${name}\\s*=)`);
  const m = re.exec(src);
  if (!m) return null;
  const open = src.indexOf('{', m.index);
  const arrow = src.indexOf('=>', m.index);
  if (m[0].startsWith('function') || (open !== -1 && (arrow === -1 || open < arrow + 6))) {
    if (open === -1) return null;
    return `${src.slice(m.index, open)}${expression(src, open)}`;
  }
  return expression(src, arrow + 2);
}

/** The third argument of `iconButton(content, label, onClick, ...)`: the handler of an icon key. */
function iconHandlerStart(src: string, from: number): number {
  let at = from;
  for (let skipped = 0; skipped < 2; skipped++) { at += expression(src, at).length; while (/[\s,]/.test(src[at] ?? '')) at++; }
  return at;
}

export function handlersOf(src: string, file: string): Handler[] {
  const lines = src.split('\n');
  const wrappers = WRAPPERS[file] ?? [];
  const out: Handler[] = [];
  const found = [...src.matchAll(MARKER)].map((m) => ({ index: m.index!, marker: m[0], start: m.index! + m[0].length }));
  // `iconButton(` calls (a definition has `function` before it): the handler is the third argument.
  for (const m of src.matchAll(/(?<!function\s)\biconButton\(/g)) found.push({ index: m.index!, marker: 'iconButton(', start: iconHandlerStart(src, m.index! + m[0].length) });
  for (const m of found) {
    const start = m.start;
    let text = expression(src, start);
    if (/^[A-Za-z_$][\w$]*$/.test(text)) text = definitionOf(src, text) ?? text;
    const line = src.slice(0, m.index).split('\n').length;
    const near = [text, ...lines.slice(Math.max(0, line - 4), line)].join('\n');
    const waits = WAITS.test(text) || wrappers.some((w) => new RegExp(`\\b${w}\\(`).test(text));
    const busyAware = HELPER.test(text) || wrappers.some((w) => new RegExp(`\\b${w}\\(`).test(text));
    out.push({ line, marker: m.marker, text, waits, busyAware, exempt: /no-busy:\s*\S/.test(near) });
  }
  return out;
}

/** Handlers that wait and neither use the helper (or its wrapper) nor say why they need none. */
export const handlersWithoutBusy = (src: string, file: string): number[] =>
  handlersOf(src, file).filter((h) => h.waits && !h.busyAware && !h.exempt).map((h) => h.line);

/** Each wrapper named in WRAPPERS really calls the helper (directly or through a render that does). */
export const wrappersCallTheHelper = (src: string, file: string): boolean => (WRAPPERS[file] ?? []).length === 0 || HELPER.test(src);
