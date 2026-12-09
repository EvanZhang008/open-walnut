/**
 * Every machine runs one Walnut server and no separate daemon (docs/plan/one-service-every-host.md), so what
 * Walnut says to an agent never says "daemon". 2026-12-09: a task on a dev host told the user that "the Walnut
 * daemon" there had probed its test servers, a word it had from Walnut's own skills and tool descriptions; the
 * user asked whether Walnut ran a daemon or a server now.
 *
 * The sources are listed from the tree, so a new skill file or op module is covered the day it is added:
 *   - every Markdown file under src/data/skills (what skill_read serves, the generated op catalog included);
 *   - every prose string of src/ops (an op's title, description, parameter help, outcome and next lines);
 *   - what every session is told about Walnut: AGENTS.md, the team charter and the session context.
 * Code names stay as they are: a word in backticks (`daemon-capabilities.ts`, `host_daemon_update`), a fenced
 * block, a `${...}` expression and a string with no space (a path, an id) are identifiers, not prose.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const ROOT = path.resolve(__dirname, '../..');
const WORD = /\bdaemons?\b/i;

function filesUnder(dir: string, keep: (name: string) => boolean, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) filesUnder(p, keep, out);
    else if (keep(e.name)) out.push(p);
  }
  return out.sort();
}

const rel = (p: string) => path.relative(ROOT, p);
/** The words of a line that are not a code name. */
const prose = (line: string) => line.replace(/`[^`]*`/g, ' ').replace(/\$\{[^}]*\}/g, ' ');

/** `file:line: text` for each prose line of a Markdown file that says the word. */
export function markdownHits(file: string, text: string): string[] {
  const hits: string[] = [];
  let fenced = false;
  text.split('\n').forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; return; }
    if (!fenced && WORD.test(prose(line))) hits.push(`${file}:${i + 1}: ${line.trim().slice(0, 160)}`);
  });
  return hits;
}

/** `file:line: text` for each string of a TypeScript file that reads as a sentence and says the word. */
export function sourceHits(file: string, text: string): string[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const hits: string[] = [];
  const check = (node: ts.Node, value: string) => {
    if (!value.includes(' ') || !WORD.test(prose(value))) return;
    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    hits.push(`${file}:${line}: ${value.replace(/\s+/g, ' ').trim().slice(0, 160)}`);
  };
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) check(node, node.text);
    else if (ts.isTemplateExpression(node)) check(node, [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join(' ${} '));
    else if (ts.isJsxText(node)) check(node, node.text);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

const SKILLS = filesUnder(path.join(ROOT, 'src/data/skills'), (n) => n.endsWith('.md'));
const OPS = filesUnder(path.join(ROOT, 'src/ops'), (n) => /\.tsx?$/.test(n) && !n.endsWith('.d.ts'));
const TOLD_TO_EVERY_SESSION = ['src/core/team-charter.ts', 'src/core/sessions/session-context.ts'].map((p) => path.join(ROOT, p));

describe('what Walnut says to an agent names one thing: the Walnut server', () => {
  it('finds the sources it guards', () => {
    expect(SKILLS.length).toBeGreaterThan(10);
    expect(OPS.length).toBeGreaterThan(50);
    expect(SKILLS.map(rel)).toContain('src/data/skills/walnut-trigger/SKILL.md');
    expect(OPS.map(rel)).toContain('src/ops/triggers.ts');
  });

  it('reads a sentence, and leaves a code name alone', () => {
    expect(markdownHits('a.md', 'The daemon on the host runs it.\n`daemon.pid` stays.\n```\nexport WALNUT_DAEMON_DIR=x # daemon dir\n```')).toEqual(['a.md:1: The daemon on the host runs it.']);
    expect(sourceHits('a.ts', [
      "const a = 'Update a host\\'s Walnut daemon now'",
      "const b = 'daemon-update'",
      'const c = `lost ${b.daemonEnded} and ${daemon} here`',
      "const d = 'Read `daemon.port`; a tool that daemonizes'",
      '// the daemon said so',
      'const e = `two daemons take ${x} from each other`',
    ].join('\n'))).toEqual(["a.ts:1: Update a host's Walnut daemon now", 'a.ts:6: two daemons take ${} from each other']);
  });

  it('no skill says "daemon"', () => {
    expect(SKILLS.flatMap((p) => markdownHits(rel(p), fs.readFileSync(p, 'utf8')))).toEqual([]);
  });

  it('no op title, description, parameter help or answer says "daemon"', () => {
    expect(OPS.flatMap((p) => sourceHits(rel(p), fs.readFileSync(p, 'utf8')))).toEqual([]);
  });

  it('neither do the project instructions, the team charter and the session context', () => {
    expect([
      ...markdownHits('AGENTS.md', fs.readFileSync(path.join(ROOT, 'AGENTS.md'), 'utf8')),
      ...TOLD_TO_EVERY_SESSION.flatMap((p) => sourceHits(rel(p), fs.readFileSync(p, 'utf8'))),
    ]).toEqual([]);
  });
});
