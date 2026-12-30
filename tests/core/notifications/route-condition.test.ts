/**
 * Route-error identity: one broken endpoint gives one card.
 *
 * The bridge fingerprints the log message, so a message that embeds the request
 * latency or the full query string would open a new card per request. These tests
 * pin both halves of the contract: the message is stable across occurrences, and
 * the condition key is stable across entity ids.
 *
 * The other half of the contract — collapsing must not go so far that two
 * genuinely different routes share a card — is why the id heuristic is stricter
 * than the metrics one in the same middleware, and why several route WORDS that
 * look id-ish are asserted to survive.
 */
import { describe, it, expect } from 'vitest';
import {
  isIdSegment, normalizeRoutePath, routeRecoveryKey, routeLogMessage, canonicalRecoveryKey,
} from '../../../src/core/notifications/route-condition.js';

describe('isIdSegment', () => {
  it('recognizes the id shapes that would otherwise split one card per entity', () => {
    // UUID (both cases)
    expect(isIdSegment('0a1b2c3d-1a2b-4c3d-8e9f-0123456789ab')).toBe(true);
    expect(isIdSegment('0A1B2C3D-1A2B-4C3D-8E9F-0123456789AB')).toBe(true);
    // long hex (session ids, sha-ish)
    expect(isIdSegment('0123456789abcdef')).toBe(true);       // exactly 16
    expect(isIdSegment('0123456789abcdef0123456789abcdef')).toBe(true);
    // pure numeric
    expect(isIdSegment('42')).toBe(true);
    expect(isIdSegment('1700000000000')).toBe(true);
  });

  it('leaves ROUTE WORDS intact, including the version-suffixed ones', () => {
    // Each of these would send the user a route they never called if collapsed.
    for (const word of [
      'ui-prefs', 'notes-v2', 'search-memory-v1', 'mark-read', 'dismiss',
      'tasks', 'sessions', 'api', 'v1', 'start-quick', 'browser-logs',
      'file-content', 'phase',
    ]) {
      expect(isIdSegment(word), word).toBe(false);
    }
  });

  it('does NOT collapse a short hex-looking word (too little evidence)', () => {
    // 'face', 'added', 'decade' are hex-only but far too short to be ids — and
    // are exactly the kind of word a route segment can be.
    expect(isIdSegment('face')).toBe(false);
    expect(isIdSegment('decade')).toBe(false);
    // 15 hex chars is still below the threshold; 16 is where an id starts.
    expect(isIdSegment('0123456789abcde')).toBe(false);
  });

  it('collapses the entity ids Walnut mints itself (one card per ROUTE, not per entity)', () => {
    // Keeping these as route words would put `PATCH /api/tasks/mb0c1d2e-abc3 → 507`
    // and `GET /api/v1/human-inbox/lt-mcdefgh4-0a12b3 → 503` in the feed
    // as one card per entity, each keyed to a URL nobody requests twice.
    expect(isIdSegment('ma1bcd2e-1a2b')).toBe(true);   // generateId(): base36 ms + 4 hex
    expect(isIdSegment('mb0c1d2e-abc3')).toBe(true);
    expect(isIdSegment('lt-mcdefgh4-0a12b3')).toBe(true); // human-inbox item
    // A percent-encoded segment is an escaped entity key (a mail message id).
    expect(isIdSegment('mail-outlook%3A00aa11bb22cc')).toBe(true);
    expect(isIdSegment('inbox%3AAAAABBBBCCCCDDDDEEEEFFFF0000%3D')).toBe(true);
  });

  it('still leaves hyphenated route words with digits alone', () => {
    for (const word of ['notes-v2', 'search-memory-v1', 'check-test', 'plugin-runtime', 'start-quick', 'oauth2-callback']) {
      expect(isIdSegment(word), word).toBe(false);
    }
  });
});

describe('normalizeRoutePath', () => {
  it('drops the query string — the piece that made every request unique', () => {
    expect(normalizeRoutePath('/api/ui-prefs?keys=a,b,c')).toBe('/api/ui-prefs');
    expect(normalizeRoutePath('/api/sessions?id=abc&tail=400')).toBe('/api/sessions');
  });

  it('drops a fragment too', () => {
    expect(normalizeRoutePath('/api/notes#L10')).toBe('/api/notes');
    expect(normalizeRoutePath('/api/notes?x=1#L10')).toBe('/api/notes');
  });

  it('collapses id segments to :id, keeping the rest of the path', () => {
    expect(normalizeRoutePath('/api/tasks/1700000000000/phase')).toBe('/api/tasks/:id/phase');
    expect(normalizeRoutePath('/api/sessions/0a1b2c3d-1a2b-4c3d-8e9f-0123456789ab/history'))
      .toBe('/api/sessions/:id/history');
    expect(normalizeRoutePath('/api/sessions/0123456789abcdef0123/messages'))
      .toBe('/api/sessions/:id/messages');
  });

  it('does NOT truncate the path — a different sub-resource is a different condition', () => {
    // The metrics routeGroup keeps 4 segments; this must not, or `:id/phase`
    // failing and `:id/note` failing would share a card and each overwrite the
    // other's body.
    expect(normalizeRoutePath('/api/tasks/42/note/history/full'))
      .toBe('/api/tasks/:id/note/history/full');
  });

  it('normalizes a trailing slash away (same route, one condition)', () => {
    expect(normalizeRoutePath('/api/ui-prefs/')).toBe('/api/ui-prefs');
    expect(normalizeRoutePath('/api/ui-prefs')).toBe('/api/ui-prefs');
    // …but the root path is left as-is.
    expect(normalizeRoutePath('/')).toBe('/');
  });
});

