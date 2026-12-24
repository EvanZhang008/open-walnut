/** A mask in a settings field is one piece: kept as it is, replaced whole, or emptied; never mixed with typed text. */
import { describe, expect, it } from 'vitest'
import { editOverMask } from '../../web/src/components/settings/inputs/masked-secret'

const MASK = `${'\u2022'.repeat(8)}wxyz`

describe('editOverMask', () => {
  it('what replaces it is the new value, whole, also when it ends like the mask', () => {
    expect(editOverMask(MASK, 'made-up-new-key')).toBe('made-up-new-key')
    expect(editOverMask(MASK, 'made-up-key-wxyz')).toBe('made-up-key-wxyz')
    expect(editOverMask(MASK, '')).toBe('')
  })
  it('deleting a part of it empties the field: what is left is no key', () => {
    expect(editOverMask(MASK, 'wxyz', true)).toBe('')
    expect(editOverMask(MASK, MASK.slice(1), true)).toBe('')
    // One typed character that the tail happens to hold is still typed.
    expect(editOverMask(MASK, 'w')).toBe('w')
  })
  it('the mask left alone, or with text landed inside it, is still the saved value', () => {
    for (const next of [MASK, MASK + MASK, `${MASK}n`, `${MASK.slice(0, 3)}made-up${MASK.slice(3)}`]) expect(editOverMask(MASK, next)).toBe(MASK)
  })
})
