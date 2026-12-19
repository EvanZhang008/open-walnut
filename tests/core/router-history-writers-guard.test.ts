import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../..');
const GUARDED: Record<string, string> = {
  'core/task-manager.ts#writeStore': 'assertTaskHistoryWrite',
  // updateTaskRaw's and updateTasksRaw's one judgement and row write.
  'core/task-manager.ts#judgeRawRow': 'assertTaskHistoryWrite',
  'core/task-manager.ts#updateTasksBulk': 'assertTaskHistoryWrite',
  'core/task-manager.ts#addTasksBulk': 'assertTaskHistoryWrite',
  // The tracker's every row write (create, update, batch, rename, ACP staging, host channel) goes through it.
  'core/session-tracker.ts#writeSessionRowSqlite': 'assertSessionHistoryWrite',
  'core/session-tracker.ts#retaskSessionRows': 'assertSessionHistoryWrite',
};
const FIXED: Record<string, string> = {
  'core/task-manager.ts#fileTasksLocked': 'Folder, title, tags and pin fields only; no scope or session identity input.',
  'core/session-tracker.ts#scrubInheritedSessionPids': 'Clears pid only; never rewrites a profile or task link.',
  'core/session-tracker.ts#completeTaskSessions': 'Status and pid only; preserves the original policy and task identity.',
  'core/task-manager.ts#writeReplicaRows': 'The authenticated primary projection applied to the follower copy, not a new conversation.',
  'core/task-manager.ts#reappendRows': 'Moves stored follower-copy rows to the end unchanged (the primary order), not a new conversation.',
  'core/session-db.ts#applyCopyIn': 'The authenticated primary projection applied to the follower copy, not a new conversation.',
  'core/session-db.ts#claimStartingRow': 'A host\'s copied row marked this host\'s for a start the leader handed it: the leader\'s projection, not a new conversation.',
  'core/session-db.ts#handOwnRowBack': 'A host\'s copied row written back as the leader has it: the leader\'s projection, not a new conversation.',
  'core/session-db.ts#putSessionRow': 'The store\'s one row writer (session-db.ts): each caller is declared here or guarded (writeSessionRowSqlite).',
  'core/session-db.ts#fillTextRefsBatch': 'Fills a row\'s prompt_text_refs column (the stubs of the texts its payload holds): no payload, task, profile field or identity changes.',
  'core/session-db.ts#refreshPromptStubsIn': 'Brings the prompt stubs (sizes, hashes) and prompt_text_refs back in line with texts the leader switch\'s path rewrite changed: only stub fields change, no task, identity or other profile field.',
  'core/session-db.ts#promptBatch': 'Moves the prompt texts between a row\'s payload and the prompt table (the strip, unsplit): no task, profile field or identity changes.',
  'core/session-db.ts#applyCompanionSessionCopy': 'The authenticated primary projection stored in the separate companion copy.',
  'core/session-db-migration.ts#migrateSessionStore': 'Legacy JSON startup conversion completes before classification; start gates judge preserved rows.',
  'core/task-db-migration.ts#runMigrationIfNeeded': 'Legacy JSON startup conversion preserves historical rows; start gates judge them.',
  'core/task-db.ts#migrateToProjectOnly': 'Startup migration of project and source metadata, not area membership or history.',
  'core/task-db.ts#migrateReadMarkerToUnread': 'Startup read marker conversion only.',
  'core/task-db.ts#migratePhasesToFive': 'Startup phase conversion only.',
  'core/task-db.ts#migrateWaitToTodo': 'Startup phase conversion only.',
  'core/task-db.ts#migrateAgentCompleteToNeedAction': 'Startup phase conversion only.',
  'core/task-db.ts#migrateWaitingRecordsToPhase': 'Startup wait and phase conversion only.',
  'core/task-db.ts#migrateBacklogTierToWait': 'Startup board tier conversion only.',
  'core/task-db.ts#migrateGroupsToFolders': 'Startup folder conversion only.',
  'core/task-db.ts#backfillTimestampRows': 'Startup timestamp repair only.',
  'core/task-db.ts#normalizeTagRows': 'Tag normalization only.',
  'core/inbox-migration.ts#migrateInboxProject': 'Startup project conversion only: files projectless rows and folders into the Inbox.',
  'core/leader/switch/session-hosts.ts#moveSessionHosts': 'Changes host, a field the history rule checks (history-write.ts sessionHistoryWriteNeedsCheck), once per switch in the promoted home with no server running on it. It never moves a row with an area profile (session-hosts.ts AREA_PROFILE_SQL, tested against hasAreaProfile), whose host is its area\'s, so no area session leaves its isolated profile; the rows it moves carry no area profile, and their task, profile, engine and origin stay.',
  'core/leader/switch/task-hosts.ts#moveTaskHosts': 'Sets only the host inside a task\'s payload (cwd_place.host, workspace.host) to the old machine\'s row or to this machine, once per switch in the promoted home with no server running on it: no session, profile, scope or task identity changes.',
  'core/leader/switch/session-hosts.ts#moveHomeRows': 'The sessions in the data home at a leader switch, in the same promotion transaction as moveSessionHosts and under its rows (MOVES: never an area profile): cwd to the same place in the new home, host cleared to the new leader\'s own daemon or set to the old machine for a row that ends there, archived with why for one that cannot move, and the switch\'s own stamp and folder-moved notice in the payload. Task, profile, engine and origin stay.',
  'hooks/on-compact.ts#updateSessionLastActive': 'Updates last_active_at only.',
  'hooks/session-status-store.ts#markSessionStoppedInSqlite': 'Updates the status projection only.',
  'core/session-db.ts#ensureSessionStatusColumns': 'Adds and backfills the status revision columns only.',
  'hooks/session-status-store.ts#ensureStatusColumns': 'Adds and backfills the status revision columns only.',
  'hooks/shared.ts#updateTaskFromSession': 'Every legacy hook UPDATE rechecks the current row is unscoped in SQL.',
};

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? files(full) : /\.[cm]?ts$/.test(entry.name) ? [full] : [];
  });
}
function sqlText(node: ts.Node): string | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map((span) => span.literal.text).join('');
  return undefined;
}

