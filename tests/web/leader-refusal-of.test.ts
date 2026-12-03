/**
 * Why a stop or a takeover turn-off did not go through (web/src/components/settings/sections/leader/useStandbyStop.ts
 * refusalOf): a read back that answered, a refusal of Walnut's, or no answer known. A gateway's or a crashed route's
 * 5xx with no code of Walnut's is "not known", never its raw words ("Bad Gateway").
 */
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../web/src/api/api-error';
import { refusalOf } from '../../web/src/components/settings/sections/leader/useStandbyStop';

describe('refusalOf', () => {
  it('no answer, and a 5xx with no code of Walnut\'s, are not known', () => {
    expect(refusalOf(new TypeError('Failed to fetch'), 'Alpha box').kind).toBe('unknown');
    expect(refusalOf(new ApiError(502, 'Bad Gateway', '<html>Bad Gateway</html>'), 'Alpha box').kind).toBe('unknown');
    expect(refusalOf(new ApiError(500, 'Internal Server Error', { error: 'boom' }), 'Alpha box').kind).toBe('unknown');
  });

  it('a refusal of Walnut\'s keeps its words, a 5xx with its code too; a read back says why in the page\'s words', () => {
    expect(refusalOf(new ApiError(409, 'A switch needs the standby copy now.', { code: 'switch_under_way', error: 'A switch needs the standby copy now.' }), 'Alpha box'))
      .toEqual({ kind: 'refused', why: 'A switch needs the standby copy now.' });
    expect(refusalOf(new ApiError(503, 'No witness answered.', { code: 'hub_unreachable', error: 'No witness answered.' }), 'Alpha box').kind).toBe('refused');
    expect(refusalOf(new ApiError(409, 'x', { code: 'standby_unconfirmed', readBack: 'no-note', takeoverTurnedOff: true }), 'Alpha box'))
      .toMatchObject({ kind: 'read-back', code: 'no-note', takeoverOff: true });
  });
});
