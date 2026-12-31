/**
 * The Routines card's one-line texts for a walnut-trigger check: what the daemon
 * reported, how long ago, and the command it runs. Pure functions, so the
 * awkward inputs (a missing timestamp, a delivery still retrying) are pinned
 * here rather than discovered on a card.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  auditClock, auditHistory, auditTarget, clockHostTitle, describeAgo, describeAuditEntry, describeAway, describeCheck, describeClockWait,
  describeExecutorBadge, describeFireTally, describeLastCheck, describeRunTime, describeSchedule,
  CUSTOM_SCHEDULE, scheduleTitle,
} from '../../web/src/utils/routine-format';

const NOW = Date.parse('2026-09-16T12:00:00Z');

describe('describeAgo', () => {
  it('rounds to the unit a human would say', () => {
    expect(describeAgo(NOW - 10_000, NOW)).toBe('just now');
    expect(describeAgo(NOW - 3 * 60_000, NOW)).toBe('3m ago');
    expect(describeAgo(NOW - 2 * 3_600_000, NOW)).toBe('2h ago');
    expect(describeAgo(NOW - 3 * 86_400_000, NOW)).toBe('3d ago');
  });

  it('never prints NaN for a missing or invalid timestamp', () => {
    expect(describeAgo(Number.NaN, NOW)).toBe('at an unknown time');
    expect(describeAgo(undefined as unknown as number, NOW)).toBe('at an unknown time');
  });
});

describe('describeLastCheck', () => {
  it('names each outcome with its count, reason, or error', () => {
    expect(describeLastCheck(undefined, NOW)).toBe('not checked yet');
    expect(describeLastCheck({ atMs: NOW - 180_000, outcome: 'fired', items: 2 }, NOW)).toBe('fired, 2 items, 3m ago');
    expect(describeLastCheck({ atMs: NOW - 180_000, outcome: 'fired', items: 1 }, NOW)).toBe('fired, 1 item, 3m ago');
    expect(describeLastCheck({ atMs: NOW - 180_000, outcome: 'fired' }, NOW)).toBe('fired, 3m ago');
    expect(describeLastCheck({ atMs: NOW - 180_000, outcome: 'quiet', reason: 'all-seen' }, NOW)).toBe('quiet, 3m ago');
    expect(describeLastCheck({ atMs: NOW - 180_000, outcome: 'quiet', reason: 'rate-limited' }, NOW)).toBe('held by the fire budget, 3m ago');
    expect(describeLastCheck({ atMs: NOW - 180_000, outcome: 'error', error: 'exit 1: boom' }, NOW)).toBe('error: exit 1: boom, 3m ago');
  });

  it('says when a fire is still waiting on a retried delivery', () => {
    expect(describeLastCheck({ atMs: NOW - 60_000, outcome: 'fired', items: 3, retryPending: true, error: 'host unreachable' }, NOW))
      .toBe('fired, 3 items, delivery retrying, 1m ago');
  });

  it('clips a long error and flattens its whitespace', () => {
    const text = describeLastCheck({ atMs: NOW, outcome: 'error', error: `exit 2:\n  ${'x'.repeat(200)}` }, NOW);
    expect(text.startsWith('error: exit 2: xxx')).toBe(true);
    expect(text).toContain('…, just now');
    expect(text.length).toBeLessThan(120);
  });
});

describe('describeCheck', () => {
  it('shows the command and the host, "local" for the wire value', () => {
    expect(describeCheck({ run: 'gh pr view 1', host: '__local__' })).toBe('$ gh pr view 1 @ local');
    expect(describeCheck({ run: 'gh   pr\nview 1', host: 'devbox' })).toBe('$ gh pr view 1 @ devbox');
    expect(describeCheck({ run: 'x'.repeat(80), host: '__local__' })).toBe(`$ ${'x'.repeat(60)}… @ local`);
  });
});

describe('describeSchedule for an interval', () => {
  it('says seconds under a minute instead of rounding up to "1 min"', () => {
    expect(describeSchedule({ kind: 'every', everyMs: 30_000 })).toBe('Every 30s');
    expect(describeSchedule({ kind: 'every', everyMs: 10_000 })).toBe('Every 10s');
    expect(describeSchedule({ kind: 'every', everyMs: 300_000 })).toBe('Every 5 min');
    expect(describeSchedule({ kind: 'every', everyMs: 3_600_000 })).toBe('Every hour');
  });
});

describe('describeSchedule for a cron in another zone', () => {
  // The expr's hours are its zone's, while "Next run" is the viewer's: a 9:00 UTC
  // routine read "Every day at 9:00 AM" beside "next run tomorrow at 2:00 am".
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone
  const away = here === 'UTC' ? 'Asia/Shanghai' : 'UTC'
  const short = away === 'UTC' ? 'UTC' : 'GMT+8' // a UTC viewer (CI) gets the GMT+8 case, so escape its + below
  it('names the zone when it is not the viewer\'s', () => {
    expect(describeSchedule({ kind: 'cron', expr: '0 9 * * *', tz: away })).toMatch(new RegExp(`^Every day at 9:00\\sAM ${short.replace('+', '\\+')}$`))
    expect(describeSchedule({ kind: 'cron', expr: '5 4 1 * *', tz: away })).toBe(`Monthly on the 1st at 4:05 AM ${short}`)
  })
  it('says nothing more in the viewer\'s own zone, or with no zone', () => {
    expect(describeSchedule({ kind: 'cron', expr: '0 9 * * *', tz: here })).toMatch(/^Every day at 9:00\sAM$/)
    expect(describeSchedule({ kind: 'cron', expr: '0 9 * * *' })).toMatch(/^Every day at 9:00\sAM$/)
  })
  it('an unknown zone is named as written', () => {
    expect(describeSchedule({ kind: 'cron', expr: '0 9 * * *', tz: 'Mars/Olympus' })).toMatch(/Mars\/Olympus$/)
  })
})

describe('a routine zone reads the same on every kind of row', () => {
  // 2026-11-27 audit: "Mondays at 10:00 AM PST" beside nine "Every 30 min" and one "Every 30 min PST".
  const zoneWas = process.env.TZ
  beforeAll(() => { process.env.TZ = 'America/Los_Angeles' })
  afterAll(() => { if (zoneWas === undefined) delete process.env.TZ; else process.env.TZ = zoneWas })

  it('another name for the viewer\'s own zone says no zone', () => {
    expect(describeSchedule({ kind: 'cron', expr: '0 10 * * 1', tz: 'US/Pacific' })).toMatch(/^Mondays at 10:00\sAM$/)
    expect(describeSchedule({ kind: 'cron', expr: '0 8 * * *', tz: 'America/Los_Angeles' })).toMatch(/^Every day at 8:00\sAM$/)
  })
  it('a cadence that names no hour never says a zone', () => {
    expect(describeSchedule({ kind: 'cron', expr: '*/30 * * * *', tz: 'UTC' })).toBe('Every 30 min')
    expect(describeSchedule({ kind: 'cron', expr: '15 * * * *', tz: 'UTC' })).toBe('Hourly at :15')
    expect(describeSchedule({ kind: 'every', everyMs: 30 * 60_000 })).toBe('Every 30 min')
  })
  it('a cadence that names an hour in another zone says it, and a one-time run is the viewer\'s instant', () => {
    expect(describeSchedule({ kind: 'cron', expr: '0 10 * * 1', tz: 'UTC' })).toMatch(/^Mondays at 10:00\sAM UTC$/)
    expect(describeSchedule({ kind: 'cron', expr: '7 7 7 7 7', tz: 'UTC' })).toBe(CUSTOM_SCHEDULE)
    expect(describeSchedule({ kind: 'at', at: '2025-10-16T07:30:00.000Z' })).toMatch(/^Once at Oct 16, 2025, 12:30\sAM$/)
  })
})

