/**
 * The composer model pill names the NEWER of two model reports
 * (web/src/components/sessions/shown-model.ts): the live usage stream and the
 * session's own model (record + settings overlay, where a pick lands at once).
 *
 * The bug (2026-12-08): the usage stream always won, so after a pick the pill
 * kept naming the old model for ~30 s, until the CLI next reported usage.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { nextShownModel, shownModelOf, type ShownModelMemory } from '../../web/src/components/sessions/shown-model';

function run(steps: Array<[string | undefined, string | undefined]>): string | undefined {
  let memory: ShownModelMemory | null = null;
  for (const [usage, session] of steps) memory = nextShownModel(memory, usage, session);
  return shownModelOf(memory!);
}

describe('shown model', () => {
  it('names the record model before any usage report', () => {
    expect(run([[undefined, 'claude-opus-5-5']])).toBe('claude-opus-5-5');
  });

  it('a usage report newer than the record wins', () => {
    expect(run([[undefined, 'claude-opus-5-5'], ['claude-sonnet-5-5', 'claude-opus-5-5']])).toBe('claude-sonnet-5-5');
  });

  it('a pick after the last usage report shows at once', () => {
    expect(run([
      [undefined, 'claude-opus-5-5'],
      ['claude-opus-5-5', 'claude-opus-5-5'],
      ['claude-opus-5-5', 'global.anthropic.claude-fable-5-2[1m]'],
    ])).toBe('global.anthropic.claude-fable-5-2[1m]');
  });

  it('the old model repeated by a turn in flight does not undo the pick', () => {
    expect(run([
      ['claude-opus-5-5', 'claude-opus-5-5'],
      ['claude-opus-5-5', 'global.anthropic.claude-fable-5-2[1m]'],
      ['claude-opus-5-5', 'global.anthropic.claude-fable-5-2[1m]'],
    ])).toBe('global.anthropic.claude-fable-5-2[1m]');
  });

  it('a different model reported after the pick wins (a switch made elsewhere)', () => {
    expect(run([
      ['claude-opus-5-5', 'claude-opus-5-5'],
      ['claude-opus-5-5', 'global.anthropic.claude-fable-5-2[1m]'],
      ['claude-sonnet-5-5', 'global.anthropic.claude-fable-5-2[1m]'],
    ])).toBe('claude-sonnet-5-5');
  });

  it('a reverted pick falls back to the usage report', () => {
    expect(run([
      ['claude-opus-5-5', 'claude-opus-5-5'],
      ['claude-opus-5-5', 'global.anthropic.claude-fable-5-2[1m]'],
      ['claude-opus-5-5', undefined],
    ])).toBe('claude-opus-5-5');
  });

  it('is idempotent: the same reports again return the same memory', () => {
    const a = nextShownModel(null, 'claude-opus-5-5', 'x');
    const b = nextShownModel(a, 'claude-opus-5-5', 'y');
    expect(nextShownModel(b, 'claude-opus-5-5', 'y')).toBe(b);
  });
});

/** Guard: no surface lets the usage stream's model outrank a newer pick by a
 *  bare `usage.model || ...` (or `??`). Every reader goes through useShownModel. */
describe('usage model readers guard', () => {
  const root = path.resolve(__dirname, '../../web/src');
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(name)) files.push(full);
    }
  };
  walk(root);

  it('finds the web sources', () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it('every reader of useSessionUsage that names a model goes through useShownModel', () => {
    const offenders = files.filter((f) => {
      const src = readFileSync(f, 'utf8');
      return /useSessionUsage\(/.test(src) && !/export function useSessionUsage/.test(src)
        && /\.model\b/.test(src) && !/useShownModel\(/.test(src);
    }).map((f) => path.relative(root, f));
    expect(offenders).toEqual([]);
  });

  it('no usage model is read ahead of the session model with || or ??', () => {
    const offenders = files.filter((f) => /[uU]sage\??\.model\s*(\|\||\?\?)/.test(readFileSync(f, 'utf8')))
      .map((f) => path.relative(root, f));
    expect(offenders).toEqual([]);
  });
});
