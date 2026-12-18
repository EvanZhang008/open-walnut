/**
 * What tests/web/list-writes-registry.test.ts reads off the source: the task store's functions as
 * its callers see them, where the store itself reads the list on screen, and which handlers
 * outside the store read it. Each scan takes its source as text, so a test can hand it a line
 * that is not there and see the guard go red for it. They read the syntax only, with no types:
 * each says in its own comment which written forms it follows and which it cannot see.
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const WEB = path.resolve(import.meta.dirname, '../../web/src');
/** The task store, and the context that hands it to every caller (relative to web/src). */
export const STORE = 'hooks/useTasks.ts';
export const CONTEXT = 'contexts/TasksContext.tsx';
/** The store's names for the list on screen: what the typing hold lets through, and the same without the rows held for an Undo. */
export const SHOWN_NAMES = ['shownTasks', 'shownRows'];

const read = (file: string) => fs.readFileSync(path.join(WEB, file), 'utf8');
const parse = (file: string, text: string) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
const isFunction = (n: ts.Node): n is ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | ts.MethodDeclaration =>
  ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n);
const calleeName = (n: ts.Node) => (ts.isCallExpression(n) && ts.isIdentifier(n.expression) ? n.expression.text : null);
const lineOf = (sf: ts.SourceFile, n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;

/** The store's functions as every caller sees them: the function members of TasksContextValue. */
export function storeFunctions(text = read(CONTEXT)): string[] {
  const sf = parse(CONTEXT, text);
  const out: string[] = [];
  ts.forEachChild(sf, (n) => {
    if (!ts.isInterfaceDeclaration(n) || n.name.text !== 'TasksContextValue') return;
    for (const m of n.members) {
      const isFn = ts.isMethodSignature(m) || (ts.isPropertySignature(m) && !!m.type && ts.isFunctionTypeNode(m.type));
      if (isFn && m.name) out.push(m.name.getText(sf));
    }
  });
  return out.sort();
}

/**
 * Where the store reads the list on screen in code that runs later than the draw: inside a
 * function other than a useMemo's own (a callback, an effect, an updater, a timer). The list on
 * screen can be older than the one the store holds, so a write worked out from it leaves out what
 * the server wrote meanwhile. `name at line, in <what holds the function>` for each.
 */
export function storeReadsOfShownListLater(text = read(STORE)): string[] {
  const sf = parse(STORE, text);
  const out: string[] = [];
  const isStore = (n: ts.Node) => ts.isFunctionDeclaration(n) && n.name?.text === 'useTasks';
  /** The store's own name for what holds a function: the const it is assigned to, else the call it is handed to. */
  const holderOf = (fn: ts.Node): string => {
    let call: string | null = null;
    for (let up: ts.Node | undefined = fn.parent; up && !isStore(up); up = up.parent) {
      if (ts.isVariableDeclaration(up)) return up.name.getText(sf);
      call = calleeName(up) ?? call;
    }
    return call ?? 'a function';
  };
  const visit = (n: ts.Node) => {
    if (ts.isIdentifier(n) && SHOWN_NAMES.includes(n.text) && !(ts.isVariableDeclaration(n.parent) && n.parent.name === n)) {
      for (let up: ts.Node | undefined = n.parent; up && !isStore(up); up = up.parent) {
        if (!isFunction(up)) continue;
        if (calleeName(up.parent) !== 'useMemo') out.push(`${n.text} at line ${lineOf(sf, n)}, in ${holderOf(up)}`);
        break;
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/**
 * The store's values worked out from the list on screen while drawing: each `const` of the store
 * whose initialiser reads one of that list's names. A callback that closes over such a value reads
 * the list on screen without naming it, which the scan above cannot see, so the test lists them.
 */
export function storeValuesFromShownList(text = read(STORE)): string[] {
  const sf = parse(STORE, text);
  const out: string[] = [];
  const readsShown = (n: ts.Node): boolean => (ts.isIdentifier(n) && SHOWN_NAMES.includes(n.text)) || !!ts.forEachChild(n, (c) => readsShown(c) || undefined);
  ts.forEachChild(sf, (n) => {
    if (!ts.isFunctionDeclaration(n) || n.name?.text !== 'useTasks' || !n.body) return;
    for (const st of n.body.statements) {
      if (!ts.isVariableStatement(st)) continue;
      for (const d of st.declarationList.declarations) {
        if (!d.initializer || !readsShown(d.initializer)) continue;
        for (const id of namesOf(d.name)) if (!SHOWN_NAMES.includes(id.text)) out.push(id.text);
      }
    }
  });
  return out.sort();
}

const CONTEXT_HOOKS = new Set(['useTasksContext', 'useTasksContextSafe']);
/** Hooks whose function runs while its caller draws: a memo's own, a state's first value. */
const DRAW_HOOKS = new Set(['useMemo', 'useState']);
/** Methods that call what they are handed before they answer. */
const SYNC_METHODS = new Set(['map', 'filter', 'find', 'findLast', 'findIndex', 'findLastIndex', 'some', 'every', 'forEach', 'flatMap', 'reduce', 'reduceRight', 'sort', 'toSorted']);
/** Array methods whose answer is still rows of the list they were called on. */
const LIST_METHODS = new Set(['filter', 'slice', 'sort', 'toSorted', 'reverse', 'toReversed', 'concat']);
/** Hooks that keep a value in a ref. */
const REF_HOOKS = new Set(['useRef', 'useCommittedRef']);

let allSources: Record<string, string> | null = null;
/** Every source file of web/src by path relative to web/src (tests and declarations left out). Read once. */
export function webSources(): Record<string, string> {
  if (allSources) return allSources;
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(file); continue; }
      if (!/\.tsx?$/.test(entry.name) || /\.(test|d)\.tsx?$/.test(entry.name)) continue;
      out[path.relative(WEB, file)] = fs.readFileSync(file, 'utf8');
    }
  };
  walk(WEB);
  return (allSources = out);
}

/** A component that is handed the list on screen under a prop, in a way the scan cannot follow by itself. */
export interface HandedDown { component: string; prop: string }

type Fn = ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | ts.MethodDeclaration;
type Scope = Fn | ts.SourceFile;
/** What a name holds: the list on screen, the context's value, a ref of the list, or a component's props. */
interface Held { kind: 'list' | 'store' | 'ref' | 'props'; helper?: boolean; props?: Set<string> }

const unwrap = (e: ts.Node): ts.Node => {
  let at = e;
  while (ts.isNonNullExpression(at) || ts.isParenthesizedExpression(at) || ts.isAsExpression(at) || ts.isSatisfiesExpression(at)) at = at.expression;
  return at;
};
const scopeOf = (n: ts.Node): Scope => {
  for (let up: ts.Node | undefined = n.parent; up; up = up.parent) if (isFunction(up) || ts.isSourceFile(up)) return up;
  throw new Error('a node outside every source file');
};
const namesOf = (name: ts.BindingName, out: ts.Identifier[] = []): ts.Identifier[] => {
  if (ts.isIdentifier(name)) out.push(name);
  else for (const el of name.elements) if (ts.isBindingElement(el)) namesOf(el.name, out);
  return out;
};

/** One file as the scan reads it: what each scope declares, and which of those names hold the list. */
class ListReads {
  readonly sf: ts.SourceFile;
  private readonly declared = new Map<Scope, Map<string, ts.Identifier>>();
  private readonly held = new Map<ts.Identifier, Held>();

  constructor(file: string, text: string) {
    this.sf = parse(file, text);
    const declare = (scope: Scope, id: ts.Identifier) => {
      let names = this.declared.get(scope);
      if (!names) this.declared.set(scope, (names = new Map()));
      if (!names.has(id.text)) names.set(id.text, id);
    };
    const visit = (n: ts.Node) => {
      if (ts.isParameter(n) && isFunction(n.parent)) for (const id of namesOf(n.name)) declare(n.parent, id);
      else if (ts.isVariableDeclaration(n)) for (const id of namesOf(n.name)) declare(scopeOf(n), id);
      else if (ts.isFunctionDeclaration(n) && n.name) declare(scopeOf(n), n.name);
      ts.forEachChild(n, visit);
    };
    visit(this.sf);
  }

  /** The declaration a name is read from, by the scopes around it (blocks are not told apart). */
  private declarationOf(id: ts.Identifier): ts.Identifier | null {
    for (let scope: Scope | null = scopeOf(id); scope; scope = ts.isSourceFile(scope) ? null : scopeOf(scope)) {
      const found = this.declared.get(scope)?.get(id.text);
      if (found) return found;
    }
    return null;
  }
  private heldBy(e: ts.Node, kind: Held['kind']): Held | null {
    const at = unwrap(e);
    if (!ts.isIdentifier(at)) return null;
    const decl = this.declarationOf(at);
    const held = decl ? this.held.get(decl) : undefined;
    return held && held.kind === kind ? held : null;
  }
  /** What a node reads the list from, when it reads it: its name, or off the context's value, a ref or the props. */
  private listRead(n: ts.Node): Held | null {
    if (ts.isIdentifier(n)) return this.heldBy(n, 'list');
    if (!ts.isPropertyAccessExpression(n)) return null;
    const store = n.name.text === 'tasks' ? this.heldBy(n.expression, 'store') : null;
    const ref = n.name.text === 'current' ? this.heldBy(n.expression, 'ref') : null;
    const props = this.heldBy(n.expression, 'props');
    return store ?? ref ?? (props?.props?.has(n.name.text) ? props : null);
  }
  /** `e` is still rows of the list: the list, a filter or a sort of it, a memo of one of those. */
  private isListExpression(e: ts.Node): boolean {
    const at = unwrap(e);
    if (this.listRead(at)) return true;
    if (ts.isBinaryExpression(at) && at.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) return this.isListExpression(at.left);
    if (!ts.isCallExpression(at)) return false;
    if (ts.isPropertyAccessExpression(at.expression) && LIST_METHODS.has(at.expression.name.text)) return this.isListExpression(at.expression.expression);
    if (calleeName(at) !== 'useMemo' || !at.arguments[0] || !ts.isArrowFunction(at.arguments[0])) return false;
    const body = at.arguments[0].body;
    if (!ts.isBlock(body)) return this.isListExpression(body);
    const only = body.statements.length === 1 ? body.statements[0] : null;
    return !!only && ts.isReturnStatement(only) && !!only.expression && this.isListExpression(only.expression);
  }

  private hold(id: ts.Identifier, held: Held): boolean {
    const before = this.held.get(id);
    if (!before) { this.held.set(id, held); return true; }
    if (held.kind !== 'props' || before.kind !== 'props') return false;
    let grew = false;
    for (const prop of held.props ?? []) if (!before.props!.has(prop)) { before.props!.add(prop); grew = true; }
    return grew;
  }

  /** One pass over the declarations; true when a name was newly found to hold the list. */
  bind(): boolean {
    let grew = false;
    const visit = (n: ts.Node) => {
      if (ts.isParameter(n) && ts.isIdentifier(n.name) && n.type && /\bTasksContextValue\b/.test(n.type.getText(this.sf))) {
        grew = this.hold(n.name, { kind: 'store', helper: true }) || grew;
      } else if (ts.isVariableDeclaration(n) && n.initializer) {
        const init = unwrap(n.initializer);
        const fromContext = ts.isCallExpression(init) && ts.isIdentifier(init.expression) && CONTEXT_HOOKS.has(init.expression.text);
        if (ts.isObjectBindingPattern(n.name) && (fromContext || this.heldBy(init, 'store'))) {
          for (const el of n.name.elements) {
            const prop = el.propertyName ?? el.name;
            if (ts.isIdentifier(prop) && prop.text === 'tasks' && ts.isIdentifier(el.name)) grew = this.hold(el.name, { kind: 'list' }) || grew;
          }
        } else if (ts.isIdentifier(n.name)) {
          if (fromContext) grew = this.hold(n.name, { kind: 'store' }) || grew;
          else if (/^useTasksContext(Safe)?\(\)[?!]?\.tasks\b/.test(n.initializer.getText(this.sf)) || this.isListExpression(init)) grew = this.hold(n.name, { kind: 'list' }) || grew;
          else if (ts.isCallExpression(init) && REF_HOOKS.has(calleeName(init) ?? '') && init.arguments[0] && this.isListExpression(init.arguments[0])) grew = this.hold(n.name, { kind: 'ref' }) || grew;
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(this.sf);
    return grew;
  }

  /** A component of this file that is handed the list under `prop`: its parameter holds it. */
  bindProp({ component, prop }: HandedDown): void {
    const take = (fn: Fn) => {
      const first = fn.parameters[0];
      if (!first) return;
      if (ts.isIdentifier(first.name)) { this.hold(first.name, { kind: 'props', props: new Set([prop]) }); return; }
      if (!ts.isObjectBindingPattern(first.name)) return;
      for (const el of first.name.elements) {
        const from = el.propertyName ?? el.name;
        if (ts.isIdentifier(from) && from.text === prop && ts.isIdentifier(el.name)) this.hold(el.name, { kind: 'list' });
      }
    };
    const visit = (n: ts.Node) => {
      if ((ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n)) && n.name?.text === component) take(n);
      else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === component && n.initializer) {
        // `const X = (props) => ...`, or the same inside memo(...) and forwardRef(...).
        let init = unwrap(n.initializer);
        while (ts.isCallExpression(init) && init.arguments[0]) init = unwrap(init.arguments[0]);
        if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) take(init);
      }
      ts.forEachChild(n, visit);
    };
    visit(this.sf);
  }

  /** The components this file hands the list to as it is: `<Panel tasks={tasks} />`. */
  handsDown(): HandedDown[] {
    const out: HandedDown[] = [];
    const visit = (n: ts.Node) => {
      if (ts.isJsxAttribute(n) && n.initializer && ts.isJsxExpression(n.initializer) && n.initializer.expression && this.listRead(unwrap(n.initializer.expression))) {
        const tag = n.parent.parent.tagName;
        if (ts.isIdentifier(tag) && /^[A-Z]/.test(tag.text)) out.push({ component: tag.text, prop: n.name.getText(this.sf) });
      }
      ts.forEachChild(n, visit);
    };
    visit(this.sf);
    return out;
  }

  /** Whether a function runs while the code around it does: a memo's own, a state's first value,
   *  what an array method is handed, a function called where it stands, a child that is a function. */
  private runsInPlace(fn: Fn): boolean {
    let at: ts.Node = fn;
    while (ts.isParenthesizedExpression(at.parent)) at = at.parent;
    const p = at.parent;
    if (ts.isCallExpression(p)) {
      if (p.expression === at) return true;
      const callee = p.expression;
      if (ts.isIdentifier(callee)) return DRAW_HOOKS.has(callee.text);
      return ts.isPropertyAccessExpression(callee) && SYNC_METHODS.has(callee.name.text);
    }
    return ts.isJsxExpression(p) && (ts.isJsxElement(p.parent) || ts.isJsxFragment(p.parent));
  }
  /** A handler's name: its own, else what it is assigned to, else the call or the attribute it is handed to. */
  private nameOf(fn: Fn): string {
    if ((ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn)) && fn.name) return fn.name.getText(this.sf);
    let call: string | null = null;
    for (let up: ts.Node | undefined = fn.parent; up && !isFunction(up) && !ts.isSourceFile(up); up = up.parent) {
      if (ts.isVariableDeclaration(up) || ts.isPropertyAssignment(up) || ts.isJsxAttribute(up)) return up.name.getText(this.sf);
      if (ts.isBinaryExpression(up) && up.operatorToken.kind === ts.SyntaxKind.EqualsToken) return up.left.getText(this.sf);
      call ??= calleeName(up);
    }
    return call ?? 'a function';
  }

  /** The functions that read the list later than the draw that bound it, by name, each with the lines it reads it at. */
  handlers(): Array<{ name: string; lines: number[] }> {
    const found = new Map<Fn, { name: string; lines: number[] }>();
    const note = (fn: Fn, at: ts.Node) => {
      let entry = found.get(fn);
      if (!entry) found.set(fn, (entry = { name: this.nameOf(fn), lines: [] }));
      entry.lines.push(lineOf(this.sf, at));
    };
    const visit = (n: ts.Node) => {
      const p = n.parent;
      // A name where it is declared, or as a key, reads nothing.
      const isName = ts.isIdentifier(n) && !!p && ((ts.isPropertyAccessExpression(p) && p.name === n) || (ts.isPropertyAssignment(p) && p.name === n) || (ts.isJsxAttribute(p) && p.name === n)
        || (ts.isBindingElement(p) && (p.propertyName === n || p.name === n)) || ((ts.isParameter(p) || ts.isVariableDeclaration(p)) && p.name === n));
      const held = isName ? null : this.listRead(n);
      if (held) {
        const root = unwrap(ts.isIdentifier(n) ? n : (n as ts.PropertyAccessExpression).expression) as ts.Identifier;
        const owner = scopeOf(this.declarationOf(root)!);
        // A helper that is handed the store reads it whenever it is called: it is the handler itself.
        if (held.helper && !ts.isSourceFile(owner)) note(owner, n);
        else {
          const around: Fn[] = [];
          for (let scope = scopeOf(n); scope !== owner && !ts.isSourceFile(scope); scope = scopeOf(scope)) around.push(scope);
          const later = around.reverse().find((fn) => !this.runsInPlace(fn));
          if (later) note(later, n);
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(this.sf);
    return [...found.values()].sort((a, b) => a.name.localeCompare(b.name) || a.lines[0]! - b.lines[0]!);
  }
}

/**
 * The handlers of each file that read the list on screen later than the draw, by name: a function
 * that reads it and does not run while its component draws. The list on screen can be older than
 * the one the store holds, so a write such a function works out from it can leave out, move or
 * undo what the server wrote meanwhile.
 *
 * What holds the list, as the scan follows it:
 *  - the context's `tasks`, by name (`const { tasks } = useTasksContext()`, also renamed, or
 *    `useTasksContextSafe()?.tasks`), off the context's value (`store.tasks`), or taken from that
 *    value in a second step (`const { tasks } = store`, `const rows = store.tasks`);
 *  - a parameter typed TasksContextValue: a helper that is handed the store reads it whenever it
 *    is called, and is counted itself;
 *  - a prop a component is handed the list under as it is (`<Panel tasks={tasks} />`), from file
 *    to file, and the props `handedDown` names (a list that reaches a component another way);
 *  - a filter, a slice or a sort of one of those, also as a memo's one expression, and a ref of
 *    one (`useRef`, `useCommittedRef`), read as `.current`.
 * What counts as later: any function inside the function that bound the list, except one that
 * runs in place (a memo's own, a state's first value, what an array method is handed, a function
 * called where it stands, a child that is a function). So a handler written in the markup, a
 * plain function, an effect, a timer and a callback are all counted.
 *
 * What it cannot see:
 *  - a value worked out from the list other than a filter, a slice or a sort (one row found in
 *    it, a count, a Map, a memo of several statements), and then read by a handler;
 *  - a list handed to a hook or to a helper as a plain argument, or inside an object
 *    (`list={{ tasks }}`), or through a child that is a function, unless `handedDown` names where
 *    it arrives;
 *  - a ref written by hand (`ref.current = tasks`), a ref that holds the store
 *    (`latest.current.store.tasks`), props spread on (`{...props}`), a component handed on under
 *    another name;
 *  - whether a plain function is only ever called while drawing: it is counted as later, and
 *    listed with that said;
 *  - blocks: a name declared twice in one function is one name.
 */
export function handlersReadingShownList(sources: Record<string, string> = webSources(), handedDown: readonly HandedDown[] = []): Record<string, string[]> {
  return Object.fromEntries(Object.entries(listReadsLater(sources, handedDown)).map(([file, found]) => [file, found.map((h) => h.name)]));
}

/** The same, each handler with the lines it reads the list at (`--sites` prints them). */
export function listReadsLater(sources: Record<string, string> = webSources(), handedDown: readonly HandedDown[] = []): Record<string, Array<{ name: string; lines: number[] }>> {
  const scans = new Map<string, ListReads>();
  const scan = (file: string) => {
    let s = scans.get(file);
    if (!s) scans.set(file, (s = new ListReads(file, sources[file]!)));
    return s;
  };
  const files = Object.keys(sources).filter((file) => file !== STORE && file !== CONTEXT);
  for (const file of files) if (/useTasksContext(Safe)?\(|\bTasksContextValue\b/.test(sources[file]!)) scan(file);
  const settle = () => { for (const s of scans.values()) while (s.bind()) { /* until no name is new */ } };
  const seen = new Set<string>();
  let next: HandedDown[] = [...handedDown];
  for (;;) {
    settle();
    for (const s of scans.values()) next.push(...s.handsDown());
    next = next.filter((h) => !seen.has(`${h.component}.${h.prop}`));
    if (next.length === 0) break;
    for (const h of next) {
      seen.add(`${h.component}.${h.prop}`);
      const declares = new RegExp(`\\b(function|const)\\s+${h.component}\\b`);
      for (const file of files) if (declares.test(sources[file]!)) scan(file).bindProp(h);
    }
    next = [];
  }
  const out: Record<string, Array<{ name: string; lines: number[] }>> = {};
  for (const file of [...scans.keys()].sort()) {
    const found = scans.get(file)!.handlers();
    if (found.length > 0) out[file] = found;
  }
  return out;
}

// `node tests/helpers/list-writes-scan.ts` prints the four as the registry holds them (the last
// without the props the registry's `handedDown` names: the test hands those in);
// `--sites` prints each handler with the source lines it reads the list at.
if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  if (process.argv.includes('--sites')) {
    for (const [file, found] of Object.entries(listReadsLater())) {
      const lines = webSources()[file]!.split('\n');
      for (const h of found) for (const line of h.lines) console.log(`${file}:${line} ${h.name}: ${lines[line - 1]!.trim().slice(0, 200)}`);
    }
  } else {
    console.log(JSON.stringify({ storeFunctions: storeFunctions(), storeReadsOfShownListLater: storeReadsOfShownListLater(), storeValuesFromShownList: storeValuesFromShownList(), handlersReadingShownList: handlersReadingShownList() }, null, 2));
  }
}