describe('the trigger audit trail as sentences', () => {
  it('a run the daemon had to repair says so after its verdict', () => {
    const warnings = ['items[0].id was 490 chars (over 200); the daemon shortened it']
    expect(describeAuditEntry({ atMs: NOW, outcome: 'quiet', reason: 'all-seen', warnings }))
      .toBe('quiet — nothing new (all items already seen) · output repaired');
    expect(describeAuditEntry({ atMs: NOW, outcome: 'fired', items: 2, warnings, delivery: { status: 'ok', summary: 'sent to session Watch [ab12]' } }))
      .toBe('fired, 2 new items → sent to session Watch [ab12] · output repaired');
    expect(describeAuditEntry({ atMs: NOW, outcome: 'quiet', reason: 'all-seen', warnings: [] }))
      .toBe('quiet — nothing new (all items already seen)');
  });

  it('names each verdict, and never calls a retrying delivery "delivered"', () => {
    expect(describeAuditEntry({ atMs: NOW, outcome: 'quiet', reason: 'all-seen' }))
      .toBe('quiet — nothing new (all items already seen)');
    expect(describeAuditEntry({ atMs: NOW, outcome: 'quiet', reason: 'fire-false' }))
      .toBe('quiet — the script said no');
    expect(describeAuditEntry({ atMs: NOW, outcome: 'quiet', reason: 'rate-limited' }))
      .toBe('held: fire budget used up, it fires on a later check');
    expect(describeAuditEntry({ atMs: NOW, outcome: 'error', error: 'exit 3:\n  boom' }))
      .toBe('check error: exit 3: boom');
    expect(describeAuditEntry({
      atMs: NOW, outcome: 'fired', items: 2,
      delivery: { status: 'ok', summary: 'resumed session "PR watch"' },
    })).toBe('fired, 2 new items → resumed session "PR watch"');
    expect(describeAuditEntry({
      atMs: NOW, outcome: 'fired', items: 1, attempts: 2,
      delivery: { status: 'retrying', error: 'host unreachable' },
    })).toBe('fired, 1 new item → delivery retrying after 2 tries');
    expect(describeAuditEntry({
      atMs: NOW, outcome: 'fired', items: 0,
      delivery: { status: 'error', error: 'target task is complete' },
    })).toBe('fired → not delivered: target task is complete');
  });

  it('keeps "where it went" to one clause, even when a session is titled after the envelope', () => {
    // Measured on prod: a session the trigger itself started is titled after its
    // launch message, so its handle carried the raw envelope tag into the row.
    expect(describeAuditEntry({
      atMs: NOW, outcome: 'fired', items: 1,
      delivery: { status: 'ok', summary: 'sent to session Audit probe — <walnut-message kind="trigger" from="Trigger: x"> [ab0213cd]' },
    })).toBe('fired, 1 new item → sent to session Audit probe');
    expect(auditTarget(undefined)).toBe('delivered');
    expect(auditTarget(`sent to session ${'y'.repeat(80)}`)).toHaveLength(57);
  });

  // Measured on prod: the clamp cut "… [ab0032cd]" down to "… [42eb…", which
  // names no session at all. The id is the part a clamp may never eat.
  it('clamps the title of a session handle but never its id', () => {
    const clamped = auditTarget('sent to session Trigger: Audit probe 1789675159651 [ab0032cd]');
    expect(clamped).toBe('sent to session Trigger: Audit probe 1789675… [ab0032cd]');
    expect(clamped.length).toBeLessThanOrEqual(56);
    expect(clamped.endsWith(' [ab0032cd]')).toBe(true);
    // The bracket run is bounded, so even the widest handle keeps words in front
    // of it: there is no input for which the id gets dropped instead of clamped.
    const wide = auditTarget(`resumed session ${'z'.repeat(60)} [0123456789ab]`);
    expect(wide).toMatch(/^resumed session z+… \[0123456789ab\]$/);
    expect(wide.length).toBeLessThanOrEqual(56);
    // A clause with no handle at all still gets clamped.
    expect(auditTarget(`restarted session on task ${'t'.repeat(60)}`)).toHaveLength(57);
    // And a clamp landing INSIDE an emoji (its high surrogate sits on the last
    // kept unit, verified: index 55 is 0xd83d) drops the whole character.
    const astral = auditTarget(`sent to session ${'w'.repeat(39)}\u{1F680}${'w'.repeat(20)}`);
    expect(/[\uD800-\uDBFF]/.test(astral)).toBe(false);
    expect(astral).toBe(`sent to session ${'w'.repeat(39)}\u2026`);
    // A short handle is left exactly as the server wrote it.
    expect(auditTarget('resumed session Watch the PR [sid-stop]')).toBe('resumed session Watch the PR [sid-stop]');
  });

  // The server does not count a fire whose delivery is still being retried (the
  // daemon still owns it), so the tally must not read it as the newest landed one.
  it('never reports a still-retrying delivery as landed', () => {
    const landedAt = NOW - 600_000;
    const state = {
      fireCount: 3,
      fireLog: [
        { atMs: NOW - 1000, outcome: 'fired' as const, seq: 4, delivery: { status: 'retrying' as const } },
        { atMs: landedAt, outcome: 'fired' as const, seq: 3, delivery: { status: 'ok' as const } },
      ],
    };
    expect(describeFireTally(state, NOW)).toBe('fired 3×, last 10m ago, one delivery retrying');
    // A trigger whose FIRST fire is mid-retry has fired, and has landed nothing.
    expect(describeFireTally({ fireLog: [state.fireLog[0]] }, NOW)).toBe('fired, delivery retrying');
  });

  it('says on the card when a fire never landed', () => {
    expect(describeLastCheck({ atMs: NOW - 120_000, outcome: 'fired', items: 2, error: 'delivery failed 3 times, giving up: host unreachable' }, NOW))
      .toBe('fired, 2 items but not delivered, 2m ago');
    // A retry is still in flight, which is not the same thing.
    expect(describeLastCheck({ atMs: NOW - 120_000, outcome: 'fired', items: 2, retryPending: true, error: 'host unreachable' }, NOW))
      .toBe('fired, 2 items, delivery retrying, 2m ago');
  });

  it('counts the tries on a fire that was given up on', () => {
    expect(describeAuditEntry({
      atMs: NOW, outcome: 'fired', items: 1, attempts: 3,
      delivery: { status: 'error', error: 'host unreachable' },
    })).toBe('fired, 1 new item → not delivered after 3 tries: host unreachable');
  });

  // A replayed attempt can arrive after quiet checks pushed the fire's own row out
  // of checkLog, which appends a SECOND fired row for one fire.
  it('shows one row per fire even when checkLog holds two copies of it', () => {
    const fire = (atMs: number, attempts?: number) => ({
      atMs, outcome: 'fired' as const, seq: 7, epoch: 'e1',
      ...(attempts ? { attempts } : {}),
      delivery: { status: 'ok' as const, summary: 'sent to session x [abcd1234]' },
    });
    const rows = auditHistory({
      checkLog: [fire(NOW), { atMs: NOW - 1000, outcome: 'quiet' }, fire(NOW - 120_000)],
      fireLog: [fire(NOW, 3)],
    });
    expect(rows.map((r) => r.outcome)).toEqual(['fired', 'quiet']);
    // And the surviving copy is the fire-only one, which carries the real count.
    expect(rows[0].attempts).toBe(3);
    // With no checkLog at all the fires are still the history.
    expect(auditHistory({ fireLog: [fire(NOW)] })).toHaveLength(1);
    expect(auditHistory(undefined)).toEqual([]);
  });

  it('says plainly when a trigger has never fired', () => {
    expect(describeFireTally(undefined)).toBe('never fired yet');
    expect(describeFireTally({ lastCheck: { atMs: NOW, outcome: 'quiet' } })).toBe('never fired yet');
    expect(describeFireTally({ fireCount: 2, fireLog: [{ atMs: NOW - 180_000, outcome: 'fired' }] }, NOW))
      .toBe('fired 2×, last 3m ago');
    // A count with no log (the log scrolled past, or a pre-audit routine) still counts.
    expect(describeFireTally({ fireCount: 7 }, NOW)).toBe('fired 7×');
  });

  it('prints an audit clock even for a broken timestamp', () => {
    expect(auditClock(Number.NaN)).toBe('--:--');
    expect(auditClock(NOW, NOW)).toMatch(/^\d{1,2}:\d{2}\s[AP]M$/);
  });

  // A replayed fire can be days old; "06:12" alone would read as this morning.
  it('dates a row from another day, and only then', () => {
    expect(auditClock(NOW - 60_000, NOW)).not.toMatch(/[A-Za-z]{3}/);
    const twoDaysAgo = auditClock(NOW - 2 * 86_400_000, NOW);
    expect(twoDaysAgo).toMatch(/^[A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2}\s[AP]M$/);
  });

  it('a backlog delivered as one envelope reads as one row, with how late it was', () => {
    expect(describeAuditEntry({
      atMs: NOW, outcome: 'fired', seq: 1, items: 9, coalesced: 7,
      firstAtMs: NOW - 43 * 3_600_000, deliveredAtMs: NOW + 60_000,
      delivery: { status: 'ok', summary: 'resumed session Slack sweep [ab0082cd]' },
    })).toBe('7 fires, 9 new items → resumed session Slack sweep [ab0082cd], 43h late');
    // A single late fire, and a batch that has not landed yet (no lateness claim).
    expect(describeAuditEntry({
      atMs: NOW, outcome: 'fired', items: 1, deliveredAtMs: NOW + 12 * 60_000,
      delivery: { status: 'ok', summary: 'sent to session x [abcd1234]' },
    })).toBe('fired, 1 new item → sent to session x [abcd1234], 12m late');
    expect(describeAuditEntry({
      atMs: NOW, outcome: 'fired', items: 3, coalesced: 3, attempts: 2,
      delivery: { status: 'retrying' },
    })).toBe('3 fires, 3 new items → delivery retrying after 2 tries');
  });

  it('the tally names the newest fire by fire time, not the last one written', () => {
    expect(describeFireTally({
      fireCount: 9,
      fireLog: [
        { atMs: NOW - 43 * 3_600_000, outcome: 'fired', delivery: { status: 'ok' } },
        { atMs: NOW - 180_000, outcome: 'fired', delivery: { status: 'ok' } },
      ],
    }, NOW)).toBe('fired 9×, last 3m ago');
  });

  it('orders the History rows by their own time, even from a list stored out of order', () => {
    const rows = auditHistory({
      checkLog: [
        { atMs: NOW - 43 * 3_600_000, outcome: 'fired', seq: 1, epoch: 'e', delivery: { status: 'ok' } },
        { atMs: NOW, outcome: 'quiet' },
        { atMs: NOW - 60_000, outcome: 'quiet' },
      ],
    });
    expect(rows.map((r) => r.atMs)).toEqual([NOW, NOW - 60_000, NOW - 43 * 3_600_000]);
  });
});

