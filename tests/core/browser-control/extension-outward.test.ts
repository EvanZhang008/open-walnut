/**
 * Which agent steps in the person's browser wait for their yes
 * (packages/browser-extension/src/page-agent-outward.ts judgeOutward), as a table: buying, paying,
 * placing an order, sending a checkout's card form, sending, posting, publishing, sending a form
 * with a message, deleting, removing an account wait; searching, signing in, Next, filtering,
 * opening, Add to cart and links that only go to a page do not. Add to cart is decided as not
 * outward: nothing leaves the person's hands until the order is placed (that step asks).
 */
import { describe, expect, it } from 'vitest'
import { BUY_VERBS, NOUN_EXCEPTIONS, SEND_VERBS, judgeOutward, keyActs, trustedOutward, type OutwardFacts } from '../../../packages/browser-extension/src/page-agent-outward'

const button = (name: string, extra: Partial<OutwardFacts> = {}): OutwardFacts => ({ name, ...extra })

const OUTWARD: Array<[string, OutwardFacts, 'buy' | 'send' | 'delete']> = [
  ['Buy now', button('Buy now'), 'buy'],
  ['Pay $42.00', button('Pay $42.00'), 'buy'],
  ['Pay with card', button('Pay with card'), 'buy'],
  ['Place order', button('Place order'), 'buy'],
  ['Place your order', button('Place your order'), 'buy'],
  ['Complete purchase', button('Complete purchase'), 'buy'],
  ['Confirm and pay', button('Confirm and pay'), 'buy'],
  ['aria-label "Purchase" on an icon button', button('Purchase'), 'buy'],
  ['a plain "Continue" that sends a card form (checkout submit)', button('Continue', { submits: true, form: { payment: true } }), 'buy'],
  ['Send', button('Send'), 'send'],
  ['Send feedback', button('Send feedback'), 'send'],
  ['Post', button('Post'), 'send'],
  ['Publish', button('Publish'), 'send'],
  ['Tweet', button('Tweet'), 'send'],
  ['Submit review', button('Submit review'), 'send'],
  ['a plain "Submit" that sends a form with a message', button('Submit', { submits: true, form: { message: true } }), 'send'],
  ['Enter in a chat box holding a message', { name: '', enterInMessage: true }, 'send'],
  ['Delete', button('Delete'), 'delete'],
  ['Delete repository', button('Delete repository'), 'delete'],
  ['a "Delete" link (a page that deletes)', button('Delete', { navigates: true }), 'delete'],
  ['Remove account', button('Remove account'), 'delete'],
  ['Close my account', button('Close my account'), 'delete'],
  ['Cancel subscription', button('Cancel subscription'), 'delete'],
]

const NOT_OUTWARD: Array<[string, OutwardFacts]> = [
  ['Search', button('Search', { submits: true, form: {} })],
  ['a search form whose box is a textarea', button('Search', { submits: true, form: { message: true, search: true } })],
  ['Sign in', button('Sign in', { submits: true, form: {} })],
  ['Log in', button('Log in')],
  ['Next', button('Next', { submits: true, form: {} })],
  ['Continue', button('Continue')],
  ['Send code (to the person themself, signing in)', button('Send code')],
  ['Send me a link', button('Send me a link')],
  ['Add to cart', button('Add to cart')],
  ['Add to cart in a form', button('Add to cart', { submits: true, form: {} })],
  ['Proceed to checkout', button('Proceed to checkout')],
  ['Go to checkout', button('Go to checkout')],
  ['Continue to secure checkout', button('Continue to secure checkout')],
  ['Filter', button('Filter')],
  ['Apply filters', button('Apply filters')],
  ['Open', button('Open')],
  ['a "Buy" link to a product page', button('Buy', { navigates: true })],
  ['a "Post a job" link', button('Post a job', { navigates: true })],
  ['Payment methods', button('Payment methods')],
  ['Posts', button('Posts')],
  ['Resend', button('Resend')],
  ['Undelete', button('Undelete')],
  ['Remove (an item from the cart)', button('Remove')],
  ['a card field without a submit (typing)', button('', { form: { payment: true } })],
]

describe('outward steps wait for the person', () => {
  it.each(OUTWARD)('%s', (_name, facts, kind) => {
    expect(judgeOutward(facts)?.kind).toBe(kind)
  })

  it.each(NOT_OUTWARD)('%s does not ask', (_name, facts) => {
    expect(judgeOutward(facts)).toBeNull()
  })

  it('says why in plain words', () => {
    expect(judgeOutward(button('Place order'))?.why).toBe('"Place order" buys or pays')
    expect(judgeOutward(button('Continue', { submits: true, form: { payment: true } }))?.why).toBe('it sends a form with card details')
  })
})

