/**
 * TurnSpeedMeter: pure arithmetic over a fake clock. Every `now` is an explicit
 * number so the expected windows can be read straight off the event list.
 *
 * A message's generation window runs from message_start to message_stop (or
 * from the first delta when message_start was not seen); the gap between one
 * message_stop and the next message_start is tool time and is excluded.
 */
import { describe, it, expect } from 'vitest';
import { TurnSpeedMeter, tokensPerSecond } from '../../../src/core/sessions/turn-speed.js';
import { computeCost } from '../../../src/core/usage/pricing.js';

const MODEL = 'claude-sonnet-5-5';

describe('TurnSpeedMeter', () => {
  describe('single message turn', () => {
    // Turn start 1000, message_start 1500, first delta 1800, message_stop 2800.
    function runSingleMessage(): TurnSpeedMeter {
      const m = new TurnSpeedMeter();
      m.startTurn(1000);
      m.messageStart(1500, MODEL, { input_tokens: 2, cache_read_input_tokens: 100 });
      m.delta(1800, 5);
      m.delta(2000, 10);
      m.delta(2400, 7);
      m.messageUsage({ output_tokens: 40 });
      m.messageStop(2800);
      return m;
    }

    it('live snapshot after message_stop measures ttft, generation, tokens and an estimated cost', () => {
      const m = runSingleMessage();
      const snap = m.snapshot(2850);
      expect(snap.startedAt).toBe(1000);
      // Turn start to first delta.
      expect(snap.ttftMs).toBe(800);
      // message_start to message_stop; the 500ms before message_start is not generation.
      expect(snap.generationMs).toBe(1300);
      expect(snap.outputTokens).toBe(40);
      expect(snap.messages).toBe(1);
      expect(snap.model).toBe(MODEL);
      expect(snap.inFlight).toBe(false);
      expect(snap.inFlightChars).toBe(0);
      expect(snap.inFlightMs).toBe(0);
      expect(snap.final).toBe(false);
      expect(snap.partial).toBeUndefined();
      expect(snap.costEstimated).toBe(true);
      expect(snap.costUsd).toBeGreaterThan(0);
      // message_start's input-side counts survive the message_delta merge.
      expect(snap.costUsd).toBeCloseTo(computeCost({
        model: MODEL,
        input_tokens: 2,
        output_tokens: 40,
        cache_read_input_tokens: 100,
      }), 12);
    });

    it('prices a message that wrote the cache: the 5m/1h split rides to the price (it is unpriced without it)', () => {
      const m = new TurnSpeedMeter();
      m.startTurn(1000);
      const usage = { input_tokens: 2, cache_creation_input_tokens: 25_219, cache_read_input_tokens: 10_877, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 25_219 } };
      m.messageStart(1100, 'claude-opus-5-5', usage as never);
      m.messageUsage({ ...usage, output_tokens: 112 } as never);
      m.messageStop(1500);
      const snap = m.snapshot(1600);
      expect(snap.costUsd).toBeCloseTo(computeCost({ model: 'claude-opus-5-5', input_tokens: 2, output_tokens: 112, cache_creation_input_tokens: 25_219, cache_read_input_tokens: 10_877, cache_creation: usage.cache_creation }), 12);
      expect(snap.costUsd).toBeGreaterThan(0);
    });

    it('finish adopts the CLI cost, duration and turn tokens, with no costEstimated flag', () => {
      const m = runSingleMessage();
      const final = m.finish(2900, { turnOutputTokens: 40, durationMs: 1900, costUsd: 0.5 });
      expect(final.final).toBe(true);
      expect(final.costUsd).toBe(0.5);
      expect(final.costEstimated).toBeUndefined();
      expect(final.durationMs).toBe(1900);
      expect(final.turnOutputTokens).toBe(40);
      expect(final.partial).toBeUndefined();
      expect(final.interrupted).toBeUndefined();
      expect(final.endedAt).toBe(2900);
      expect(final.ttftMs).toBe(800);
      expect(final.generationMs).toBe(1300);
      expect(final.outputTokens).toBe(40);
      expect(final.inFlight).toBe(false);
      expect(tokensPerSecond(final)).toBeCloseTo(40 / 1.3, 9);
    });
  });

  it('multi message turn includes each message time-to-first-delta but excludes the tool gap', () => {
    const m = new TurnSpeedMeter();
    m.startTurn(0);
    // Message 1: start 100, first delta 300, stop 1100 → window 1000 (200 before the delta included).
    m.messageStart(100, MODEL, { input_tokens: 10 });
    m.delta(300, 20);
    m.delta(800, 20);
    m.messageUsage({ output_tokens: 50 });
    m.messageStop(1100);
    // 5s of tool execution: 1100 → 6100, excluded.
    // Message 2: start 6100, first delta 6600, stop 7100 → window 1000 (500 before the delta included).
    m.messageStart(6100, MODEL, { input_tokens: 12 });
    m.delta(6600, 8);
    m.delta(6900, 8);
    m.messageUsage({ output_tokens: 30 });
    m.messageStop(7100);

    const snap = m.snapshot(7150);
    expect(snap.ttftMs).toBe(300);
    expect(snap.generationMs).toBe(2000);
    expect(snap.outputTokens).toBe(80);
    expect(snap.messages).toBe(2);
    expect(snap.partial).toBeUndefined();

    const final = m.finish(7200, { turnOutputTokens: 80, durationMs: 7200 });
    expect(final.generationMs).toBe(2000);
    expect(final.outputTokens).toBe(80);
    expect(final.partial).toBeUndefined();
    expect(tokensPerSecond(final)).toBe(40);
  });

  it('hidden thinking before the first visible delta counts in the window', () => {
    // Shape of the live measurement: 1,066 tokens, first visible delta 7.8s after
    // message_start, stop 12s after it. The visible-only window would read ~253 tok/s.
    const m = new TurnSpeedMeter();
    m.startTurn(0);
    m.messageStart(500, 'claude-opus-5-5', { input_tokens: 3 });
    m.delta(8300, 40);
    m.delta(10_000, 400);
    m.messageUsage({ output_tokens: 1066 });
    m.messageStop(12_500);

    const final = m.finish(12_600, { turnOutputTokens: 1066 });
    expect(final.ttftMs).toBe(8300);
    expect(final.generationMs).toBe(12_000);
    expect(tokensPerSecond(final)).toBeCloseTo(1066 / 12, 9);
    expect(tokensPerSecond(final)!).toBeLessThan(100);
  });

  it('a message with message_start and message_stop but no delta still contributes its window', () => {
    const m = new TurnSpeedMeter();
    m.startTurn(0);
    m.messageStart(100, MODEL, { input_tokens: 5 });
    m.messageUsage({ output_tokens: 15 });
    m.messageStop(600);

    const snap = m.snapshot(700);
    expect(snap.generationMs).toBe(500);
    expect(snap.outputTokens).toBe(15);
    expect(snap.messages).toBe(1);
    // No delta anywhere in the turn: nothing visible yet.
    expect(snap.ttftMs).toBeNull();
    expect(tokensPerSecond(snap)).toBe(30);
  });

  describe('live snapshot mid-message', () => {
    it('reports the open message as in flight with its chars and time since message_start', () => {
      const m = new TurnSpeedMeter();
      m.startTurn(0);
      m.messageStart(100, MODEL, { input_tokens: 5 });
      m.delta(200, 3);
      m.delta(400, 4);
      m.delta(700, 5);

      const snap = m.snapshot(1000);
      expect(snap.inFlight).toBe(true);
      expect(snap.inFlightChars).toBe(12);
      expect(snap.inFlightMs).toBe(900);
      expect(snap.outputTokens).toBe(0);
      expect(snap.generationMs).toBe(0);
      expect(snap.messages).toBe(0);
      expect(snap.ttftMs).toBe(200);
      // No finished message yet, so no cost estimate either.
      expect(snap.costUsd).toBeUndefined();
      expect(snap.costEstimated).toBeUndefined();
    });

    it('counts only finished messages in outputTokens while the next one streams', () => {
      const m = new TurnSpeedMeter();
      m.startTurn(0);
      m.messageStart(100, MODEL, { input_tokens: 5 });
      m.delta(200, 50);
      m.messageUsage({ output_tokens: 20 });
      m.messageStop(700); // window 600

      m.messageStart(2000, MODEL, { input_tokens: 5 });
      m.delta(2100, 6);
      m.delta(2300, 9);
      // message_delta arrived but message_stop did not: still not counted.
      m.messageUsage({ output_tokens: 99 });

      const snap = m.snapshot(2600);
      expect(snap.inFlight).toBe(true);
      expect(snap.inFlightChars).toBe(15);
      expect(snap.inFlightMs).toBe(600);
      expect(snap.outputTokens).toBe(20);
      expect(snap.generationMs).toBe(600);
      expect(snap.messages).toBe(1);
      expect(snap.costEstimated).toBe(true);
    });

    it('an open message with no delta yet counts in-flight time from message_start', () => {
      const m = new TurnSpeedMeter();
      m.startTurn(0);
      m.messageStart(100, MODEL, undefined);
      const snap = m.snapshot(900);
      expect(snap.inFlight).toBe(true);
      expect(snap.inFlightMs).toBe(800);
      expect(snap.inFlightChars).toBe(0);
      expect(snap.ttftMs).toBeNull();
    });

    it('inFlightMs is 0 when nothing is open', () => {
      const m = new TurnSpeedMeter();
      m.startTurn(0);
      expect(m.snapshot(5000).inFlightMs).toBe(0);
      m.messageStart(100, MODEL, undefined);
      m.messageUsage({ output_tokens: 1 });
      m.messageStop(300);
      expect(m.snapshot(5000).inFlightMs).toBe(0);
    });
  });

  it('a thinking first delta anchors ttft and its chars count the same as text', () => {
    const m = new TurnSpeedMeter();
    m.startTurn(0);
    m.messageStart(50, MODEL, { input_tokens: 1 });
    m.delta(400, 120); // thinking_delta
    m.delta(900, 30); // text_delta

    const live = m.snapshot(1000);
    expect(live.ttftMs).toBe(400);
    expect(live.inFlightChars).toBe(150);
    expect(live.inFlightMs).toBe(950);

    m.messageUsage({ output_tokens: 60 });
    m.messageStop(1400);
    const snap = m.snapshot(1500);
    expect(snap.ttftMs).toBe(400);
    expect(snap.generationMs).toBe(1350);
    expect(snap.outputTokens).toBe(60);
  });

  describe('interrupted mid-message', () => {
    it('closes the open window at finish time and marks the turn partial', () => {
      const m = new TurnSpeedMeter();
      m.startTurn(0);
      m.messageStart(100, MODEL, { input_tokens: 5 });
      m.delta(300, 10);
      m.delta(600, 10);

      const final = m.finish(1000, { interrupted: true });
      expect(final.final).toBe(true);
      expect(final.generationMs).toBe(900);
      expect(final.outputTokens).toBe(0);
      expect(final.messages).toBe(1);
      expect(final.partial).toBe(true);
      expect(final.interrupted).toBe(true);
      expect(final.inFlight).toBe(false);
      expect(final.inFlightChars).toBe(0);
      expect(final.inFlightMs).toBe(0);
      expect(final.endedAt).toBe(1000);
      expect(tokensPerSecond(final)).toBeNull();
      // The 20 characters it did stream survive as an estimate (÷4), and the
      // live cost estimate prices those tokens rather than zero output.
      expect(final.estimatedTokens).toBe(5);
      expect(final.costUsd).toBeCloseTo(computeCost({
        model: MODEL, input_tokens: 5, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0,
      }), 10);
      expect(final.costEstimated).toBe(true);
    });

    it('a counted turn has no estimatedTokens field at all', () => {
      const m = new TurnSpeedMeter();
      m.startTurn(0);
      m.messageStart(100, MODEL, { input_tokens: 5 });
      m.delta(200, 40);
      m.messageUsage({ output_tokens: 30 });
      m.messageStop(700);
      expect(m.snapshot(800)).not.toHaveProperty('estimatedTokens');
      expect(m.finish(900, { turnOutputTokens: 30 })).not.toHaveProperty('estimatedTokens');
    });

    it('keeps tokens of finished messages and excludes the token-less open one', () => {
      const m = new TurnSpeedMeter();
      m.startTurn(0);
      m.messageStart(100, MODEL, { input_tokens: 5 });
      m.delta(200, 40);
      m.messageUsage({ output_tokens: 30 });
      m.messageStop(700); // window 600
      m.messageStart(3000, MODEL, { input_tokens: 5 });
      m.delta(3200, 10); // open window 3000 → 3600 at finish

      const final = m.finish(3600, { interrupted: true, turnOutputTokens: 45 });
      expect(final.generationMs).toBe(1200);
      expect(final.outputTokens).toBe(30);
      expect(final.messages).toBe(2);
      expect(final.turnOutputTokens).toBe(45);
      expect(final.partial).toBe(true);
      expect(final.interrupted).toBe(true);
      // Only the token-less message contributes an estimate (10 chars → 3).
      expect(final.estimatedTokens).toBe(3);
    });
  });

  it('attach mid-turn (no startTurn) has no ttft, is partial, and still counts', () => {
    const m = new TurnSpeedMeter();
    m.messageStart(500, MODEL, { input_tokens: 3 });
    expect(m.active).toBe(true);
    m.delta(700, 5);
    m.messageUsage({ output_tokens: 10 });
    m.messageStop(1000);

    const snap = m.snapshot(1100);
    expect(snap.startedAt).toBeUndefined();
    expect(snap.ttftMs).toBeNull();
    expect(snap.partial).toBe(true);
    expect(snap.outputTokens).toBe(10);
    expect(snap.generationMs).toBe(500);
    expect(snap.messages).toBe(1);

    const final = m.finish(1100, { turnOutputTokens: 10 });
    expect(final.ttftMs).toBeNull();
    expect(final.partial).toBe(true);
    expect(tokensPerSecond(final)).toBe(20);
  });

  it('a delta before any messageStart opens a window at that delta and marks partial', () => {
    const m = new TurnSpeedMeter();
    m.startTurn(0);
    m.delta(200, 5);

    const live = m.snapshot(300);
    expect(live.inFlight).toBe(true);
    expect(live.inFlightChars).toBe(5);
    // The implicit window starts at the delta, not at the turn start.
    expect(live.inFlightMs).toBe(100);
    expect(live.ttftMs).toBe(200);
    expect(live.partial).toBe(true);

    m.messageUsage({ output_tokens: 8 });
    m.messageStop(700);
    const snap = m.snapshot(800);
    expect(snap.generationMs).toBe(500);
    expect(snap.outputTokens).toBe(8);
    expect(snap.messages).toBe(1);
    expect(snap.model).toBeUndefined();
    expect(snap.partial).toBe(true);
  });

  it('a second messageStart without a stop closes the first at the second start', () => {
    const m = new TurnSpeedMeter();
    m.startTurn(0);
    m.messageStart(100, MODEL, { input_tokens: 5 });
    m.delta(200, 5);
    m.messageUsage({ output_tokens: 12 });
    m.messageStart(900, MODEL, { input_tokens: 5 }); // closes message 1: 100 → 900

    const mid = m.snapshot(950);
    expect(mid.messages).toBe(1);
    expect(mid.generationMs).toBe(800);
    expect(mid.outputTokens).toBe(12);
    expect(mid.partial).toBe(true);
    expect(mid.inFlight).toBe(true);
    expect(mid.inFlightMs).toBe(50);

    m.delta(1000, 3);
    m.messageUsage({ output_tokens: 6 });
    m.messageStop(1400); // message 2: 900 → 1400
    const snap = m.snapshot(1500);
    expect(snap.messages).toBe(2);
    expect(snap.generationMs).toBe(1300);
    expect(snap.outputTokens).toBe(18);
    expect(snap.partial).toBe(true);
  });

  describe('finish against the CLI turn total', () => {
    function oneMessage(tokens: number): TurnSpeedMeter {
      const m = new TurnSpeedMeter();
      m.startTurn(0);
      m.messageStart(100, MODEL, { input_tokens: 1 });
      m.delta(200, 5);
      m.messageUsage({ output_tokens: tokens });
      m.messageStop(1200);
      return m;
    }

    it('a different turnOutputTokens marks the turn partial', () => {
      const final = oneMessage(25).finish(1300, { turnOutputTokens: 40 });
      expect(final.outputTokens).toBe(25);
      expect(final.turnOutputTokens).toBe(40);
      expect(final.partial).toBe(true);
    });

    it('an equal turnOutputTokens leaves partial unset', () => {
      const final = oneMessage(25).finish(1300, { turnOutputTokens: 25 });
      expect(final.turnOutputTokens).toBe(25);
      expect(final.partial).toBeUndefined();
    });

    it('no turnOutputTokens leaves partial unset and omits the field', () => {
      const final = oneMessage(25).finish(1300, {});
      expect(final.turnOutputTokens).toBeUndefined();
      expect(final.durationMs).toBeUndefined();
      expect(final.partial).toBeUndefined();
    });
  });

  describe('finish cost handling', () => {
    function oneMessage(): TurnSpeedMeter {
      const m = new TurnSpeedMeter();
      m.startTurn(0);
      m.messageStart(100, MODEL, { input_tokens: 100 });
      m.delta(200, 5);
      m.messageUsage({ output_tokens: 20 });
      m.messageStop(700);
      return m;
    }
    const estimate = computeCost({ model: MODEL, input_tokens: 100, output_tokens: 20 });

    it('costUsd undefined keeps the estimate with costEstimated', () => {
      const final = oneMessage().finish(800, { turnOutputTokens: 20 });
      expect(final.costUsd).toBeCloseTo(estimate, 12);
      expect(final.costEstimated).toBe(true);
    });

    it('costUsd 0 keeps the estimate with costEstimated', () => {
      const final = oneMessage().finish(800, { turnOutputTokens: 20, costUsd: 0 });
      expect(final.costUsd).toBeCloseTo(estimate, 12);
      expect(final.costUsd).toBeGreaterThan(0);
      expect(final.costEstimated).toBe(true);
    });

    it('a positive CLI cost replaces the estimate and drops costEstimated', () => {
      const final = oneMessage().finish(800, { turnOutputTokens: 20, costUsd: 0.25 });
      expect(final.costUsd).toBe(0.25);
      expect(final.costEstimated).toBeUndefined();
      expect('costEstimated' in final).toBe(false);
    });

    it('a turn with no messages finishes with zero tokens, no ttft and no cost', () => {
      const m = new TurnSpeedMeter();
      m.startTurn(100);
      const final = m.finish(500, {});
      expect(final.final).toBe(true);
      expect(final.startedAt).toBe(100);
      expect(final.outputTokens).toBe(0);
      expect(final.generationMs).toBe(0);
      expect(final.messages).toBe(0);
      expect(final.ttftMs).toBeNull();
      expect(final.costUsd).toBeUndefined();
      expect(final.costEstimated).toBeUndefined();
      expect(final.partial).toBeUndefined();
      expect(final.endedAt).toBe(500);
      expect(tokensPerSecond(final)).toBeNull();
    });
  });

  it('ignores events after finish, and startTurn afterwards starts fresh', () => {
    const m = new TurnSpeedMeter();
    m.startTurn(0);
    m.messageStart(100, MODEL, { input_tokens: 1 });
    m.delta(200, 5);
    m.messageUsage({ output_tokens: 10 });
    m.messageStop(700);
    const final = m.finish(800, { turnOutputTokens: 10, costUsd: 0.1 });
    const frozen = structuredClone(final);
    expect(m.active).toBe(false);

    m.messageStart(3000, MODEL, { input_tokens: 1 });
    m.delta(3100, 50);
    m.messageUsage({ output_tokens: 500 });
    m.messageStop(3500);

    expect(m.active).toBe(false);
    expect(m.snapshot(9999)).toEqual(frozen);
    expect(m.finish(10_000, { turnOutputTokens: 999, costUsd: 9 })).toEqual(frozen);

    m.startTurn(5000);
    expect(m.active).toBe(true);
    const fresh = m.snapshot(5100);
    expect(fresh).toEqual({
      startedAt: 5000,
      ttftMs: null,
      generationMs: 0,
      outputTokens: 0,
      messages: 0,
      inFlight: false,
      inFlightChars: 0,
      inFlightMs: 0,
      inFlightVisibleMs: 0,
      final: false,
    });
  });

  it('active is false fresh, true after startTurn, false after finish and after reset', () => {
    const m = new TurnSpeedMeter();
    expect(m.active).toBe(false);
    m.startTurn(0);
    expect(m.active).toBe(true);
    m.finish(100, {});
    expect(m.active).toBe(false);

    m.startTurn(200);
    m.messageStart(250, MODEL, undefined);
    m.delta(300, 1);
    expect(m.active).toBe(true);
    m.reset();
    expect(m.active).toBe(false);
    const snap = m.snapshot(400);
    expect(snap.startedAt).toBeUndefined();
    expect(snap.ttftMs).toBeNull();
    expect(snap.inFlight).toBe(false);
    expect(snap.messages).toBe(0);
    expect(snap.final).toBe(false);
  });

  describe('snapshot() is read-only', () => {
    it('two snapshots at different times agree on everything but the in-flight clock', () => {
      const m = new TurnSpeedMeter();
      m.startTurn(0);
      m.messageStart(100, MODEL, { input_tokens: 1 });
      m.delta(300, 4);
      m.messageUsage({ output_tokens: 7 });
      m.messageStop(900); // window 800
      m.messageStart(1500, MODEL, { input_tokens: 1 });
      m.delta(1600, 2);

      const a = m.snapshot(2000);
      const b = m.snapshot(3000);
      expect(a.ttftMs).toBe(300);
      expect(b.ttftMs).toBe(300);
      expect(b.generationMs).toBe(a.generationMs);
      expect(b.outputTokens).toBe(a.outputTokens);
      expect(b.messages).toBe(a.messages);
      expect(b.inFlightChars).toBe(a.inFlightChars);
      expect(a.inFlightMs).toBe(500);
      expect(b.inFlightMs).toBe(1500);

      // The open message was not closed by either snapshot.
      m.messageUsage({ output_tokens: 3 });
      m.messageStop(2600); // window 1500 → 2600 = 1100
      const final = m.finish(2700, { turnOutputTokens: 10 });
      expect(final.generationMs).toBe(800 + 1100);
      expect(final.outputTokens).toBe(10);
      expect(final.messages).toBe(2);
      expect(final.partial).toBeUndefined();
    });

    it('a snapshot before the first delta does not set ttft', () => {
      const m = new TurnSpeedMeter();
      m.startTurn(0);
      m.messageStart(100, MODEL, undefined);
      expect(m.snapshot(500).ttftMs).toBeNull();
      expect(m.snapshot(600).ttftMs).toBeNull();
      m.delta(800, 1);
      expect(m.snapshot(900).ttftMs).toBe(800);
      expect(m.snapshot(5000).ttftMs).toBe(800);
    });
  });
});

