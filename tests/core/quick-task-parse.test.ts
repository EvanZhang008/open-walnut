import { beforeEach, describe, expect, it, vi } from 'vitest';

const sendMessageMock = vi.fn();
const config = { agent: { main_provider: 'bedrock', fast_model: undefined as string | undefined } };
vi.mock('../../src/model/model.js', () => ({
  sendMessage: (...args: unknown[]) => sendMessageMock(...args),
}));
vi.mock('../../src/core/config-manager.js', () => ({
  getConfig: async () => config,
}));

import { parseQuickTask, type QuickTaskParse } from '../../src/core/quick-task-parse.js';
import { DISPLAY_RETIRED_PIN_TIERS, OFFERED_PIN_TIER_POLICY, PIN_TIER_NONE_GUIDANCE, PIN_TIER_POLICY } from '../../src/core/types.js';

function textResult(text: string) {
  return { content: [{ type: 'text', text }], stopReason: 'end_turn' };
}

function parseOnly(parse: QuickTaskParse) {
  return expect.objectContaining({ parse, parseMs: expect.any(Number) });
}

function lastCall() {
  return sendMessageMock.mock.calls.at(-1)![0] as {
    system: string;
    messages: Array<{ role: string; content: string }>;
    config: { maxTokens: number; model?: string };
  };
}

