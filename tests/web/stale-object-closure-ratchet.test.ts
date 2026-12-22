/**
 * Stale-object ratchet: a memoized callback that hands an object on whole
 * (`onClick(task)`) lists that object in its deps, not only a field of it.
 *
 * 2026-10-30: a task row's title click (TodoPanel `TaskRowBody`,
 * `handleTitleClick`) passed `task` to the row's click handler while its deps
 * named only `task.id`. A task whose session started after its row first
 * rendered kept the copy without a session in that closure, so a click on its
 * title selected the task and opened nothing, while the same row already drew
 * the fresh task (its Start button was gone). The real-pipeline spec
 * (tests/e2e/browser/single-timeline-real-pipeline.spec.ts) found it by opening
 * its session the way a person does.
 *
 * Over the TypeScript AST of every .ts/.tsx under web/src: in each useCallback
 * or useMemo whose deps name a field of `x` (`x.id`, `x?.id`) but not `x`
 * itself, every place the callback hands `x` on whole (a call argument, an
 * object shorthand `{ x }`, a spread, an array element, a JSX value, an
 * assignment, a returned value) is flagged: that copy is whatever `x` was when
 * a listed dep last changed. `x` is a nested object too: deps of
 * `[task.session.id]` with `onOpen(task.session)` are the same mistake.
 * Effects are left out: an effect runs
 * at the commit that changed its deps, with that render's values, so a missing
 * dep there skips a re-run but never hands an old copy on later.
 *
 * ALLOWED lists the safe ones, each with its reason; a stale entry fails too,
 * so the list only shrinks.
 *
 * Speed: web/src is read once, in parallel (tests/helpers/source-files.ts), and
 * only a file with a hook call whose deps may read a field is parsed (mayHold),
 * with no parent links or JSDoc nodes. Reading and parsing every file one after
 * another took this file past its 15 s on a loaded host.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import path from 'node:path';
import ts from 'typescript';
import { loadSources, type SourceSet } from '../helpers/source-files.js';

const repoRoot = path.resolve(__dirname, '../..');

/** `file|holder|object` → why the stale copy cannot matter. */
const ALLOWED: Record<string, string> = {
  'web/src/contexts/FocusBarContext.tsx|value|focusBar':
    'deliberate: the context changes only with the pin and tier ids and visibility; consumers read fresh task data from TasksContext',
  'web/src/contexts/TasksContext.tsx|value|t':
    'deliberate: every data field of useTasks() is listed, and its callbacks are stable',
  'web/src/components/tasks/TaskDetailPane.tsx|useMemo|task':
    'taskSessionLayout reads only the session fields the deps list, and the result keeps no copy of the task',
  'web/src/stores/recap-tip-store.ts|useMemo|fields':
    'fields is rebuilt every render from exactly the four parts the deps list',
};

const HOOKS = new Set(['useCallback', 'useMemo']);
const HOOK_NAMES = new RegExp(`\\b(?:${[...HOOKS].join('|')})\\b`, 'g');

/**
 * False only when the hook call whose `(` is at `open` cannot be flagged: it closes before a second
 * argument, its second argument is no array literal, or that array has no `.` or `[` in it (each
 * field a dep reads needs one). Strings, templates and comments are stepped over; whatever this walk
 * cannot read for sure (a `/` that starts no comment, any `<`, a string left open, brackets that do
 * not pair) answers true, and the file is parsed.
 */
