/**
 * The keyframes that turn from a start of their own. tests/web/spin-guard.test.ts holds every
 * other turn to `spin`; tests/web/spinner-guard.test.ts reads what turns by these too. Each with
 * why it is not `spin`.
 */
export const OWN_TURN: Record<string, string> = {
  'attachment-ring-wait': 'the upload ring rests a quarter turn back (its fill starts at twelve o\'clock), so its turn starts and ends there; it turns slowly on purpose while the connection is away',
  'unpaired-notice-spin': 'the sign-in page is drawn even when the global stylesheets did not load (main.tsx renders it alone), so motion.css may not be there: it brings the same turn at the same pace with it',
};
