/**
 * QA r27 item 1 on the child's chat: a reply line with apart= and no title gives his tangent a card of
 * its own (tests/helpers/apart-bare-walk.ts has the shape and what it found before).
 * What's real: server, routes, stores, the send path, the Stop check, the turn end, the card lines,
 * the history route. Mocked: constants, the daemon file reader, the CLI, the model's reads. Invented garden data.
 */
import { vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-apart-bare-child-e2e', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
vi.mock('../../src/core/org/thread-layers-auto.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/org/thread-layers-auto.js')>()),
  noteTurnPlaced: async () => {},
}))

import { apartBareWalk } from '../helpers/apart-bare-walk.js'

apartBareWalk('child', '5e55104a-0000-4000-8000-0000000027c1')