const WRITE_SQL = /\b(?:UPDATE\s+(?:tasks|sessions)\s+SET|INSERT(?:\s+OR\s+\w+)?\s+INTO\s+(?:tasks|sessions)\b)/i;

/**
 * Whether a file's text can hold a writer at all, read before the file is parsed: parsing every
 * file under src took this one case 17 to 21 s on a loaded host, past its 15 s. A writer is a call
 * of putSessionRow, or a string whose words are UPDATE or INSERT and tasks or sessions; a file with
 * neither pair of words is skipped. A file with an escape that can spell a letter or join two lines
 * of a string (\u, \x, a backslash before a digit or at a line's end) is always parsed: its text does not
 * show its words.
 */
function mayHoldWriter(text: string): boolean {
  if (text.includes('putSessionRow')) return true;
  if (/\\(?:[ux0-9]|\r?\n)/.test(text)) return true;
  return /update|insert/i.test(text) && /tasks|sessions/i.test(text);
}

interface Writer { fn: ts.FunctionDeclaration | undefined; sql: string | undefined }

/** Every writer in one file's text, each with the function declaration around it. */
function writersIn(source: ts.SourceFile): Writer[] {
  const out: Writer[] = [];
  // The function declarations around the node being read, innermost last (the tree is parsed
  // without parent links, which cost a second pass over every node).
  const around: ts.FunctionDeclaration[] = [];
  const walk = (node: ts.Node): void => {
    const sql = sqlText(node);
    // A call of the session store's one row writer is a write of its caller's.
    const put = ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'putSessionRow';
    if (put || (sql && WRITE_SQL.test(sql))) out.push({ fn: around[around.length - 1], sql });
    const own = ts.isFunctionDeclaration(node);
    if (own) around.push(node);
    ts.forEachChild(node, walk);
    if (own) around.pop();
  };
  walk(source);
  return out;
}

