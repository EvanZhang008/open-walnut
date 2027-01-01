/**
 * Asking whether a save got into its note (web/src/api/notes-v2.ts noteSaveLanded) writes nothing: it is the
 * save's own request again with no text in it, and only an answer the server gave to that very save counts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../web/src/api/api-error';

const net = vi.hoisted(() => ({ calls: [] as Array<{ path: string; body: unknown; opId?: string }>, answer: (): unknown => ({}), macAnswers: true }));
vi.mock('../../web/src/api/client', () => ({
  apiPut: async (path: string, body: unknown, opts: { opId?: string }) => { net.calls.push({ path, body, opId: opts.opId }); return net.answer(); },
  apiGet: async () => ({}), apiPost: async () => ({}), apiDelete: async () => {},
}));
vi.mock('../../web/src/api/leader-presence', () => ({ getLeaderPresence: () => ({ answers: net.macAnswers }) }));
const { noteSaveLanded } = await import('../../web/src/api/notes-v2');

const refuse = (status: number, body?: unknown) => () => { throw new ApiError(status, 'refused', body); };
beforeEach(() => { net.calls = []; net.macAnswers = true; });

describe('asking whether a save landed', () => {
  it('sends the save\'s id to the save\'s path, and no text', async () => {
    net.answer = () => ({ ok: true, contentHash: 'h1' });
    expect(await noteSaveLanded('a/b.md', 'op-1')).toEqual({ landed: true, contentHash: 'h1' });
    expect(net.calls).toEqual([{ path: '/api/notes-v2/content/a/b.md', body: {}, opId: 'op-1' }]);
    net.answer = () => ({ ok: true, duplicate: true, opId: 'op-1' }); // applied by the Mac later, from the host that kept it
    expect(await noteSaveLanded('a.md', 'op-1')).toEqual({ landed: true, contentHash: null });
  });

  it('a refusal says it did not: of a request with no text, or the save\'s own', async () => {
    for (const status of [400, 409, 410, 423]) {
      net.answer = refuse(status, { error: 'no' });
      expect(await noteSaveLanded('a.md', 'op-1'), String(status)).toEqual({ landed: false });
    }
  });

  it('nobody can say: a restart cut the save, the id was used elsewhere, or a host stands in for the Mac', async () => {
    for (const code of ['op_cut_by_restart', 'op_id_reused']) {
      net.answer = refuse(409, { error: { code } });
      expect(await noteSaveLanded('a.md', 'op-1'), code).toBeNull();
    }
    for (const status of [401, 408, 429]) {
      net.answer = refuse(status);
      expect(await noteSaveLanded('a.md', 'op-1'), String(status)).toBeNull();
    }
    net.macAnswers = false;
    net.answer = refuse(400, { error: { code: 'bad_request' } });
    expect(await noteSaveLanded('a.md', 'op-1')).toBeNull();
  });

  it('no answer yet is no answer: the caller asks again', async () => {
    for (const answer of [() => { throw new TypeError('Failed to fetch'); }, refuse(502)]) {
      net.answer = answer;
      await expect(noteSaveLanded('a.md', 'op-1')).rejects.toThrow();
    }
  });
});
