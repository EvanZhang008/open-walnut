/**
 * Every write of a task's folder in src/, for tests/core/sessions/task-cwd-host-guard.test.ts. A
 * write is an object that becomes a task row or patch and names `cwd` (a `cwd:` key, the shorthand
 * `cwd`, or a spread of folderRecord / takeoverPlace, which write it). It is hosted only when the
 * SAME object also names the host: a `cwd_place` key of its own, or a spread of folderRecord with a
 * host named (never `undefined`) or of takeoverPlace. A `cwd_place` read elsewhere (`cur.cwd_place`)
 * does not count.
 *
 * Where the objects are found:
 *   - the patch of a call to a task writer (WRITERS) at its own level: an object literal argument,
 *     an updater's result, a conditional spread in either;
 *   - an object built before the call, followed from the call's arguments: a variable (`const patch
 *     = {...}`, `const updates: UpdateTaskInput = {...}`, `rows.push({ task: {...} })`, a later
 *     `patch = {...}`), or a helper the arguments call (a function of src/ by name); every object
 *     in those with a `cwd` of its own counts, a bulk write's rows sit a level down;
 *   - a create's input or a task patch typed as one (`const input = {...}`, `: AddTaskInput`,
 *     `: UpdateTaskInput`, `: Partial<Task>`), wherever it is;
 *   - a `patch.cwd =` on such a variable, and task-manager's own `task.cwd =` row writes.
 *
 * Not followed: a value handed in from another function's parameter (a sync plugin's pulled task
 * data: the plugins map their own fields, and a tracker has no folder). A bulk write's row that
 * nests a `cwd` in a value of its own (`params: { cwd }`) is read as a write: decide it in the list.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, SRC, walk } from './send-call-sites';

export interface CwdWrite {
  file: string; line: number; fn: string;
  /** The same object names its folder's host (a `cwd_place` key, or a helper that writes both). */
  hosted: boolean;
}