export function mayFlag(text: string, open: number): boolean {
  const closers: string[] = []; // what each open bracket waits for; `T` is a `${` that goes back into its template
  let arg = 0;
  let depsAt = -1;
  let inTemplate = false;
  for (let i = open; i < text.length; i++) {
    const c = text[i]!;
    if (inTemplate) {
      if (c === '\\') i++;
      else if (c === '`') inTemplate = false;
      else if (c === '$' && text[i + 1] === '{') { closers.push('T'); i++; inTemplate = false; }
      continue;
    }
    if (/\s/.test(c)) continue;
    if (c === '`') { inTemplate = true; continue; }
    if (c === "'" || c === '"') {
      let j = i + 1;
      for (; j < text.length && text[j] !== c; j++) {
        if (text[j] === '\\') j++;
        else if (text[j] === '\n') return true;
      }
      if (j >= text.length) return true;
      i = j;
      continue;
    }
    if (c === '/') {
      const end = text[i + 1] === '/' ? text.indexOf('\n', i) : text[i + 1] === '*' ? text.indexOf('*/', i + 2) + 1 : -1;
      if (end <= 0) return true;
      i = end;
      continue;
    }
    if (c === '<') return true;
    if (c === '(' || c === '[' || c === '{') {
      if (closers.length === 1 && arg === 1 && depsAt < 0) {
        if (c !== '[') return false;
        depsAt = i;
      }
      closers.push(c === '(' ? ')' : c === '[' ? ']' : '}');
      continue;
    }
    if (c === ')' || c === ']' || c === '}') {
      const want = closers.pop();
      if (want === 'T' && c === '}') { inTemplate = true; continue; }
      if (want !== c) return true;
      if (closers.length === 0) return false;
      if (closers.length === 1 && depsAt >= 0) return /[.[]/.test(text.slice(depsAt + 1, i));
      continue;
    }
    if (closers.length === 1) {
      if (c === ',') arg++;
      else if (arg === 1 && depsAt < 0) return false;
    }
  }
  return true;
}

/** Whether any hook call in a file may be flagged (mayFlag); a hook name not followed by `(` is no call. */
export function mayHold(text: string): boolean {
  for (const m of text.matchAll(HOOK_NAMES)) {
    let j = m.index + m[0].length;
    while (j < text.length && /\s/.test(text[j]!)) j++;
    const next = text[j];
    if (next === '(' ? mayFlag(text, j) : next === '?' || next === '/' || next === '<') return true;
  }
  return false;
}

/** The .ts/.tsx files the ratchet reads: no declarations, no tests. */
const isScanned = (rel: string) => /\.tsx?$/.test(rel) && !/\.d\.ts$/.test(rel) && !/\.(test|spec)\.tsx?$/.test(rel);

let sources: SourceSet;
beforeAll(async () => { sources = await loadSources(repoRoot, ['web/src']); });

type Fn = ts.FunctionExpression | ts.ArrowFunction;

function calleeName(call: ts.CallExpression): string | null {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.name)) return callee.name.text;
  return null;
}

/** `x`, `x.a.b` for `x?.a!.b`: an identifier and its property names; null for anything else. */
function chainText(e: ts.Expression): string | null {
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isNonNullExpression(e) || ts.isParenthesizedExpression(e)) return chainText(e.expression);
  if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.name)) {
    const head = chainText(e.expression);
    return head ? `${head}.${e.name.text}` : null;
  }
  return null;
}

/** The objects a dep reads a field of: `x` and `x.a` for `x.a.b`, `x` for `x[0]`. */
function fieldOwners(e: ts.Expression): string[] {
  if (ts.isNonNullExpression(e) || ts.isParenthesizedExpression(e)) return fieldOwners(e.expression);
  if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) {
    const owner = chainText(e.expression);
    return [...fieldOwners(e.expression), ...(owner ? [owner] : [])];
  }
  return [];
}

function addBindingNames(name: ts.BindingName, out: Set<string>): void {
  if (ts.isIdentifier(name)) { out.add(name.text); return; }
  for (const el of name.elements) if (!ts.isOmittedExpression(el)) addBindingNames(el.name, out);
}

/** Every name bound inside the callback (its parameters included): those shadow the outer object. */
function boundNames(fn: Fn): Set<string> {
  const out = new Set<string>();
  const visit = (n: ts.Node) => {
    if (ts.isParameter(n) || ts.isVariableDeclaration(n) || ts.isBindingElement(n)) addBindingNames(n.name, out);
    else if ((ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n)) && n.name) out.add(n.name.text);
    ts.forEachChild(n, visit);
  };
  visit(fn);
  return out;
}

