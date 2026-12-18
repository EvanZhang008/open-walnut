/**
 * A turn the model's safeguards refused moves the session to another model by itself (the first one, 2026-12-05).
 * 2026-11-11: one task got "API Error: Opus 5.5's safeguards flagged this message ... [reasoning_extraction]"
 * 19 times in 34 minutes and stayed stuck until the user typed /model; Sonnet 5.5 refused it too,
 * Fable answered.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants());

import { bus, EventNames } from '../../../src/core/event-bus.js';
import {
  modelFamilyOf, pickFallbackModel, resendNoteText, safeguardStopOfAcpStopReason, safeguardStopOfCliLine, safeguardStopOfResult,
  type ModelRow,
} from '../../../src/core/sessions/safeguard-stop.js';
import { startSafeguardSwitch, safeguardSwitchHolds, MAX_SWITCHES_PER_DAY, REFUSED_MEMORY_MS, type SafeguardSwitchDeps } from '../../../src/core/sessions/safeguard-switch.js';
import { FALLBACK_FAMILIES } from '../../../src/core/sessions/safeguard-stop.js';
import { SAFEGUARD_WORDS } from '../../../src/core/sessions/safeguard-words.js';
import { LETTER_LANGUAGES } from '../../../src/core/human-inbox/walnut-letters/languages.js';
import { DEFAULT_PRICING } from '../../../src/core/usage/pricing.js';
import { beginQuietTurn, resetQuietTurnsForTest } from '../../../src/core/sessions/quiet-turn.js';
import type { SessionRecord } from '../../../src/core/types.js';

/** The menu a Bedrock host serves (GET /api/v1/sessions/:id/model-options, 2026-11-11). */
const MENU: ModelRow[] = [
  { id: 'default', label: 'Default', resolvedModel: 'global.anthropic.claude-opus-5-5' },
  { id: 'sonnet', label: 'Sonnet 5.5', resolvedModel: 'global.anthropic.claude-sonnet-5-5' },
  { id: 'global.anthropic.claude-fable-5-2[1m]', label: 'Fable', resolvedModel: 'global.anthropic.claude-fable-5-2' },
  { id: 'opus', label: 'Opus 5.5', resolvedModel: 'global.anthropic.claude-opus-5-5' },
  { id: 'haiku', label: 'Haiku 5.5', resolvedModel: 'global.anthropic.claude-haiku-5-5' },
  { id: 'gpt-6-astra', label: 'GPT-6 Astra', resolvedModel: 'gpt-6-astra' },
];

describe('reading a refusal from what the engine marks', () => {
  it('the transcript and stream-json forms of Claude Code\'s refusal reply', () => {
    // Transcript (camelCase), as ~/.claude/projects holds it.
    expect(safeguardStopOfCliLine({
      isApiErrorMessage: true, error: 'invalid_request',
      message: { model: '<synthetic>', stop_reason: 'refusal', stop_details: { category: 'reasoning_extraction' } },
    })).toEqual({ category: 'reasoning_extraction' });
    // Stream-json (snake_case), as a daemon stream file holds it.
    expect(safeguardStopOfCliLine({
      is_api_error_message: true, error: 'invalid_request',
      message: { model: '<synthetic>', stop_reason: 'refusal', stop_details: { category: 'cyber' } },
    })).toEqual({ category: 'cyber' });
  });

  it('not another error reply, and not the model\'s own partial refusal the CLI continues past', () => {
    expect(safeguardStopOfCliLine({ isApiErrorMessage: true, error: 'invalid_request', message: { model: '<synthetic>', stop_reason: 'stop_sequence' } })).toBeNull();
    expect(safeguardStopOfCliLine({ message: { model: 'claude-opus-5-5', stop_reason: 'refusal' } })).toBeNull();
    expect(safeguardStopOfResult({ is_error: true, stop_reason: 'refusal' })).toEqual({});
    expect(safeguardStopOfResult({ is_error: false, stop_reason: 'refusal' })).toBeNull();
    expect(safeguardStopOfResult({ is_error: true, stop_reason: 'end_turn' })).toBeNull();
    expect(safeguardStopOfAcpStopReason('refusal')).toEqual({});
    expect(safeguardStopOfAcpStopReason('end_turn')).toBeNull();
  });
});

