import type { SessionRecord } from '@/types/session';
import { AUTO_CHECK_VERSION } from '@/utils/auto-limit-words';

type AutoDenial = NonNullable<SessionRecord['autoPermissionDenial']>;

/** Claude Code's reason a call went unchecked, in words; an unknown reason gets none. */
const UNCHECKED_REASON: Record<string, string> = {
  no_check_in_session: 'Its safety check does not run in this session, for example behind a gateway that does not pass it through.',
  no_verdict: 'Its safety check gave no verdict, as in an outage.',
  other_model: 'Its safety check runs on Claude models only.',
};

function whyUnchecked(u: NonNullable<AutoDenial['unchecked']>): string | undefined {
  if (u.reason !== 'cli_too_old') return UNCHECKED_REASON[u.reason];
  return `Its safety check needs Claude Code ${AUTO_CHECK_VERSION} or later${u.version ? `, and this session runs ${u.version}` : ''}. Update Claude Code on this session's machine to use Auto again.`;
}

/** What the Auto refusal notice says, before "Switch to asking". Calls auto mode judged and calls
 *  it could not check (Claude Code 2.1.339+) are told apart: an unchecked call was never judged unsafe. */
export function autoDenialWords(denial: AutoDenial): string {
  const uncheckedTools = denial.unchecked?.tools ?? [];
  const judged = denial.tools.filter(tool => !uncheckedTools.includes(tool));
  const parts: string[] = [];
  if (denial.unchecked && !denial.tools.length) return ['Claude Code could not run this session in Auto mode.', whyUnchecked(denial.unchecked)].filter(Boolean).join(' ');
  if (judged.length) parts.push(`Tool calls were refused in Auto mode: ${judged.join(', ')}. Claude Code did not provide a reason.`);
  if (uncheckedTools.length) {
    parts.push(`Auto mode could not check ${judged.length ? 'other' : 'these'} tool calls, so Claude Code refused them: ${uncheckedTools.join(', ')}.`);
    const why = whyUnchecked(denial.unchecked!);
    if (why) parts.push(why);
  }
  return parts.join(' ');
}
