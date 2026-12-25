/**
 * Every thread card that shows words for him has exactly one place to reply, with the other thread
 * experiments all on, and what that place does on single cards: thread-card-one-reply-place.cases.ts.
 */
import { defineOneReplyPlaceCards, defineOneReplyPlaceWalk } from './thread-card-one-reply-place.cases'

defineOneReplyPlaceWalk('many')
defineOneReplyPlaceCards()
