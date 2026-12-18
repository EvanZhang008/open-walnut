/**
 * What tests/web/list-writes-registry.test.ts reads off the source: the task store's functions as
 * its callers see them, where the store itself reads the list on screen, and which handlers
 * outside the store read it. Each scan takes its source as text, so a test can hand it a line
 * that is not there and see the guard go red for it.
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

const CONTEXT_HOOKS = new Set(['useTasksContext', 'useTasksContextSafe']);
const CALLBACK_HOOKS = new Set(['useLeanCallback', 'useCallback']);

/** Every source file of web/src that reads the task context, by path relative to web/src (the store and the context left out). */
export function contextReaderSources(): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(file); continue; }
      if (!/\.tsx?$/.test(entry.name) || /\.(test|d)\.tsx?$/.test(entry.name)) continue;
      const rel = path.relative(WEB, file);
      if (rel === STORE || rel === CONTEXT) continue;
      const text = fs.readFileSync(file, 'utf8');
      if (/useTasksContext(Safe)?\(/.test(text)) out[rel] = text;
    }
  };
  walk(WEB);
  return out;
}

/**
 * How many handlers of each file read the list on screen: a function handed to useLeanCallback or
 * useCallback that reads the context's `tasks`, bound by name (`const { tasks } = useTasksContext()`,
 * `const tasks = useTasksContextSafe()?.tasks`) or off the context's value (`store.tasks`).
 * What it cannot see: a list handed down as a prop, kept in a ref, or read through a helper.
 */
export function handlersReadingShownList(sources: Record<string, string> = contextReaderSources()): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [file, text] of Object.entries(sources)) {
    const sf = parse(file, text);
    const lists = new Set<string>();
    const stores = new Set<string>();
    const bind = (n: ts.Node) => {
      if (ts.isVariableDeclaration(n) && n.initializer) {
        let init: ts.Expression = n.initializer;
        while (ts.isNonNullExpression(init) || ts.isParenthesizedExpression(init)) init = init.expression;
        const fromContext = ts.isCallExpression(init) && ts.isIdentifier(init.expression) && CONTEXT_HOOKS.has(init.expression.text);
        if (ts.isIdentifier(n.name) && /^useTasksContext(Safe)?\(\)[?!]?\.tasks\b/.test(n.initializer.getText(sf))) lists.add(n.name.text);
        else if (fromContext && ts.isIdentifier(n.name)) stores.add(n.name.text);
        else if (fromContext && ts.isObjectBindingPattern(n.name)) {
          for (const el of n.name.elements) {
            const prop = el.propertyName ?? el.name;
            if (ts.isIdentifier(prop) && prop.text === 'tasks' && ts.isIdentifier(el.name)) lists.add(el.name.text);
          }
        }
      }
      ts.forEachChild(n, bind);
    };
    bind(sf);
    if (lists.size === 0 && stores.size === 0) continue;
    const reads = (fn: ts.Node): boolean => {
      let found = false;
      const look = (n: ts.Node) => {
        if (found) return;
        if (ts.isIdentifier(n) && lists.has(n.text)) {
          const p = n.parent;
          const isName = (ts.isPropertyAccessExpression(p) && p.name === n) || (ts.isPropertyAssignment(p) && p.name === n) || ts.isParameter(p) || ts.isBindingElement(p);
          if (!isName) found = true;
        } else if (ts.isPropertyAccessExpression(n) && n.name.text === 'tasks') {
          const root = n.expression.getText(sf).replace(/[!?]$/, '');
          if (stores.has(root)) found = true;
        }
        ts.forEachChild(n, look);
      };
      look(fn);
      return found;
    };
    let count = 0;
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && CALLBACK_HOOKS.has(n.expression.text) && n.arguments[0] && reads(n.arguments[0])) count++;
      ts.forEachChild(n, visit);
    };
    visit(sf);
    if (count > 0) out[file] = count;
  }
  return out;
}

// `node tests/helpers/list-writes-scan.ts` prints the three as the registry holds them.
if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  console.log(JSON.stringify({ storeFunctions: storeFunctions(), storeReadsOfShownListLater: storeReadsOfShownListLater(), handlersReadingShownList: handlersReadingShownList() }, null, 2));
}