describe('the model a refused session moves to', () => {
  it('families from ids, aliases and labels, another maker\'s tiers too; `default` has none', () => {
    expect(modelFamilyOf('global.anthropic.claude-opus-5-5[1m]')).toBe('opus');
    expect(modelFamilyOf('claude-fable-5-2')).toBe('fable');
    expect(modelFamilyOf('sonnet')).toBe('sonnet');
    expect(modelFamilyOf('Haiku 5.5')).toBe('haiku');
    expect(modelFamilyOf('gpt-6-astra')).toBe('astra');
    expect(modelFamilyOf('gpt-6.2-sol')).toBe('sol');
    expect(modelFamilyOf('GPT-6.2 Sol')).toBe('sol');
    // The model a Claude Code turn names on the proxy's GPT route (the VP's transcript, 2026-12-01).
    expect(modelFamilyOf('converse/global.openai.gpt-6.1-sol')).toBe('sol');
    expect(modelFamilyOf('gpt-6-luna')).toBe('luna');
    expect(modelFamilyOf('default')).toBeNull();
  });

  it('Opus moves to Fable, Fable to Opus, Sonnet to Opus; never the current family or one tried', () => {
    expect(pickFallbackModel(MENU, { id: 'opus', family: 'opus' }, [])?.row.id).toBe('global.anthropic.claude-fable-5-2[1m]');
    expect(pickFallbackModel(MENU, { id: 'global.anthropic.claude-fable-5-2[1m]', family: 'fable' }, [])?.row.id).toBe('opus');
    expect(pickFallbackModel(MENU, { id: 'sonnet', family: 'sonnet' }, [])?.row.id).toBe('opus');
    expect(pickFallbackModel(MENU, { id: 'global.anthropic.claude-fable-5-2[1m]', family: 'fable' }, ['opus'])?.row.id).toBe('sonnet');
    // Every Claude family tried: another maker's model on the menu (MENU has GPT-6 Astra).
    expect(pickFallbackModel(MENU, { id: 'sonnet', family: 'sonnet' }, ['opus', 'fable'])?.row.id).toBe('gpt-6-astra');
    // Every family tried: no move (Haiku and Luna are never picked).
    expect(pickFallbackModel(MENU, { id: 'sonnet', family: 'sonnet' }, ['opus', 'fable', 'astra'])).toBeNull();
    expect(pickFallbackModel([...MENU, { id: 'gpt-6-luna', label: 'GPT-6 Luna' }], { id: 'sonnet', family: 'sonnet' }, ['opus', 'fable', 'astra'])).toBeNull();
    // Sol comes before Astra.
    expect(pickFallbackModel([...MENU, { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }], { id: 'sonnet', family: 'sonnet' }, ['opus', 'fable'])?.row.id).toBe('gpt-6.2-sol');
    // A 1M session keeps a 1M row where the family has one.
    const wide: ModelRow[] = [{ id: 'opus', resolvedModel: 'claude-opus-5-5' }, { id: 'opus[1m]', resolvedModel: 'claude-opus-5-5' }];
    expect(pickFallbackModel(wide, { id: 'sonnet[1m]', family: 'sonnet' }, [])?.row.id).toBe('opus[1m]');
    expect(pickFallbackModel(wide, { id: 'sonnet', family: 'sonnet' }, [])?.row.id).toBe('opus');
  });

  it('the note names both models and hands back every message word for word, the latest kept first', () => {
    const text = resendNoteText('Opus 5.5', 'Fable', 2, 'reasoning_extraction', [
      { text: 'first ask', sentBy: 'person', at: '2026-11-11T06:02:00Z' },
      { text: 'second ask', sentBy: 'agent', at: '2026-11-11T06:03:00Z' },
    ]);
    expect(text).toContain('from Opus 5.5 to Fable');
    expect(text).toContain('[reasoning_extraction]');
    expect(text.indexOf('first ask')).toBeLessThan(text.indexOf('second ask'));
    expect(text).toContain('from the user');
    expect(resendNoteText('Opus 5.5', 'Fable', 2, undefined, [])).toContain('carry on');
  });
});

/** A person's line whose Walnut notice is longer than a kept row (2026-12-18 review: the cut came before the split). */
const LONG_NOTICE = `<walnut-message kind="notification" from="Walnut" note="automated Walnut status notice">\n${'The roses were pruned. '.repeat(9_000)}\n</walnut-message>`
const userItemsOf = (note: string) => [...note.matchAll(/--- Message \d+ of \d+, from the user, at [^\n]* ---\n([\s\S]*?)(?=\n\n--- Message|$)/g)].map((m) => m[1]!.trim())

// ── The switch itself ───────────────────────────────────────────────────────

const SID = 'sg-switch-session';
let stops: Array<() => void> = [];
afterEach(() => { for (const s of stops) s(); stops = []; resetQuietTurnsForTest(); });

const until = async (done: () => boolean, what: string) => {
  for (let i = 0; i < 300; i++) { if (done()) return; await new Promise((r) => setTimeout(r, 5)); }
  throw new Error(`timed out waiting for ${what}`);
};
const pause = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5)); };

