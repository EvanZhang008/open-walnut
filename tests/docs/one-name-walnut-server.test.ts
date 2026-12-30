/**
 * Every machine runs one Walnut server and no separate daemon (docs/plan/one-service-every-host.md), so what
 * Walnut says to an agent or shows the user never says "daemon" or "session helper". 2026-12-09: a task on a
 * dev host told the user that "the Walnut daemon" there had probed its test servers, a word it had from
 * Walnut's own skills and tool descriptions; the user asked whether Walnut ran a daemon or a server now.
 *
 * The sources are listed from the tree, so a new skill file, op module, screen or route is covered the day it
 * is added:
 *   - every Markdown file under src/data/skills (what skill_read serves, the generated op catalog included);
 *   - every sentence of the code in CLEAN (an op's title, description and answers; a screen's text; a route's
 *     or a command's answer; an error someone reads);
 *   - what every session is told about Walnut: AGENTS.md.
 * The host program's own code (STILL_TO_DO) is reworded last. Until then each of its files is counted in
 * one-name-walnut-server.todo.json, and a file's count only falls: `WALNUT_WRITE_ONE_NAME_TODO=1` rewrites
 * the file after you reworded some.
 *
 * Code names stay as they are: a word in backticks (`daemon-capabilities.ts`, `host_daemon_update`), a fenced
 * block, a `${...}` expression, a word glued to a code character (`daemon.port`, `build:daemon`), a string
 * with no space that is not text on a screen (a path, an id, an error code), a CSS class or test id, and the
 * message of a log call (a developer reads it beside the code) are not what a person or an agent is told.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const ROOT = path.resolve(__dirname, '../..');
const TODO_FILE = path.join(__dirname, 'one-name-walnut-server.todo.json');
const WORD = /\bdaemons?\b|\bsession helper\b/i;

function filesUnder(dir: string, keep: (name: string) => boolean, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') filesUnder(p, keep, out); }
    else if (keep(e.name)) out.push(p);
  }
  return out.sort();
}

const rel = (p: string) => path.relative(ROOT, p);
const read = (p: string) => fs.readFileSync(p, 'utf8');
const isCode = (n: string) => /\.tsx?$/.test(n) && !n.endsWith('.d.ts') && !/\.test\.tsx?$/.test(n);
/** A word glued to a code character is a code name: `daemon.port`, `build:daemon`, `<daemon dir>`, `daemon_x`. */
const CODE_NAME = /[\w.:<>*=[\]-]*(?:[_<>*=[\]]daemons?|daemons?[_<>*=[\]]|\w[.:]daemons?|daemons?[.:]\w)[\w.:<>*=[\]-]*/gi;
/** The words of a line that are not a code name. */
const prose = (line: string) => line.replace(/`[^`]*`/g, ' ').replace(/\$\{[^}]*\}/g, ' ').replace(CODE_NAME, ' ');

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

const NAME_ATTRIBUTES = new Set(['className', 'data-testid', 'id', 'key', 'htmlFor']);
/** Attributes whose value is text on the screen: one word of it counts. */
const TEXT_ATTRIBUTES = new Set(['title', 'label', 'placeholder', 'aria-label', 'alt', 'hint', 'description', 'tooltip']);
/** `log.warn(...)`, `log.session[level](...)`, `opts.log(...)`, `d.log?.(...)`, `holdLog(...)` (daemon-hold-news.ts: a warn once, then info). */
const LOG_CALL = /(^|\.)(log|logger|console|holdLog)([.[]|$)/;
/** What a string may sit inside and still be the argument itself: `a ? 'x' : 'y'`, `'x' + y`, `('x')`. */
const passesThrough = (n: ts.Node) => ts.isConditionalExpression(n) || ts.isBinaryExpression(n) || ts.isParenthesizedExpression(n);

/** A string nobody is told: a class or test id, a module path, the message of a log call. */
function isName(node: ts.Node): boolean {
  let at: ts.Node = node;
  while (at.parent && passesThrough(at.parent)) at = at.parent;
  if (at.parent && ts.isCallExpression(at.parent) && at.parent.arguments.includes(at as ts.Expression) && LOG_CALL.test(at.parent.expression.getText())) return true;
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (ts.isJsxAttribute(n)) return NAME_ATTRIBUTES.has(n.name.getText());
    if (ts.isJsxElement(n) && n.openingElement.tagName.getText() === 'code') return true; // a code name shown as one
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) return true;
  }
  return false;
}

/** A file's path and nothing else, a folder's name with a space included ("Library/Application Support/x.json"): a place, not a sentence. */
const FILE_PATH = /^[~.]{0,2}\/?[^/:;,]+(\/[^/:;,]+)+\/[^/:;,\s]+\.[a-z]+$/;

/** Text on a screen, where one word is a label: the words between tags, and a `title=` or `label:` value. */
function isScreenText(node: ts.Node): boolean {
  if (ts.isJsxText(node)) return true;
  let at: ts.Node = node;
  while (at.parent && passesThrough(at.parent)) at = at.parent;
  const p = at.parent;
  return !!p && (ts.isJsxAttribute(p) || ts.isPropertyAssignment(p)) && TEXT_ATTRIBUTES.has(p.name.getText());
}

/** `file:line: text` for each string of a TypeScript file that reads as a sentence and says the word. */
export function sourceHits(file: string, text: string): string[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const hits: string[] = [];
  const check = (node: ts.Node, parts: string[]) => {
    if (!WORD.test(prose(parts.join(' ${} '))) || isName(node)) return;
    if (!isScreenText(node) && (!parts.some((p) => p.trim().includes(' ')) || (parts.length === 1 && FILE_PATH.test(parts[0]!)))) return;
    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    hits.push(`${file}:${line}: ${parts.join('${}').replace(/\s+/g, ' ').trim().slice(0, 160)}`);
  };
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isJsxText(node)) check(node, [node.text]);
    else if (ts.isTemplateExpression(node)) check(node, [node.head.text, ...node.templateSpans.map((s) => s.literal.text)]);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

/** Each folder is read once: only a file that holds the word at all is parsed. */
const read1 = new Map<string, string[]>();
function hitsUnder(dir: string): string[] {
  let hits = read1.get(dir);
  if (!hits) {
    hits = filesUnder(path.join(ROOT, dir), isCode).flatMap((p) => { const text = read(p); return WORD.test(text) ? sourceHits(rel(p), text) : []; });
    read1.set(dir, hits);
  }
  return hits;
}
/** Parsing every file that holds the word takes a while on a busy machine. */
const SLOW = 120_000;
const fileOf = (hit: string) => hit.slice(0, hit.indexOf(':'));
const textOf = (hit: string) => hit.replace(/^[^:]+:\d+: /, '');

/** The host program's own code, reworded last. */
const STILL_TO_DO = ['src/providers', 'src/binary', 'src/lib'];

/** Every other folder of code: what it says is said to an agent or shown to the user, and none says the word. */
const CLEAN = [
  ...fs.readdirSync(path.join(ROOT, 'src'), { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name !== 'data' && !STILL_TO_DO.includes(`src/${e.name}`)).map((e) => `src/${e.name}`).sort(),
  'web/src',
];

/**
 * Sentences in CLEAN that keep the word, each for its reason: `says` is how the sentence starts. A line here
 * that matches no sentence fails, so the list never outlives what it excuses.
 */
const OLDER = 'matches the words an older host, or the host program (src/providers), still sends';
const SPEECH = 'the local speech engine starts a helper process of its own, which is not Walnut\'s server';
const KEPT: Array<{ file: string; says: string; why: string }> = [
  { file: 'src/core/notifications/error-cause.ts', says: 'failed to deploy daemon', why: OLDER },
  { file: 'src/core/notifications/error-cause.ts', says: 'failed to start daemon', why: OLDER },
  { file: 'src/core/notifications/error-cause.ts', says: 'daemon spawn failed', why: OLDER },
  { file: 'src/core/notifications/error-cause.ts', says: 'daemon command timeout', why: OLDER },
  { file: 'src/core/notifications/error-cause.ts', says: 'daemon dir check on \\S+', why: OLDER },
  { file: 'src/core/notifications/error-cause.ts', says: 'host network: \\S+ (?:is reachable, but the walnut (?:daemon|server) there )?did not answer', why: OLDER },
  { file: 'src/core/notifications/humanize.ts', says: 'local daemon', why: OLDER },
  { file: 'src/core/session-error-kind.ts', says: 'failed to deploy daemon', why: OLDER },
  { file: 'src/core/session-error-kind.ts', says: 'failed to start daemon', why: OLDER },
  { file: 'src/core/session-error-kind.ts', says: 'daemon spawn failed', why: OLDER },
  { file: 'src/core/sessions/task-start.ts', says: 'daemon command timeout: task start confirmation', why: 'the same words the host program times out with: src/providers/delivery-failure.ts matches them' },
  { file: 'src/core/link/follower-link-direct.ts', says: 'internal daemon error handling', why: 'the same words the host program answers with: src/providers/delivery-failure.ts matches them' },
  { file: 'src/core/hosts/host-fixture.ts', says: 'daemon handshake failed', why: 'a fixture of the connect error the host program gives, sorted by its words' },
  { file: 'src/core/net/net-join-script.ts', says: '#!/bin/sh', why: 'a shell script sent to another machine: the word is in its own comments' },
  { file: 'src/core/net/net-join-ps1.ts', says: '[ "$changed" = 0 ] || systemctl --user daemon-reload', why: 'a systemd command in a script sent to another machine' },
  { file: 'src/integrations/git-sync.ts', says: '# Binary / large / ephemeral', why: 'the .gitignore written into the data folder: the word is in its own comments, and a reword would rewrite every user\'s file' },
  { file: 'src/web/local-daemon-lane.ts', says: 'local daemon lane: not started', why: 'a log line through its own logger, named after its module like the two beside it' },
  { file: 'src/commands/index.ts', says: 'daemon [args...]', why: 'the syntax of the `walnut daemon` command, which keeps its name' },
  { file: 'src/core/stt/cleanup-mlx.ts', says: 'import json, sys, threading, time', why: SPEECH },
  { file: 'src/core/stt/cleanup-mlx.ts', says: 'cleanup daemon exited during startup', why: SPEECH },
  { file: 'src/core/stt/cleanup-mlx.ts', says: 'cleanup daemon failed to start within', why: SPEECH },
  { file: 'src/core/stt/cleanup-mlx.ts', says: 'cleanup daemon returned', why: SPEECH },
  { file: 'src/core/stt/daemon-source.ts', says: 'daemon spawned without a stdin pipe', why: SPEECH },
  { file: 'src/core/stt/engine-mlx.ts', says: 'mlx daemon', why: SPEECH },
  { file: 'src/core/stt/mlx-daemon-script.ts', says: 'import json, os, sys, tempfile, threading, time', why: SPEECH },
  { file: 'src/core/tts/engine-qwen.ts', says: 'tts daemon', why: SPEECH },
  { file: 'src/core/tts/local-voice.ts', says: 'tts.qwen_port', why: SPEECH },
  { file: 'src/core/tts/qwen-daemon-script.ts', says: 'import array, base64, gc, io, json, os, sys, threading, time, wave', why: SPEECH },
];

const excuse = (hit: string) => KEPT.find((k) => fileOf(hit) === k.file && textOf(hit).startsWith(k.says));

describe('what Walnut says names one thing: the Walnut server', () => {
  const SKILLS = filesUnder(path.join(ROOT, 'src/data/skills'), (n) => n.endsWith('.md'));

  it('finds the sources it guards', () => {
    expect(SKILLS.length).toBeGreaterThan(10);
    expect(SKILLS.map(rel)).toContain('src/data/skills/walnut-trigger/SKILL.md');
    for (const dir of ['src/ops', 'src/core', 'src/web', 'src/commands', 'src/replica', 'src/host-server', 'web/src']) expect(CLEAN, dir).toContain(dir);
    for (const dir of STILL_TO_DO) expect(filesUnder(path.join(ROOT, dir), isCode).length, dir).toBeGreaterThan(5);
    expect(filesUnder(path.join(ROOT, 'src/ops'), isCode).map(rel)).toContain('src/ops/triggers.ts');
  });

  it('reads a sentence, and leaves a code name alone', () => {
    expect(markdownHits('a.md', 'The daemon on the host runs it.\n`daemon.pid` stays.\n```\nexport WALNUT_DAEMON_DIR=x # daemon dir\n```')).toEqual(['a.md:1: The daemon on the host runs it.']);
    expect(sourceHits('a.tsx', [
      "const a = 'Update a host\\'s Walnut daemon now'",
      "const b = 'daemon-update'",
      'const c = `lost ${b.daemonEnded} and ${daemon} here`',
      "const d = 'Read `daemon.port`; a tool that daemonizes'",
      '// the daemon said so',
      'const e = `two daemons take ${x} from each other`',
      'const f = `/api/v1/hosts/${id}/daemon-update`',
      "log.warn('host', 'daemon update ask failed', { host })",
      'const g = <p className="row nfc-daemon-row" title="Its session helper is older">The daemon restarts.</p>',
      "const h = 'check daemon.port, then run bun run build:daemon in <daemon dir>'",
      "log.warn('refused', { reply: refuse(503, 'the daemon refused it') })",
      "const i = 'a per-daemon limit on the daemon-side queue'",
      'const j = <th title="Daemon">Daemon <code>daemon-policy</code></th>',
      "const k = { kind: 'daemon', label: cond ? 'Daemon' : 'none' }",
      "const l = 'Library/Application Support/Some App/Daemon/mode.json'",
      "const m = 'read some/daemon/mode.json, then restart the daemon'",
    ].join('\n'))).toEqual([
      "a.tsx:1: Update a host's Walnut daemon now",
      'a.tsx:6: two daemons take ${} from each other',
      'a.tsx:9: Its session helper is older',
      'a.tsx:9: The daemon restarts.',
      'a.tsx:11: the daemon refused it',
      'a.tsx:12: a per-daemon limit on the daemon-side queue',
      'a.tsx:13: Daemon',
      'a.tsx:13: Daemon',
      'a.tsx:14: Daemon',
      'a.tsx:16: read some/daemon/mode.json, then restart the daemon',
    ]);
  });

  it('no skill says it', () => {
    expect(SKILLS.flatMap((p) => markdownHits(rel(p), read(p)))).toEqual([]);
  });

  it('no op, screen, route, command or core sentence says it', () => {
    expect(CLEAN.flatMap(hitsUnder).filter((h) => !excuse(h))).toEqual([]);
  }, SLOW);

  it('keeps the word only where it names something else', () => {
    const used = new Set(CLEAN.flatMap(hitsUnder).map(excuse));
    expect(KEPT.filter((k) => !used.has(k)).map((k) => `${k.file}: ${k.says}`)).toEqual([]);
  }, SLOW);

  it('neither do the project instructions', () => {
    expect(markdownHits('AGENTS.md', read(path.join(ROOT, 'AGENTS.md')))).toEqual([]);
  });

  it('the host program says it in no more sentences of any file than before', () => {
    const now: Record<string, number> = {};
    for (const hit of STILL_TO_DO.flatMap(hitsUnder)) now[fileOf(hit)] = (now[fileOf(hit)] ?? 0) + 1;
    if (process.env.WALNUT_WRITE_ONE_NAME_TODO === '1') fs.writeFileSync(TODO_FILE, `${JSON.stringify(now, null, 2)}\n`);
    const before = JSON.parse(read(TODO_FILE)) as Record<string, number>;
    // More in a file: a new sentence says "daemon"; say "Walnut server" (AGENTS.md).
    expect(Object.entries(now).filter(([file, n]) => n > (before[file] ?? 0)).map(([file, n]) => `${file}: ${n} now, ${before[file] ?? 0} before`)).toEqual([]);
    // Fewer: you reworded some. Record it, so the count cannot climb back: WALNUT_WRITE_ONE_NAME_TODO=1.
    expect(Object.entries(before).filter(([file, n]) => (now[file] ?? 0) < n).map(([file, n]) => `${file}: ${now[file] ?? 0} now, ${n} recorded`)).toEqual([]);
  }, SLOW);
});
