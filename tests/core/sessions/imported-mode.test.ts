/**
 * An imported session's placeholder mode is nobody's choice: its resume names no mode, so the
 * CLI reads the engine's settings on its host (src/core/sessions/imported-mode.ts).
 *
 * 2026-12-18: a session a script started outside Walnut ran in bypassPermissions under the
 * user's settings. Its import wrote mode 'default'; every resume Walnut made named it, and a
 * note from another task woke it a month later into a permission prompt for an MCP tool.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-imported-mode'));

import { importedModeUnchosen, pickedModeFields } from '../../../src/core/sessions/imported-mode.js';
import { recordedSessionMode } from '../../../src/core/sessions/acp-recorded-mode.js';
import { recordedModeToResume } from '../../../src/providers/claude-code-session.js';
import { importSessionRecord, getSessionByClaudeId, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js';
import { closeDb as closeSessionDb } from '../../../src/core/session-db.js';
import { closeDb } from '../../../src/core/task-db.js';
import { _resetForTesting } from '../../../src/core/task-manager.js';
import { WALNUT_HOME } from '../../../src/constants.js';

const NOTE = 'Imported automatically — started outside Walnut (sdk-cli).';

beforeEach(() => {
  closeDb();
  closeSessionDb();
  _resetSessionTrackerForTesting();
  _resetForTesting();
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true });
});
afterEach(() => {
  closeDb();
  closeSessionDb();
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true });
});

describe('an imported session resumes under the engine settings, not its placeholder', () => {
  it('a record imported with no mode is marked, and its resume names no mode', async () => {
    const record = await importSessionRecord({
      claudeSessionId: 'a1b2c3d4-0000-4000-8000-000000000001', taskId: '', project: '',
      cwd: '/tmp/marina', human_note: NOTE, provider: 'cli',
    });
    expect(record.mode).toBe('default');
    expect(record.modeFromImport).toBe(true);
    const stored = await getSessionByClaudeId(record.claudeSessionId);
    expect(stored?.modeFromImport).toBe(true);
    expect(recordedModeToResume(stored!)).toBeUndefined();
    expect(recordedSessionMode(stored!).chosen).toBe(false);
  });

  it('a record imported with a mode named keeps it as a choice', async () => {
    const record = await importSessionRecord({
      claudeSessionId: 'a1b2c3d4-0000-4000-8000-000000000002', taskId: '', project: '', mode: 'bypass',
    });
    expect(record.modeFromImport).toBeUndefined();
    expect(recordedModeToResume(record)).toBe('bypass');
  });

  // The shape of the record that showed it (2026-12-18), from before the mark: the import's note,
  // the placeholder, and a modeChosen that Walnut's own resumes set by naming the placeholder.
  it('a row imported before the mark: its note and placeholder say so, whatever modeChosen says', () => {
    const legacy = { mode: 'default' as const, modeChosen: true, human_note: NOTE };
    expect(importedModeUnchosen(legacy)).toBe(true);
    expect(recordedModeToResume(legacy)).toBeUndefined();
    expect(importedModeUnchosen({ ...legacy, human_note: 'Imported on request — started outside Walnut (cli).' })).toBe(true);
  });

  it('a mode someone picked holds, on an imported row and an old one', () => {
    expect(recordedModeToResume({ mode: 'default', modeChosen: true, human_note: NOTE, modeFromImport: false })).toBe('default');
    expect(recordedModeToResume({ mode: 'plan', human_note: NOTE })).toBe('plan');
    expect(pickedModeFields({ human_note: NOTE })).toEqual({ modeFromImport: false });
    expect(pickedModeFields({ modeFromImport: true })).toEqual({ modeFromImport: false });
  });

  it('a session Walnut started is untouched: its mode is the one its CLI ran with', () => {
    expect(recordedModeToResume({ mode: 'default', modeChosen: true })).toBe('default');
    expect(recordedModeToResume({ mode: 'default', human_note: 'My own note' })).toBe('default');
    expect(pickedModeFields({ human_note: 'My own note' })).toEqual({});
    // Walnut's own Auto fallback stays unpinned, as before.
    expect(recordedModeToResume({ mode: 'auto' })).toBeUndefined();
    expect(recordedModeToResume({ mode: 'auto', modeChosen: true })).toBe('auto');
  });
});

// Class guard: a Claude Code resume that derives its mode from the record by any other road
// pins the placeholder again. Every `resumeMode =` in the session runner goes through
// recordedModeToResume, and every mode change a person or agent makes writes the pick.
describe('every resume and every mode pick goes through the one rule', () => {
  const src = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

  it('each resume mode in the session runner is recordedModeToResume', () => {
    const lines = src('src/providers/claude-code-session.ts').split('\n')
      .filter((l) => !/^\s*(\*|\/\/)/.test(l) && /\bresumeMode\s*=[^=]/.test(l));
    expect(lines.length).toBeGreaterThanOrEqual(2);
    for (const line of lines) expect(line).toContain('recordedModeToResume');
  });

  it('each write of modeChosen: true outside a start writes the pick beside it', () => {
    const picks: Array<[string, RegExp]> = [
      ['src/core/sessions/session-lifecycle.ts', /modeChosen: true[^\n]*pickedModeFields/],
      ['src/web/routes/session-chat.ts', /modeChosen: true[^\n]*pickedModeFields/],
      ['src/core/sessions/session-extras.ts', /modeChosen: true[^\n]*pickedModeFields/],
    ];
    for (const [file, re] of picks) expect(src(file), file).toMatch(re);
    // A new place that records a mode as chosen joins the list above.
    const writers = ['src/core/sessions/session-lifecycle.ts', 'src/web/routes/session-chat.ts', 'src/core/sessions/session-extras.ts']
      .map((f) => (src(f).match(/modeChosen: true/g) ?? []).length);
    expect(writers).toEqual([1, 1, 1]);
  });
});