/** The variable a hook's result is held in (`const onClick = useCallback(...)`), else the hook's name. */
function holderName(parent: ts.Node | undefined, hook: string): string {
  if (parent && ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
  return hook;
}

export interface StaleObjectHit { key: string; where: string }

/** Every whole object a memoized callback hands on while its deps carry only a field of it. */
export function scanStaleObjects(relPath: string, text: string): StaleObjectHit[] {
  if (!mayHold(text)) return [];
  // No parent links and no JSDoc nodes: the walk below carries each call's parent, and a comment holds no
  // hook call. About a third of the parse's time on web/src.
  const sf = ts.createSourceFile(relPath, text, { languageVersion: ts.ScriptTarget.Latest, jsDocParsingMode: ts.JSDocParsingMode.ParseNone }, false, relPath.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const hits: StaleObjectHit[] = [];
  const lineOf = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const check = (call: ts.CallExpression, parent: ts.Node | undefined, hook: string) => {
    const [fn, deps] = call.arguments;
    if (!fn || !deps || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || !ts.isArrayLiteralExpression(deps)) return;
    const whole = new Set<string>();
    const fields = new Set<string>();
    for (const dep of deps.elements) {
      const text = chainText(dep);
      if (text) whole.add(text);
      for (const owner of fieldOwners(dep)) fields.add(owner);
    }
    // An object counts as listed when it, or an object holding it, is a dep.
    const listed = (name: string) => name.split('.').some((_, i, parts) => whole.has(parts.slice(0, i + 1).join('.')));
    const watched = [...fields].filter((name) => !listed(name));
    if (watched.length === 0) return;
    const bound = boundNames(fn);
    const holder = holderName(parent, hook);
    const seen = new Set<string>();
    const flag = (e: ts.Expression, how: string) => {
      const text = chainText(e);
      if (!text || !watched.includes(text) || bound.has(text.split('.')[0])) return;
      const key = `${relPath}|${holder}|${text}`;
      if (seen.has(key)) return;
      seen.add(key);
      hits.push({ key, where: `${relPath}:${lineOf(e)} ${holder} hands ${text} on (${how}) while its deps name only ${text}'s fields` });
    };
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
        for (const arg of n.arguments ?? []) flag(arg, 'a call argument');
      } else if (ts.isShorthandPropertyAssignment(n)) {
        flag(n.name, 'an object shorthand');
      } else if (ts.isSpreadAssignment(n) || ts.isSpreadElement(n)) {
        flag(n.expression, 'a spread');
      } else if (ts.isArrayLiteralExpression(n)) {
        for (const el of n.elements) flag(el, 'an array element');
      } else if (ts.isJsxExpression(n) && n.expression) {
        flag(n.expression, 'a JSX value');
      } else if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        flag(n.right, 'an assignment');
      } else if (ts.isReturnStatement(n) && n.expression) {
        flag(n.expression, 'the returned value');
      }
      ts.forEachChild(n, visit);
    };
    if (!ts.isBlock(fn.body)) flag(fn.body, 'the returned value');
    if (ts.isBlock(fn.body) || !chainText(fn.body)) visit(fn.body);
  };
  const visit = (node: ts.Node, parent?: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const name = calleeName(node);
      if (name && HOOKS.has(name)) check(node, parent, name);
    }
    ts.forEachChild(node, (child) => visit(child, node));
  };
  visit(sf);
  return hits;
}