describe('parseQuickTask', () => {
  beforeEach(() => {
    sendMessageMock.mockReset();
    config.agent.fast_model = undefined;
  });

  it('returns every valid parsed field in an envelope', async () => {
    sendMessageMock.mockResolvedValue(textResult(
      '{"title":"Paint my shed","due_date":"2026-07-15T10:00:00","pinTier":"focus","priority":"important"}',
    ));

    const result = await parseQuickTask('paint my shed tomorrow at 10am pinned focus important');
    expect(result).toEqual(parseOnly({
      title: 'Paint my shed',
      due_date: '2026-07-15T10:00:00',
      pinTier: 'focus',
      priority: 'important',
    }));
    expect(result.model).toContain('haiku');
  });

  it('parses JSON wrapped in markdown fences', async () => {
    sendMessageMock.mockResolvedValue(textResult(
      '```json\n{"title":"Paint my shed","priority":"important"}\n```',
    ));
    await expect(parseQuickTask('paint my shed important')).resolves.toEqual(
      parseOnly({ title: 'Paint my shed', priority: 'important' }),
    );
  });

  it('falls back to the original text for garbage model output', async () => {
    sendMessageMock.mockResolvedValue(textResult('not valid JSON'));
    await expect(parseQuickTask('Schedule shed repaint')).resolves.toEqual(
      parseOnly({ title: 'Schedule shed repaint' }),
    );
  });

  it('falls back without rejecting when the model throws', async () => {
    sendMessageMock.mockRejectedValue(new Error('model unavailable'));
    await expect(parseQuickTask('Prepare seed list')).resolves.toEqual(
      parseOnly({ title: 'Prepare seed list' }),
    );
  });

  it('drops invalid enum and due date values while keeping the title', async () => {
    sendMessageMock.mockResolvedValue(textResult(
      '{"title":"Plan website","due_date":"next week","pinTier":"top","priority":"high"}',
    ));
    await expect(parseQuickTask('plan website')).resolves.toEqual(
      parseOnly({ title: 'Plan website' }),
    );
  });

  it('rejects impossible calendar dates and non-local datetime forms', async () => {
    for (const dueDate of [
      '2026-02-31',
      '2026-07-15T25:00:00',
      '2026-07-15T10:00:00Z',
      '2026-07-15T10:00:00-07:00',
    ]) {
      sendMessageMock.mockResolvedValueOnce(textResult(
        JSON.stringify({ title: 'Plan website', due_date: dueDate }),
      ));
      await expect(parseQuickTask('plan website')).resolves.toEqual(
        parseOnly({ title: 'Plan website' }),
      );
    }
  });

  it('accepts valid local date and local datetime forms', async () => {
    sendMessageMock.mockResolvedValueOnce(textResult(
      '{"title":"Plan website","due_date":"2026-07-15"}',
    ));
    await expect(parseQuickTask('plan website')).resolves.toEqual(
      parseOnly({ title: 'Plan website', due_date: '2026-07-15' }),
    );

    sendMessageMock.mockResolvedValueOnce(textResult(
      '{"title":"Plan website","due_date":"2026-07-15T10:30:00"}',
    ));
    await expect(parseQuickTask('plan website')).resolves.toEqual(
      parseOnly({ title: 'Plan website', due_date: '2026-07-15T10:30:00' }),
    );
  });

  it('passes start_date through the same validation as due_date', async () => {
    sendMessageMock.mockResolvedValueOnce(textResult(
      '{"title":"Call Alice","start_date":"2026-07-17"}',
    ));
    await expect(parseQuickTask('call alice friday')).resolves.toEqual(
      parseOnly({ title: 'Call Alice', start_date: '2026-07-17' }),
    );

    // Both fields can coexist (start defers, due deadlines).
    sendMessageMock.mockResolvedValueOnce(textResult(
      '{"title":"File report","start_date":"2026-07-16T09:00:00","due_date":"2026-07-18"}',
    ));
    await expect(parseQuickTask('file report, start wed morning, due friday')).resolves.toEqual(
      parseOnly({ title: 'File report', start_date: '2026-07-16T09:00:00', due_date: '2026-07-18' }),
    );

    // Invalid start_date is dropped, not passed through.
    sendMessageMock.mockResolvedValueOnce(textResult(
      '{"title":"Call Alice","start_date":"next friday"}',
    ));
    await expect(parseQuickTask('call alice friday')).resolves.toEqual(
      parseOnly({ title: 'Call Alice' }),
    );
  });

  it('returns empty input without calling the model', async () => {
    const noLegs = { classify: 'skipped', dates: 'skipped' };
    await expect(parseQuickTask('')).resolves.toEqual({ parse: { title: '' }, parseMs: 0, legs: noLegs });
    await expect(parseQuickTask('   ')).resolves.toEqual({ parse: { title: '   ' }, parseMs: 0, legs: noLegs });
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it('round-trips a known project with canonical casing', async () => {
    sendMessageMock.mockResolvedValue(textResult('{"title":"Buy groceries","project":"errands"}'));
    const result = await parseQuickTask('buy groceries', {
      knownProjects: ['Errands', 'Website'],
    });
    expect(result.parse).toEqual({ title: 'Buy groceries', project: 'Errands' });
  });

  it('drops an unknown project name when project_is_new is not set', async () => {
    sendMessageMock.mockResolvedValue(textResult('{"title":"Buy groceries","project":"Groceries"}'));
    const result = await parseQuickTask('buy groceries', { knownProjects: ['Errands'] });
    expect(result.parse).toEqual({ title: 'Buy groceries' });
  });

  it('drops a project name when knownProjects is omitted and no new-project claim is made', async () => {
    sendMessageMock.mockResolvedValue(textResult('{"title":"Buy groceries","project":"Errands"}'));
    const result = await parseQuickTask('buy groceries');
    expect(result.parse).toEqual({ title: 'Buy groceries' });
  });

  it('accepts a NEW project name only through the explicit project_is_new escape hatch', async () => {
    sendMessageMock.mockResolvedValue(textResult(
      '{"title":"Order rye for Bakery stall","project":"Bakery Stall","project_is_new":true}',
    ));
    const result = await parseQuickTask('start planning the bakery stall, order rye', {
      knownProjects: ['Errands'],
    });
    expect(result.parse).toEqual({
      title: 'Order rye for Bakery stall',
      project: 'Bakery Stall',
      project_is_new: true,
    });
  });

  it('prefers the existing project when project_is_new is set on a name that already exists', async () => {
    sendMessageMock.mockResolvedValue(textResult(
      '{"title":"Buy milk","project":"errands","project_is_new":true}',
    ));
    const result = await parseQuickTask('buy milk', { knownProjects: ['Errands'] });
    expect(result.parse).toEqual({ title: 'Buy milk', project: 'Errands' });
  });

  it('rejects unusable new project names (path chars, over-long, literal Inbox)', async () => {
    for (const project of ['Work/Errands', 'Inbox', 'x'.repeat(41)]) {
      sendMessageMock.mockResolvedValueOnce(textResult(
        JSON.stringify({ title: 'Buy groceries', project, project_is_new: true }),
      ));
      const result = await parseQuickTask('buy groceries');
      expect(result.parse).toEqual({ title: 'Buy groceries' });
    }
  });

  it('places a non-empty project digest before the Note block', async () => {
    sendMessageMock.mockResolvedValue(textResult('{"title":"Buy groceries"}'));
    await parseQuickTask('buy groceries', { projectDigest: '- Errands (2 open tasks): "Empty returns box"' });
    const content = lastCall().messages[0].content;
    expect(content).toContain('Your projects (name, open task count, summary, recent task titles):');
    expect(content.indexOf('- Errands')).toBeLessThan(content.indexOf('Note:\n'));
  });

  it('omits the digest header when projectDigest is empty', async () => {
    sendMessageMock.mockResolvedValue(textResult('{"title":"Buy groceries"}'));
    await parseQuickTask('buy groceries', { projectDigest: '  ' });
    expect(lastCall().messages[0].content).not.toContain('Your projects');
  });

  // Small models can get weekday arithmetic wrong (for example, resolving
  // "monday" to a Tuesday), so the prompt carries a resolved weekday→date lookup table.
  it('injects an upcoming-weekday lookup table with correct dates', async () => {
    sendMessageMock.mockResolvedValue(textResult('{"title":"Remind Bob"}'));
    // 2026-08-09 is a Sunday in America/Los_Angeles.
    const now = new Date('2026-08-09T14:00:00-07:00');
    await parseQuickTask('monday remind bob', { now, timeZone: 'America/Los_Angeles' });
    const content = lastCall().messages[0].content;
    expect(content).toContain('Upcoming days');
    expect(content).toContain('Monday=2026-08-10');
    expect(content).toContain('Sunday=2026-08-16');
    expect(lastCall().system).toContain('COPY the date from the "Upcoming days" table');
  });

  // A range needs width. Haiku sometimes echoes end === start on a single
  // point-in-time note ("team dinner friday 6pm"), which would persist a
  // zero-length calendar block the user has to clear by hand.
  it('drops an end_date at or before the start_date', async () => {
    sendMessageMock.mockResolvedValueOnce(textResult(
      '{"title":"Team dinner","start_date":"2026-07-17T18:00:00","end_date":"2026-07-17T18:00:00"}',
    ));
    const { parse } = await parseQuickTask('team dinner friday 6pm');
    expect(parse.start_date).toBe('2026-07-17T18:00:00');
    expect(parse.end_date).toBeUndefined();

    // An end BEFORE the start is equally unusable.
    sendMessageMock.mockResolvedValueOnce(textResult(
      '{"title":"Workshop","start_date":"2026-07-17T14:00:00","end_date":"2026-07-17T13:00:00"}',
    ));
    expect((await parseQuickTask('workshop friday')).parse.end_date).toBeUndefined();

    // A real range still survives.
    sendMessageMock.mockResolvedValueOnce(textResult(
      '{"title":"Workshop","start_date":"2026-07-17T14:00:00","end_date":"2026-07-17T16:00:00"}',
    ));
    expect((await parseQuickTask('workshop 2-4pm')).parse.end_date).toBe('2026-07-17T16:00:00');
  });

  it('keeps the date the model wrote, whatever weekday the note names', async () => {
    // 2026-08-09 is a Sunday; the 14th is a Friday.
    sendMessageMock.mockResolvedValue(textResult('{"title":"water the ferns","start_date":"2026-08-14"}'));
    const { parse } = await parseQuickTask('water the ferns on the 14th, not monday', { now: new Date('2026-08-09T14:00:00-07:00'), timeZone: 'America/Los_Angeles' });
    expect(parse.start_date).toBe('2026-08-14');
  });

  it('tells the model that no project means Inbox and that new projects are opt-in', async () => {
    sendMessageMock.mockResolvedValue(textResult('{"title":"Water beds"}'));
    await parseQuickTask('water beds');
    const system = lastCall().system;
    expect(system).toContain('lands in Inbox');
    expect(system).toContain('project_is_new');
  });

  it('uses the configured fast_model override', async () => {
    config.agent.fast_model = 'custom-fast-model';
    sendMessageMock.mockResolvedValue(textResult('{"title":"Water beds"}'));
    const result = await parseQuickTask('water beds');
    expect(lastCall().config.model).toBe('custom-fast-model');
    expect(result.model).toBe('custom-fast-model');
  });

  it('lets modelOverride win over config and the provider catalog', async () => {
    config.agent.fast_model = 'custom-fast-model';
    sendMessageMock.mockResolvedValue(textResult('{"title":"Water beds"}'));
    const result = await parseQuickTask('water beds', { modelOverride: 'request-fast-model' });
    expect(lastCall().config.model).toBe('request-fast-model');
    expect(result.model).toBe('request-fast-model');
  });

  // The pinTier rule is RENDERED from OFFERED_PIN_TIER_POLICY so the prompt and the
  // picker tooltips can't drift. Assert the wiring (every offered tier's guidance
  // reaches the prompt), not the prose — editing a guidance line is allowed.
  it('builds the pinTier rule from the shared tier policy', async () => {
    sendMessageMock.mockResolvedValue(textResult('{"title":"Water beds"}'));
    await parseQuickTask('water beds');
    const system = lastCall().system;
    expect(OFFERED_PIN_TIER_POLICY.map((entry) => entry.tier)).toEqual(['focus', 'satellite']);
    for (const entry of OFFERED_PIN_TIER_POLICY) {
      expect(system).toContain(`· ${entry.tier} — ${entry.guidance}`);
    }
    // "leave it unpinned" is a real answer and must be spelled out, otherwise
    // the model pins everything it is asked about.
    expect(system).toContain(PIN_TIER_NONE_GUIDANCE);
    // The old rule only fired on a literal "pin"/"focus" in the note, so
    // "urgent: fix the login bug" came back unpinned. Judging the WORK is the fix.
    expect(system).toContain('Judge it from the work itself');
  });

  // The Parked tier (retired 2026-11-11, leaving the focus tiers and satellite) is never
  // recommended: someday or blocked work is left unpinned. The policy and the wire keep it.
  it('never recommends the retired Parked tier, though the policy and the wire keep it', async () => {
    sendMessageMock.mockResolvedValue(textResult('{"title":"Water beds"}'));
    await parseQuickTask('water beds');
    const system = lastCall().system;
    expect(PIN_TIER_POLICY.map((entry) => entry.tier)).toContain('wait');
    for (const retired of DISPLAY_RETIRED_PIN_TIERS) {
      expect(system).not.toContain(`· ${retired} —`);
      expect(system).not.toMatch(new RegExp(`point at ${retired}\\b|${retired} is for|rather than ${retired}\\b`));
    }
    expect(system).not.toContain('Parked');
    // Someday and blocked work: omit the field.
    expect(system).toMatch(/someday\/later wording[^.]*mean OMIT the field/);
  });

  // Custom tiers: pinTier accepts a registered ct_* id verbatim, normalizes a
  // label match to the id, and the prompt advertises each custom tier.
  it('still accepts the legacy wait tier verbatim (an older prompt or model answer)', async () => {
    sendMessageMock.mockResolvedValue(textResult(
      '{"title":"Sort receipts","pinTier":"wait"}',
    ));
    const result = await parseQuickTask('sort receipts someday');
    expect(result.parse).toEqual({ title: 'Sort receipts', pinTier: 'wait' });
  });

  it('folds the retired backlog tier into wait, unless a custom tier wears that label', async () => {
    // The model may still echo the 2026-08 tier name from an old prompt or the
    // user's words; that is Parked now, not a dropped field.
    sendMessageMock.mockResolvedValue(textResult(
      '{"title":"Sort receipts","pinTier":"backlog"}',
    ));
    expect((await parseQuickTask('sort receipts someday')).parse)
      .toEqual({ title: 'Sort receipts', pinTier: 'wait' });
    // A user who made their own "Backlog" tier reaches it by label first.
    sendMessageMock.mockResolvedValue(textResult(
      '{"title":"Sort receipts","pinTier":"Backlog"}',
    ));
    expect((await parseQuickTask('sort receipts someday', { customTiers: [{ id: 'ct_bklg0001', label: 'Backlog' }] })).parse)
      .toEqual({ title: 'Sort receipts', pinTier: 'ct_bklg0001' });
  });

  it('accepts a custom tier id from options.customTiers', async () => {
    sendMessageMock.mockResolvedValue(textResult(
      '{"title":"Sort receipts","pinTier":"ct_k3x9q2ab"}',
    ));
    const result = await parseQuickTask('sort receipts into the icebox', {
      customTiers: [{ id: 'ct_k3x9q2ab', label: 'Icebox' }],
    });
    expect(result.parse).toEqual({ title: 'Sort receipts', pinTier: 'ct_k3x9q2ab' });
  });

  it('normalizes a custom tier label match to its id', async () => {
    sendMessageMock.mockResolvedValue(textResult(
      '{"title":"Sort receipts","pinTier":"icebox"}',
    ));
    const result = await parseQuickTask('sort receipts into the icebox', {
      customTiers: [{ id: 'ct_k3x9q2ab', label: 'Icebox' }],
    });
    expect(result.parse).toEqual({ title: 'Sort receipts', pinTier: 'ct_k3x9q2ab' });
  });

  it('drops an unregistered custom tier id', async () => {
    sendMessageMock.mockResolvedValue(textResult(
      '{"title":"Sort receipts","pinTier":"ct_unknown1"}',
    ));
    const result = await parseQuickTask('sort receipts', {
      customTiers: [{ id: 'ct_k3x9q2ab', label: 'Icebox' }],
    });
    expect(result.parse).toEqual({ title: 'Sort receipts' });
  });

  it('renders one prompt line per custom tier', async () => {
    sendMessageMock.mockResolvedValue(textResult('{"title":"Water beds"}'));
    await parseQuickTask('water beds', {
      customTiers: [{ id: 'ct_k3x9q2ab', label: 'Icebox' }],
    });
    expect(lastCall().system).toContain('· ct_k3x9q2ab — user-defined tier "Icebox"');
  });

  it('uses 320 max tokens and includes a weekday in the datetime line', async () => {
    sendMessageMock.mockResolvedValue(textResult('{"title":"Water beds"}'));
    await parseQuickTask('water beds tomorrow', {
      now: new Date('2026-07-23T21:00:00.000Z'),
      timeZone: 'America/Los_Angeles',
    });
    expect(lastCall().config.maxTokens).toBe(320);
    expect(lastCall().messages[0].content).toContain(
      'Current local datetime: 2026-07-23T14:00:00 (Thursday)',
    );
  });
});

// C53: every return names which legs answered, so the draft column can tell
// "Walnut changed its mind" from "a leg failed and answered with fewer fields".
// No classifier is configured in this file, so classify is always 'skipped'.
describe('parseQuickTask legs (LLM leg only)', () => {
  beforeEach(() => {
    sendMessageMock.mockReset();
    config.agent.fast_model = undefined;
  });

  it('LLM leg answers: dates ok, classify skipped', async () => {
    sendMessageMock.mockResolvedValue(textResult('{"title":"Water beds","due_date":"2026-07-24"}'));
    const result = await parseQuickTask('water beds friday');
    expect(result.legs).toEqual({ classify: 'skipped', dates: 'ok' });
    expect(result.parse).toEqual({ title: 'Water beds', due_date: '2026-07-24' });
  });

  it('LLM leg throws: dates failed, the parse still answers with the note', async () => {
    sendMessageMock.mockRejectedValue(new Error('model unavailable'));
    const result = await parseQuickTask('water beds friday');
    expect(result.legs).toEqual({ classify: 'skipped', dates: 'failed' });
    expect(result.parse).toEqual({ title: 'water beds friday' });
  });

  it('LLM leg times out: the abort lands in the catch and dates is failed', async () => {
    sendMessageMock.mockImplementation(({ signal }: { signal: AbortSignal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    }));
    const result = await parseQuickTask('water beds friday', { timeoutMs: 20 });
    expect(result.legs).toEqual({ classify: 'skipped', dates: 'failed' });
    expect(result.parse).toEqual({ title: 'water beds friday' });
  });

  it('unparseable model output counts as a failed leg, not as "no dates"', async () => {
    sendMessageMock.mockResolvedValue(textResult('not json at all'));
    const result = await parseQuickTask('water beds friday');
    expect(result.legs).toEqual({ classify: 'skipped', dates: 'failed' });
  });
});
