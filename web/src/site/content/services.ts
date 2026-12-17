import type { LandingPage } from '../types';

export const SERVICES: LandingPage[] = [
  {
    kind: 'landing',
    path: '/services/business-taxes',
    name: 'Business tax filing',
    title: 'Business Tax Preparation and Filing',
    description: 'Ducat prepares your business tax return from the books you already keep, and an enrolled tax professional reviews and files it.',
    h1: 'We’ll file your business taxes.',
    lede: 'We prepare your return from the books you keep in Ducat. An enrolled tax professional reviews it and files it for you.',
    points: [
      { title: 'Review your books', text: 'Connect your accounts and check the transactions flagged in Ducat. The Taxes page shows how many still need your attention.' },
      { title: 'Tax preparation', text: 'We use the income, expenses and supporting records in your ledger. Receipts stay with the charges they document.' },
      { title: 'Professional filing', text: 'An enrolled tax professional reviews the completed return and submits it on your behalf.' },
    ],
    sections: [
      {
        title: 'Missing a few months?',
        link: { path: '/product/catch-up-bookkeeping', label: 'Catch up on your books' },
        text: 'Start with the months you’re missing. Bring in older bank statements by CSV or import categories from QuickBooks. Reconcile each account through year end so your return covers the full tax year.',
      },
    ],
    faq: [
      { question: 'Can I use my own CPA?', answer: 'Yes. Invite them as an accountant or viewer, or export the trial balance and reports to CSV.' },
      { question: 'Do I need to submit the return myself?', answer: 'No. An enrolled tax professional reviews and files the return for you.' },
      { question: 'What about crypto taxes?', answer: 'Ducat keeps the books for a company’s wallets. For gains and losses on crypto, use Awaken Tax, made by the same company.' },
    ],
    related: ['/integrations/quickbooks', '/services/verified-books', '/guides/cash-vs-accrual-accounting'],
  },
  {
    kind: 'landing',
    path: '/services/verified-books',
    name: 'Verified books',
    title: 'Monthly Bookkeeping Review by a Real Person',
    description: 'AI keeps your books current and a person reviews and signs off on them every month. Verified by Ducat is $250 a month, with everything in Pro.',
    h1: 'A second look at your books, every month.',
    lede: 'With Verified, a member of our team reviews your entries and signs off on the month before you share the numbers.',
    points: [
      { title: 'Monthly review', text: 'Once you’ve approved the charges in your queue, our team checks the month’s entries.' },
      { title: 'A flat price', text: '$250 a month, with Ducat’s AI, unlimited connections and customer support included.' },
      { title: 'Shared records', text: 'You see the same books the reviewer sees, and every change is recorded.' },
    ],
    sections: [
      {
        title: 'When a review is worth it',
        items: [
          { title: 'Others rely on the numbers', text: 'A lender, partner or investor reads your reports and you want a second pair of eyes on them first.' },
          { title: 'You handle bookkeeping yourself', text: 'You know the purchases. A reviewer can check how they fit together across the month.' },
          { title: 'You are preparing for a deal', text: 'A run of reviewed months is easier to defend than a rushed cleanup.' },
        ],
      },
    ],
    faq: [
      { question: 'Is this an audit?', answer: 'No. It is a bookkeeping review. An audit, review or compilation in the formal sense is issued by an independent CPA firm.' },
      { question: 'Can I start on another plan?', answer: 'Yes. Start on Free or Pro and move to Verified when you want the review. Your books stay as they are.' },
      { question: 'Can my own accountant do the review instead?', answer: 'Yes. Invite them as an accountant on any plan.' },
    ],
    related: ['/pricing', '/product/month-end-close', '/services/business-taxes'],
  },
  {
    kind: 'landing',
    path: '/services/mergers-and-acquisitions',
    name: 'Mergers & acquisitions',
    title: 'M&A Accounting: Due-Diligence-Ready Books',
    description: 'Selling, buying or raising? Get books a buyer can check: reconciled months, locked periods and a source behind every number. See how Ducat helps.',
    h1: 'Books a buyer can check.',
    lede: 'When a buyer asks about a number in your financials, show them the original charge, the receipt and who approved it.',
    points: [
      { title: 'Closed periods', text: 'Locked periods mean the figures you shared in March are the same in June.' },
      { title: 'Traceable numbers', text: 'Open any total to the transactions behind it, with receipts and an approval history.' },
      { title: 'Viewer access', text: 'Invite a buyer’s accountant or your adviser as a viewer, and remove them when the deal is done.' },
    ],
    fixes: {
      title: 'Questions buyers ask',
      rows: [
        { problem: 'Revenue in the deck does not match the bank.', answer: 'Processor charges, fees, refunds and payouts are separate lines, so gross revenue ties to deposits.' },
        { problem: 'Personal and one-off costs are mixed into operating expenses.', answer: 'Give them accounts or a class of their own, and adjustments to earnings are easy to show.' },
        { problem: 'Old months were changed after they were reported.', answer: 'A closed month cannot change. Corrections post to an open month and say what they correct.' },
        { problem: 'Annual contracts make monthly margins jump around.', answer: 'Prepaid costs are spread over their term, so the trend reflects the business.' },
      ],
    },
    sections: [
      {
        title: 'Before and after a deal',
        items: [
          { title: 'Preparing to sell', text: 'Catch up, reconcile and close at least the last two years before you talk to buyers.' },
          { title: 'Raising a round', text: 'Answer investor questions about burn, margin and vendors from the ledger.' },
          { title: 'Buying a business', text: 'Set up separate books for the company you bought and bring its QuickBooks categories across.' },
          { title: 'After the close', text: 'Keep the books running through the handover, with the buyer’s team invited in.' },
        ],
      },
      {
        title: 'What Ducat does and who else you need',
        text: 'Ducat keeps and, on the Verified plan, reviews your books. A deal usually also needs a lawyer, a tax adviser to structure it and often an accounting firm to write a quality of earnings report. Clean books make that work shorter.',
      },
    ],
    faq: [
      { question: 'When should I get my books ready for a sale?', answer: 'Six to twelve months ahead if you can. Buyers usually ask for two to three years of monthly figures, and it takes time to reconcile them.' },
      { question: 'Does Ducat write quality of earnings reports?', answer: 'No. An independent accounting firm does that. Ducat gives them a reconciled ledger and a source for each figure.' },
      { question: 'What will a buyer ask for?', answer: 'Monthly profit and loss statements and balance sheets, bank statements and reconciliations, tax returns, revenue by customer, debts, and an explanation of unusual items.' },
      { question: 'Can a buyer see my books directly?', answer: 'You can invite them as a viewer, who can read everything and change nothing. Talk to your lawyer first about when to share what.' },
    ],
    related: ['/guides/due-diligence-bookkeeping-checklist', '/glossary/quality-of-earnings', '/services/verified-books'],
  },
];
