/**
 * Guard: a reply with words files its answer exactly once, whatever lines it carries. One slice of its
 * cases, on a server of its own: the cases, the walk and the slices are in tests/e2e/reply-answer-once-guard-cases.ts.
 */
import { vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-answer-once-guard-joins-2'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { acrossTreeTests, sliceSuite } from './reply-answer-once-guard-cases.js'

sliceSuite('reply-answer-once-guard-joins-2', acrossTreeTests)