describe('routeLogMessage — the dedup surface', () => {
  it('is IDENTICAL for two occurrences that differ only in latency and query', () => {
    // A line that embeds the query and latency, such as
    //   `GET /api/ui-prefs?keys=a → 500 (10ms)`
    //   `GET /api/ui-prefs?keys=b → 500 (20ms)`
    // gives two different strings, therefore two different cards.
    const a = routeLogMessage('GET', '/api/ui-prefs?keys=a', 500);
    const b = routeLogMessage('GET', '/api/ui-prefs?keys=b', 500);
    expect(a).toBe(b);
    expect(a).toBe('GET /api/ui-prefs → 500');
    expect(a).not.toMatch(/ms/);
  });

  it('keeps DIFFERENT methods, paths and statuses apart', () => {
    const get500 = routeLogMessage('GET', '/api/ui-prefs', 500);
    const put500 = routeLogMessage('PUT', '/api/ui-prefs', 500);
    const get501 = routeLogMessage('GET', '/api/ui-prefs', 501);
    const other = routeLogMessage('GET', '/api/search', 501);
    expect(new Set([get500, put500, get501, other]).size).toBe(4);
  });

  it('folds every entity of one failing route into one message', () => {
    expect(routeLogMessage('PUT', '/api/tasks/11/phase', 500))
      .toBe(routeLogMessage('PUT', '/api/tasks/22/phase', 500));
  });
});

describe('routeRecoveryKey', () => {
  it('is the condition id: method + normalized path', () => {
    expect(routeRecoveryKey('GET', '/api/ui-prefs?keys=a')).toBe('route:GET /api/ui-prefs');
    expect(routeRecoveryKey('PUT', '/api/tasks/42/phase')).toBe('route:PUT /api/tasks/:id/phase');
  });

  it('is the same key a later SUCCESS on that endpoint computes', () => {
    // The recovery edge depends on this: the 500 arms `route:GET /api/x` and the
    // next 200 must look up that exact string, whatever the query/ids differ by.
    const failing = routeRecoveryKey('GET', '/api/sessions/aaaaaaaaaaaaaaaa/history?tail=400');
    const healthy = routeRecoveryKey('GET', '/api/sessions/bbbbbbbbbbbbbbbb/history');
    expect(healthy).toBe(failing);
  });

  it('separates GET from PUT on the same path (independently fixable)', () => {
    expect(routeRecoveryKey('GET', '/api/ui-prefs'))
      .not.toBe(routeRecoveryKey('PUT', '/api/ui-prefs'));
  });
});

describe('canonicalRecoveryKey', () => {
  it('rewrites a stored route key into the current id rules', () => {
    // Stored keys can hold uncollapsed Walnut ids, inbox ids and percent-encoded
    // mail ids; each is a route the current logger can reach.
    expect(canonicalRecoveryKey('route:PATCH /api/tasks/mb0c1d2e-abc3')).toBe('route:PATCH /api/tasks/:id');
    expect(canonicalRecoveryKey('route:GET /api/v1/human-inbox/lt-mcdefgh4-0a12b3')).toBe('route:GET /api/v1/human-inbox/:id');
    expect(canonicalRecoveryKey('route:POST /api/plugins/mail/messages/mail-outlook%3A0000/inbox%3AAAAA%3D/read'))
      .toBe('route:POST /api/plugins/mail/messages/:id/:id/read');
  });

  it('is a fixed point on a canonical key and leaves other keys alone', () => {
    expect(canonicalRecoveryKey('route:PUT /api/tasks/:id/phase')).toBe('route:PUT /api/tasks/:id/phase');
    expect(canonicalRecoveryKey('session:abc')).toBe('session:abc');
    expect(canonicalRecoveryKey('git')).toBe('git');
    expect(canonicalRecoveryKey('route:')).toBe('route:');
    expect(canonicalRecoveryKey('route:GET')).toBe('route:GET');
  });
});
