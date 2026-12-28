/**
 * The voice that reads answers aloud (GET and PUT /api/v1/voice/settings, src/web/routes/voice-v1.ts),
 * for an agent the user tells "read faster": it understands the words and picks the number. The voice
 * hint names this op (src/core/sessions/voice-reply.ts), so only a spoken message carries it.
 */

import { z } from 'zod'
import { defineOp } from './registry.js'
import { withOutcome } from './outcome.js'

defineOp({
  name: 'voice_settings',
  title: 'Set how fast answers are read aloud',
  description:
    'How fast voice mode reads answers aloud on the web, the Mac and the iPhone (an iPhone app older than build 393 keeps its own speed: say so to a user who talks from it and hears no change): set it when the user asks for faster, slower or back to how it was; '
    + 'with no argument it only reads. The next sentence is read at the new speed, so your answer itself lets them hear it: '
    + 'keep that to one short sentence and ask nothing. The answer\'s `was` is the speed before, for when they want it back.',
  input: {
    speed: z.number().min(0.5).max(1.5).optional()
      .describe('1 is the voice\'s own speed. "A bit faster" is about 0.15 more than now; 1.5 is the most'),
  },
  bind: { method: 'PUT', path: '/voice/settings' },
  mapResult: ({ body }) => {
    const b = body as { speed: number; min: number; max: number; follows: boolean; was?: { speed: number } }
    const end = b.speed >= b.max ? ' That is the fastest.' : b.speed <= b.min ? ' That is the slowest.' : ''
    return withOutcome({ ...b },
      !b.follows ? `The speed is saved as ${b.speed}${b.was ? ` (was ${b.was.speed})` : ''}; what ElevenLabs reads keeps its own speed.`
        : (b.was ? `Answers are now read at ${b.speed} (was ${b.was.speed}).` : `Answers are read at ${b.speed}.`) + end,
      !b.follows ? 'Tell the user that: with ElevenLabs reading, they will not hear a difference.'
        : b.was ? 'Say so in one short sentence: it is read at the new speed.' : 'Tell the user only what they asked.')
  },
  tags: { readonly: false, remote: 'allow', primaryOnly: true },
})