function harness(opts: { reject?: string[]; fail?: boolean; taskOpen?: boolean; sendFails?: boolean; menu?: ModelRow[]; current?: string; lang?: 'en' | 'zh' } = {}) {
  let rec = { claudeSessionId: SID, taskId: 't-sg', process_status: 'idle', cliModel: opts.current ?? 'opus' } as SessionRecord;
  let current = opts.current ?? 'opus';
  const sends: Array<{ text: string; source: string; messageId?: string }> = [];
  const applied: string[] = [];
  const notes: Array<{ message: string; variant: string }> = [];
  const lead: string[] = [];
  const gaveUp: string[] = [];
  let now = Date.parse('2026-11-11T06:00:00Z');
  const deps: Partial<SafeguardSwitchDeps> = {
    now: () => now,
    getSession: async () => rec,
    saveSession: async (_id, updates) => { rec = { ...rec, ...updates }; },
    modelOptions: async () => ({ models: opts.menu ?? MENU, current }),
    applyModel: async (_id, id) => {
      applied.push(id);
      if (opts.fail) return { rejected: true, failed: true };
      if (opts.reject?.includes(id)) return { rejected: true };
      current = id;
      return { rejected: false };
    },
    send: async (_id, text, o) => { if (opts.sendFails) throw new Error('queue refused'); sends.push({ text, source: o.source, messageId: o.messageId }); },
    stopFence: async () => null,
    taskOpen: async () => opts.taskOpen ?? true,
    deleteQueued: async () => true,
    emitNote: (_s, _t, message, variant) => { notes.push({ message, variant }); },
    tellLead: async (_r, line) => { lead.push(line); },
    gaveUp: async (_r, words) => { gaveUp.push(words); },
    language: async () => opts.lang ?? 'en',
  };
  const handle = startSafeguardSwitch(deps);
  stops.push(handle.stop);
  let gen = 0;
  const queued = (id: string, text: string, sentBy: 'person' | 'agent' = 'person') => {
    bus.emit(EventNames.SESSION_MESSAGE_QUEUED, { sessionId: SID, messageId: id, message: text, rowText: text, sentBy, enqueuedAt: '2026-11-11T06:01:00Z' }, ['*'], { source: 'test' });
    bus.emit(EventNames.SESSION_MESSAGES_DELIVERED, { sessionId: SID, messageIds: [id] }, ['*'], { source: 'test' });
  };
  const refused = (model?: string) => bus.emit(EventNames.SESSION_RESULT, {
    sessionId: SID, taskId: 't-sg', turnGen: ++gen, result: "API Error: Opus 5.5's safeguards flagged this message", isError: true,
    safeguardStop: { category: 'reasoning_extraction', ...(model ? { model } : {}) },
  }, ['*'], { source: 'session-runner' });
  /** The session took the resend note (the queue's delivery of its row). */
  const tookNote = (i: number) => bus.emit(EventNames.SESSION_MESSAGES_DELIVERED, { sessionId: SID, messageIds: [sends[i]!.messageId] }, ['*'], { source: 'test' });
  const clean = (opts2: { noGen?: boolean } = {}) => bus.emit(EventNames.SESSION_RESULT, {
    sessionId: SID, taskId: 't-sg', ...(opts2.noGen ? {} : { turnGen: ++gen }), result: 'done', isError: false,
  }, ['*'], { source: 'session-runner' });
  /** An ACP or SDK refusal: no turn number on its result. */
  const refusedNoGen = () => bus.emit(EventNames.SESSION_RESULT, {
    sessionId: SID, taskId: 't-sg', result: 'refused', isError: false, stopReason: 'refusal', safeguardStop: {},
  }, ['*'], { source: 'session-runner' });
  return {
    handle, sends, applied, notes, lead, gaveUp, queued, refused, clean, tookNote, refusedNoGen,
    rec: () => rec, setNow: (ms: number) => { now = ms; }, gen: () => gen,
    /** The one-turn hold put the session back on its own model (model-restore.ts). */
    setCurrent: (id: string) => { current = id; },
  };
}