describe('a clock routine on a host, and the runs this server makes itself', () => {
  it('a Claude Code clock says its runs wait on the host for the Mac; a session clock fires while it sleeps', () => {
    expect(clockHostTitle('devbox')).toContain('fires while this Mac sleeps');
    expect(clockHostTitle('devbox', 'session')).toContain('fires while this Mac sleeps');
    const code = clockHostTitle('devbox', 'claude-code');
    expect(code).toContain('waits there');
    expect(code).not.toContain('fires while this Mac sleeps');
    // A host that starts the run itself (clock-host-start-v1) says so instead.
    const starts = clockHostTitle('devbox', 'claude-code', true);
    expect(starts).toContain('starts there on time');
    expect(starts).not.toContain('waits there');
    expect(clockHostTitle('devbox', 'session', true)).toContain('fires while this Mac sleeps');
  });

  it('a Claude Code run that came due with its clock on a host reads as waiting for the Mac', () => {
    const due = { enabled: true, executor: { type: 'claude-code' }, state: { clockHost: 'devbox', nextRunAtMs: NOW - 2 * 3_600_000 } };
    expect(describeClockWait(due, NOW)).toBe('Due 2h ago: waiting on devbox for this Mac to start it');
    expect(describeClockWait({ ...due, state: { ...due.state, nextRunAtMs: NOW + 60_000 } }, NOW)).toBeNull();
    expect(describeClockWait({ ...due, executor: { type: 'session' } }, NOW)).toBeNull();
    expect(describeClockWait({ ...due, state: { nextRunAtMs: NOW - 1 } }, NOW)).toBeNull();
    expect(describeClockWait({ ...due, enabled: false }, NOW)).toBeNull();
    expect(describeClockWait({ ...due, state: { ...due.state, runningAtMs: NOW } }, NOW)).toBeNull();
    // The host starts it itself: the Mac only waits to hear about it.
    expect(describeClockWait({ ...due, state: { ...due.state, clockStarts: true } }, NOW)).toBe('Due 2h ago: waiting on devbox');
  });

  it('runs with no daemon seq (this server’s timer, Run now) are separate rows, and Run now says so', () => {
    const run = (atMs: number, manual?: true) => ({ atMs, outcome: 'fired' as const, delivery: { status: 'ok' as const, summary: 'sent to session [ab12]' }, ...(manual ? { manual } : {}) });
    const rows = auditHistory({ fireLog: [run(NOW, true), run(NOW - 3_600_000), run(NOW - 7_200_000)] });
    expect(rows).toHaveLength(3);
    expect(describeAuditEntry(rows[0])).toBe('run now → sent to session [ab12]');
    expect(describeAuditEntry(rows[1])).toBe('fired → sent to session [ab12]');
  });
});