describe('every task and session SQL writer has a declared history boundary', () => {
  it('finds new files and functions rather than testing only a fixed list of known writers', async () => {
    const found = new Set<string>();
    const undeclared = new Set<string>();
    let parsed = 0;
    for (const full of files(path.join(ROOT, 'src'))) {
      const relative = path.relative(path.join(ROOT, 'src'), full).replaceAll(path.sep, '/');
      const text = fs.readFileSync(full, 'utf8');
      if (!mayHoldWriter(text)) continue;
      // A turn of the loop every 50 files, so the worker answers its runner while this reads.
      if (++parsed % 50 === 0) await new Promise<void>((resolve) => setImmediate(resolve));
      const source = ts.createSourceFile(full, text, ts.ScriptTarget.Latest, false);
      for (const { fn, sql } of writersIn(source)) {
        const key = `${relative}#${fn?.name?.text ?? '<unowned>'}`;
        found.add(key);
        if (!GUARDED[key] && !FIXED[key]) undeclared.add(key);
        if (GUARDED[key]) expect(fn?.getText(source), key).toContain(GUARDED[key]);
        if (key === 'hooks/shared.ts#updateTaskFromSession') {
          expect(sql).toContain("json_extract(payload, '$.router_area_id')");
          expect(sql).toContain("json_extract(payload, '$.org_role')");
          expect(sql).toContain('json_valid(payload)');
        }
      }
    }
    // Every new writer at once, each needing its policy guard or its fixed non-policy fields.
    expect([...undeclared].sort(), 'declare each writer in GUARDED or FIXED').toEqual([]);
    expect([...found].sort()).toEqual([...Object.keys(GUARDED), ...Object.keys(FIXED)].sort());
  });

  it('never skips a file that holds a writer: every way a string can spell one is parsed', () => {
    const held = (text: string): number => writersIn(ts.createSourceFile('sample.ts', text, ts.ScriptTarget.Latest, false)).length;
    const WRITERS: Record<string, string> = {
      'a plain string': "function a(db: any) { db.run('UPDATE tasks SET phase = ?'); }",
      'lower case': "function a(db: any) { db.run('insert or replace into sessions (id) values (?)'); }",
      'an escaped line break before the verb': "function a(db: any) { db.run('SELECT 1;\\nUPDATE sessions SET pid = NULL'); }",
      'an escaped tab between the words': "function a(db: any) { db.run('UPDATE\\ttasks\\tSET phase = ?'); }",
      'a template with a value between the words': 'function a(db: any, x: string) { db.run(`UPDATE ${x} tasks ${x} SET phase = ?`); }',
      'a template over several lines': 'function a(db: any) { db.run(`\n  INSERT\n  INTO\n  tasks (id) VALUES (?)`); }',
      'a letter spelled as an escape': "function a(db: any) { db.run('\\x55PDATE tasks SET phase = ?'); }",
      'a letter spelled as a code point': "function a(db: any) { db.run('UPDATE t\\u{61}sks SET phase = ?'); }",
      'a string joined over a line end': "function a(db: any) { db.run('UPDATE ta\\\nsks SET phase = ?'); }",
      'the row writer called': 'function a(db: any, row: unknown) { putSessionRow(db, row); }',
    };
    for (const [name, text] of Object.entries(WRITERS)) {
      expect(held(text), `${name}: the sample holds a writer`).toBe(1);
      expect(mayHoldWriter(text), `${name}: its file is parsed`).toBe(true);
    }
    // And the files it skips hold none.
    for (const text of ["const a = 'UPDATE boards SET x = 1';", 'export const tasks = 1;', "const q = 'SELECT * FROM sessions';"]) {
      expect(held(text), text).toBe(0);
    }
  });
});
