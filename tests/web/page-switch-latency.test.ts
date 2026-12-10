/** The page-switch budget names the top-level page a path shows (web/src/utils/page-switch-latency.ts). */
import { describe, expect, it } from 'vitest';
import { pageOf } from '../../web/src/utils/page-switch-latency';

describe('pageOf', () => {
  it('reads the top-level page of a path', () => {
    expect(pageOf('/')).toBe('');
    expect(pageOf('/org')).toBe('org');
    expect(pageOf('/org/')).toBe('org');
    expect(pageOf('/mail/inbox/123')).toBe('mail');
  });
});