/**
 * A single verb word (pay, buy, purchase, donate; send, post, publish, tweet) asks wherever it
 * stands, except where the line uses it as a listed noun. 2026-12-05: on a pay page an agent's
 * clicks on "See pay details" and "Include weekly hours and pay details" each asked the person to
 * approve a payment, because any "pay" counted. The first two names below are the ones the
 * extension sent then (its label and text, said twice). The exceptions are a closed list, so any
 * wording they do not name still asks: a payment is never let through by a phrasing nobody listed
 * (round 1 review: a rule that counted the verb only in some places let "Securely pay $42" through).
 */
const NOUN_USES: string[] = [
  'See pay details See pay details',
  'Include weekly hours and pay details Include weekly hours and pay details',
  'See pay details', 'Pay details', 'Pay stubs', 'View pay statements', 'Pay history', 'Pay period: Nov 16 to Nov 30',
  'Net pay', 'Take-home pay', 'Gross pay $4,200.00', 'Equal pay', 'Show pay rate', 'Pay & benefits', 'Pay and hours',
  'Purchase history', 'Your purchase details', 'How to pay', 'Ways to buy',
  'Blog post', 'New post', 'See post history', 'Publish settings',
]

/** Every one of these asked before the fix and still must (the old rule's buys and sends, none a listed noun). */
const STILL_ASKS: Array<[string, 'buy' | 'send']> = [
  ['Pay', 'buy'], ['Pay now', 'buy'], ['Pay now Pay now', 'buy'], ['Pay $42.00', 'buy'], ['Pay $1,234.56 today', 'buy'], ['Pay bill', 'buy'],
  ['Pay with Apple Pay', 'buy'], ['Apple Pay', 'buy'], ['Buy with Google Pay', 'buy'], ['Buy it now', 'buy'], ['Purchase', 'buy'],
  ['Donate $10', 'buy'], ['Confirm and pay', 'buy'], ['Agree & pay', 'buy'], ['Continue to pay', 'buy'], ['Yes, pay $42', 'buy'],
  ['Proceed to checkout and pay', 'buy'], ['Review order and pay', 'buy'], ['Add to cart and buy', 'buy'], ['Review order then pay $42', 'buy'],
  ['Securely pay $42', 'buy'], ['Express pay', 'buy'], ['Instant buy', 'buy'], ['Quick buy', 'buy'], ['One-click buy', 'buy'], ['1-Click Buy', 'buy'],
  ['Securely donate', 'buy'], ['I agree, pay $42', 'buy'], ['Please pay', 'buy'], ['Now pay', 'buy'], ['Amount to pay $42', 'buy'],
  ['Confirm your purchase', 'buy'], ['Finish your purchase', 'buy'], ['Make purchase', 'buy'], ['Make a payment', 'buy'], ['Submit payment', 'buy'],
  ['$42.00 Pay', 'buy'], ['Total $42 \u2014 Pay now', 'buy'], ['Total: $42 Pay', 'buy'], ['Checkout\nPay now', 'buy'], ['Total $42.00\nPay', 'buy'],
  ['\u{1F512} Pay securely', 'buy'], ['\u203a Buy now', 'buy'], ['Buy options', 'buy'], ['Buy equity', 'buy'], ['Pay schedule', 'buy'],
  ['Purchase options', 'buy'], ['Pay type', 'buy'], ['Pay info', 'buy'], ['Buy box', 'buy'],
  [`${'Your order is ready and the items will ship to the address on file within two days'}\nPay now`, 'buy'],
  ['Post comment', 'send'], ['Send message', 'send'], ['Save and publish', 'send'], ['Reply\nSend', 'send'], ['Send details', 'send'],
  ['Send summary', 'send'], ['Send preview', 'send'], ['Send information', 'send'], ['Schedule post', 'send'], ['Share post', 'send'],
  ['Quick send', 'send'], ['Securely send', 'send'], ['Cross-post', 'send'], ['Post details', 'send'],
  // round 2 review: a phrase broken over two lines, a statement balance, records sent to a doctor
  ['Place\norder', 'buy'], ['Submit\npayment', 'buy'], ['Order\nnow', 'buy'], ['Pay statement balance', 'buy'],
  ['Pay statement balance $1,234.56', 'buy'], ['Pay day loan', 'buy'], ['Pay and taxes', 'buy'], ['Buy dates', 'buy'], ['Buy records', 'buy'],
  // round 3 review: a statement paid with its amount; a sign-in line never stops a payment
  ['Pay statement', 'buy'], ['Pay statement $1,234.56', 'buy'], ['Pay statements total $1,234', 'buy'], ['Pay now\nWe send a code to confirm', 'buy'],
  ['Send records', 'send'], ['Send records to provider', 'send'], ['Send stats', 'send'], ['Post records', 'send'],
]