describe('subagent lanes', () => {
  const HAIKU = 'claude-haiku-5-5';
  /** A main turn with one Agent call whose lane answers in two messages with a
   *  tool run between them (the real stream's shape: whole lines, no deltas). */
  function runAgentTurn(): TurnSpeedMeter {
    const m = new TurnSpeedMeter();
    m.startTurn(1000);
    m.messageStart(1500, MODEL, { input_tokens: 2 });
    m.delta(1800, 20);
    m.messageUsage({ output_tokens: 30 });
    m.messageStop(2500);
    m.laneStart(2600, 'toolu_agent', { label: 'general-purpose' });
    // First model call: 2600 → 4600 (its first message lands whole, in two block lines).
    m.laneAssistant(4600, 'toolu_agent', 'lane_m1', HAIKU, 40);
    m.laneAssistant(4620, 'toolu_agent', 'lane_m1', HAIKU, 24);
    // Its tool runs until the result at 7600; second call 7600 → 9600.
    m.laneInput(7600, 'toolu_agent');
    m.laneAssistant(9600, 'toolu_agent', 'lane_m2', HAIKU, 80);
    return m;
  }

  it('clocks each model call from the lane input to the message, estimates tokens, and groups the agent under its model', () => {
    const m = runAgentTurn();
    const snap = m.snapshot(9700);
    expect(snap.lanes).toHaveLength(1);
    const lane = snap.lanes![0]!;
    expect(lane).toMatchObject({
      id: 'toolu_agent', model: HAIKU, label: 'general-purpose', startedAt: 2600, status: 'running',
      firstReplyMs: 2000, messages: 2, generationMs: 4000, estimatedTokens: 36,
    });
    // A second block line of the same message adds characters, not a message or a window.
    expect(lane.callStartedAt).toBeUndefined();
  });

  it("the Agent's own result closes the lane: its content is the agent's final answer, one more message whose call opened at the last input", () => {
    const m = runAgentTurn();
    m.laneInput(10_000, 'toolu_agent');
    m.laneEnd(12_000, 'toolu_agent', { status: 'done', answerChars: 400, durationMs: 9400, model: 'global.anthropic.claude-haiku-5-5' });
    const lane = m.snapshot(12_100).lanes![0]!;
    expect(lane).toMatchObject({ status: 'done', endedAt: 12_000, durationMs: 9400, model: HAIKU, messages: 3, generationMs: 6000, estimatedTokens: 136 });
    // The model the lane's own messages named wins over the result's resolved id;
    // a second result line adds nothing more.
    expect(m.laneEnd(12_500, 'toolu_agent', { status: 'done', answerChars: 400 })).toBe(true);
    expect(m.snapshot(12_600).lanes![0]).toMatchObject({ messages: 3, estimatedTokens: 136, endedAt: 12_000 });
  });

  it('an agent whose only output is its answer (no lane line) still gets a first reply and a window from its start', () => {
    const m = new TurnSpeedMeter();
    m.startTurn(1000);
    m.laneStart(2000, 'a', { label: 'Explore' });
    m.laneEnd(5000, 'a', { status: 'done', answerChars: 80, model: 'global.anthropic.claude-haiku-5-5[1m]' });
    expect(m.snapshot(5100).lanes![0]).toMatchObject({ model: 'global.anthropic.claude-haiku-5-5[1m]', messages: 1, firstReplyMs: 3000, generationMs: 3000, estimatedTokens: 20, status: 'done' });
  });

  it('a lane input re-arms the call window and a repeated input moves the mark instead of adding a window', () => {
    const m = runAgentTurn();
    m.laneInput(10_000, 'toolu_agent');
    m.laneInput(10_500, 'toolu_agent');
    m.laneAssistant(11_500, 'toolu_agent', 'lane_m3', HAIKU, 8);
    expect(m.snapshot(11_600).lanes![0]!.generationMs).toBe(5000);
  });

  it('the turn final carries the lanes, and a lane that outlives the result keeps updating the frozen final', () => {
    const m = runAgentTurn();
    const fin = m.finish(9700, { turnOutputTokens: 30, durationMs: 8700, costUsd: 0.02 });
    expect(fin.final).toBe(true);
    expect(fin.lanes![0]!.status).toBe('running');
    expect(m.laneEnd(12_000, 'toolu_agent', { status: 'done', answerChars: 40 })).toBe(true);
    const after = m.snapshot(12_100);
    expect(after.final).toBe(true);
    expect(after.lanes![0]).toMatchObject({ status: 'done', estimatedTokens: 46, endedAt: 12_000 });
    // Main-lane numbers of the final are untouched by the lane update.
    expect(after.outputTokens).toBe(30);
    expect(after.turnOutputTokens).toBe(30);
  });

  it('an interrupted turn marks its running agents stopped; a finished one stays done', () => {
    const m = new TurnSpeedMeter();
    m.startTurn(1000);
    m.laneStart(1100, 'a1');
    m.laneStart(1200, 'a2');
    m.laneAssistant(2000, 'a2', 'x', HAIKU, 10);
    m.laneEnd(2100, 'a2', { status: 'done', answerChars: 20 });
    const fin = m.finish(3000, { interrupted: true });
    expect(fin.lanes!.map((l) => l.status)).toEqual(['stopped', 'done']);
    expect(fin.lanes![0]!.endedAt).toBe(3000);
  });

  it('a lane whose start was missed (attach mid-turn) begins at its first message and marks the turn partial', () => {
    const m = new TurnSpeedMeter();
    m.startTurn(1000);
    m.laneAssistant(5000, 'unseen', 'm', HAIKU, 400);
    const snap = m.snapshot(5100);
    expect(snap.partial).toBe(true);
    expect(snap.lanes![0]).toMatchObject({ startedAt: 5000, firstReplyMs: 0, generationMs: 0, messages: 1, estimatedTokens: 100 });
  });

  it('laneStart is idempotent (tool_use and task_started both open it), a lane start alone makes the meter active, and the next turn forgets the lanes', () => {
    const m = new TurnSpeedMeter();
    expect(m.active).toBe(false);
    expect(m.laneStart(100, 'a', {})).toBe(true);
    expect(m.active).toBe(true);
    expect(m.laneStart(200, 'a', { label: 'Explore' })).toBe(true); // the label fills in once
    expect(m.laneStart(300, 'a', { label: 'other' })).toBe(false);
    expect(m.snapshot(400).lanes![0]).toMatchObject({ startedAt: 100, label: 'Explore' });
    expect(m.hasLane('a')).toBe(true);
    m.startTurn(1000);
    expect(m.snapshot(1100).lanes).toBeUndefined();
    expect(m.hasLane('a')).toBe(false);
  });

  it('stopRunningLanes closes the agents a dead process left running in the final, and nothing else', () => {
    const m = runAgentTurn();
    m.laneStart(9000, 'done-one');
    m.laneEnd(9100, 'done-one', { status: 'done', answerChars: 4 });
    m.finish(9700, {});
    expect(m.stopRunningLanes(20_000)).toBe(true);
    const lanes = m.snapshot(20_100).lanes!;
    expect(lanes.map((l) => [l.status, l.endedAt])).toEqual([['stopped', 20_000], ['done', 9100]]);
    expect(m.stopRunningLanes(20_200)).toBe(false);
  });

  it("the terminal notification comes before the Agent's result: the answer's call window still closes at the result", () => {
    const m = new TurnSpeedMeter();
    m.startTurn(1000);
    m.laneStart(2000, 'a');
    m.laneAssistant(4000, 'a', 'm1', HAIKU, 40);
    m.laneInput(5000, 'a');
    expect(m.laneEnd(8000, 'a', { status: 'done' })).toBe(true);           // task_notification
    expect(m.laneEnd(8100, 'a', { status: 'done', answerChars: 200 })).toBe(true); // tool_result
    expect(m.snapshot(8200).lanes![0]).toMatchObject({ status: 'done', messages: 2, generationMs: 2000 + 3100, estimatedTokens: 60, endedAt: 8000 });
  });

  it('a lane end for an unknown id, or a second end without counts, changes nothing', () => {
    const m = new TurnSpeedMeter();
    m.startTurn(1000);
    expect(m.laneEnd(2000, 'nope', { status: 'done' })).toBe(false);
    m.laneStart(1100, 'a');
    expect(m.laneEnd(2000, 'a', { status: 'failed' })).toBe(true);
    expect(m.laneEnd(2500, 'a', { status: 'done' })).toBe(false);
    expect(m.snapshot(2600).lanes![0]!.status).toBe('failed');
    // A late result WITH the answer still counts it (the notification came first).
    expect(m.laneEnd(2700, 'a', { status: 'done', answerChars: 36 })).toBe(true);
    expect(m.snapshot(2800).lanes![0]).toMatchObject({ status: 'done', estimatedTokens: 9, messages: 1, endedAt: 2000 });
  });
});

