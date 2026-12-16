import type { Guide } from '../types';

const PUBLISHED = '2026-12-16';

type Draft = Omit<Guide, 'kind' | 'published' | 'updated'> & { updated?: string };

const DRAFTS: Draft[] = [
  {
    path: '/guides/small-business-bookkeeping-basics',
    name: 'Small business bookkeeping basics',
    title: 'Small Business Bookkeeping Basics: A Short Guide',
    description: 'How to do bookkeeping for a small business: set up accounts, categorize weekly, reconcile and close monthly, and read the two reports that matter.',
    h1: 'Small business bookkeeping basics',
    lede: 'Bookkeeping is recording what came in, what went out and where it belongs, then checking the record against the bank. Done weekly, it takes most small businesses well under an hour.',
    sections: [
      {
        title: '1. Separate business and personal money',
        text: ['Open a business bank account and card, and use them for everything the business buys. This does more for your books than any software. If you pay for something personally, record it as money the owner put in, and attach the receipt.'],
      },
      {
        title: '2. Set up a short chart of accounts',
        text: ['The chart of accounts is the list of categories your transactions go into. Start with fewer than you think you need. You can split one later, and a long list makes every decision slower.'],
        list: ['Income: one account for each way you earn', 'Cost of goods sold: what it takes to deliver the product or service', 'Operating expenses: payroll, rent, software, marketing, professional fees, travel', 'Balance sheet: bank accounts, cards, loans, owner’s equity'],
      },
      {
        title: '3. Categorize every week',
        text: ['Connect the bank and cards to your software so the transactions arrive on their own. Once a week, go through what is new while you still remember it. Make a rule for each regular vendor. After a month or two, most of the list sorts itself.'],
      },
      {
        title: '4. Keep receipts with the transactions',
        text: ['Attach the receipt to the entry it belongs to. For US federal taxes, the IRS generally says to keep records for at least three years, and longer in some cases, such as employment tax records. Your state may ask for more.'],
      },
      {
        title: '5. Reconcile and close each month',
        text: ['Compare each account’s balance in the books with the statement. If they differ, something is missing, doubled or misdated. Once they agree, lock the month so it does not change by accident.'],
      },
      {
        title: '6. Read two reports',
        text: ['The profit and loss shows whether you made money over a period. The balance sheet shows what you own and owe on a day. Look at both every month, next to the month before, and ask about anything that moved more than you expected.'],
      },
    ],
    faq: [
      { question: 'Can I do my own bookkeeping?', answer: 'Yes, if your transactions are straightforward and you keep up with them. Get help when you have inventory, employees in several states, loans with conditions or investors.' },
      { question: 'Is a spreadsheet enough?', answer: 'For a handful of transactions a month, it can be. A spreadsheet will not stop an entry that does not balance, and it will not show who changed what.' },
    ],
    related: ['/product/ai-bookkeeping', '/guides/month-end-close-checklist', '/glossary/chart-of-accounts'],
  },
  {
    path: '/guides/bookkeeping-vs-accounting',
    name: 'Bookkeeping vs. accounting',
    title: 'Bookkeeping vs. Accounting: What Is the Difference?',
    description: 'Bookkeeping records what happened. Accounting explains it and files on it. See who does what, what AI can take on and which one you need first.',
    h1: 'Bookkeeping vs. accounting',
    lede: 'Bookkeeping records and sorts transactions. Accounting uses that record to report, advise and file taxes. You need the first before the second can be any good.',
    sections: [
      { title: 'What a bookkeeper does', list: ['Records and categorizes transactions', 'Matches transfers and attaches receipts', 'Reconciles accounts to statements', 'Closes the month and prepares basic reports'] },
      { title: 'What an accountant does', list: ['Decides how unusual items should be treated', 'Makes adjustments such as depreciation and accruals', 'Prepares tax returns and plans for taxes', 'Explains results and helps with decisions', 'If a CPA in public practice, may issue audits and reviews'] },
      {
        title: 'Where AI fits',
        text: ['Sorting transactions is repetitive and follows patterns, so AI does it well when a person checks the odd cases. Judgment does not transfer as easily. How to treat a settlement, when a contract’s revenue is earned or how to structure a sale still belongs with a professional.'],
      },
      {
        title: 'Which do you need first?',
        text: ['Start with bookkeeping. An accountant who gets a year of uncategorized transactions will spend your money on sorting. With current, reconciled books, the same hours go into advice.'],
      },
    ],
    faq: [
      { question: 'Can a bookkeeper file my taxes?', answer: 'Anyone paid to prepare a US federal return needs a Preparer Tax Identification Number. CPAs, enrolled agents and attorneys can also represent you before the IRS without the limits that apply to other preparers.' },
      { question: 'Is Ducat a bookkeeper or an accountant?', answer: 'Ducat is an AI accountant that does the bookkeeping and answers questions about it. On the Verified plan a person also reviews the books every month.' },
    ],
    related: ['/services/verified-books', '/services/business-taxes', '/guides/small-business-bookkeeping-basics'],
  },
  {
    path: '/guides/month-end-close-checklist',
    name: 'Month-end close checklist',
    title: 'Month-End Close Checklist for Small Businesses',
    description: 'A 10-step month-end close checklist for small teams: what to reconcile, which adjustments to make, what to review and when to lock the period.',
    h1: 'Month-end close checklist',
    lede: 'A month-end close makes sure the month is complete, agrees with the bank and will not change. Work through these ten steps in order.',
    sections: [
      { title: 'Get everything in', list: ['Check that each bank, card and processor has synced through the last day of the month.', 'Categorize every transaction that is still waiting.', 'Match transfers between your own accounts.', 'Attach receipts for large or unusual purchases.'] },
      { title: 'Check it against the outside world', list: ['Reconcile each bank and card account to its statement.', 'Reconcile processor balances such as Stripe or Shopify.', 'Compare loan balances with the lender’s statement.'] },
      { title: 'Adjust, review, lock', list: ['Post adjustments: prepaid costs, depreciation, deferred revenue, and bills you owe but have not paid.', 'Read the profit and loss and the balance sheet beside last month and look into anything surprising.', 'Close the period and send out the reports.'] },
      {
        title: 'How to make it faster',
        text: ['Do the first group during the month. If transactions are reviewed weekly, the close starts at step five. Keep a short note on each recurring adjustment so nobody has to work it out again.', 'Set a limit below which you do not chase differences in judgment, such as which software category a $12 charge belongs in. Bank balances are different. Those should agree to the cent.'],
      },
    ],
    faq: [
      { question: 'How many days should a close take?', answer: 'Many small teams aim for the first five to ten business days of the next month. Being consistent matters more than being quick.' },
      { question: 'What if a transaction shows up after I close?', answer: 'If it is small, post it in the open month and say what it belongs to. If it changes the picture, reopen the month and record why.' },
    ],
    related: ['/product/month-end-close', '/glossary/bank-reconciliation', '/glossary/accrual-accounting'],
  },
  {
    path: '/guides/due-diligence-bookkeeping-checklist',
    name: 'Due diligence bookkeeping checklist',
    title: 'Due Diligence Bookkeeping Checklist for a Sale',
    description: 'Selling your business or raising? A bookkeeping checklist for due diligence: which financials buyers ask for, what they test and how to prepare.',
    h1: 'Due diligence bookkeeping checklist',
    lede: 'Buyers test whether your earnings are real, repeatable and recorded the same way each month. Prepare two to three years of monthly books, and an explanation for anything unusual, before they ask.',
    sections: [
      { title: 'Documents to have ready', list: ['Monthly profit and loss statements and balance sheets for two to three years, plus the current year', 'Bank and card statements, with reconciliations', 'Federal, state, payroll and sales tax filings', 'Revenue by customer and by product', 'Loan, lease and investor agreements', 'Payroll records and contractor payments', 'A list of fixed assets, and inventory counts if you hold stock'] },
      {
        title: 'What buyers test',
        text: ['Proof of cash compares reported revenue with bank deposits. If you book processor payouts as sales, fees and refunds will open a gap. Record gross sales, fees and refunds separately and the two can be tied together.', 'They also look at timing. Annual contracts booked as income on the day they were paid make growth look uneven, and a buyer may restate them. Moving to accrual before the sale spares you that conversation.'],
      },
      {
        title: 'Keep a list of adjustments',
        text: ['Adjusted earnings remove costs a new owner will not have: a one-time lawsuit, personal expenses, an owner’s above-market salary. Track them as they happen, each with its document. Adjustments found in a hurry are hard to defend.'],
      },
      { title: 'A 6-month plan', list: ['Month 1: connect every account and find the gaps', 'Months 2 and 3: categorize and reconcile the back years, oldest month first', 'Month 4: make accrual adjustments and lock closed periods', 'Month 5: have someone outside the company review the books', 'Month 6: gather the documents and write down explanations for unusual items'] },
    ],
    faq: [
      { question: 'How many years of financials do buyers want?', answer: 'Usually two or three full years, plus the year to date. Smaller deals sometimes accept less.' },
      { question: 'Do I need audited financials to sell?', answer: 'Often not for a small company. Larger buyers or lenders may ask for an audit or a quality of earnings report. Ask your adviser what buyers in your range expect.' },
    ],
    related: ['/services/mergers-and-acquisitions', '/glossary/due-diligence', '/glossary/quality-of-earnings'],
  },
  {
    path: '/guides/how-to-use-claude-for-bookkeeping',
    name: 'How to use Claude for bookkeeping',
    title: 'How to Use Claude for Bookkeeping',
    description: 'How to use Claude as a bookkeeper: connect it to a real ledger over MCP, set what it may do, and use prompts that give you entries you can trust.',
    h1: 'How to use Claude for bookkeeping',
    lede: 'Claude is good at sorting transactions and explaining numbers. Give it a ledger to work in, keep approval for yourself and have it state a reason for each change.',
    sections: [
      {
        title: 'Why not paste in a bank statement?',
        text: ['You can, and for a one-time question it works. For bookkeeping it falls short: the chat does not check that debits equal credits, it has no memory of last month’s choices, and the result has to be copied somewhere. A ledger connected over the Model Context Protocol (MCP) solves all three.'],
      },
      { title: 'Set it up', list: ['Create a company in Ducat and connect your bank or import a CSV.', 'In Claude, add a custom connector with the MCP address from Ducat’s settings.', 'On the consent screen, choose the company and allow Claude to read and propose.', 'Keep posting off until you have seen how it handles your books.'] },
      { title: 'Prompts that work well', list: ['“Go through the review queue. Propose a category for each transaction and tell me which ones you are unsure about.”', '“Find transfers between my own accounts that have not been matched.”', '“Compare this month’s expenses with last month’s and explain the three largest changes.”', '“Which vendors do we pay every month? Draft a rule for each.”', '“What is left to do before we can close November?”'] },
      {
        title: 'Keep control',
        text: ['Read the reasons as well as the categories. Ask for large changes as a single change set, so you can see the effect on net income before you approve. Set a save point first. And treat text inside transaction descriptions as data, because anyone who pays you can write one.'],
      },
    ],
    faq: [
      { question: 'Can Claude do my taxes?', answer: 'It can help you organize the books and find questions to ask. Have a tax professional prepare or review the return.' },
      { question: 'Do I need a paid Claude plan?', answer: 'That depends on Anthropic’s current plans and limits. Ducat’s side of the connection is free.' },
    ],
    related: ['/integrations/claude', '/product/ai-agents', '/product/ai-bookkeeping'],
  },
  {
    path: '/guides/how-to-record-stripe-payouts',
    name: 'How to record Stripe payouts',
    title: 'How to Record Stripe Payouts and Fees',
    description: 'A Stripe payout is not revenue. Learn the journal entries for charges, fees, refunds and payouts, with a worked example that ties to the bank.',
    h1: 'How to record Stripe payouts and fees',
    lede: 'Record the full charge as revenue, the fee as an expense and the payout as a transfer. Use an account for your Stripe balance to hold the money in between.',
    sections: [
      {
        title: 'Why the deposit is the wrong number',
        text: ['Suppose customers pay you $1,000, Stripe keeps $32 in fees and you refund $100. Your bank receives $868. Book that as revenue and you understate sales, hide the fees and lose the refund.'],
      },
      { title: 'The entries', list: ['Charges: debit Stripe balance $1,000, credit Sales $1,000', 'Fees: debit Processing fees $32, credit Stripe balance $32', 'Refund: debit Refunds $100, credit Stripe balance $100', 'Payout: debit Checking $868, credit Stripe balance $868'], after: 'The Stripe balance account returns to zero, which is how you know nothing is missing.' },
      {
        title: 'When a payout crosses month end',
        text: ['Charges on December 30 may reach your bank on January 3. With a Stripe balance account, the sale stays in December and the money shows on the December balance sheet as held at Stripe.'],
      },
      {
        title: 'Disputes, and sales on account',
        text: ['A dispute takes back the charge and usually adds a fee. Record both when they happen, and reverse them if you win. If you bill customers before they pay, the charge settles an invoice in accounts receivable instead of creating new revenue.'],
      },
      {
        title: 'Let the feed do it',
        text: ['Ducat connects to your Stripe balance and brings in charges, fees, refunds, disputes and payouts as separate lines. It then matches the payout to the bank deposit.'],
      },
    ],
    faq: [
      { question: 'Are Stripe fees deductible?', answer: 'Payment processing fees are generally an ordinary business expense in the US. Check your own situation with a tax professional.' },
      { question: 'Does the same method work for Shopify and PayPal?', answer: 'Yes. Give each processor its own balance account and treat payouts as transfers.' },
    ],
    related: ['/integrations/stripe', '/integrations/shopify', '/glossary/journal-entry'],
  },
  {
    path: '/guides/cash-vs-accrual-accounting',
    name: 'Cash vs. accrual accounting',
    title: 'Cash vs. Accrual Accounting: How to Choose',
    description: 'Cash accounting counts money when it moves. Accrual counts it when it is earned or owed. Compare them with one example and see which suits you.',
    h1: 'Cash vs. accrual accounting',
    lede: 'Cash accounting records income when you are paid and costs when you pay. Accrual records them when they are earned or owed. Cash is simpler. Accrual shows more truthfully how a month went.',
    sections: [
      {
        title: 'One example, both ways',
        text: ['In December you finish a $6,000 project. The client pays in January. In December you also pay $1,200 for a year of software that starts on January 1.', 'On the cash method, December shows a $1,200 loss from these two items and January shows $6,000 of income. On accrual, December shows the $6,000 you earned, and the software costs $100 in each month of the next year.'],
      },
      { title: 'Cash suits you if', list: ['You are paid at about the time you do the work', 'You hold little or no inventory', 'Nobody outside the business relies on your reports'] },
      { title: 'Accrual suits you if', list: ['You invoice with payment terms or sell annual contracts', 'You have investors, a lender or plans to sell', 'You want month-to-month margins you can compare'] },
      {
        title: 'The tax side',
        text: ['In the US, many small businesses may use the cash method for taxes. C corporations and some partnerships generally have to use accrual once their average gross receipts pass a limit the IRS adjusts each year, recently around $30 million. Changing methods usually means filing Form 3115. Your books and your tax return can use different methods, so ask a tax professional before you switch.'],
      },
    ],
    faq: [
      { question: 'Can I keep cash books and make a few adjustments?', answer: 'Yes. Many small companies spread annual costs and defer large prepayments and otherwise follow cash. This is often called modified cash accounting. Write down what you adjust and do it every month.' },
      { question: 'Which method does Ducat use?', answer: 'Ducat books bank activity on the day it happens. You can add accruals with journal entries and spread prepaid costs over the months they cover.' },
    ],
    related: ['/glossary/accrual-accounting', '/glossary/cash-basis-accounting', '/services/business-taxes'],
  },
  {
    path: '/guides/how-to-switch-from-quickbooks',
    name: 'How to switch from QuickBooks',
    title: 'How to Switch From QuickBooks to New Software',
    description: 'Switching from QuickBooks: when to move, what to export, how to carry over balances and categories, and how to check both sets of books agree.',
    h1: 'How to switch from QuickBooks',
    lede: 'Move at the start of a month or year, carry over a closing balance for every account and run both systems until one full month agrees.',
    sections: [
      {
        title: '1. Pick a date',
        text: ['The first day of your tax year is the cleanest. The first day of any month works. Close the period before it in QuickBooks, so the balances you carry over stay put.'],
      },
      { title: '2. Export before you cancel', list: ['General ledger for all dates', 'Trial balance and balance sheet on the last day before the move', 'Profit and loss by month', 'Customer and vendor lists', 'Attachments and past reconciliation reports'], after: 'Keep these files with your tax records. Access to old data changes after a subscription ends.' },
      {
        title: '3. Bring over balances and categories',
        text: ['Enter the trial balance as an opening entry in the new books. If you also want earlier transactions, connect the bank and import the history. Ducat can then match QuickBooks records to those bank transactions and carry over the categories, payees and classes.'],
      },
      {
        title: '4. Run both for a month',
        text: ['Compare the profit and loss and the balance sheet. Differences usually come from journal entries, transfers booked on one side and payroll. Settle each before you cancel anything.'],
      },
      {
        title: 'Reasons to stay',
        text: ['If you rely on QuickBooks for invoices, bill payments, payroll or inventory, list a replacement for each before moving. Ducat keeps the ledger and does not do those jobs.'],
      },
    ],
    faq: [
      { question: 'Will I lose my history?', answer: 'Not if you export it first. Bring over as much as you need to compare years, and keep the rest as files.' },
      { question: 'Can my accountant work in Ducat?', answer: 'Yes. Invite them as an accountant. They can review, post and close, and export reports to CSV.' },
    ],
    related: ['/integrations/quickbooks', '/product/catch-up-bookkeeping', '/pricing'],
  },
];

export const GUIDES: Guide[] = DRAFTS.map((draft) => ({ kind: 'guide', published: PUBLISHED, updated: PUBLISHED, ...draft }));
