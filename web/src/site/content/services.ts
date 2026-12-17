import type { LandingPage } from '../types';

export const SERVICES: LandingPage[] = [
  {
    kind: 'landing',
    path: '/services/business-taxes',
    name: 'Business tax filing',
    title: 'Business Tax Preparation and Filing',
    description: 'Ducat prepares your business tax return from the books you already keep, and an enrolled tax professional reviews and files it.',
    h1: 'Business tax filing',
    lede: 'We prepare your return using the books you keep in Ducat. An enrolled tax professional reviews it and files it for you.',
    tour: {
      title: 'How it works',
      steps: [
        { screen: 'reviewQueue', title: 'Check your transactions', text: 'Confirm the categories for any charges flagged in Ducat. You can attach a receipt to each one.' },
        { screen: 'year', title: 'We prepare your return', text: 'We work from the income, expenses and receipts already in your books.' },
        { screen: 'taxPortal', title: 'We file on your behalf', text: 'An enrolled tax professional reviews your return and submits it for you.' },
      ],
    },
    sections: [],
    faq: [
      { question: 'Can I use my own CPA?', answer: 'Yes. Invite them as an accountant or viewer, or export the trial balance and reports to CSV.' },
      { question: 'Do I need to submit the return myself?', answer: 'No. An enrolled tax professional reviews and files the return for you.' },
      { question: 'What about crypto taxes?', answer: 'Ducat keeps the books for a company’s wallets. For gains and losses on crypto, use Awaken Tax, made by the same company.' },
    ],
  },
  {
    kind: 'landing',
    path: '/services/verified-books',
    name: 'Verified books',
    title: 'Monthly Bookkeeping Review by a Real Person',
    description: 'AI keeps your books current and a person reviews and signs off on them every month. Verified by Ducat is $250 a month, with everything in Pro.',
    h1: 'A monthly review of your books.',
    lede: 'On the Verified plan, our team checks your entries and signs off on each month before you share the numbers.',
    tour: {
      title: 'Your monthly review',
      steps: [
        { screen: 'reviewQueue', title: 'Monthly review', text: 'Once you’ve approved the charges in your queue, our team checks the month’s entries.' },
        { screen: 'activity', title: 'Shared records', text: 'You see the same books the reviewer sees, and every change is recorded.' },
        { screen: 'checklist', title: 'Sign-off', text: 'The Ducat team signs off on the month. Verified costs $250 a month and includes Ducat’s AI, unlimited connections and customer support.' },
      ],
    },
    sections: [
      {
        title: 'When a review is worth it',
        items: [
          { screen: 'viewer', title: 'Sharing reports', text: 'A lender, partner or investor reads your reports and you want a second pair of eyes on them first.' },
          { screen: 'suggestion', title: 'Doing it yourself', text: 'You know the purchases. A reviewer can check how they fit together across the month.' },
          { screen: 'checklist', title: 'Selling a business', text: 'A run of reviewed months is easier to defend than a rushed cleanup.' },
        ],
      },
    ],
    faq: [
      { question: 'Is this an audit?', answer: 'No. It is a bookkeeping review. An audit, review or compilation in the formal sense is issued by an independent CPA firm.' },
      { question: 'Can I start on another plan?', answer: 'Yes. Start on Free or Pro and move to Verified when you want the review. Your books stay as they are.' },
      { question: 'Can my own accountant do the review instead?', answer: 'Yes. Invite them as an accountant on any plan.' },
    ],
  },
  {
    kind: 'landing',
    path: '/services/mergers-and-acquisitions',
    name: 'Mergers & acquisitions',
    title: 'M&A Accounting: Due-Diligence-Ready Books',
    description: 'Selling, buying or raising? Get books a buyer can check: reconciled months, locked periods and a source behind every number. See how Ducat helps.',
    h1: 'Books a buyer can check.',
    lede: 'When a buyer asks about a number, show them the original charge, the receipt and who approved it.',
    tour: {
      title: 'Inside a buyer’s review',
      steps: [
        { screen: 'closePortal', title: 'Closed periods', text: 'Locked periods mean the figures you shared in March are the same in June.' },
        { screen: 'ledger', title: 'Traceable numbers', text: 'Open any total to the transactions behind it, with receipts and an approval history.' },
        { screen: 'invite', title: 'Viewer access', text: 'Invite a buyer’s accountant or your adviser as a viewer, and remove them when the deal is done.' },
      ],
    },
    conversation: {
      title: 'What will a buyer ask?',
      examples: [
        { question: 'Why are deposits lower than sales?', answer: 'March deposits were $3,200 below sales. Processing fees account for $2,400 and refunds for the other $800.' },
        { question: 'Which costs were one-offs?', answer: 'The $18,400 in legal fees came from a single invoice for the deal. Dana approved it on March 15.' },
        { question: 'Have last quarter’s numbers changed?', answer: 'The quarter is locked. The correction to March’s travel bill appears in April with a link to the original entry.' },
        { question: 'Why did our margins move?', answer: 'March includes the $18,400 legal bill. That’s the biggest change from February.' },
      ],
    },
    sections: [
      {
        title: 'Before and after a deal',
        items: [
          { screen: 'periods', title: 'Preparing to sell', text: 'Catch up, reconcile and close at least the last two years before you talk to buyers.' },
          { screen: 'cash', title: 'Raising a round', text: 'Answer investor questions about burn, margin and vendors from the ledger.' },
          { screen: 'quickbooksUpload', title: 'Buying a business', text: 'Set up separate books for the company you bought and bring its QuickBooks categories across.' },
          { screen: 'viewer', title: 'After the close', text: 'Keep the books running through the handover, with the buyer’s team invited in.' },
        ],
      },
    ],
    faq: [
      { question: 'Who else should I involve in a deal?', answer: 'Ducat keeps and, on the Verified plan, reviews your books. A deal usually also needs a lawyer, a tax adviser to structure it and often an accounting firm to write a quality of earnings report. Clean books make that work shorter.' },
      { question: 'When should I get my books ready for a sale?', answer: 'Six to twelve months ahead if you can. Buyers usually ask for two to three years of monthly figures, and it takes time to reconcile them.' },
      { question: 'Does Ducat write quality of earnings reports?', answer: 'No. An independent accounting firm does that. Ducat gives them a reconciled ledger and a source for each figure.' },
      { question: 'What will a buyer ask for?', answer: 'Monthly profit and loss statements and balance sheets, bank statements and reconciliations, tax returns, revenue by customer, debts, and an explanation of unusual items.' },
      { question: 'Can a buyer see my books directly?', answer: 'You can invite them as a viewer, who can read everything and change nothing. Talk to your lawyer first about when to share what.' },
    ],
  },
];
