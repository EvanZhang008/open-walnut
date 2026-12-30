/**
 * What an engine switch carries into the new session (src/core/sessions/engine-switch-context.ts):
 * the summary and every turn after it, the oldest turns going first when the budget is short,
 * and an earlier switch's carried context kept on a round trip.
 */
import fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carryBudget, renderCarriedContext, renderResumedMoveContext, targetWindowTokens, ENGINE_SWITCH_HINT } from '../../src/core/sessions/engine-switch-context.js';
import { estimateTokens } from '../../src/core/sessions/token-estimate.js';
import type { SessionHistoryMessage } from '../../src/core/session-history.js';
import { composeHinted, parseHinted, renderHintBlock } from '../../src/core/hints/hint-format.js';

const at = '2026-10-29T10:00:00.000Z';
const user = (text: string, extra: Partial<SessionHistoryMessage> = {}): SessionHistoryMessage => ({ role: 'user', text, timestamp: at, ...extra });
const asst = (text: string, extra: Partial<SessionHistoryMessage> = {}): SessionHistoryMessage => ({ role: 'assistant', text, timestamp: at, ...extra });
/** The first message of a moved session as a transcript gives it back: the carried context sent as a hint and parsed again. */
const carriedIn = (text: string, words = 'go on after the move') => user(words, { hints: parseHinted(composeHinted(words, { before: [renderHintBlock(ENGINE_SWITCH_HINT, text)], after: [] })).hints });
const meta = { fromEngine: 'claude', toEngine: 'codex', compacted: true, transcriptPath: '/x/transcript.md' };