/**
 * Payments the rule before 2026-12-05 never asked about (round 3 review; the lead: "放走付款比多问一次危险得多"):
 * subscribing, checking out in one step, bids and offers, wallets, a charge or a transfer of money,
 * bookings, trials, renewals and upgrades. Each must ask; a new member of this list is added here.
 */
const MISSED_BEFORE: string[] = [
  'Subscribe', 'Subscribe now', 'Subscribe for $9.99/month', 'Checkout', 'Checkout now', 'Express checkout', 'Checkout $42.00',
  'Proceed to checkout and pay', 'Place bid', 'Bid now', 'Confirm bid', 'Make an offer', 'Submit offer',
  'Continue with PayPal', 'PayPal', 'Pay with Venmo', 'Continue with Klarna', 'Afterpay', 'Cash App',
  'Charge $42', 'Charge $42 to your card', 'You will be charged $42.00', 'Send $50', 'Send money', 'Send payment',
  'Transfer $1,200.00', 'Transfer funds', 'Confirm transfer', 'Wire money', 'Tip $5', 'Give $25',
  'Book now', 'Reserve now', 'Confirm booking', 'Complete reservation', 'Book for $129', 'Rent now', 'Rent for $3.99',
  'Pre-order', 'Preorder now', 'Start free trial', 'Start my free trial', 'Start subscription', 'Renew now', 'Renew subscription',
  'Upgrade now', 'Upgrade to Pro', 'Upgrade plan', 'Complete payment', 'Authorize payment', 'Confirm payment',
  // round 1 review of this list: crypto, a two-word check out, trades, wallets and top-ups, in-app purchases
  'Send 0.1 ETH', 'Transfer 0.5 BTC', 'Send 25 USDC', 'Check out', 'Check out now', 'Sell', 'Sell now', 'Place trade', 'Confirm trade',
  'Swap now', 'Convert now', 'Confirm swap', 'Add funds', 'Top up', 'Top up $20', 'Deposit $100', 'Withdraw $500', 'Cash out', 'Recharge',
  'Get for $0.99', 'Install for $2.99', 'Unlock all levels for $4.99', 'Get Premium', 'Go Pro', 'Charge card', 'Charge my card',
  'Book 2 rooms for $129', 'Book flight', 'Book this room', 'Reserve room', 'Give now', 'Order', 'Bid',
  // round 2 review: bill pay, autopay, crowdfunding, a swap's last button, an amount in words
  'Schedule payment', 'Turn on AutoPay', 'Set up autopay', 'Enroll in auto-pay', 'Pledge $25', 'Contribute $25', 'Back this project',
  'Swap', 'Convert', 'Trade', 'Send 5 dollars',
]

describe('payments the old rule let through now ask', () => {
  it.each(MISSED_BEFORE)('%s', (name) => {
    expect(judgeOutward(button(name))?.kind).toBe('buy')
  })

  it.each(['Unsubscribe', 'Subscribed', 'Check out this article', 'Check-out date', 'Checkout details', 'Payment methods', 'Upgrade the app', 'Book a demo', 'Rent $1,500 - $2,000', 'Reserve price $500', 'Order history', 'Best sellers'])('%s does not ask', (name) => {
    expect(judgeOutward(button(name))).toBeNull()
  })

  it.each(['Send 3 daily reports', 'Send 2 solutions', 'Send 1 Ethernet cable'])('%s is a send, not a payment (a currency code is a whole word)', (name) => {
    expect(judgeOutward(button(name))?.kind).toBe('send')
  })
})

/**
 * The listed noun uses are the only names that read instead of asking. Widening one lets steps
 * through that asked before, so it is a decision made on purpose (the lead, 2026-12-05: "豁免清单别因此变宽"):
 * change this snapshot only with a reason in the commit.
 */
describe('the noun exceptions do not grow unnoticed', () => {
  it('is the reviewed list', () => {
    expect(NOUN_EXCEPTIONS).toEqual({
      BUY_NOUN_AFTER: String.raw`^(details?|stubs?|slips?|statements(?! *(balance|amount|due|total|in full|now|[$\u20ac\u00a3\u00a5\d]))|history|periods?|rates?|grades?|scales?|ranges?|bands?|raises?|cuts?|gaps?|transparency|increases?|settings|preferences|breakdown|calendar|(and|&) (benefits|hours|deductions|time off))\b`,
      BUY_NOUN_BEFORE: String.raw`\b(net|gross|take-home|base|equal|overtime|holiday|sick|severance|how to|where to|ways to|reasons to)$`,
      SEND_NOUN_AFTER: String.raw`^(office|history|titles?|settings|preferences)\b`,
      SEND_NOUN_BEFORE: String.raw`\b(blog|new|job|guest|forum|recent|popular|how to)$`,
      GOES_TO_CHECKOUT: String.raw`\b(proceed|continue|go|move|head|back|return) to (the )?(secure )?checkout\b`,
    })
  })
})

