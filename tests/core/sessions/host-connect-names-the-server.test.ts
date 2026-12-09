/**
 * A connect error that names the Walnut program is the program's problem, never "unknown".
 *
 * 2026-12-09: the connect errors of src/providers/daemon-connection.ts were reworded from "daemon" to
 * "Walnut server", and the classifier knew several of them only by the word "daemon". They fell to
 * 'unknown', so a machine that had answered on the host network got the advice "check that it is awake
 * and online", and its raw error was offered as "SSH output".
 *
 * The sentences are read from the source, so a connect error written tomorrow is covered: every string
 * thrown there that names the program, by the name sentences use now ("Walnut server", "process
 * manager") or by the one an older host still sends ("daemon"), must sort to a kind.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { classifyHostConnectError } from '../../../src/core/sessions/host-connect-hint.js';

const FILE = path.resolve(__dirname, '../../../src/providers/daemon-connection.ts');
const NAMES_THE_PROGRAM = /\bwalnut server\b|\bprocess manager\b|\bdaemon\b/i;
const T = 'me@devbox.example.test';

/** A thrown error's message: `throw new Error(...)`, `new SomeError(...)`, or `super(...)` of an error class. */
function isThrown(node: ts.Node): boolean {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (ts.isThrowStatement(n)) return true;
    if (ts.isNewExpression(n) && /Error$/.test(n.expression.getText())) return true;
    if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.SuperKeyword) return true;
    if (ts.isFunctionLike(n) && !ts.isConstructorDeclaration(n)) return false;
  }
  return false;
}

/** Each thrown sentence of the file, with every `${...}` read as one word. */
function thrownSentences(): string[] {
  const sf = ts.createSourceFile(FILE, fs.readFileSync(FILE, 'utf8'), ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  const visit = (node: ts.Node) => {
    let text: string | undefined;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) text = node.text;
    else if (ts.isTemplateExpression(node)) text = node.head.text + node.templateSpans.map((s) => `x${s.literal.text}`).join('');
    if (text && text.includes(' ') && isThrown(node)) out.push(text.replace(/\s+/g, ' ').trim());
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

describe('a connect error that names the Walnut program sorts to a kind', () => {
  const named = thrownSentences().filter((s) => NAMES_THE_PROGRAM.test(s));

  it('reads the sentences from the source', () => {
    expect(named.length).toBeGreaterThan(20);
    expect(named.some((s) => s.startsWith('Host network: the Walnut server on x did not answer'))).toBe(true);
    expect(named.some((s) => s.startsWith("refusing the Walnut server on 'x'"))).toBe(true);
  });

  it('none of them is unknown', () => {
    expect(named.filter((s) => classifyHostConnectError(s, T).kind === 'unknown')).toEqual([]);
  });

  it.each([
    // The words before and after the rename: an older host still sends the first of each pair.
    'Host network: the Walnut daemon on home-pc did not answer (is Walnut running there?)',
    'Host network: the Walnut server on home-pc did not answer (is Walnut running there?)',
    "refusing the daemon on 'devbox': it answers as another Walnut",
    "refusing the Walnut server on 'devbox': it answers as another Walnut",
    "could not check whether 'devbox' runs its Walnut server as an OS service (no answer); nothing was changed. Walnut checks again on its own.",
    'the Walnut server file does not run on devbox, so it is not sent again for 30 minutes (exit 126)',
    'this Walnut build has no Walnut server file for the host',
    "devbox: Walnut never deploys a Walnut server into its service set's dir (/tmp/open-walnut/sets/a)",
  ])('%s → the program', (message) => {
    expect(classifyHostConnectError(message, T).kind).toBe('daemon');
  });

  it('a machine that answered on the host network is told its Walnut server did not, not to check that it is online', () => {
    const hint = classifyHostConnectError('Host network: the Walnut server on home-pc did not answer (is Walnut running there?)', '', ['home-pc'], { net: true, label: 'home-pc' });
    expect(hint.kind).toBe('daemon');
    expect(hint.hint).toContain('its Walnut server did not');
  });
});
