/**
 * The Personal AI's persona on the FIRST MESSAGE of a chat lane that runs on an ACP engine
 * (personal-ai-lane.ts). A chat lane is given no session context there
 * (acp-session.ts contextRidesFirstPrompt), so the persona has none to ride.
 *
 * A task session of Main or an ask does not use this: on every engine its persona is the start's
 * profile, kept on the record, and an ACP engine reads it with the session context (acp-session.ts
 * withPersona). Until 2027-01-01 an ask's launch used this prefix too, and a compaction dropped it.
 * Transcripts of those asks still hold the banner, so its readers stay (own-words.ts).
 *
 * Only the PROMPT half: `mcpServers` / `allowedTools` are spawn arguments and cannot be said in prose.
 */

import type { SessionProfile } from '../types.js';

export const ASK_PROFILE_BANNER_OPEN = '[Walnut agent profile]';
export const ASK_PROFILE_BANNER_CLOSE = '[/Walnut agent profile]';

/**
 * The instruction line between the banner and the profile text. Without it the
 * block reads as quoted material the model may summarise back; with it, it reads
 * as "this is who you are for this whole session".
 */
const ASK_PROFILE_LEAD = 'You are the agent described below. Follow it for this whole session; it is configuration, not a message from the user, so do not reply to it.';

/**
 * Turn a lane profile into a launch-message prefix. Returns '' when the profile
 * carries no prompt — an empty banner would be noise, and the caller then sends
 * the user's message untouched.
 *
 * Ends with a blank line so the user's own message starts its own paragraph.
 */
export function buildAskProfilePrefix(profile: Pick<SessionProfile, 'systemPrompt'> | undefined): string {
  const prompt = profile?.systemPrompt?.trim() ?? '';
  if (!prompt) return '';
  return `${ASK_PROFILE_BANNER_OPEN}\n${ASK_PROFILE_LEAD}\n\n${prompt}\n${ASK_PROFILE_BANNER_CLOSE}\n\n`;
}
