/**
 * "Session returned empty" over a session that did answer (2026-12-27: Codex sessions that completed
 * their own task). The panel reads its rows once, as it opens, so a session opened at its start holds
 * only the first line there: whether an answer came is the chat's to say (onAnswerShown), and the
 * words name the engine that runs the session.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const read = (name: string) => fs.readFileSync(path.resolve(__dirname, '../../web/src/components/sessions', name), 'utf8');
const panel = read('SessionPanel.tsx');

describe('the "returned empty" notice', () => {
  it('stands only while the chat shows no answer', () => {
    const rule = panel.slice(panel.indexOf('const returnedEmpty ='), panel.indexOf('const closes ='));
    expect(rule).toContain('!answered');
    // An emoji on his message is all some turns say: it is an answer here too, in both readers.
    expect(rule).toContain('m.reactions?.length');
    expect(read('SessionChatHistory.tsx')).toMatch(/const answerShown = .*m\.reactions\?\.length/);
    expect(panel).toContain('onAnswerShown={setAnswered}');
    expect(read('SessionChatHistory.tsx')).toMatch(/const answerShown = historyRows\.some\(.*\) \|\| blocks\.some\(/);
  });

  it('no sentence drawn by the session panel names Claude for every engine', () => {
    // JSX text on a line of its own markup: `>words Claude words<`.
    const drawn = [...panel.matchAll(/>([^<>{}\n]*\bClaude\b[^<>{}\n]*)</g)].map((m) => m[1].trim());
    expect(drawn).toEqual([]);
  });
});
