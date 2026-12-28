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
    'How fast voice mode reads answers aloud, on every device: set it when the user asks for faster, slower or back to how it was; '
    + 'with no argument it only reads. The next sentence is read at the new speed, so your answer itself lets them hear it: '
    + 'keep that to one short sentence and ask nothing. The answer\'s `was` is the speed before, for when they want it back.',
  input: {
    speed: z.number().min(0.5).max(1.5).optional()
      .describe('1 is the voice\'s own speed. "A bit faster" is about 0.15 more than now; 1.5 is the most'),
  },
  bind: { method: 'PUT', path: '/voice/settings' },
  mapResult: ({ body }) => {
    const b = body as { speed: number; was?: { speed: number } }
    return withOutcome({ ...b },
      b.was ? `Answers are now read at ${b.speed} (was ${b.was.speed}).` : `Answers are read at ${b.speed}; nothing changed.`,
      b.was ? 'Say so in one short sentence: it is read at the new speed.' : 'Nothing else is required.')
  },
  tags: { readonly: false, remote: 'allow' },
})
