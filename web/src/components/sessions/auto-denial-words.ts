import type { SessionRecord } from '@/types/session';

type AutoDenial = NonNullable<SessionRecord['autoPermissionDenial']>;

/** Claude Code's reason a call went unchecked, in words; an unknown reason gets none. */
const UNCHECKED_REASON: Record<string, string> = {
  no_check_in_session: 'Its safety check does not run in this session, for example behind a gateway that does not pass it through.',
  no_verdict: 'Its safety check gave no verdict, as in an outage.',
};

/** What the Auto refusal notice says, before "Switch to asking". Calls auto mode judged and calls
 *  it could not check (Claude Code 2.1.339+) are told apart: an unchecked call was never judged unsafe. */
export function autoDenialWords(denial: AutoDenial): string {
  const uncheckedTools = denial.unchecked?.tools ?? [];
  const judged = denial.tools.filter(tool => !uncheckedTools.includes(tool));
  const parts: string[] = [];
  if (judged.length) parts.push(`Tool calls were refused in Auto mode: ${judged.join(', ')}. Claude Code did not provide a reason.`);
  if (uncheckedTools.length) {
    parts.push(`Auto mode could not check ${judged.length ? 'other' : 'these'} tool calls, so Claude Code refused them: ${uncheckedTools.join(', ')}.`);
    const why = UNCHECKED_REASON[denial.unchecked!.reason];
    if (why) parts.push(why);
  }
  return parts.join(' ');
}