describe('engine switch carried context', () => {
  it('carries the summary and every turn in full, tools included', async () => {
    const messages: SessionHistoryMessage[] = [
      { role: 'system', text: 'Context compacted', systemVariant: 'compact', timestamp: at },
      user('SUMMARY OF EARLIER WORK', { injected: true }),
      user('fix the parser'),
      asst('done', { tools: [{ name: 'Bash', input: { command: 'bun test parser' }, result: 'ALL 12 PASSED' }] }),
      user('now the docs'),
      asst('docs updated'),
    ];
    const out = await renderCarriedContext(messages, meta, 100_000);
    expect(out.trimmedTurns).toBe(0);
    expect(out.carriedTurns).toBe(2);
    for (const s of ['SUMMARY OF EARLIER WORK', 'fix the parser', 'bun test parser', 'ALL 12 PASSED', 'docs updated', '/x/transcript.md']) {
      expect(out.text).toContain(s);
    }
    expect(out.text.indexOf('fix the parser')).toBeLessThan(out.text.indexOf('now the docs'));
  });

  it('leaves the oldest turns out first and says how many', async () => {
    const messages: SessionHistoryMessage[] = [{ role: 'system', text: 'Context compacted', systemVariant: 'compact', timestamp: at }, user('SUMMARY', { injected: true })];
    for (let i = 0; i < 20; i++) messages.push(user(`turn ${i} ${'x'.repeat(2000)}`), asst(`answer ${i}`));
    const out = await renderCarriedContext(messages, meta, 4_000);
    expect(out.trimmedTurns).toBeGreaterThan(0);
    expect(out.carriedTurns + out.trimmedTurns).toBe(20);
    expect(out.text).toContain('SUMMARY');
    expect(out.text).toContain('answer 19');
    expect(out.text).not.toContain('answer 0\n');
    expect(out.text).toMatch(/older turns? after the summary did not fit/);
  });

  it('keeps the newest turn even when it alone is over the budget', async () => {
    const out = await renderCarriedContext([user(`big ${'y'.repeat(50_000)}`), asst('LAST ANSWER')], meta, 1_000);
    expect(out.carriedTurns).toBe(1);
    expect(out.text).toContain('LAST ANSWER');
  });

  it('a round trip keeps the context an earlier switch carried in', async () => {
    const messages = [
      user('go on', { hints: [{ kind: ENGINE_SWITCH_HINT, text: 'CONTEXT FROM THE FIRST CLAUDE SESSION' }, { kind: 'reply-language', text: 'Chinese' }] }),
      asst('continuing on codex'),
    ];
    const out = await renderCarriedContext(messages, { ...meta, fromEngine: 'codex', toEngine: 'claude', compacted: false }, 100_000);
    expect(out.text).toContain('CONTEXT FROM THE FIRST CLAUDE SESSION');
    expect(out.text).not.toContain('reply-language');
  });

  it('the same engine in another folder reads as a new session of the same task, told where it runs', async () => {
    const out = await renderCarriedContext([user('fix the parser'), asst('done, word HERON')],
      { fromEngine: 'claude', toEngine: 'claude', compacted: false, folder: { from: '/work/a', to: '/work/b' } }, 100_000);
    expect(out.text).toContain('This task goes on in a new session: same task, same conversation');
    expect(out.text).toContain('You run in /work/b; the earlier session ran in /work/a.');
    expect(out.text).not.toContain('switched this task from');
    expect(out.text).toContain('word HERON');
  });

  it('a summary stands for the turns: it leads, the newest messages follow as they were, and it says who wrote it', async () => {
    const turns = Array.from({ length: 40 }, (_, i) => [user(`QUESTION-${i};`), asst(`ANSWER-${i}; ${'a long line of work '.repeat(300)}`)]).flat();
    const out = await renderCarriedContext(turns, { ...meta, brief: { text: '## Goal\nShip the parser', by: 'session' } }, 100_000);
    expect(out.text).toContain('too long to come along whole');
    expect(out.text).toContain('written by the earlier session itself');
    expect(out.text).toContain('## Goal\nShip the parser');
    expect(out.text).toContain('/x/transcript.md');
    expect(out.text).toContain('ANSWER-39;');
    expect(out.text).not.toContain('QUESTION-0;');
    expect(out.text.indexOf('Ship the parser')).toBeLessThan(out.text.indexOf('ANSWER-39;'));
    expect(out.tokens).toBeLessThan(25_000);
    expect(out.partial).toBeUndefined();
    const chosen = await renderCarriedContext(turns, { ...meta, brief: { text: 'S', by: 'walnut', asked: true } }, 100_000);
    expect(chosen.text).toContain('set to start from a summary');
    expect(chosen.text).toContain('written by Walnut');
    const gappy = await renderCarriedContext([user('ASK;'), asst('answered')], { ...meta, brief: { text: 'THE BRIEF', by: 'walnut', asked: true, byModel: true, omittedTurns: 12 } }, 100_000);
    expect(gappy.text).toContain('12 turns between them are not in it');
    const none = await renderCarriedContext([user('ASK;'), asst('answered')], { ...meta, brief: { text: 'THE TAIL', by: 'walnut', asked: true, byModel: false } }, 100_000);
    expect(none.text).toContain('No summary of it could be written');
    expect(none.text).not.toContain('Below is a summary');
  });

  it('a summary a move wrote is kept by the next one, however many messages follow it', async () => {
    const first = await renderCarriedContext([user('the parser'), asst('OLDEST; done')], { ...meta, brief: { text: '## Goal\nShip the PARSER-GOAL', by: 'session' } }, 100_000);
    const next = [{ ...user('go on'), hints: [{ kind: ENGINE_SWITCH_HINT, text: first.text }] },
      ...Array.from({ length: 20 }, (_, i) => [user(`Q-${i};`), asst(`A-${i}; ${'word '.repeat(2_000)}`)]).flat()] as never;
    const out = await renderCarriedContext(next, meta, 20_000);
    expect(out.partial).toBe(true);
    expect(out.text).toContain('PARSER-GOAL');
    expect(out.text).not.toContain('OLDEST;');
  });

  describe('over the budget', () => {
    const FILL = 'made up words here '.repeat(200);
    const rounds = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => [user(`ROUND-${from + i};`), asst(FILL)]).flat();
    const plain = { fromEngine: 'claude', toEngine: 'claude', compacted: false };
    const left = (text: string, max: number) => Array.from({ length: max }, (_, i) => i + 1).filter((n) => text.includes(`ROUND-${n};`));
    const roundTokens = estimateTokens(FILL) + 20;

    // Over it by a few tokens, a switch drops the whole text for a line that names the transcript (engine-switch.ts fit).
    it('messages of prose that end in JSON are cut to the budget by weight, never past it', async () => {
      const records = (n: number) => JSON.stringify(Array.from({ length: n }, (_, i) => ({ id: i * 7919, at: `2031-04-10T0${i % 10}:15:11Z`, ok: i % 3 === 0 })));
      for (let words = 200; words <= 2_000; words += 150) {
        const turns = Array.from({ length: 12 }, (_, i) => [user(`ROUND-${i + 1};`), asst(`${'made up words here '.repeat(words)}\n${records(300)}`)]).flat();
        const out = await renderCarriedContext(turns, plain, 40_000);
        expect(out.partial).toBe(true);
        expect(estimateTokens(out.text), `${words} words`).toBeLessThanOrEqual(40_000);
        expect(estimateTokens(out.text), `${words} words`).toBeGreaterThan(30_000);
      }
    });

    it('a compaction summary too long for the budget is cut to it by weight too', async () => {
      const summary = `${'made up words here '.repeat(4_000)}\n${JSON.stringify(Array.from({ length: 2_000 }, (_, i) => ({ id: i * 7919 })))}`;
      const out = await renderCarriedContext([{ role: 'system', text: 'Context compacted', systemVariant: 'compact', timestamp: at }, user(summary, { injected: true }), asst('ok')], { ...plain, compacted: true }, 20_000);
      expect(out.text).toContain('the start of the summary was cut to fit');
      expect(estimateTokens(out.text)).toBeLessThanOrEqual(20_000);
    });

    it('a GPT window takes more of what is weighed in Claude tokens, another engine\'s the plain share', () => {
      expect(carryBudget('codex', 100_000)).toBe(75_000);
      expect(carryBudget('claude', 100_000)).toBe(60_000);
      expect(carryBudget(undefined, 100_000)).toBe(60_000);
    });

    it('a conversation moved as text before is trimmed by its own turns, never dropped as one', async () => {
      const first = await renderCarriedContext(rounds(1, 18), plain, roundTokens * 20);
      expect(first).toMatchObject({ trimmedTurns: 0, carriedTurns: 18 });
      const again = await renderCarriedContext([carriedIn(first.text), asst('ok'), ...rounds(19, 24)], plain, roundTokens * 20);
      const kept = left(again.text, 24);
      expect(kept.at(-1)).toBe(24);
      expect(kept.length, 'as many rounds as a conversation that never moved keeps').toBeGreaterThanOrEqual(17);
      expect(again.trimmedTurns).toBe(24 + 1 - again.carriedTurns);
      expect(again.tokens).toBeLessThanOrEqual(roundTokens * 20);
      // And a third time, the text inside a text.
      const third = await renderCarriedContext([carriedIn(again.text), asst('ok'), ...rounds(25, 27)], plain, roundTokens * 20);
      expect(left(third.text, 27).length).toBeGreaterThanOrEqual(17);
      expect(left(third.text, 27).at(-1)).toBe(27);
    });

    it('keeps the compaction summary an earlier move carried in when its turns go', async () => {
      const summary: SessionHistoryMessage[] = [{ role: 'system', text: 'Context compacted', systemVariant: 'compact', timestamp: at }, user('THE SUMMARY', { injected: true })];
      const first = await renderCarriedContext([...summary, ...rounds(1, 6)], { ...plain, compacted: true }, roundTokens * 20);
      const again = await renderCarriedContext([carriedIn(first.text), ...rounds(7, 12)], plain, roundTokens * 5);
      expect(again.trimmedTurns).toBeGreaterThan(0);
      expect(again.text).toContain('THE SUMMARY');
      expect(left(again.text, 12)).not.toContain(1);
    });

    it('fills the room with the newest part of a turn that does not fit whole', async () => {
      const long = [user('ROUND-1;'), ...Array.from({ length: 40 }, (_, i) => asst(`STEP-${i}; ${FILL}`))];
      const out = await renderCarriedContext([...long, user('ROUND-2;'), asst('short')], plain, roundTokens * 10);
      expect(out.tokens).toBeGreaterThan(roundTokens * 8);
      expect(out.tokens).toBeLessThanOrEqual(roundTokens * 10);
      expect(out.text).toContain('STEP-39;');
      expect(out).toMatchObject({ partial: true, carriedTurns: 2, trimmedTurns: 0 });
      expect(out.text).toContain('The oldest turn below is without its start');
      expect(out.text).not.toContain('Below is everything');
    });
  });

  describe('what is left out is said, whatever it was', () => {
    const summary = (text: string): SessionHistoryMessage[] => [{ role: 'system', text: 'Context compacted', systemVariant: 'compact', timestamp: at }, user(text, { injected: true })];
    const work = (n: number) => Array.from({ length: n }, (_, i) => asst(`WORK-${i}; ${'step '.repeat(100)}`));
    const plain = { fromEngine: 'claude', toEngine: 'claude', compacted: true };

    it('a long stretch of work after a compaction, with no message in it', async () => {
      const out = await renderCarriedContext([...summary('THE SUMMARY'), ...work(200)], plain, 5_000);
      expect(out).toMatchObject({ partial: true, trimmedTurns: 0 });
      expect(out.text).toContain('THE SUMMARY');
      expect(out.text).toContain('WORK-199;');
      expect(out.text).not.toContain('WORK-0;');
      expect(out.text).not.toContain('Below is everything');
      expect(out.text).toContain('The oldest part of it did not fit your context window and is left out here.');
    });

    it('only the summary outlives newer messages: work before the first message goes before the turns after it', async () => {
      const turns = Array.from({ length: 6 }, (_, i) => [user(`ASK-${i};`), asst('answered')]).flat();
      const out = await renderCarriedContext([...summary('THE SUMMARY'), ...work(200), ...turns], plain, 5_000);
      for (let i = 0; i < 6; i++) expect(out.text).toContain(`ASK-${i};`);
      expect(out.text).toContain('THE SUMMARY');
      expect(out.text).not.toContain('WORK-0;');
    });

    it('names no summary where there is none', async () => {
      const out = await renderCarriedContext([...work(200), user('ASK;'), asst('answered')], { ...plain, compacted: false, missing: {} }, 5_000);
      expect(out.text).toContain('ASK;');
      expect(out.text).not.toMatch(/summary/i);
      expect(out.partial).toBe(true);
    });

    it('nor when the session says it was compacted and the summary is not there', async () => {
      const boundary: SessionHistoryMessage = { role: 'system', text: 'Context compacted', systemVariant: 'compact', timestamp: at };
      for (const budget of [5_000, 100_000]) {
        const out = await renderCarriedContext([boundary, ...Array.from({ length: 40 }, (_, i) => [user(`ASK-${i};`), asst('answered '.repeat(60))]).flat()], plain, budget);
        expect(out.text.split('\n\n')[0]).not.toMatch(/summary/i);
        expect(out.text).not.toContain('The summary below');
        expect(/every turn/.test(out.text)).toBe(!out.partial);
      }
    });

    it('a summary cut to fit', async () => {
      const out = await renderCarriedContext([...summary('long '.repeat(20_000)), user('ASK;'), asst('answered')], plain, 5_000);
      expect(out.partial).toBe(true);
      expect(out.text).not.toContain('Below is everything');
    });

    it('text an earlier move cut in the middle of a turn', async () => {
      const carried = `It moved.\n\n${Array.from({ length: 12 }, (_, i) => `### Assistant\nCARRIED-${i}; ${'step '.repeat(200)}`).join('\n\n')}`;
      const out = await renderCarriedContext([carriedIn(carried, 'go on'), asst('ok')], { ...plain, compacted: false }, 3_000);
      expect(out.text).not.toContain('CARRIED-0;');
      expect(out.partial).toBe(true);
      expect(out.text).not.toContain('Below is everything');
    });
  });

  it('the words after a carried context are the user\'s, not the end of the last answer in it', async () => {
    const out = await renderCarriedContext([carriedIn('It moved.\n\n### User\nold\n\n### Assistant\nold answer', 'go on'), asst('new answer')], meta, 100_000);
    expect(out.text).toContain('### Context (not typed by the user)\nIt moved.\n\n### User\nold\n\n### Assistant\nold answer\n\n### User\ngo on\n\n### Assistant\nnew answer');
    expect(out.carriedTurns).toBe(2);
  });

  describe('says only what is true of what it holds', () => {
    const turns = [user('fix the parser'), asst('done')];
    const WHOLE = /from the very start|full transcript|whole transcript|Below is everything/i;

    it('a context read to its start and a file of every session', async () => {
      const out = await renderCarriedContext(turns, { ...meta, compacted: false }, 100_000);
      expect(out.text).toContain('Below is everything the earlier session had in its context, every turn');
      expect(out.text).toContain('The full transcript, from the very start, is at /x/transcript.md');
      expect(out.partial).toBeUndefined();
    });

    it('a context whose start could not be read', async () => {
      const out = await renderCarriedContext(turns, {
        ...meta, compacted: false, missing: { skippedBytes: 1_560_000_000, totalBytes: 1_600_000_000 },
        transcriptGaps: ['the oldest 1.4 GB of 1.6 GB were left out; the whole of it is at /old/s.jsonl (on this Mac)'],
      }, 100_000);
      expect(out.text).not.toMatch(WHOLE);
      expect(out.text).toContain('its oldest 1.6 GB of 1.6 GB were not read');
      expect(out.text).toContain('It is not the whole record: the oldest 1.4 GB of 1.6 GB were left out; the whole of it is at /old/s.jsonl (on this Mac).');
      expect(out.text).toContain('[What came before this could not be read]');
      expect(out.partial).toBe(true);
    });

    it('a move that continues the old transcript names a file with gaps as one', () => {
      const move = { fromHost: 'a', toHost: 'b', cwd: '/w', work: [], steps: [] };
      expect(renderResumedMoveContext(turns, move, { transcriptPath: '/x/t.md' }).text).toMatch(/from the very start/);
      expect(renderResumedMoveContext(turns, move, { transcriptPath: '/x/t.md', transcriptGaps: ['nothing could be read'] }).text).not.toMatch(WHOLE);
    });

    it('an earlier switch\'s claim is not repeated', async () => {
      const older = 'This task moved. The full transcript, from the very start, is at /gone/transcript.md; read it (newest part first) when you need something older. Paths are old.\n\n### User\nold';
      const out = await renderCarriedContext([carriedIn(older, 'go on')], { ...meta, transcriptGaps: ['nothing could be read'] }, 100_000);
      expect(out.text).not.toMatch(/from the very start/);
      expect(out.text).toContain('This task moved. Paths are old.');
    });

    it('only transcript-pointer.ts words the claim: every text naming the file says it through the one sentence', () => {
      const files = ['src/core/sessions', 'src/core/transfer'].flatMap((dir) => fs.readdirSync(dir).filter((f) => f.endsWith('.ts')).map((f) => `${dir}/${f}`));
      const claims = files.filter((f) => f !== 'src/core/sessions/transcript-pointer.ts')
        .filter((f) => /`[^`\n]*(?<!Not the )(?:full|whole|entire|complete) (?:transcript|conversation|record)[^`\n]*\$\{[^`\n]*`/i.test(fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')));
      expect(claims, 'say it through transcriptPointer(path, gaps), which knows whether the file is whole').toEqual([]);
    });
  });
});

describe('the window a switch fills', () => {
  const session = (o: Record<string, unknown>) => ({ claudeSessionId: 'w', engine: 'claude', host: 'devbox', cliModel: 'opus', lastActiveAt: at, ...o }) as never;

  it('is the one a session of that model on that host reported, another task\'s when this task never ran there', async () => {
    const all = [
      session({ modelMaxWindow: 1_000_000, autoCompactAt: 400_000 }),
      session({ modelMaxWindow: 200_000, lastActiveAt: '2026-10-01T00:00:00.000Z' }),
      session({ host: 'otherbox', modelMaxWindow: 300_000, lastActiveAt: '2026-12-01T00:00:00.000Z' }),
    ];
    vi.spyOn(await import('../../src/core/session-tracker.js'), 'sessionRowsWhere').mockImplementation(async (keep) => all.filter(keep));
    // Its family's name alone reads as 200K.
    expect(await targetWindowTokens('claude', 'opus', 'newbox', [])).toBe(200_000);
    expect(await targetWindowTokens('claude', 'opus', 'devbox', [])).toBe(400_000);
    expect(await targetWindowTokens('claude', 'opus', 'devbox', [session({ modelMaxWindow: 500_000 })]), 'the task\'s own reading comes first').toBe(500_000);
  });
});
