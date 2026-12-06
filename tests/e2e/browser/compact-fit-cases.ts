/**
 * The compact card above a chat, one seeded card per kind of optional row (thread-compact-fit.spec.ts),
 * and the plain card they are measured against. tests/web/top-card-rows-guard.test.ts reads these
 * names: every row the card draws on a condition is one of these kinds, or says why the compact
 * boxed card never draws it.
 */
export const ROW_CASES = {
  plain: 'th-00000000c001',
  line: 'th-00000000c002',
  chips: 'th-00000000c003',
  lineChips: 'th-00000000c004',
  title: 'th-00000000c005',
  banner: 'th-00000000c006',
  /** Every optional row at once: the line, chips, a two-line title, a banner (and the id line in its own pass). */
  all: 'th-00000000c007',
} as const

export type RowCase = keyof typeof ROW_CASES