/** The task writers of task-manager.ts. */
const WRITERS = ['addTask', 'addTaskIdempotently', 'addTaskFull', 'addTasksBulk', 'updateTask', 'updateTaskRaw', 'updateTasksBulk'];
const CALL = new RegExp(`\\b(${WRITERS.join('|')})\\(`, 'g');
const ASSIGN = /\b\w+\.cwd\s*=(?!=)/g;
/** A create input or a patch typed as one: its object is a task write wherever it is. */
const TYPED = /\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*:\s*(?:AddTaskInput|UpdateTaskInput|Partial<\s*Task\s*>|Omit<\s*Task\b[^=]*)\s*=\s*\{/g;
const NAMED_INPUT = /\b(?:const|let)\s+(input|\w+Input)\s*(?::[^=]+)?=\s*\{/g;
/** How far a write's arguments are followed (a variable, then the helper or variable it is built from). */
const DEPTH = 6;

interface FnBody { file: string; start: number; end: number; arrowExpr: boolean }
interface FileText { file: string; text: string }
/** The files of the scan: their code-only text, functions and imports, by repo path. */
type Files = Map<string, { text: string; fns: Map<string, FnBody>; imports: Map<string, { file: string; name: string }> }>;
let files: Files | null = null;
/** src/ as every whole scan of this process reads it: read and indexed once, whatever the key. */
let srcFiles: Files | null = null;

/**
 * What a scan looks for: a top-level key of the task patch, and the helpers whose spread writes it.
 * The folder (`cwd`) by default; tests/core/leader/switch/task-host-writers-guard.test.ts reads the
 * task fields that carry a host the same way.
 */
interface Target { key: string; helpers: ReadonlySet<string> }
const CWD: Target = { key: 'cwd', helpers: new Set(['folderRecord', 'takeoverPlace']) };
/** The helpers the scan knows by name (their spreads write task fields). */
const HELPER_RE = /^(folderRecord|takeoverPlace|nodeRecord)\s*\(/;
let target: Target = CWD;

/** Every folder write in src/. */
export function cwdWrites(): CwdWrite[] {
  return fieldWrites(CWD);
}

/** The folder writes of one file's text (`file` is its path from the repo root). */
export function cwdWritesIn(file: string, raw: string): CwdWrite[] {
  return fieldWritesIn(CWD, file, raw);
}

/** Every write of the task field `key` in src/ (`helpers`: the helpers whose spread writes it). `hosted` reads as for a folder. */
export function taskFieldWrites(key: string, helpers: string[] = []): CwdWrite[] {
  return fieldWrites({ key, helpers: new Set(helpers) });
}

/** The same, of one file's text. */
export function taskFieldWritesIn(key: string, file: string, raw: string, helpers: string[] = []): CwdWrite[] {
  return fieldWritesIn({ key, helpers: new Set(helpers) }, file, raw);
}

function fieldWrites(t: Target): CwdWrite[] {
  srcFiles ??= indexed(walk(SRC).map((f) => ({ file: path.relative(ROOT, f), text: codeOnly(fs.readFileSync(f, 'utf8')) })));
  const all = srcFiles;
  return withTarget(t, () => withFiles(all, () => [...all].flatMap(([file, f]) => scan(file, f.text))));
}

function fieldWritesIn(t: Target, file: string, raw: string): CwdWrite[] {
  const one = { file, text: codeOnly(raw) };
  return withTarget(t, () => withFiles(indexed([one]), () => scan(one.file, one.text)));
}

function withTarget<T>(t: Target, run: () => T): T {
  const was = target;
  target = t;
  try { return run(); } finally { target = was; }
}

const writesTarget = (shape: PatchShape): boolean => shape.keys.has(target.key) || shape.helpers.some((h) => target.helpers.has(h.name));

const indexed = (list: FileText[]): Files => new Map(list.map((f) => [f.file, { text: f.text, fns: indexFunctions(f), imports: indexImports(f) }]));

function withFiles<T>(over: Files, run: () => T): T {
  files = over;
  try { return run(); } finally { files = null; }
}

type Found = (f: string, at: number, fn: string, hosted: boolean) => void;

function scan(file: string, text: string): CwdWrite[] {
  const lineAt = (t: string, i: number) => t.slice(0, i).split('\n').length;
  const out: CwdWrite[] = [];
  /** Writes already counted, by file and offset (one write is reached by more than one route). */
  const seen = new Set<string>();
  const found: Found = (f, at, fn, hosted) => {
    const key = `${f}:${at}`;
    if (seen.has(key)) return;
    seen.add(key);
    // A write in a helper of another file names the file whose call reached it.
    out.push({ file: f, line: lineAt(files!.get(f)!.text, at), fn: f === file ? fn : `${fn} from ${file}`, hosted });
  };

  for (const m of text.matchAll(CALL)) {
    // A declaration or a method of that name (`function updateTask(`, `async updateTasksBulk(`), not a call.
    const before = text.slice(Math.max(0, m.index! - 16), m.index!);
    if (/(?:function|async)\s+$/.test(before) && !/\bawait\s+$/.test(before)) continue;
    const writer = m[1];
    const open = m.index! + m[0].length - 1;
    const end = closing(text, open);
    const args = text.slice(open + 1, end);
    // The patch as the call names it: an object literal, an updater's result, a conditional spread.
    const shape = patchShape(args);
    // A bulk write's rows are a level down (`[{ ... }]`, `{ id, patch: { ... } }`): each its own write.
    if (!writer.endsWith('Bulk') && writesTarget(shape)) found(file, m.index!, writer, hostedShape(shape));
    if (writer.endsWith('Bulk')) for (const o of objectOpens(text, open + 1, end)) objectAt(file, text, o, writer, found);
    // Arguments built elsewhere: a variable, a helper's result, a spread of either. An update's
    // first argument is the task's id; a keyed create's later ones are its key and what was asked, compared, never written.
    let at = open + 1;
    topLevelArgs(args).forEach((arg, n) => {
      if (writer === 'addTaskIdempotently' && n > 0) return;
      if (n > 0 || writer.startsWith('add') || writer === 'updateTasksBulk') evalArg(file, text, at, at + arg.length, writer, DEPTH, found, new Set(), writer.endsWith('Bulk'));
      at += arg.length + 1;
    });
    for (const sp of shape.spreads) evalExpr(file, text, open + 1 + sp.start, open + 1 + sp.end, writer, DEPTH, found, new Set(), false, sp.literal ? 'all' : 'none');
  }

  // A create input or a task patch typed as one, wherever it is.
  for (const re of [TYPED, NAMED_INPUT]) {
    for (const m of text.matchAll(re)) {
      const open = m.index! + m[0].length - 1;
      evalExpr(file, text, open, closing(text, open) + 1, `const ${m[1]}`, DEPTH, found, new Set(), false);
    }
  }

  // A task row's field set directly (task-manager's own writes): its place set beside it.
  if (target === CWD && file.endsWith('src/core/task-manager.ts')) {
    for (const m of text.matchAll(ASSIGN)) {
      const line = lineAt(text, m.index!);
      // updateTask's folder branch: the place is decided in the same block, a few lines on.
      const near = text.split('\n').slice(Math.max(0, line - 3), line + 14).join('\n');
      found(file, m.index!, 'task.cwd =', /\btask\.cwd_place\s*=(?!=)/.test(near));
    }
    // addTask's own row: the input's folder copied into the new task, its place in the same object.
    for (const m of text.matchAll(/\{\s*cwd\s*:\s*input\.cwd\b/g)) {
      const w = objectWrite(text.slice(m.index!, closing(text, m.index!) + 1));
      found(file, m.index!, 'addTask row', !!w?.hosted);
    }
  }
  return out;
}

/** An object literal at `open` that is a task write: its own keys and helper spreads. */
function objectAt(file: string, text: string, open: number, fn: string, found: Found): void {
  const w = objectWrite(text.slice(open, closing(text, open) + 1));
  if (w) found(file, open, fn, w.hosted);
}

/** One argument of a write: an updater's results, else the expression itself. */
function evalArg(file: string, text: string, s: number, e: number, writer: string, depth: number, found: Found, visited: Set<string>, rows: boolean): void {
  const lead = text.slice(s, e).match(/^\s*(?:async\s*)?(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]*)?=>\s*/);
  // A literal argument is the call's own patch, counted from its shape already.
  if (!lead) return evalExpr(file, text, s, e, writer, depth, found, visited, rows, 'objects');
  const b = s + lead[0].length;
  // An updater: what it returns (its object literals are the call's own patch, counted above).
  if (text[b] === '{') for (const [rs, re] of returnsIn(text, b, closing(text, b))) evalExpr(file, text, rs, re, writer, depth, found, visited, rows, 'objects');
  else evalExpr(file, text, b, e, writer, depth, found, visited, rows, 'objects');
}

/**
 * What the call's own shape counted already: 'objects' its object literals (an argument), 'all'
 * those and its folderRecord / takeoverPlace calls too (a spread of the patch).
 */
type Counted = 'none' | 'objects' | 'all';

/**
 * Where a patch expression (text[s, e)) gets its folder: an object literal (unless `counted`), folderRecord / takeoverPlace, a variable (its builds), a
 * helper of the file or one it imports (its results), either branch of `a ? b : c` / `a ?? b`.
 * `rows`: a bulk write's rows, where every object a level down is a row.
 */
function evalExpr(file: string, text: string, s: number, e: number, writer: string, depth: number, found: Found, visited: Set<string>, rows: boolean, counted: Counted = 'none'): void {
  if (depth <= 0) return;
  let expr = text.slice(s, e);
  const lead = expr.match(/^\s*(?:await\s+)?/)![0].length;
  s += lead;
  expr = text.slice(s, e).replace(/\s+$/, '');
  e = s + expr.length;
  if (!expr) return;
  // Wrapping parens.
  if (expr[0] === '(' && closing(text, s) === e - 1) return evalExpr(file, text, s + 1, e - 1, writer, depth, found, visited, rows, counted);
  // `a ? b : c`, `a ?? b`, `a || b`: each value.
  const branches = splitTop(expr);
  if (branches.length > 1) {
    for (const [bs, be] of branches) evalExpr(file, text, s + bs, s + be, writer, depth, found, visited, rows, counted);
    return;
  }
  if (expr[0] === '{') {
    if (counted === 'none') objectAt(file, text, s, writer, found);
    if (rows) for (const o of objectOpens(text, s + 1, e)) objectAt(file, text, o, writer, found);
    const shape = patchShape(expr);
    for (const sp of shape.spreads) evalExpr(file, text, s + sp.start, s + sp.end, writer, depth - 1, found, visited, false, sp.literal ? 'all' : 'none');
    return;
  }
  if (expr[0] === '[') {
    for (const o of objectOpens(text, s, e)) objectAt(file, text, o, writer, found);
    return;
  }
  const head = expr.match(/^([A-Za-z_$][\w$]*)(\s*\()?/);
  if (!head || KEYWORDS.has(head[1])) return;
  const name = head[1];
  if (head[2] && HELPER_RE.test(`${name}(`)) {
    // In a spread of the call's own patch, its shape counted it already; a helper of another field is none.
    if (counted === 'all' || !target.helpers.has(name)) return;
    const open = s + head[0].length - 1;
    found(file, s, writer, name === 'takeoverPlace' || namesHost(text.slice(open + 1, closing(text, open))));
    return;
  }
  if (head[2]) {
    // A helper: what it returns.
    const fn = resolveFn(file, name);
    if (!fn) return;
    const key = `fn:${fn.file}:${fn.start}`;
    if (visited.has(key)) return;
    visited.add(key);
    const t = files!.get(fn.file)!.text;
    const results = fn.arrowExpr ? [[fn.start, fn.end] as [number, number]] : returnsIn(t, fn.start, fn.end);
    for (const [rs, re] of results) evalExpr(fn.file, t, rs, re, `${writer} via ${name}()`, depth - 1, found, visited, rows);
    return;
  }
  // A variable (or the head of a chain on it, `rows.map(...)`): its builds before here.
  const key = `var:${file}:${name}:${s}`;
  if (visited.has(key)) return;
  visited.add(key);
  const builds = buildsOf(text, name, s);
  for (const b of builds) {
    // A push adds rows; a declaration or an assignment is the value.
    evalExpr(file, text, b.start, b.end, `${writer} via ${name}`, depth - 1, found, visited, rows || b.push);
  }
  // Its folder set by hand (`patch.cwd = x`), hosted when its place is set beside it.
  const from = builds[0]?.start ?? s;
  const span = text.slice(from, s);
  for (const m of span.matchAll(new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}\\.cwd\\s*=(?!=)`, 'g'))) {
    found(file, from + m.index!, `${writer} via ${name}.cwd =`, new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}\\.cwd_place\\s*=(?!=)`).test(span));
  }
}

/** The values of a top-level `a ? b : c` (b and c), `a ?? b` / `a || b` (both), as spans of `expr`. */
function splitTop(expr: string): Array<[number, number]> {
  let depth = 0;
  let q = -1;
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i];
    if ('({['.includes(c)) depth++;
    else if (')}]'.includes(c)) depth--;
    else if (depth === 0) {
      if ((c === '?' && expr[i + 1] === '?') || (c === '|' && expr[i + 1] === '|')) return [[0, i], [i + 2, expr.length]];
      if (c === '?' && expr[i + 1] !== '.' && q < 0) q = i;
      else if (c === ':' && q >= 0) return [[q + 1, i], [i + 1, expr.length]];
    }
  }
  return [[0, expr.length]];
}