describe('the safeguard switch', () => {
  it('a person\'s line with a Walnut notice longer than a kept row: the resend hands on only his words as his', async () => {
    const h = harness();
    h.queued('m1', `order the compost\n\n${LONG_NOTICE}`);
    h.queued('m2', `${LONG_NOTICE}\n\nand the mulch`);
    h.refused();
    await until(() => h.sends.length === 1, 'the resend');
    expect(userItemsOf(h.sends[0]!.text)).toEqual(['order the compost', 'and the mulch']);
  });

  it('the first refusal moves Opus to Fable, resends the message, tells the lead once', async () => {
    const h = harness();
    h.queued('m1', 'Please fix the flag registry');
    h.refused();
    // Held from the moment the result is read, whatever the switch is doing.
    expect(safeguardSwitchHolds(SID, h.gen())).toBe(true);
    await until(() => h.sends.length === 1, 'the resend');
    expect(h.applied).toEqual(['global.anthropic.claude-fable-5-2[1m]']);
    expect(h.sends[0]!.source).toBe('safeguard-switch');
    expect(h.sends[0]!.text).toContain('from Opus 5.5 to Fable');
    expect(h.sends[0]!.text).toContain('Please fix the flag registry');
    await until(() => h.lead.length === 1, 'the lead line');
    expect(h.lead[0]).toContain('from Opus 5.5 to Fable');
    expect(h.notes.filter((n) => n.variant === 'info')).toHaveLength(1);
    expect(h.rec().safeguardSwitch).toMatchObject({ streak: 0, tried: ['opus', 'fable'], switches: [{ from: 'Opus 5.5', to: 'Fable', resent: 1 }] });
    // The refused result still reads held until the session's next result.
    expect(safeguardSwitchHolds(SID, h.gen())).toBe(true);
    h.clean();
    expect(safeguardSwitchHolds(SID)).toBe(false);
    expect(h.gaveUp).toEqual([]);
  });

  // 2026-12-05: a task's session was refused once, on a turn Walnut's own notes started; the switch
  // waited for a second refusal nobody sent, and the task sat on "waiting on its VP to retry".
  it('one refusal of a turn only Walnut\'s notes started, with no one writing again, still moves the session', async () => {
    const h = harness();
    h.queued('n1', 'Your task now stands in project "Walnut".', 'agent');
    h.refused('claude-opus-5-5');
    await until(() => h.sends.length === 1, 'the switch with no second message');
    expect(h.applied).toEqual(['global.anthropic.claude-fable-5-2[1m]']);
    expect(h.gaveUp).toEqual([]);
  });

  it('the new model refusing the resend itself moves on at once, and the words stay owed until a clean turn', async () => {
    const h = harness();
    h.queued('m1', 'Please fix the flag registry');
    h.refused();
    await until(() => h.sends.length === 1, 'first switch');
    h.tookNote(0);
    h.refused();
    await until(() => h.sends.length === 2, 'second switch on one refusal of the resend');
    expect(h.applied).toEqual(['global.anthropic.claude-fable-5-2[1m]', 'sonnet']);
    expect(h.sends[1]!.text).toContain('Please fix the flag registry');
    h.tookNote(1);
    h.clean();
    await pause();
    expect(h.rec().safeguardSwitch).toMatchObject({ streak: 0 });
    expect(h.rec().safeguardSwitch?.owed).toBeUndefined();
    expect(h.rec().safeguardSwitch?.tried).toBeUndefined();
  });

  it('a family that refused is never picked again, even when the menu named it current', async () => {
    const h = harness();
    // Both refusals came from Fable although the menu says Opus: Fable is tried, Opus is current.
    h.refused('global.anthropic.claude-fable-5-2');
    await until(() => h.sends.length === 1, 'the resend');
    expect(h.applied).toEqual(['sonnet']);
  });

  // 2026-12-01: a session set to GPT-6.2 Sol ran on Opus 5.5 all day (Claude Code's model fallback after
  // a 400); Opus refused it, and the switch "moved" it from GPT-6.2 Sol to Opus, the model that refused.
  it('a refusal by the model the CLI fell back to: that family is tried and the note names it', async () => {
    const h = harness({ current: 'gpt-6.2-sol', menu: [...MENU, { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', resolvedModel: 'gpt-6.2-sol' }] });
    h.refused('claude-opus-5-5');
    await until(() => h.sends.length === 1, 'the resend');
    expect(h.applied).toEqual(['global.anthropic.claude-fable-5-2[1m]']);
    expect(h.sends[0]!.text).toContain('from Opus 5.5 to Fable');
    expect(h.rec().safeguardSwitch?.switches?.at(-1)).toMatchObject({ from: 'Opus 5.5', to: 'Fable' });
  });

  it('a 1M session moves to a 1M row', async () => {
    const h = harness({ menu: [
      { id: 'opus', label: 'Opus 5.5', resolvedModel: 'claude-opus-5-5' },
      { id: 'opus[1m]', label: 'Opus 5.5 (1M)', resolvedModel: 'claude-opus-5-5[1m]' },
      { id: 'fable', label: 'Fable', resolvedModel: 'claude-fable-5-2' },
      { id: 'fable[1m]', label: 'Fable (1M)', resolvedModel: 'claude-fable-5-2[1m]' },
    ] });
    await h.handle.instance['deps'].saveSession(SID, { modelMaxWindow: 1_000_000 });
    h.refused();
    await until(() => h.sends.length === 1, 'the resend');
    expect(h.applied).toEqual(['fable[1m]']);
  });

  it('a session whose reported window is 200K moves to the plain row', async () => {
    const h = harness({ menu: [
      { id: 'opus', label: 'Opus 5.5', resolvedModel: 'claude-opus-5-5' },
      { id: 'fable', label: 'Fable', resolvedModel: 'claude-fable-5-2' },
      { id: 'fable[1m]', label: 'Fable (1M)', resolvedModel: 'claude-fable-5-2[1m]' },
    ] });
    await h.handle.instance['deps'].saveSession(SID, { modelMaxWindow: 200_000, contextTokens: 40_000 });
    h.refused();
    await until(() => h.sends.length === 1, 'the resend');
    expect(h.applied).toEqual(['fable']);
  });

  it('a switch a restart caught runs again with the words the record kept', async () => {
    const sends: string[] = [];
    const rec = {
      claudeSessionId: SID, taskId: 't-sg', process_status: 'idle', cliModel: 'opus',
      safeguardSwitch: { streak: 2, since: '2026-11-11T06:00:00Z', switchingAt: '2026-11-11T06:01:00Z', owed: [{ text: 'the owed ask', at: '2026-11-11T06:00:00Z', sentBy: 'person' }] },
    } as SessionRecord;
    let saved = rec;
    const again = startSafeguardSwitch({
      getSession: async () => saved, saveSession: async (_id, u) => { saved = { ...saved, ...u }; }, now: () => Date.parse('2026-11-11T06:10:00Z'),
      modelOptions: async () => ({ models: MENU, current: 'opus' }), applyModel: async () => ({ rejected: false }),
      send: async (_id, text) => { sends.push(text); }, stopFence: async () => null, taskOpen: async () => true,
      deleteQueued: async () => true, emitNote: () => {}, tellLead: async () => {}, gaveUp: async () => {},
    });
    stops.push(again.stop);
    again.instance.rerunDelayMs = 0;
    await again.instance.rebuild(async () => [rec]);
    await until(() => sends.length === 1, 'the rerun');
    expect(sends[0]).toContain('the owed ask');
    await until(() => !saved.safeguardSwitch?.switchingAt, 'the switch mark cleared');
  });

  it('a restart\'s rerun does nothing when the session worked again before it ran', async () => {
    const sends: string[] = [];
    const applied: string[] = [];
    const rec = {
      claudeSessionId: SID, taskId: 't-sg', process_status: 'idle', cliModel: 'opus',
      safeguardSwitch: { streak: 2, since: '2026-11-11T06:00:00Z', switchingAt: '2026-11-11T06:01:00Z' },
    } as SessionRecord;
    let saved = rec;
    const again = startSafeguardSwitch({
      getSession: async () => saved, saveSession: async (_id, u) => { saved = { ...saved, ...u }; }, now: () => Date.parse('2026-11-11T06:10:00Z'),
      modelOptions: async () => ({ models: MENU, current: 'opus' }), applyModel: async (_s, id) => { applied.push(id); return { rejected: false }; },
      send: async (_id, text) => { sends.push(text); }, stopFence: async () => null, taskOpen: async () => true,
      deleteQueued: async () => true, emitNote: () => {}, tellLead: async () => {}, gaveUp: async () => {},
    });
    stops.push(again.stop);
    again.instance.rerunDelayMs = 30;
    await again.instance.rebuild(async () => [rec]);
    bus.emit(EventNames.SESSION_RESULT, { sessionId: SID, taskId: 't-sg', result: 'done', isError: false }, ['*'], { source: 'session-runner' });
    await new Promise((r) => setTimeout(r, 120));
    expect(applied).toEqual([]);
    expect(sends).toEqual([]);
  });

  it('a switch that succeeded drops its restart mark in the same write', async () => {
    const h = harness();
    h.refused();
    await until(() => h.sends.length === 1, 'the resend');
    await h.handle.instance.settled(SID);
    expect(h.rec().safeguardSwitch?.switches).toHaveLength(1);
    expect(h.rec().safeguardSwitch?.switchingAt).toBeUndefined();
  });

  it('a switch stopped while the host applied the model puts the old model back and says nothing', async () => {
    const h = harness();
    const applied: string[] = [];
    let release: () => void = () => {};
    h.handle.instance['deps'].applyModel = async (_s: string, id: string) => {
      applied.push(id);
      if (applied.length === 1) await new Promise<void>((r) => { release = r; });
      return { rejected: false };
    };
    h.refused();
    await until(() => applied.length === 1, 'the apply');
    bus.emit(EventNames.SESSION_INTERRUPT, { sessionId: SID }, ['*'], { source: 'test' });
    release();
    await until(() => applied.length === 2, 'the old model back');
    expect(applied[1]).toBe('opus');
    await pause();
    expect(h.sends).toEqual([]);
    expect(h.notes.filter((n) => n.variant === 'info')).toEqual([]);
    expect(h.rec().cliModel).toBe('opus');
  });

  it('an engine with no turn numbers (ACP): the new model\'s answer ends the hold', async () => {
    const h = harness();
    h.refusedNoGen();
    expect(safeguardSwitchHolds(SID)).toBe(true);
    await until(() => h.lead.length === 1, 'the switch');
    expect(safeguardSwitchHolds(SID)).toBe(true);
    h.clean({ noGen: true });
    expect(safeguardSwitchHolds(SID)).toBe(false);
  });

  it('a host Walnut cannot reach blames no model: the error is the user\'s, and the next refusal tries again', async () => {
    const h = harness({ fail: true });
    h.refused();
    await until(() => h.gaveUp.length === 1, 'the hand-back');
    expect(h.applied).toEqual(['global.anthropic.claude-fable-5-2[1m]']);
    expect(h.rec().cliModel).toBe('opus');
    expect(h.rec().safeguardSwitch?.tried ?? []).not.toContain('fable');
    expect(safeguardSwitchHolds(SID, h.gen())).toBe(false);
    h.refused();
    await until(() => h.applied.length === 2, 'tried again');
  });

  it('a Stop after the switch, with its note still queued, lets the refused turn go', async () => {
    const h = harness();
    h.refused();
    await until(() => h.lead.length === 1, 'the switch');
    expect(safeguardSwitchHolds(SID)).toBe(true);
    bus.emit(EventNames.SESSION_INTERRUPT, { sessionId: SID }, ['*'], { source: 'test' });
    expect(safeguardSwitchHolds(SID)).toBe(false);
  });

  it('a clean turn ends the streak: what the switch tried and owed is gone', async () => {
    const h = harness();
    h.queued('m1', 'Please fix the flag registry');
    h.refused();
    await until(() => h.sends.length === 1, 'the switch');
    await h.handle.instance.settled(SID);
    expect(h.rec().safeguardSwitch?.tried).toEqual(['opus', 'fable']);
    h.tookNote(0);
    h.clean();
    await h.handle.instance.settled(SID);
    expect(h.rec().safeguardSwitch?.tried).toBeUndefined();
    expect(h.rec().safeguardSwitch?.owed).toBeUndefined();
    expect(h.rec().safeguardSwitch?.since).toBeUndefined();
  });

  it('each new refusal moves on to the next family; with none left the error is the user\'s', async () => {
    const h = harness();
    h.refused();
    await until(() => h.sends.length === 1, 'first switch');
    h.refused();
    await until(() => h.sends.length === 2, 'second switch');
    expect(h.applied).toEqual(['global.anthropic.claude-fable-5-2[1m]', 'sonnet']);
    h.refused();
    await until(() => h.sends.length === 3, 'third switch, to the other maker');
    expect(h.applied).toEqual(['global.anthropic.claude-fable-5-2[1m]', 'sonnet', 'gpt-6-astra']);
    h.refused();
    await until(() => h.gaveUp.length === 1, 'the give-up');
    expect(h.sends).toHaveLength(3);
    expect(h.gaveUp[0]).toContain('no other model');
    expect(h.notes.some((n) => n.variant === 'error')).toBe(true);
    // Given up: more refusals do not try again until the session works.
    h.refused();
    await pause();
    expect(h.gaveUp).toHaveLength(1);
  });

  it('a model the CLI refuses is skipped for the next family', async () => {
    const h = harness({ reject: ['global.anthropic.claude-fable-5-2[1m]'] });
    h.refused();
    await until(() => h.sends.length === 1, 'the resend');
    expect(h.applied).toEqual(['global.anthropic.claude-fable-5-2[1m]', 'sonnet']);
    expect(h.sends[0]!.text).toContain('to Sonnet 5.5');
  });

  it('nothing is switched for a completed task, and the held turn is not raised as an error', async () => {
    const h = harness({ taskOpen: false });
    h.refused();
    await pause();
    expect(h.applied).toEqual([]);
    expect(h.sends).toEqual([]);
    expect(h.gaveUp).toEqual([]);
    // Let go at once: nothing holds the refused turn any more.
    expect(safeguardSwitchHolds(SID, h.gen())).toBe(false);
  });

  it('a Stop during the switch sends nothing', async () => {
    const h = harness();
    h.refused();
    bus.emit(EventNames.SESSION_INTERRUPT, { sessionId: SID }, ['*'], { source: 'test' });
    await pause();
    expect(h.sends).toEqual([]);
  });

  it('a menu with no other family hands the error to the user at once', async () => {
    const h = harness({ menu: [{ id: 'opus', label: 'Opus 5.5', resolvedModel: 'claude-opus-5-5' }] });
    h.refused();
    await until(() => h.gaveUp.length === 1, 'the give-up');
    expect(h.applied).toEqual([]);
    // The error edge tells the lead; the give-up itself does not.
    expect(h.lead).toEqual([]);
    expect(safeguardSwitchHolds(SID, h.gen())).toBe(false);
  });

  it('every model the CLI refuses: the record keeps the model it had, and the error is the user\'s', async () => {
    const h = harness({ reject: ['global.anthropic.claude-fable-5-2[1m]', 'sonnet', 'gpt-6-astra'] });
    h.refused();
    await until(() => h.gaveUp.length === 1, 'the give-up');
    expect(h.applied).toEqual(['global.anthropic.claude-fable-5-2[1m]', 'sonnet', 'gpt-6-astra']);
    expect(h.rec().cliModel).toBe('opus');
    expect(h.sends).toEqual([]);
  });

  it('a quiet turn (Walnut\'s own compaction) does not count', async () => {
    const h = harness();
    beginQuietTurn(SID, 'idle-compact', 'idle-compact', Date.now());
    h.refused();
    await pause();
    expect(h.handle.instance.streakOf(SID)).toBe(0);
    expect(h.applied).toEqual([]);
  });

  it(`at most ${MAX_SWITCHES_PER_DAY} switches a day`, async () => {
    const h = harness();
    const at = '2026-11-11T05:00:00Z';
    await h.handle.instance['deps'].saveSession(SID, {
      safeguardSwitch: { streak: 0, switches: Array.from({ length: MAX_SWITCHES_PER_DAY }, () => ({ at, from: 'a', to: 'b', toId: 'b', resent: 0 })) },
    });
    h.refused();
    await until(() => h.gaveUp.length === 1, 'the give-up');
    expect(h.applied).toEqual([]);
  });

  // 2026-12-05: a refusal an older server counted (it waited for a second one) is moved after the restart.
  it('a refusal a restart caught before its switch: moved after the restart; not an old one, not mid-turn', async () => {
    const boot = (state: SessionRecord['safeguardSwitch'], status = 'idle') => {
      const rec = { claudeSessionId: SID, taskId: 't-sg', process_status: status, cliModel: 'opus', safeguardSwitch: state } as SessionRecord;
      let saved = rec;
      const sends: string[] = [];
      const again = startSafeguardSwitch({
        getSession: async () => saved, saveSession: async (_id, u) => { saved = { ...saved, ...u }; }, now: () => Date.parse('2026-11-11T06:10:00Z'),
        modelOptions: async () => ({ models: MENU, current: 'opus' }), applyModel: async () => ({ rejected: false }),
        send: async (_id, text) => { sends.push(text); }, stopFence: async () => null, taskOpen: async () => true,
        deleteQueued: async () => true, emitNote: () => {}, tellLead: async () => {}, gaveUp: async () => {}, language: async () => 'en',
      });
      again.instance.rerunDelayMs = 0;
      return { again, sends, rec }
    };
    const owed = [{ text: 'the refused ask', at: '2026-11-11T06:00:00Z', sentBy: 'person' as const }];
    // The 12-05 session read "error" after its refused turn.
    const fresh = boot({ streak: 1, since: '2026-11-11T06:00:00Z', owed }, 'error');
    await fresh.again.instance.rebuild(async () => [fresh.rec]);
    await until(() => fresh.sends.length === 1, 'the rerun of the pending refusal');
    expect(fresh.sends[0]).toContain('the refused ask');
    fresh.again.stop();
    for (const [state, status] of [
      [{ streak: 1, since: '2026-11-10T20:00:00Z', owed }, 'idle'], // older than REFUSED_MEMORY_MS
      [{ streak: 1, since: '2026-11-11T06:00:00Z', owed }, 'running'], // a turn runs: its own result decides
      [{ streak: 1, since: '2026-11-11T06:00:00Z', owed }, 'stopped'], // stopped on purpose
      [{ streak: 1, since: '2026-11-11T06:00:00Z', owed, rerunAt: '2026-11-11T06:05:00Z' }, 'idle'], // a restart ran it once
      [{ streak: 1, since: '2026-11-11T06:00:00Z', gaveUpAt: '2026-11-11T06:01:00Z', owed }, 'idle'],
      [{ streak: 1, since: '2026-11-11T06:00:00Z', owed, switches: [{ at: '2026-11-11T06:00:30Z', from: 'Opus 5.5', to: 'Fable', toId: 'fable', resent: 1 }] }, 'idle'],
    ] as const) {
      const b = boot(state as SessionRecord['safeguardSwitch'], status);
      await b.again.instance.rebuild(async () => [b.rec]);
      await pause();
      expect(b.sends, JSON.stringify(state)).toEqual([]);
      b.again.stop();
    }
  });

});

/** The menu of the Walnut VP's session on 2026-12-01 (GET /api/v1/sessions/:id/model-options). */
const VP_MENU: ModelRow[] = [
  { id: 'default', label: 'Default', resolvedModel: 'global.anthropic.claude-opus-5-5' },
  { id: 'sonnet', label: 'Sonnet 5.5', resolvedModel: 'global.anthropic.claude-sonnet-5-5' },
  { id: 'global.anthropic.claude-fable-5-2[1m]', label: 'Fable', resolvedModel: 'global.anthropic.claude-fable-5-2' },
  { id: 'opus', label: 'Opus 5.5', resolvedModel: 'global.anthropic.claude-opus-5-5' },
  { id: 'haiku', label: 'Haiku 5.5', resolvedModel: 'global.anthropic.claude-haiku-5-5' },
  { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', resolvedModel: 'gpt-6.2-astra' },
  { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', resolvedModel: 'gpt-6.2-sol' },
  { id: 'gpt-6-luna', label: 'GPT-6 Luna', resolvedModel: 'gpt-6-luna' },
];

describe('a refusal every Claude model shares (2026-12-01, the [cyber] flag)', () => {
  it('replays the VP session: Opus, Fable and Sonnet refuse, the words reach GPT-6.2 Sol', async () => {
    // The menu's row was GPT-6.2 Sol, but the turns ran on Opus (Claude Code's fallback).
    const h = harness({ menu: VP_MENU, current: 'gpt-6.2-sol' });
    h.queued('m1', 'rename it and fork');
    h.refused('claude-opus-5-5');
    await until(() => h.sends.length === 1, 'first switch');
    expect(h.applied).toEqual(['global.anthropic.claude-fable-5-2[1m]']);
    h.tookNote(0); h.refused('claude-fable-5-2');
    await until(() => h.sends.length === 2, 'second switch');
    h.tookNote(1); h.refused('claude-sonnet-5-5');
    await until(() => h.sends.length === 3, 'third switch');
    expect(h.applied).toEqual(['global.anthropic.claude-fable-5-2[1m]', 'sonnet', 'gpt-6.2-sol']);
    expect(h.sends[2]!.text).toContain('rename it and fork');
    expect(h.gaveUp).toEqual([]);
  });

  it('a family that refused lately is skipped, until REFUSED_MEMORY_MS passed', async () => {
    const h = harness({ menu: VP_MENU });
    h.refused('claude-opus-5-5');
    await until(() => h.sends.length === 1, 'first switch');
    h.tookNote(0); h.refused('claude-fable-5-2');
    await until(() => h.sends.length === 2, 'second switch');
    expect(h.applied).toEqual(['global.anthropic.claude-fable-5-2[1m]', 'sonnet']);
    h.tookNote(1); h.clean();
    await h.handle.instance.settled(SID);
    // The one-turn hold put it back on Opus; the same work comes back an hour later: Fable refused it lately.
    h.setCurrent('opus');
    h.setNow(Date.parse('2026-11-11T07:00:00Z'));
    h.refused('claude-opus-5-5');
    await until(() => h.sends.length === 3, 'the switch past the family that refused lately');
    expect(h.applied[2]).toBe('sonnet');
    h.tookNote(2); h.clean();
    await h.handle.instance.settled(SID);
    h.setCurrent('opus');
    h.setNow(Date.parse('2026-11-11T07:00:00Z') + REFUSED_MEMORY_MS + 60_000);
    h.refused('claude-opus-5-5');
    await until(() => h.sends.length === 4, 'the switch once the memory passed');
    expect(h.applied[3]).toBe('global.anthropic.claude-fable-5-2[1m]');
  });

  it('given up: the words go out once more after the next turn that works, and the user reads it in his language', async () => {
    const h = harness({ menu: [{ id: 'opus', label: 'Opus 5.5', resolvedModel: 'claude-opus-5-5' }], lang: 'zh' });
    h.queued('m1', 'go');
    h.refused('claude-opus-5-5');
    await until(() => h.gaveUp.length === 1, 'the give-up');
    const error = h.notes.find((n) => n.variant === 'error')!.message;
    expect(error).toContain('\u5b89\u5168\u68c0\u67e5'); // "safety check"
    expect(error).not.toContain('safeguards');
    // Another message works: the refused words go out again.
    h.queued('m2', 'status?');
    h.clean();
    await until(() => h.sends.length === 1, 'the carry');
    expect(h.sends[0]!.text).toContain('go');
    expect(h.notes.some((n) => n.variant === 'info' && n.message.includes('Walnut'))).toBe(true);
    // Refused again: given up again, and not carried a second time.
    h.tookNote(0); h.refused('claude-opus-5-5');
    await until(() => h.gaveUp.length === 2, 'the second give-up');
    h.clean();
    await pause();
    expect(h.sends).toHaveLength(1);
  });

  it('a new batch of refused words after an earlier carry is carried too', async () => {
    const h = harness({ menu: [{ id: 'opus', label: 'Opus 5.5', resolvedModel: 'claude-opus-5-5' }] });
    h.queued('m1', 'first ask');
    h.refused('claude-opus-5-5');
    await until(() => h.gaveUp.length === 1, 'the give-up');
    h.clean();
    await until(() => h.sends.length === 1, 'the carry');
    h.tookNote(0); h.refused('claude-opus-5-5');
    await until(() => h.gaveUp.length === 2, 'the second give-up');
    expect(h.notes.filter((n) => n.variant === 'error').pop()!.message).toContain('already sent these words again once');
    h.clean(); // a turn of its own works: the first batch is dropped
    await pause();
    expect(h.sends).toHaveLength(1);
    // Hours later, other words, refused again: they go out once more after the next turn that works.
    h.setNow(Date.parse('2026-11-11T12:00:00Z'));
    h.queued('m2', 'second ask');
    h.refused('claude-opus-5-5');
    await until(() => h.gaveUp.length === 3, 'the third give-up');
    h.clean();
    await until(() => h.sends.length === 2, 'the second carry');
    expect(h.sends[1]!.text).toContain('second ask');
  });

  it('a carry that could not be sent is tried again after the next turn that works', async () => {
    const h = harness({ menu: [{ id: 'opus', label: 'Opus 5.5', resolvedModel: 'claude-opus-5-5' }] });
    let fail = true;
    const send = h.handle.instance['deps'].send;
    h.handle.instance['deps'].send = async (...a: Parameters<typeof send>) => { if (fail) throw new Error('queue refused'); return send(...a); };
    h.queued('m1', 'the ask');
    h.refused('claude-opus-5-5');
    await until(() => h.gaveUp.length === 1, 'the give-up');
    h.clean();
    await pause();
    expect(h.sends).toHaveLength(0);
    fail = false;
    h.clean();
    await until(() => h.sends.length === 1, 'the second try');
    expect(h.sends[0]!.text).toContain('the ask');
  });

  it('a record a restart caught right after a switch (streak 0, tried kept) is cleared by the next clean turn', async () => {
    let saved = { claudeSessionId: SID, taskId: 't-sg', process_status: 'idle', cliModel: 'fable',
      safeguardSwitch: { streak: 0, tried: ['opus', 'fable', 'sonnet', 'sol', 'astra'] } } as SessionRecord;
    const again = startSafeguardSwitch({
      getSession: async () => saved, saveSession: async (_id, u) => { saved = { ...saved, ...u }; }, now: () => Date.parse('2026-11-11T06:10:00Z'),
      language: async () => 'en',
    });
    stops.push(again.stop);
    await again.instance.rebuild(async () => [saved]);
    bus.emit(EventNames.SESSION_RESULT, { sessionId: SID, taskId: 't-sg', turnGen: 1, result: 'done', isError: false }, ['*'], { source: 'session-runner' });
    await until(() => !saved.safeguardSwitch?.tried, 'tried cleared');
  });

  it('the switch line reads in the user\'s language', async () => {
    const h = harness({ lang: 'zh' });
    h.refused();
    await until(() => h.sends.length === 1, 'the switch');
    const info = h.notes.find((n) => n.variant === 'info')!.message;
    expect(info).toContain('\u6362\u5230 Fable'); // "switched to Fable"
    // The session itself still reads English.
    expect(h.sends[0]!.text).toContain('Walnut switched this session');
  });

  it('every phrase has every letter language', () => {
    for (const lang of LETTER_LANGUAGES) {
      const w = SAFEGUARD_WORDS[lang];
      expect(Object.keys(w).sort()).toEqual(Object.keys(SAFEGUARD_WORDS.en).sort());
      for (const [k, v] of Object.entries(w)) {
        const out = typeof v === 'function' ? (v as (...a: unknown[]) => string)('A', 'B', 2, 'cyber') : v;
        expect(out, `${lang}.${k}`).toBeTruthy();
      }
    }
  });
});

/**
 * Guard: every model Walnut knows (the pricing table) has a place in the fallback order or a reason
 * it is never picked. A new model family fails here until it is ranked or set aside, so a refusal
 * never again runs out of models while the session's menu still has one that would answer.
 */
describe('every known model family has a place in the fallback order', () => {
  const NEVER_PICKED: Record<string, string> = {
    haiku: 'the smallest Claude tier: too weak to carry a task',
    luna: 'the smallest GPT tier: too weak to carry a task',
  };
  /** Patterns with no family at all, by what they start with, each with why. */
  const NO_FAMILY: Array<[RegExp, string]> = [
    [/^claude-mythos-/, 'a research tier no session menu offers'],
    [/^gpt-5\./, 'the GPT generation before 6: its GPT-6 tiers rank instead'],
    [/^glm-/, 'Zhipu models, priced for direct API calls; no Claude Code session menu offers them'],
    [/^sonar/, 'Perplexity search models, not a coding model'],
    [/^jev$/, 'a decision model (System One), not a coding model'],
  ];
  it('each pricing pattern maps to a fallback family, a never-picked one, or is listed', () => {
    const unplaced = DEFAULT_PRICING.map((p) => p.pattern).filter((pattern) => {
      const fam = modelFamilyOf(pattern);
      if (!fam) return !NO_FAMILY.some(([re]) => re.test(pattern));
      return !(FALLBACK_FAMILIES as readonly string[]).includes(fam) && !(fam in NEVER_PICKED);
    });
    expect(unplaced, 'rank the family in FALLBACK_FAMILIES (safeguard-stop.ts) or list it here with why').toEqual([]);
  });
});
