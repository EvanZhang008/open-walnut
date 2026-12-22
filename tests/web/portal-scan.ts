/**
 * Reads `createPortal(...)` calls out of a component's source, for the guards that ask what a
 * portalled layer is (tests/web/phone-finger-targets.test.ts, portal-root-phone-layer.test.ts).
 */

/** The index just past the parenthesis that closes the one opened before `open`. */
function balanced(text: string, open: number): number {
  let depth = 1;
  let i = open;
  for (; i < text.length && depth; i++) { if (text[i] === '(') depth++; else if (text[i] === ')') depth--; }
  return i;
}

interface Call { text: string; at: number }
function calls(text: string): Call[] {
  return [...text.matchAll(/createPortal\(/g)].map((m) => ({ text: text.slice(m.index!, balanced(text, m.index! + m[0].length)), at: m.index! }));
}

/** Each `createPortal(...)` call's text, its parentheses balanced. */
export function portalCalls(text: string): string[] {
  return calls(text).map((c) => c.text);
}

/**
 * Each call with its root in it: a call that hands a variable (`createPortal(sheet, document.body)`)
 * shows none of the root's classes, so the variable's own `const sheet = (...)` is put before the
 * call: the nearest one above the call, when a file declares the name twice, with or without a
 * type (`const sheet: ReactNode = (...)`). 2026-12-22: the Org
 * chart's sheet, the folder picker and the file viewer were portalled this way and no guard that
 * reads a call's text saw them.
 */
export function portalLayers(text: string): string[] {
  return calls(text).map(({ text: call, at }) => {
    const name = call.match(/^createPortal\(\s*([A-Za-z_$][\w$]*)\s*,/)?.[1];
    if (!name) return call;
    const decls = [...text.slice(0, at).matchAll(new RegExp(`\\b(?:const|let)\\s+${name.replace(/\$/g, '\\$')}\\s*(?::[^=;]*)?=\\s*`, 'g'))];
    const decl = decls[decls.length - 1];
    if (!decl) return call;
    const from = decl.index! + decl[0].length;
    // `(...)`: to its closing parenthesis. Bare JSX: to the call, which follows the declaration.
    const end = text[from] === '(' ? balanced(text, from + 1) : at;
    return `${text.slice(from, end)}\n${call}`;
  });
}

/**
 * True for a call that portals to the page's body (not into a slot of the shell): its second
 * argument is `document.body`, with or without a key after it. Read from the call's end, so a
 * comma inside the root's own JSX never counts.
 */
export function toBody(call: string): boolean {
  const args: string[] = [];
  let depth = 0;
  let end = call.length - 1; // the call's closing parenthesis
  for (let i = end - 1; i > 0 && args.length < 3; i--) {
    const ch = call[i];
    if (ch === ')' || ch === '}' || ch === ']') depth++;
    else if (ch === '(' || ch === '{' || ch === '[') depth--;
    else if (ch === ',' && depth === 0) { args.push(call.slice(i + 1, end).trim()); end = i; }
  }
  // Read last to first; a trailing comma leaves an empty one. The container is the last, or the one before a key.
  const real = args.filter(Boolean);
  return real[0] === 'document.body' || real[1] === 'document.body';
}