/** The `return <expr>` values in a function body (text[from, to]). */
function returnsIn(text: string, from: number, to: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const m of text.slice(from, to).matchAll(/\breturn\s+(?=[^;\s])/g)) {
    const s = from + m.index! + m[0].length;
    out.push([s, exprEnd(text, s)]);
  }
  return out;
}

/** Where `name` is given a value before `before`: its last declaration, then pushes and reassignments. */
function buildsOf(text: string, name: string, before: number): Array<{ start: number; end: number; push: boolean }> {
  const id = name.replace(/\$/g, '\\$');
  let decl = -1;
  for (const m of text.slice(0, before).matchAll(new RegExp(`\\b(?:const|let|var)\\s+${id}\\b`, 'g'))) {
    const at = valueAfterName(text, m.index! + m[0].length);
    if (at >= 0 && at < before) decl = at;
  }
  if (decl < 0) return [];
  const spans: Array<{ start: number; end: number; push: boolean }> = [{ start: decl, end: exprEnd(text, decl), push: false }];
  const after = spans[0].end;
  const tail = text.slice(after, before);
  for (const m of tail.matchAll(new RegExp(`(?<![\\w$.])${id}\\.(?:push|unshift)\\(`, 'g'))) {
    const open = after + m.index! + m[0].length - 1;
    spans.push({ start: open + 1, end: closing(text, open), push: true });
  }
  for (const m of tail.matchAll(new RegExp(`(?<![\\w$.])${id}\\s*=(?!=|>)\\s*`, 'g'))) {
    const s = after + m.index! + m[0].length;
    spans.push({ start: s, end: exprEnd(text, s), push: false });
  }
  return spans;
}

