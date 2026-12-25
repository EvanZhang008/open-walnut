/**
 * The create call of a side chat sends every option its caller gave (web/src/api/sideThreads.ts).
 *
 * The drawer, the store and this call each hand the options on one field at a time, and a field
 * left out is no type error. 2026-12-25: the mode picked for a new side chat was never among
 * them; it was set by a call after the create, reached a CLI that was not up yet, and the chat
 * ran in its parent's mode for every turn. So the body is read here, and the options the call
 * takes are read from its source: a new one joins ALL below, or this fails.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const client = vi.hoisted(() => ({
  apiPost: vi.fn(async (_path: string, _body?: unknown, _opts?: unknown) => ({ thread: {} })),
}));
vi.mock('@/api/client', () => ({
  apiPost: client.apiPost,
  apiGet: vi.fn(),
  apiDelete: vi.fn(),
  ApiError: class ApiError extends Error {},
}));

const { createSideThread } = await import('@/api/sideThreads');

const ALL = {
  title: 'Why the FIFO stalls',
  images: [{ data: 'aGk=', mediaType: 'image/png' }],
  model: 'haiku-5',
  effort: 'low',
  outputMode: 'markdown',
  mode: 'plan',
};

describe('the create call of a side chat', () => {
  it('sends every option it was given', async () => {
    await createSideThread('sid-1', 'why does it stall?', ALL as never);
    const [path, body] = client.apiPost.mock.calls.at(-1)!;
    expect(path).toBe('/api/sessions/sid-1/side-threads');
    expect(body).toEqual({ question: 'why does it stall?', ...ALL });
  });

  it('sends none it was not given', async () => {
    await createSideThread('sid-1', 'why does it stall?');
    expect(client.apiPost.mock.calls.at(-1)![1]).toEqual({ question: 'why does it stall?' });
  });

  it('takes the options this test gives, and no other', () => {
    const src = readFileSync(resolve(__dirname, '../../web/src/api/sideThreads.ts'), 'utf8');
    const from = src.indexOf('export interface CreateSideThreadOptions {');
    expect(from).toBeGreaterThan(-1);
    const options = src.slice(from, src.indexOf('\n}\n', from));
    const names = [...options.matchAll(/^ {2}(\w+)\??:/gm)].map((m) => m[1]!);
    expect(names.sort()).toEqual(Object.keys(ALL).sort());
  });
});