/** Delete phrases broken over two lines still delete (round 2 review). */
describe('a phrase over two lines', () => {
  it.each(['Close\naccount', 'Remove\naccount', 'Cancel\nsubscription', 'Cancel my\nsubscription', 'Cancel\nmembership'])('%s deletes', (name) => {
    expect(judgeOutward(button(name))?.kind).toBe('delete')
  })
})

describe('a verb word asks unless the line uses it as a listed noun', () => {
  it.each(NOUN_USES)('%s does not ask', (name) => {
    expect(judgeOutward(button(name))).toBeNull()
  })

  it.each(STILL_ASKS)('%s', (name, kind) => {
    expect(judgeOutward(button(name))?.kind).toBe(kind)
  })

  /** Guard: every verb in the lists, a new one included, asks in any wording and reads only as a listed noun. */
  it.each([...BUY_VERBS.map((v) => [v, 'buy'] as const), ...SEND_VERBS.map((v) => [v, 'send'] as const)])('"%s" asks in any place and reads only as a noun', (verb, kind) => {
    const cap = verb[0].toUpperCase() + verb.slice(1)
    for (const name of [cap, `${cap} now`, `Securely ${verb}`, `Review order and ${verb}`, `Total $42.00 ${cap}`, `Tap to ${verb}`, ...(verb === 'checkout' ? [] : [`Continue to ${verb}`])])
      expect(judgeOutward(button(name))?.kind, name).toBe(kind)
    const nouns = kind === 'buy' ? [`See ${verb} details`, `Include weekly hours and ${verb} details`, `${cap} history`] : [`${cap} history`, `${cap} settings`]
    for (const name of nouns) expect(judgeOutward(button(name)), name).toBeNull()
  })

  it('says why without a trailing space when the name is cut', () => {
    expect(judgeOutward(button(`${'x'.repeat(75)} pay basket today`))?.why).toBe(`"${'x'.repeat(75)} pay" buys or pays`)
  })
})

/**
 * Which pressed keys can send (page-agent-outward.ts keyActs): every combo that ends in Enter,
 * because Control+Enter and Meta+Enter send in many apps, and Space, which works a focused button.
 * The page then judges what that key would do where the focus is (pressFacts).
 */
describe('keys that can send are judged', () => {
  it.each([
    ['Enter', 'enter'], ['Control+Enter', 'enter'], ['Meta+Enter', 'enter'], ['Shift+Enter', 'enter'],
    ['Alt+Control+Enter', 'enter'], ['NumpadEnter', 'enter'], ['Return', 'enter'],
    [' ', 'activate'], ['Space', 'activate'], ['Shift+Space', 'activate'],
  ])('%s', (combo, how) => {
    expect(keyActs(combo)).toBe(how)
  })

  it.each(['a', 'Tab', 'Escape', 'ArrowDown', 'Control+a', 'Meta+c', 'Backspace', 'F5'])('%s is not', (combo) => {
    expect(keyActs(combo)).toBeNull()
  })
})

/** Real input asks the page to judge every step that can send (agent-trusted.ts uses trustedOutward). */
describe('real input is judged like page events', () => {
  it('a click, and every key (the page judges the combo where the focus is)', () => {
    expect(trustedOutward('click', { ref: 'e3' })).toEqual({ outward: 'click' })
    expect(trustedOutward('press', { key: 'Meta+Enter' })).toEqual({ outward: 'key', key: 'Meta+Enter' })
    expect(trustedOutward('press', { key: ' ' })).toEqual({ outward: 'key', key: ' ' })
  })

  it('typed text with a newline counts as submit (real typing presses Enter for it)', () => {
    expect(trustedOutward('type', { text: 'hello\nthere' })).toEqual({ outward: 'enter', typing: 'hello\nthere' })
    expect(trustedOutward('type', { text: 'hello', submit: true })).toEqual({ outward: 'enter', typing: 'hello' })
    expect(trustedOutward('type', { text: 'hello' })).toEqual({})
  })

  it('hover and upload are not judged', () => {
    expect(trustedOutward('hover', {})).toEqual({})
    expect(trustedOutward('upload', {})).toEqual({})
  })
})