/** Past a declared name's type annotation (`: Array<{ a: B; c: D }>`): the start of its value, or -1 when it has none. */
function valueAfterName(text: string, i: number): number {
  let depth = 0;
  for (; i < text.length; i++) {
    const c = text[i];
    if (c === '=' && text[i + 1] === '>') { i++; continue; }
    if ('<({['.includes(c)) depth++;
    else if ('>)}]'.includes(c)) depth--;
    else if (depth === 0 && c === '=' && text[i + 1] !== '=') {
      i++;
      while (/\s/.test(text[i] ?? '')) i++;
      return i;
    } else if (depth <= 0 && (c === ';' || c === '\n' && depth < 0)) return -1;
    if (depth < 0) return -1;
  }
  return -1;
}

/** The end of the expression starting at `start`: a `;` or `,`, or a line end where it cannot go on. */
function exprEnd(text: string, start: number): number {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if ('({['.includes(c)) depth++;
    else if (')}]'.includes(c)) { if (--depth < 0) return i; }
    else if (depth === 0 && (c === ';' || c === ',')) return i;
    else if (depth === 0 && c === '\n') {
      const prev = text.slice(start, i).replace(/\s+$/, '').slice(-1);
      const next = text.slice(i).replace(/^\s+/, '')[0] ?? '';
      if (!'=,(?:|&+[{'.includes(prev) && !'.?:|&)]}'.includes(next)) return i;
    }
  }
  return text.length;
}