describe('stale-object ratchet (web/src)', () => {
  it('flags a whole object handed on under field-only deps, and passes the safe shapes', () => {
    const stale = `
      const Row = memo(function Row({ task, onClick }: Props) {
        const handleTitleClick = useCallback(() => { onClick(task); }, [onClick, task.id]);
        const payload = useMemo(() => ({ task }), [task?.id]);
        const picked = useMemo(() => task, [task.title]);
        const copy = useMemo(() => ({ ...task, open: true }), [task.id]);
        const list = useMemo(() => [task], [task.id]);
        const card = useMemo(() => <Card task={task} />, [task.id]);
        const keep = useCallback(() => { ref.current = task; }, [task.id]);
        const open = useCallback(() => { onOpen(task.session); }, [onOpen, task.session?.id]);
        return null;
      });
    `;
    expect(scanStaleObjects('web/src/Fake.tsx', stale).map((h) => h.key)).toEqual([
      'web/src/Fake.tsx|handleTitleClick|task',
      'web/src/Fake.tsx|payload|task',
      'web/src/Fake.tsx|picked|task',
      'web/src/Fake.tsx|copy|task',
      'web/src/Fake.tsx|list|task',
      'web/src/Fake.tsx|card|task',
      'web/src/Fake.tsx|keep|task',
      'web/src/Fake.tsx|open|task.session',
    ]);

    const safe = `
      const Row = memo(function Row({ task, onClick, onRename }: Props) {
        const a = useCallback(() => { onClick(task); }, [onClick, task]);
        const b = useCallback(() => { onRename(task.id, task.title); }, [onRename, task.id, task.title]);
        const c = useCallback((task: Task) => { onClick(task); }, [onClick, other.id]);
        const d = useCallback(() => { list.forEach((task) => onClick(task)); }, [list, task.id]);
        const e = useCallback(() => { onOpen(task.session); }, [onOpen, task]);
        const f = useCallback(() => { onOpen(task.session); }, [onOpen, task.session]);
        const g = useCallback(() => { onRename(task.session.id); }, [onRename, task.session.id]);
        useEffect(() => { onClick(task); }, [onClick, task.id]);
        return null;
      });
    `;
    expect(scanStaleObjects('web/src/Fake.tsx', safe)).toEqual([]);
  });

  it('parses a file only when one of its hook calls may read a field in its deps', () => {
    // Read for sure: deps with no field, no deps array, a hook name that is no call.
    expect(mayHold('const a = useCallback(() => { go(task); }, [go, task]);')).toBe(false);
    expect(mayHold('const a = useMemo(() => f("])", `${x}]`), [x]); // ] ) in a comment')).toBe(false);
    expect(mayHold('import { useCallback, useMemo } from "react"; const b = useMemo(make, deps);')).toBe(false);
    // A field in the deps, past strings, templates and comments that hold brackets.
    expect(mayHold('const a = useCallback(() => { go("[", `${t.a}`, task); /* ) */ }, [go, task.id]);')).toBe(true);
    // What the walk does not read is parsed: JSX, a regex or a division, type arguments, an optional call.
    for (const t of ['useMemo(() => <Card task={task} />, [task])', 'useMemo(() => s.replace(/]/g, ""), [s])', 'useMemo<T>(() => task, [task])', 'useMemo?.(() => task, [task])']) {
      expect(mayHold(t), t).toBe(true);
    }
    // A stale object behind brackets in a string and a template is still found.
    expect(scanStaleObjects('web/src/Fake.tsx', 'const a = useCallback(() => { go("]", `${x})`, task); }, [go, task.id]);').map((h) => h.key))
      .toEqual(['web/src/Fake.tsx|a|task']);
  });

  it('every memoized callback that hands an object on lists that object in its deps', () => {
    const hits: StaleObjectHit[] = [];
    for (const rel of sources.files) {
      if (isScanned(rel)) hits.push(...scanStaleObjects(rel, sources.text(rel)));
    }
    const unexpected = hits.filter((h) => !(h.key in ALLOWED)).map((h) => h.where);
    expect(unexpected, 'list the object itself in the deps (or read it through a ref)').toEqual([]);
    const live = new Set(hits.map((h) => h.key));
    expect(Object.keys(ALLOWED).filter((key) => !live.has(key)), 'stale ALLOWED entries').toEqual([]);
  });
});