// 2026-11-08, a trigger sweep: check scripts whose call timeouts times their retries passed
// the limit were killed before the retry ran, and no card showed the limit.
describe('the trigger card\'s time limit', () => {
  const killedText = 'check killed at the 120 s limit (timeoutSeconds): it was still running';

  it('shows the limit and the last run, and says when the run came close or was killed', () => {
    expect(describeRunTime(undefined, {})).toEqual({ text: 'time limit 30 s', near: false });
    expect(describeRunTime({ atMs: NOW, outcome: 'quiet', durationMs: 4_000 }, { timeoutSeconds: 120 }))
      .toEqual({ text: 'time limit 120 s · last run 4 s', near: false });
    expect(describeRunTime({ atMs: NOW, outcome: 'fired', items: 1, durationMs: 72_000 }, { timeoutSeconds: 120 }))
      .toEqual({ text: 'time limit 120 s · last run 72 s, over half of it', near: true });
    expect(describeRunTime({ atMs: NOW, outcome: 'error', error: killedText, killedAtLimit: true, durationMs: 120_300 }, { timeoutSeconds: 120 }))
      .toEqual({ text: 'time limit 120 s · last run killed at the limit', near: true });
    // Stored before Walnut reworded it: the daemon's own words still read as a kill.
    expect(describeRunTime({ atMs: NOW, outcome: 'error', error: 'check timed out after 434s', durationMs: 434_000 }, { timeoutSeconds: 120 }).text)
      .toBe('time limit 120 s · last run killed at the limit');
  });

  it('a run under an older limit says that limit, after the limit was raised', () => {
    const old30 = { atMs: NOW, outcome: 'error' as const, error: 'check timed out after 30s', durationMs: 30_100, limitSeconds: 30 };
    expect(describeRunTime(old30, { timeoutSeconds: 120 })).toEqual({ text: 'time limit 120 s · last run killed at its 30 s limit then', near: true });
    expect(describeAuditEntry(old30, { timeoutSeconds: 120 })).toBe('check error: check killed at the 30 s limit (timeoutSeconds): it was still running');
    expect(describeRunTime({ atMs: NOW, outcome: 'quiet', durationMs: 20_000, limitSeconds: 30 }, { timeoutSeconds: 120 }))
      .toEqual({ text: 'time limit 120 s · last run 20 s of its 30 s limit then, over half of it', near: true });
  });

  it('the last check line and the History row say a kill at the limit, also in the old words', () => {
    const old = { atMs: NOW - 180_000, outcome: 'error' as const, error: 'check timed out after 434s', durationMs: 434_000 };
    expect(describeLastCheck(old, NOW, { timeoutSeconds: 120 })).toBe(`error: ${killedText}, 3m ago`);
    expect(describeAuditEntry(old, { timeoutSeconds: 120 })).toBe(`check error: ${killedText}`);
    expect(describeAuditEntry({ ...old, error: killedText, killedAtLimit: true }, { timeoutSeconds: 120 })).toBe(`check error: ${killedText}`);
  });

  it('a History row that finished over half its limit says so; one well inside it does not', () => {
    expect(describeAuditEntry({ atMs: NOW, outcome: 'quiet', reason: 'fire-false', durationMs: 20_000 }, { timeoutSeconds: 30 }))
      .toBe('quiet — the script said no · ran 20 s, over half its 30 s limit');
    expect(describeAuditEntry({ atMs: NOW, outcome: 'quiet', reason: 'fire-false', durationMs: 2_000 }, { timeoutSeconds: 30 }))
      .toBe('quiet — the script said no');
  });
});
// Hand-written steps and ranges read as words, not as the expression (2026-11-04,
// the iPhone gate: rows showed "*/15 9-17 * * 1-5" as it is).
describe('describeSchedule: stepped and ranged cron', () => {
  const said = (expr: string) => describeSchedule({ kind: 'cron', expr }).replace(/\s/g, ' ')
  it('says a minute step, inside an hour range and on weekdays', () => {
    expect(said('*/15 9-17 * * 1-5')).toBe('Every 15 min from 9:00 AM to 5:45 PM, weekdays')
    expect(said('*/5 * * * *')).toBe('Every 5 min')
  })
  it('says an hour step and an hourly range', () => {
    expect(said('0 */3 * * *')).toBe('Every 3 hours at :00')
    expect(said('0 9-17 * * 1-5')).toBe('Hourly at :00 from 9:00 AM to 5:00 PM, weekdays')
  })
  it('says a day step', () => {
    expect(said('30 20 */2 * *')).toBe('Every 2 days at 8:30 PM')
  })
  it('says a day range and a day list in words', () => {
    expect(said('15 22 * * 0-4')).toBe('Sunday to Thursday at 10:15 PM')
    // A range that wraps past Saturday starts after the gap.
    expect(said('15 22 * * 5-7')).toBe('Friday to Sunday at 10:15 PM')
    expect(said('0 9 * * 1,3,5')).toBe('Mon/Wed/Fri at 9:00 AM')
    expect(said('0 9 * * 0-6')).toBe('Every day at 9:00 AM')
    expect(said('0 9 * * 7')).toBe('Sundays at 9:00 AM')
    expect(said('*/15 * * * 1,3')).toBe('Every 15 min on Mon/Wed')
    expect(said('*/15 * * * 2-4')).toBe('Every 15 min, Tuesday to Thursday')
  })
  it('reads what it cannot say as a custom schedule, the expression in the title', () => {
    expect(said('*/7 * * * 2,4')).toBe(CUSTOM_SCHEDULE)
    // A step that does not divide the hour or the day is not an even interval.
    expect(said('*/45 * * * *')).toBe(CUSTOM_SCHEDULE)
    expect(said('0 */13 * * *')).toBe(CUSTOM_SCHEDULE)
    expect(said('0 9 * 1-6 *')).toBe(CUSTOM_SCHEDULE)
    expect(scheduleTitle({ kind: 'cron', expr: '0 9 * 1-6 *' })).toBe('Cron expression: 0 9 * 1-6 *')
    expect(scheduleTitle({ kind: 'cron', expr: '0 9 * * *', tz: 'UTC' })).toBe('Cron expression: 0 9 * * * (UTC)')
    expect(scheduleTitle({ kind: 'every', everyMs: 60_000 })).toBeUndefined()
  })
})

describe('describeExecutorBadge', () => {
  it('names another machine, never this one', () => {
    expect(describeExecutorBadge({ type: 'claude-code', config: {} }, { 'claude-code': 'Claude Code' })).toBe('Claude Code');
    expect(describeExecutorBadge({ type: 'claude-code', config: { host: 'local' } }, { 'claude-code': 'Claude Code' })).toBe('Claude Code');
    expect(describeExecutorBadge({ type: 'claude-code', config: { host: 'devbox' } }, { 'claude-code': 'Claude Code' })).toBe('Claude Code @ devbox');
  });
});

describe('describeAway', () => {
  it('stands in for the next run when none will come, and says nothing otherwise', () => {
    expect(describeAway({ check: {}, away: { asleep: true } })).toBe('Not checking while its pod sleeps')
    expect(describeAway({ check: {}, away: {} })).toBe('Not checking: its host is out of reach')
    expect(describeAway({ away: {} })).toBe('Not running: its host is out of reach')
    expect(describeAway({ check: {} })).toBeNull()
  })
})
