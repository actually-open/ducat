import type { LandingPage } from '../types';

export const INDUSTRIES: LandingPage[] = [
  {
    kind: 'landing',
    path: '/industries/startups',
    name: 'Startups',
    title: 'Startup Bookkeeping Software: Burn and Runway',
    description: 'Free bookkeeping for startups. Connect Mercury, Brex, Ramp and Stripe, see cash and burn from a real ledger, and answer investors without a spreadsheet.',
    h1: 'Bookkeeping for startups.',
    lede: 'See how many months of cash you have left. Ducat tracks burn across your bank, cards and Stripe. We can also file your business tax return.',
    points: [
      { title: 'Free connections', text: 'Bring your own AI agent and keep the books for $0, with up to 3 connections.' },
      { title: 'Banks and cards', text: 'Mercury, Brex, Ramp, Rho, Slash, Meow and Stripe connect directly, and other banks through Plaid.' },
      { title: 'Monthly burn', text: 'Compare monthly spending with customer payments to see how much cash you use each month.' },
    ],
    fixes: {
      title: 'Getting ready to raise',
      rows: [
        { problem: 'Your last financials are from tax season.', answer: 'Bring in the missing months from your bank and review recurring payments by merchant.' },
        { problem: 'A SAFE lands in the bank and shows up as income.', answer: 'Book it to equity or a liability once, and it stays out of revenue.' },
        { problem: 'An investor asks for monthly financials by Friday.', answer: 'Export the reports, or invite them as a viewer.' },
      ],
    },
    sections: [
      {
        title: 'What to set up first',
        link: { path: '/tools/runway-calculator', label: 'Calculate your runway' },
        items: [
          { title: 'Separate accounts', text: 'Use a business card for company spending so the bank feed captures each purchase.' },
          { title: 'Simple categories', text: 'Payroll, contractors, software, hosting, marketing and legal cover most early spending.' },
          { title: 'A monthly close', text: 'Lock each month once it is reconciled. Diligence gets much easier later.' },
        ],
      },
    ],
    faq: [
      { question: 'Do I need a bookkeeper before raising?', answer: 'You need books that are current and reconciled. Early on, a founder with Ducat can do that. Move to the Verified plan when you want a person to review them.' },
      { question: 'Can Ducat run payroll?', answer: 'No. Keep using your payroll provider. Its withdrawals come in through your bank feed and Ducat categorizes them.' },
      { question: 'Does Ducat claim R&D tax credits?', answer: 'No. It can keep the wages, contractors and cloud costs an R&D credit study starts from in separate accounts.' },
    ],
    related: ['/glossary/runway', '/glossary/burn-rate', '/services/mergers-and-acquisitions'],
  },
  {
    kind: 'landing',
    path: '/industries/ecommerce',
    name: 'E-commerce',
    title: 'E-commerce Bookkeeping for Shopify and Stripe',
    description: 'E-commerce bookkeeping that splits each payout into sales, fees, refunds and chargebacks. Connect Shopify Payments, Stripe and your bank to Ducat.',
    h1: 'Bookkeeping for online stores.',
    lede: 'A bank deposit only tells you what you kept. See the sales, fees, refunds and chargebacks behind each Shopify or Stripe payout.',
    points: [
      { title: 'Payout details', text: 'Charges, fees, refunds, chargebacks and payouts each get a line of their own.' },
      { title: 'Bank deposits', text: 'The payout leaving Shopify and the deposit reaching your bank are matched as one transfer.' },
      { title: 'Processing costs', text: 'Processing costs get their own account, where you can watch them as a share of sales.' },
    ],
    fixes: {
      title: 'Common e-commerce bookkeeping mistakes',
      rows: [
        { problem: 'Bank deposits are booked as revenue.', answer: 'Gross sales come from the processor, and the deposit is only a transfer.' },
        { problem: 'Refunds vanish into a smaller payout.', answer: 'Each refund is its own line, dated when it happened.' },
        { problem: 'Inventory purchases are expensed the day you pay.', answer: 'Book purchases to inventory, then move the cost of what sold with a monthly journal entry.' },
      ],
    },
    sections: [
      {
        title: 'Inventory and cost of goods sold',
        text: 'Ducat does not count stock or calculate landed cost. Keep quantities in Shopify or your inventory tool and bring the monthly cost of goods sold over as a journal entry. Your agent can draft it for you to approve.',
      },
    ],
    faq: [
      { question: 'Which sales channels connect?', answer: 'Shopify Payments, Stripe and Whop connect directly. For Amazon, eBay and others, the deposits come in with your bank feed and you can import a CSV for the detail.' },
      { question: 'How should I record Shopify payouts?', answer: 'Record gross sales, fees and refunds in a clearing account for Shopify, then treat the payout as a transfer to your bank. Ducat sets it up that way when you connect.' },
      { question: 'Does Ducat file sales tax?', answer: 'No. Sales tax you collect can sit in a liability account, ready to check against what your sales tax tool files.' },
    ],
    related: ['/integrations/shopify', '/guides/how-to-record-stripe-payouts', '/glossary/cost-of-goods-sold'],
  },
  {
    kind: 'landing',
    path: '/industries/agencies',
    name: 'Agencies',
    title: 'Agency Bookkeeping Software for Creative Teams',
    description: 'Bookkeeping for marketing, design and creative agencies. Track margin by client or team, keep pass-through costs apart and close every month in Ducat.',
    h1: 'Which clients earn you the most?',
    lede: 'Compare fees with the people and production costs behind each account. Keep client ad spend separate from your agency’s overhead.',
    points: [
      { title: 'Margin by client', text: 'Give a client or team its own class and read the profit and loss with a column for each.' },
      { title: 'Pass-through costs', text: 'Give media and production costs you bill to clients their own accounts.' },
      { title: 'Freelancers', text: 'Open a freelancer on the Vendors page to see their payments for the year.' },
    ],
    fixes: {
      title: 'Where agency numbers go wrong',
      rows: [
        { problem: 'Ad spend for clients inflates both revenue and costs.', answer: 'A separate account for pass-through spending shows your own revenue clearly.' },
        { problem: 'A retainer paid up front makes one month look great.', answer: 'Book it as deferred revenue and move a share into income each month.' },
        { problem: 'Software piles up across teams.', answer: 'Ask Ducat for subscriptions by month and cancel the ones nobody claims.' },
      ],
    },
    sections: [
      {
        title: 'Your agency’s accounts',
        link: { path: '/tools/gross-margin-calculator', label: 'Calculate gross margin' },
        items: [
          { title: 'Income', text: 'Retainers, projects and pass-through billings, each in its own account.' },
          { title: 'Cost of delivery', text: 'Salaries of people who do client work, freelancers and production.' },
          { title: 'Overhead', text: 'Rent, software, sales and administration.' },
        ],
      },
    ],
    faq: [
      { question: 'Does Ducat track time or send invoices?', answer: 'No. Keep your time tracking and invoicing tools. Ducat records the payments as they reach your bank or Stripe.' },
      { question: 'How do I see profit by client?', answer: 'Create a class for each client, tag income and direct costs, then show the profit and loss by class.' },
      { question: 'Can each partner have access?', answer: 'Yes. Invite people as owners, accountants or viewers.' },
    ],
    related: ['/product/reporting', '/glossary/gross-margin', '/glossary/deferred-revenue'],
  },
  {
    kind: 'landing',
    path: '/industries/crypto',
    name: 'Crypto',
    title: 'Crypto Accounting Software for Web3 Companies',
    description: 'Crypto accounting for companies with wallets and bank accounts. Ethereum, Base, Solana, Hyperliquid and Coinbase in one ledger. From the Awaken team.',
    h1: 'Crypto and cash in one ledger.',
    lede: 'Record a contractor payment in USDC alongside a wire in dollars. Ducat prices each transfer on the day it happened and tracks the network fee separately.',
    points: [
      { title: 'Supported networks', text: 'Connect wallets on Ethereum, Base, Solana and Hyperliquid, and Coinbase Business with a read-only key.' },
      { title: 'Network fees', text: 'On EVM chains the network fee is its own line, so it can be booked as a cost.' },
      { title: 'Transaction history', text: 'Keep the network and transaction hash on an entry, with a link to the block explorer.' },
    ],
    fixes: {
      title: 'What makes crypto books hard',
      rows: [
        { problem: 'Stablecoin payroll never makes it into the accounting software.', answer: 'The wallet is an account like any other, and its payments wait in the same review queue.' },
        { problem: 'Moving USDC between wallets looks like spending.', answer: 'Both sides are matched as a transfer.' },
        { problem: 'Spam tokens clutter the records.', answer: 'A token without a market price is left out.' },
      ],
    },
    sections: [
      {
        title: 'Books here, gains in Awaken',
        text: 'Ducat is made by the team behind Awaken Tax. Ducat keeps a company’s ledger. It does not track tax lots or calculate capital gains. For those, use Awaken.',
      },
    ],
    faq: [
      { question: 'Which chains does Ducat support?', answer: 'Ethereum, Base, Hyperliquid and Solana. Coinbase Business connects with an API key. For another chain, import a CSV.' },
      { question: 'How are tokens valued?', answer: 'Stablecoins count at $1. Other tokens use the market price on the day of the transaction. A token with no market price is left out, so book that one with a journal entry.' },
      { question: 'Can Ducat move my crypto?', answer: 'No. A wallet is connected by its public address, and Ducat refuses a Coinbase key that can trade or transfer.' },
    ],
    related: ['/integrations/crypto-wallets', '/integrations/coinbase', '/product/ai-bookkeeping'],
  },
  {
    kind: 'landing',
    path: '/industries/law-firms',
    name: 'Law firms',
    title: 'Law Firm Bookkeeping Software for Small Firms',
    description: 'Bookkeeping for small law firms. Keep operating accounts current, separate client costs from overhead and see results by partner or practice area.',
    h1: 'Your firm’s operating books.',
    lede: 'Compare income by practice area, track expenses you advance for clients and see how much cash is available for partner draws.',
    points: [
      { title: 'By practice area', text: 'Use classes or departments to see income and costs by practice, office or partner.' },
      { title: 'Client expenses', text: 'Filing fees and experts you advance sit in their own account until you are repaid.' },
      { title: 'Entry history', text: 'Each entry shows who made it, when and why.' },
    ],
    sections: [
      {
        title: 'Operating account and trust account',
        text: 'Client money held in trust is not the firm’s income, and your state bar has its own rules for recording it. Ducat can hold a trust bank account and a matching liability, though it does not keep ledgers by client matter or produce a three-way trust reconciliation. Keep using your practice management software for that and use Ducat for the firm’s own books.',
      },
      {
        title: 'What partners usually want to see',
        items: [
          { title: 'Cash today', text: 'Operating balances and what is owed on cards.' },
          { title: 'Overhead by month', text: 'Rent, staff, research and software, compared with last year.' },
          { title: 'Draws', text: 'Partner draws booked to equity, so they stay out of expenses.' },
        ],
      },
    ],
    faq: [
      { question: 'Does Ducat handle IOLTA compliance?', answer: 'No. It does not replace trust accounting software or your bar’s record-keeping rules. It keeps the firm’s general ledger.' },
      { question: 'Does it bill clients?', answer: 'No. Keep billing in your practice management tool. Ducat records the payments when they reach your bank.' },
      { question: 'Can our outside accountant use it?', answer: 'Yes. Invite them as an accountant and they can review, correct and close.' },
    ],
    related: ['/product/month-end-close', '/services/verified-books', '/glossary/general-ledger'],
  },
  {
    kind: 'landing',
    path: '/industries/recruiting',
    name: 'Recruiting firms',
    title: 'Bookkeeping for Recruiting and Staffing Firms',
    description: 'Bookkeeping for recruiting and staffing firms. See cash between placements, keep commissions and contractor pay in order, and compare desks in Ducat.',
    h1: 'Cash between placements.',
    lede: 'See how much each desk earns after commissions and how far your cash will stretch before the next placement fee arrives.',
    points: [
      { title: 'Cash on hand', text: 'See balances and monthly money in and out from the moment you connect your bank.' },
      { title: 'Results by desk', text: 'Give each recruiter or desk a class and compare fees with their costs.' },
      { title: 'Commissions', text: 'Book commissions in the month the fee was earned, so margins line up.' },
    ],
    fixes: {
      title: 'What makes recruiting finances uneven',
      rows: [
        { problem: 'A large fee hides three slow months.', answer: 'Compare periods side by side, or ask for a chart of fees by month.' },
        { problem: 'A placement falls through and the fee is refunded.', answer: 'The refund is its own entry, and you can keep a reserve with a journal entry.' },
        { problem: 'Job boards and sourcing tools add up quietly.', answer: 'Ask for spending by vendor, then set an alert on the one that keeps growing.' },
      ],
    },
    sections: [
      {
        title: 'Permanent and contract work',
        text: 'Keep the two in separate income accounts. Permanent fees are close to pure margin before commissions. Contract staffing carries wages, payroll taxes and insurance, so its revenue means something different. Reading them apart shows which side pays for the firm.',
      },
    ],
    faq: [
      { question: 'When should I record a placement fee?', answer: 'On the accrual method, when you have earned it, which is often the candidate’s start date. On the cash method, when the client pays. Your contract’s guarantee period can matter, so ask your accountant.' },
      { question: 'Does Ducat chase unpaid invoices?', answer: 'No. Keep your invoicing tool for that. Ducat records payments as they arrive.' },
      { question: 'Can I separate contract payroll from staff payroll?', answer: 'Yes. Give each its own account, and split a single payroll withdrawal between them.' },
    ],
    related: ['/glossary/accrual-accounting', '/glossary/working-capital', '/product/reporting'],
  },
  {
    kind: 'landing',
    path: '/industries/multi-entity',
    name: 'Multiple companies',
    title: 'Bookkeeping for Multiple Companies, One Login',
    description: 'Run more than one business? Keep separate double-entry books for each company in Ducat and switch between them with one sign-in.',
    h1: 'One login for all your companies.',
    lede: 'Each business has its own accounts, reports and team. Switch companies to see both sides of a payment between them.',
    points: [
      { title: 'Separate ledgers', text: 'Transactions, rules and reports belong to one company and never mix.' },
      { title: 'One sign-in', text: 'Move between companies from the menu or the command bar.' },
      { title: 'Team access', text: 'Invite a partner or accountant to one company without showing them the others.' },
    ],
    sections: [
      {
        title: 'Keeping related companies straight',
        items: [
          { title: 'Intercompany balances', text: 'When one company pays for another, book it as due from in the first and due to in the second. The two balances should always agree.' },
          { title: 'The same chart of accounts', text: 'Use matching account names and numbers, so reports line up when you compare them.' },
          { title: 'The same closing day', text: 'Close each company for the same month before you compare or combine results.' },
        ],
      },
      {
        title: 'What about consolidated reports?',
        text: 'Ducat does not produce a consolidated statement yet. You can export each company’s reports to CSV, combine them and remove intercompany amounts.',
      },
    ],
    faq: [
      { question: 'Do I pay for each company?', answer: 'Plans belong to a company. One can be on Free while another is on Pro or Verified.' },
      { question: 'Can an AI agent work across companies?', answer: 'Each connection is approved for one company. Connect your agent once for each company it should work on.' },
      { question: 'Does Ducat eliminate intercompany transactions?', answer: 'Not automatically. Track them in due-to and due-from accounts, and remove them when you combine the reports.' },
    ],
    related: ['/product/month-end-close', '/glossary/chart-of-accounts', '/services/mergers-and-acquisitions'],
  },
];
