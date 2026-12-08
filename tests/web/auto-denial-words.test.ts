import { describe, expect, it } from 'vitest'
import { autoDenialWords } from '../../web/src/components/sessions/auto-denial-words'

const at = '2026-12-08T00:00:00.000Z'

describe('the Auto refusal notice words', () => {
  it('a judged refusal keeps its words', () => {
    expect(autoDenialWords({ tools: ['Bash'], at })).toBe('Tool calls were refused in Auto mode: Bash. Claude Code did not provide a reason.')
  })
  it('an unchecked refusal never reads as judged, and says why for each known reason', () => {
    expect(autoDenialWords({ tools: ['Bash'], at, unchecked: { tools: ['Bash'], reason: 'no_check_in_session' } }))
      .toBe('Auto mode could not check these tool calls, so Claude Code refused them: Bash. Its safety check does not run in this session, for example behind a gateway that does not pass it through.')
    expect(autoDenialWords({ tools: ['Bash'], at, unchecked: { tools: ['Bash'], reason: 'no_verdict' } }))
      .toBe('Auto mode could not check these tool calls, so Claude Code refused them: Bash. Its safety check gave no verdict, as in an outage.')
    expect(autoDenialWords({ tools: ['Bash'], at, unchecked: { tools: ['Bash'], reason: 'some_new_reason' } }))
      .toBe('Auto mode could not check these tool calls, so Claude Code refused them: Bash.')
  })
  it('a turn with both names each group', () => {
    expect(autoDenialWords({ tools: ['Bash', 'Write'], at, unchecked: { tools: ['Write'], reason: 'no_verdict' } }))
      .toBe('Tool calls were refused in Auto mode: Bash. Claude Code did not provide a reason. Auto mode could not check other tool calls, so Claude Code refused them: Write. Its safety check gave no verdict, as in an outage.')
  })
})