/** Every object literal's `{` in text[from, to). */
function objectOpens(text: string, from: number, to: number): number[] {
  const out: number[] = [];
  for (let i = from; i < to; i++) {
    if (text[i] !== '{') continue;
    const prev = text.slice(Math.max(0, i - 12), i).replace(/\s+$/, '');
    if (/=>$/.test(prev)) continue; // a function body
    if (/(?:[(,:=[?]|\breturn|\.\.\.|\?\?|\|\||&&)$/.test(prev)) out.push(i);
  }
  return out;
}

/** One object's own write of a folder, or null when it writes none. */
function objectWrite(obj: string): { hosted: boolean } | null {
  const shape = patchShape(obj);
  if (!writesTarget(shape)) return null;
  return { hosted: hostedShape(shape) };
}

function hostedShape(shape: PatchShape): boolean {
  return shape.keys.has('cwd_place') || shape.helpers.some((h) => h.name === 'takeoverPlace' || (h.name === 'folderRecord' && namesHost(h.args)));
}

/** folderRecord's second argument is there and is not `undefined`. */
function namesHost(args: string): boolean {
  const parts = topLevelArgs(args);
  return parts.length >= 2 && parts[1].trim() !== '' && parts[1].trim() !== 'undefined';
}

function topLevelArgs(args: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  for (const c of args) {
    if ('({['.includes(c)) depth++;
    else if (')}]'.includes(c)) depth--;
    if (c === ',' && depth === 0) { parts.push(cur); cur = ''; continue; }
    cur += c;
  }
  parts.push(cur);
  return parts;
}

/** A helper `name` of `file`, or the function it imports by that name. */
function resolveFn(file: string, name: string): FnBody | undefined {
  const own = files!.get(file);
  if (!own) return undefined;
  const here = own.fns.get(name);
  if (here) return here;
  const imp = own.imports.get(name);
  return imp ? files!.get(imp.file)?.fns.get(imp.name) : undefined;
}

/** A file's `import { a, b as c } from './x.js'` names, by local name. */
function indexImports({ file, text: code }: FileText): Map<string, { file: string; name: string }> {
  const out = new Map<string, { file: string; name: string }>();
  // The specifier is blanked in code-only text: read it from the same offsets of the raw file.
  const raw = fs.existsSync(path.join(ROOT, file)) ? fs.readFileSync(path.join(ROOT, file), 'utf8') : '';
  if (raw.length !== code.length) return out;
  for (const m of code.matchAll(/\bimport\s+(?:type\s+)?\{([^}]*)\}\s*from\s*(['"])|\{([^{}]*)\}\s*=\s*await\s+import\(\s*(['"])/g)) {
    if (m[3] !== undefined) { m[1] = m[3].replace(/:\s*/g, ' as '); m[2] = m[4]; }
    const q = m.index! + m[0].length;
    const spec = raw.slice(q, raw.indexOf(m[2], q));
    if (!spec.startsWith('.')) continue;
    const target = path.relative(ROOT, path.resolve(path.dirname(path.join(ROOT, file)), spec.replace(/\.js$/, '.ts')));
    for (const part of m[1].split(',')) {
      const [orig, local] = part.replace(/^\s*type\s+/, '').trim().split(/\s+as\s+/);
      if (orig) out.set((local ?? orig).trim(), { file: target, name: orig.trim() });
    }
  }
  return out;
}

/** A file's functions by name: `function f(`, `const f = (...) =>`, with their body. */
function indexFunctions({ file, text }: FileText): Map<string, FnBody> {
  const index = new Map<string, FnBody>();
  for (const m of text.matchAll(/\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)\s*(?:<[^>(]*>)?\s*\(|\bconst\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?\(/g)) {
    const name = m[1] ?? m[2];
    if (WRITERS.includes(name) || index.has(name)) continue;
    const params = m.index! + m[0].length - 1;
    const afterParams = closing(text, params) + 1;
    const rest = text.slice(afterParams, afterParams + 400);
    const arrow = rest.match(/^\s*(?::[^{;=]*?)?=>\s*/);
    if (m[2] && !arrow) continue; // `const f = (x)` is a value in parens, not a function
    if (arrow && text[afterParams + arrow[0].length] !== '{') {
      const start = afterParams + arrow[0].length;
      index.set(name, { file, start, end: exprEnd(text, start), arrowExpr: true });
      continue;
    }
    const brace = bodyOpen(text, afterParams);
    if (brace < 0) continue;
    index.set(name, { file, start: brace, end: closing(text, brace), arrowExpr: false });
  }
  return index;
}

/** `text` with comments and string contents replaced by spaces (newlines kept). */
function codeOnly(text: string): string {
  let out = '';
  let i = 0;
  const blank = (s: string) => s.replace(/[^\n]/g, ' ');
  while (i < text.length) {
    const c = text[i];
    const n = text[i + 1];
    if (c === '/' && n === '/') { const e = text.indexOf('\n', i); const end = e < 0 ? text.length : e; out += blank(text.slice(i, end)); i = end; continue; }
    if (c === '/' && n === '*') { const e = text.indexOf('*/', i + 2); const end = e < 0 ? text.length : e + 2; out += blank(text.slice(i, end)); i = end; continue; }
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== c) {
        if (text[j] === '\\') j++;
        // A template's `${...}` is code: kept as is (a nested string in it is rare; blanked whole).
        j++;
      }
      out += c + blank(text.slice(i + 1, j)) + (j < text.length ? c : '');
      i = j + 1;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/** The index of the bracket closing the one at `open` (code-only text). */
function closing(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if ('({['.includes(text[i])) depth++;
    else if (')}]'.includes(text[i]) && --depth === 0) return i;
  }
  return text.length;
}

/** A function's body `{` after its parameters, past a return type (`: Promise<{ a: B }>`, `: { a: B } | C`). */
function bodyOpen(text: string, i: number): number {
  let depth = 0;
  let typeStart = -1;
  for (; i < text.length; i++) {
    const c = text[i];
    if (/\s/.test(c)) continue;
    if (typeStart < 0 && c === ':' && depth === 0) { typeStart = i; continue; }
    if (c === '=' && text[i + 1] === '>') { i++; continue; }
    if ('<(['.includes(c)) { depth++; continue; }
    if ('>)]'.includes(c)) { depth--; continue; }
    if (c === '{') {
      if (depth > 0) { i = closing(text, i); continue; }
      // A type literal where a type starts (`: {`, `| {`), the body after a type ends.
      const prev = text.slice(0, i).replace(/\s+$/, '').slice(-1);
      if (typeStart >= 0 && ':|&,'.includes(prev)) { i = closing(text, i); continue; }
      return i;
    }
    if (c === ';') return -1;
  }
  return -1;
}

const KEYWORDS = new Set([
  'await', 'async', 'return', 'const', 'let', 'var', 'new', 'typeof', 'void', 'null', 'undefined', 'true', 'false',
  'this', 'if', 'else', 'for', 'of', 'in', 'as', 'function', 'satisfies', 'keyof', 'Promise', 'Array', 'Object',
  'String', 'Number', 'Boolean', 'Date', 'JSON', 'Math', 'Map', 'Set', 'Error', 'console',
]);

interface PatchShape {
  keys: Set<string>;
  /** Helpers spread into the object itself (`...folderRecord(a, b)`, `...(x ? folderRecord(a, b) : {})`), with their argument text. */
  helpers: Array<{ name: string; args: string }>;
  /** Other values spread into the object itself (`...patch`, `...placeFor(x)`), as spans of the text. */
  spreads: Array<{ start: number; end: number; literal?: boolean }>;
}

/**
 * The keys and helper spreads a write's patch names at its own level: those of an object literal
 * argument, of the object an updater `(cur) => ({...})` or `=> { ... return {...} }` gives, and of a
 * conditional spread in either (`...(x ? { cwd } : {})`). A key of a nested value (`params: { cwd }`)
 * is not the task's.
 */
function patchShape(args: string): PatchShape {
  const keys = new Set<string>();
  const helpers: PatchShape['helpers'] = [];
  const spreads: PatchShape['spreads'] = [];
  // The open brackets: 'obj' an object literal, 'body' a function body (`=> {`), 'spread' the parens
  // of `...(`, 'paren' any other. An object counts a level of the patch unless it sits right in a
  // spread's parens (it adds to the object around it); a function body adds none.
  const stack: Array<{ kind: 'obj' | 'body' | 'spread' | 'paren'; was: number; at: number }> = [];
  let level = 0;
  for (let i = 0; i < args.length; i++) {
    const c = args[i];
    const before = args.slice(Math.max(0, i - 8), i);
    if (c === '(' || c === '[') { stack.push({ kind: c === '(' && /\.\.\.\s*$/.test(before) ? 'spread' : 'paren', was: level, at: i }); continue; }
    if (c === '{') {
      const kind = /=>\s*$/.test(before) ? 'body' : 'obj';
      stack.push({ kind, was: level, at: i });
      if (kind === 'obj' && stack[stack.length - 2]?.kind !== 'spread') level++;
      continue;
    }
    if (c === ')' || c === ']' || c === '}') {
      const top = stack.pop();
      if (top) level = top.was;
      // A spread's parens of this object (`...(x ?? {})`): its values are followed too; an object
      // literal in them is this object's own, counted here already.
      if (top?.kind === 'spread' && level === 1 && stack[stack.length - 1]?.kind === 'obj') spreads.push({ start: top.at + 1, end: i, literal: true });
      continue;
    }
    const top = stack[stack.length - 1]?.kind;
    if (level !== 1) continue;
    const spread = /\.\.\.\s*$/.test(args.slice(Math.max(0, i - 6), i));
    if (/[\w$]/.test(args[i - 1] ?? ' ') || (!spread && args[i - 1] === '.')) continue;
    // A helper spread into this object: `...folderRecord(` here, or anywhere in a spread's parens.
    const helper = args.slice(i).match(HELPER_RE);
    if (helper && (top === 'spread' || (top === 'obj' && spread))) {
      const open = i + helper[0].length - 1;
      helpers.push({ name: helper[1], args: args.slice(open + 1, closing(args, open)) });
      i += helper[1].length - 1;
      continue;
    }
    // Any other value spread into it (`...patch`, `...placeFor(x)`): followed by the caller.
    if (top === 'obj' && spread && /[A-Za-z_$]/.test(c)) {
      const end = exprEnd(args, i);
      spreads.push({ start: i, end });
      i = end - 1;
      continue;
    }
    if (top !== 'obj') continue;
    const key = args.slice(i).match(/^([A-Za-z_$][\w$]*)\s*(?=:(?!:)|,|\})/);
    if (!key) continue;
    // A key follows the object's `{` or a `,` (past blanks).
    const prev = args.slice(0, i).replace(/\s+$/, '');
    if (prev.endsWith('{') || prev.endsWith(',')) keys.add(key[1]);
    i += key[1].length - 1;
  }
  return { keys, helpers, spreads };
}

/** The keys a write's patch names at its own level (patchShape). */
export function patchKeys(args: string): Set<string> {
  return patchShape(args).keys;
}