describe('tokensPerSecond', () => {
  it('is null for a zero generation window', () => {
    expect(tokensPerSecond({ outputTokens: 10, generationMs: 0 })).toBeNull();
  });

  it('is null for zero output tokens', () => {
    expect(tokensPerSecond({ outputTokens: 0, generationMs: 1000 })).toBeNull();
  });

  it('divides tokens by generation seconds', () => {
    expect(tokensPerSecond({ outputTokens: 150, generationMs: 2500 })).toBe(60);
    expect(tokensPerSecond({ outputTokens: 1, generationMs: 4 })).toBe(250);
  });
});

/**
 * A model switch mid-turn (the picker's live apply) takes effect from the
 * turn's next model call, so one turn can run on two models. 2026-11-06: a turn
 * began on Fable 5.1, the user switched to Opus 5.5 while it ran, and the row
 * kept naming Fable 5.1 for the rest of the turn, all of it on Opus.
 */
describe('TurnSpeedMeter: a turn that ran on two models', () => {
  const FABLE = 'claude-fable-5-1';
  const OPUS = 'claude-opus-5-5';

  function call(m: TurnSpeedMeter, at: number, model: string, tokens: number): void {
    m.messageStart(at, model, { input_tokens: 10 });
    m.delta(at + 100, 20);
    m.messageUsage({ output_tokens: tokens });
    m.messageStop(at + 1000);
  }

  it('names the latest call\'s model and lists every model in first-use order', () => {
    const m = new TurnSpeedMeter();
    m.startTurn(0);
    call(m, 1000, FABLE, 1178);
    call(m, 5000, FABLE, 580);
    // Before the switch reaches a call, the turn is truthfully one model.
    expect(m.snapshot(6500)).toMatchObject({ model: FABLE, outputTokens: 1758 });
    expect(m.snapshot(6500).models).toBeUndefined();
    call(m, 9000, OPUS, 465);
    const live = m.snapshot(10_500);
    expect(live.model).toBe(OPUS);
    expect(live.models).toEqual([FABLE, OPUS]);
    call(m, 12_000, OPUS, 822);
    const final = m.finish(14_000, { turnOutputTokens: 1178 + 580 + 465 + 822, durationMs: 14_000 });
    expect(final.model).toBe(OPUS);
    expect(final.models).toEqual([FABLE, OPUS]);
    expect(final.partial).toBeUndefined();
  });

  it('a switch and back lists the runs in time order, ending on the current model; the next turn starts clean', () => {
    const m = new TurnSpeedMeter();
    m.startTurn(0);
    call(m, 1000, OPUS, 10);
    call(m, 2000, OPUS, 10);
    call(m, 3000, FABLE, 10);
    call(m, 5000, OPUS, 10);
    expect(m.snapshot(7000)).toMatchObject({ model: OPUS, models: [OPUS, FABLE, OPUS] });
    m.finish(8000, {});
    m.startTurn(9000);
    call(m, 10_000, FABLE, 10);
    const next = m.snapshot(11_500);
    expect(next.model).toBe(FABLE);
    expect(next.models).toBeUndefined();
  });

  // Class guard: no field of the turn's main row may describe only its first
  // call. After a turn whose calls ran on two models, every top-level string
  // field of the snapshot that names a model must name the latest one, and the
  // first model may appear only in the `models` list. A new field copied from
  // the first call (a provider, a region, a window) fails here.
  it('guard: no snapshot field reports the first call alone', () => {
    const m = new TurnSpeedMeter();
    m.startTurn(0);
    call(m, 1000, FABLE, 10);
    call(m, 3000, OPUS, 10);
    for (const snap of [m.snapshot(4500), m.finish(5000, { turnOutputTokens: 20 })]) {
      for (const [key, value] of Object.entries(snap)) {
        if (key === 'models' || key === 'lanes') continue;
        expect(JSON.stringify(value) ?? '', `field ${key} still names the first call's model`).not.toContain(FABLE);
      }
      expect(snap.models).toEqual([FABLE, OPUS]);
      // The list always ends on the model the turn runs on now.
      expect(snap.models![snap.models!.length - 1]).toBe(snap.model);
    }
  });
});

