/**
 * Editing a field that shows a saved secret as the server sends it: a mask (eight bullets, and the
 * last 4 characters of a long one, src/core/config-secret-shape.ts), never the value.
 *
 * A mask is one piece, never text to edit: the field keeps all of it selected (SecretInput), so what
 * the person types or pastes replaces it whole, and Delete empties the field, which removes the
 * saved value where the form saves an empty one. Sent back as it is, it keeps the saved value.
 */
import { isMaskedSecret } from '../../../../../src/core/config-secret-shape'

export { isMaskedSecret }

/**
 * The field's new value when `mask` was shown in it and the input now reads `next`. Text that landed
 * inside the mask all the same (a drop at a point in it) leaves the saved value: which characters
 * are the person's cannot be told from the mask's own tail, and a guess would save a wrong key.
 * `deleting`: a part of the mask was deleted, which empties the field; what is left is no key.
 */
export function editOverMask(mask: string, next: string, deleting = false): string {
  if (deleting) return ''
  return next.includes('\u2022') ? mask : next
}