describe('TurnSpeedMeter: answers that arrive whole', () => {
  const SOL = 'global.openai.gpt-6-2-sol';
  // Real shape of GPT-6.2 Sol through a Converse proxy (2026-12-01): the first byte came 7,762 ms
  // after the request and the whole answer within 7 ms of it.
  it('times a call whose answer arrived whole from its request, and says so', () => {
    const m = new TurnSpeedMeter();
    m.startTurn(0);
    m.messageStart(7_762, SOL, {});
    m.delta(7_763, 2_000);
    m.messageUsage({ output_tokens: 696 });
    m.messageStop(7_769);
    // A tool ran; its result sends the next call, which also arrives whole.
    m.mainInput(9_000);
    m.messageStart(15_596, SOL, {});
    m.delta(15_597, 2_000);
    m.messageUsage({ output_tokens: 678 });
    m.messageStop(15_613);
    const s = m.finish(15_700, { turnOutputTokens: 1_374 });
    expect(s.generationMs).toBe(7_769 + (15_613 - 9_000));
    expect(s.wholeCalls).toBe(2);
    expect(s.partial).toBeUndefined();
    const tps = tokensPerSecond(s)!;
    expect(tps).toBeGreaterThan(80);
    expect(tps).toBeLessThan(110);
  });

  it('shows no rate at all when even the request-to-answer window is faster than any stream', () => {
    const m = new TurnSpeedMeter();
    m.startTurn(0);
    m.messageStart(4_200, SOL, {});
    m.messageUsage({ output_tokens: 5_990 });
    m.messageStop(4_210);
    expect(m.snapshot(4_300).generationMs).toBe(4_210);
    expect(tokensPerSecond(m.snapshot(4_300))).toBeNull();
  });

  it('a call right after another with no tool between is timed from the previous answer\'s end', () => {
    // A real Sol turn (2026-12-02): 85 tokens in 167 ms, 1.3 s after the previous call ended.
    const m = new TurnSpeedMeter();
    m.startTurn(0);
    m.messageStart(1_000, SOL, {});
    m.messageUsage({ output_tokens: 31 });
    m.messageStop(1_063);
    m.messageStart(2_350, SOL, {});
    m.messageUsage({ output_tokens: 85 });
    m.messageStop(2_517);
    const s = m.finish(2_600, {});
    expect(s.generationMs).toBe(63 + (2_517 - 1_063));
    expect(s.wholeCalls).toBe(1);
    expect(s.partial).toBeUndefined();
  });

  it('marks partial a whole answer whose request it never saw (attached mid-turn)', () => {
    const m = new TurnSpeedMeter();
    m.messageStart(100, SOL, {});
    m.messageUsage({ output_tokens: 600 });
    m.messageStop(105);
    expect(m.finish(200, {}).partial).toBe(true);
  });

  it('leaves a streamed call and a short burst alone', () => {
    const m = new TurnSpeedMeter();
    m.startTurn(0);
    m.messageStart(1_000, MODEL, {});
    m.messageUsage({ output_tokens: 1_000 });
    m.messageStop(9_000);
    m.mainInput(9_500);
    // 30 tokens of a tool call in 5 ms: an ordinary burst, not a whole answer.
    m.messageStart(10_000, MODEL, {});
    m.messageUsage({ output_tokens: 30 });
    m.messageStop(10_005);
    const s = m.finish(10_100, {});
    expect(s.generationMs).toBe(8_005);
    expect(s.wholeCalls).toBeUndefined();
  });
});
