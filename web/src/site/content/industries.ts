import type { LandingPage } from '../types';

export const INDUSTRIES: LandingPage[] = [
  {
    kind: 'landing',
    path: '/industries/startups',
    name: 'Startups',
    title: 'Startup Bookkeeping Software: Burn and Runway',
    description: 'Free bookkeeping for startups. Connect Mercury, Brex, Ramp and Stripe, see cash and burn from a real ledger, and answer investors without a spreadsheet.',
    h1: 'Bookkeeping for startups.',
    lede: 'See how long your cash will last at this month’s burn rate. We’ll file your business taxes, too.',
    conversation: {
      title: 'Getting ready to raise?',
      examples: [
        { question: 'What if my books are months behind?', answer: 'We’re missing September and October. Import both statements, then review your recurring charges together.' },
        { question: 'Why did revenue jump after our SAFE?', answer: 'The investment was categorized as sales. Check the account with your accountant before you close the month.' },
        { question: 'How do I share reports with investors?', answer: 'Send a CSV of your monthly reports or invite the investor as a viewer. They’ll be able to read the books without editing them.' },
      ],
    },
    sections: [
      {
        title: 'What to set up first',
        link: { path: '/tools/runway-calculator', label: 'Calculate your runway' },
        items: [
          { screen: 'providers', title: 'Separate accounts', text: 'Connect Mercury, Brex, Ramp or Stripe directly, or use Plaid. Keep company spending on a business card.' },
          { screen: 'capital', title: 'Simple categories', text: 'Separate funding from income so a new investment doesn’t hide a jump in expenses.' },
          { screen: 'checklist', title: 'A monthly close', text: 'Lock each month once it is reconciled. Diligence gets much easier later.' },
        ],
      },
    ],
    faq: [
      { question: 'Is bookkeeping free for startups?', answer: 'Yes. Bring your own AI agent and keep your books for free with up to three connections.' },
      { question: 'Do I need a bookkeeper before raising?', answer: 'You need books that are current and reconciled. Early on, a founder with Ducat can do that. Move to the Verified plan when you want a person to review them.' },
      { question: 'Can Ducat run payroll?', answer: 'No. Keep using your payroll provider. Its withdrawals come in through your bank feed and Ducat categorizes them.' },
      { question: 'Does Ducat claim R&D tax credits?', answer: 'Ducat can estimate the federal credit for a US C corporation from your project notes and the wages, supplies, cloud and contractor costs you enter. A tax professional confirms what qualifies and files the claim with your return. Larger claims need a specialist.' },
    ],
  },
  {
    kind: 'landing',
    path: '/industries/ecommerce',
    name: 'E-commerce',
    title: 'E-commerce Bookkeeping for Shopify and Stripe',
    description: 'E-commerce bookkeeping that splits each payout into sales, fees, refunds and chargebacks. Connect Shopify Payments, Stripe and your bank to Ducat.',
    h1: 'Bookkeeping for online stores.',
    lede: 'See the sales, refunds, fees and chargebacks behind each Shopify or Stripe deposit.',
    conversation: {
      title: 'Check a month of sales.',
      examples: [
        { question: 'Is the whole deposit revenue?', answer: 'Sales were $12,480. After fees, refunds and a chargeback, Shopify transferred $11,363.08 to checking.' },
        { question: 'Where did the refunds go?', answer: 'There were $640 in refunds. You’ll find each one under its own date in the Shopify account.' },
        { question: 'How do we record new inventory?', answer: 'Book purchases to inventory, then move the cost of what sold with a monthly journal entry.' },
      ],
    },
    sections: [],
    faq: [
      { question: 'Does Ducat track inventory and cost of goods sold?', answer: 'Ducat does not count stock or calculate landed cost. Keep quantities in Shopify or your inventory tool and bring the monthly cost of goods sold over as a journal entry. Your agent can draft it for you to approve.' },
      { question: 'Can I see what processing costs us?', answer: 'Yes. Fees get their own account so you can compare them with sales for the same period.' },
      { question: 'Which sales channels connect?', answer: 'Shopify Payments, Stripe and Whop connect directly. For Amazon, eBay and others, the deposits come in with your bank feed and you can import a CSV for the detail.' },
      { question: 'How should I record Shopify payouts?', answer: 'Record gross sales, fees and refunds in a clearing account for Shopify, then treat the payout as a transfer to your bank. Ducat sets it up that way when you connect.' },
      { question: 'Does Ducat file sales tax?', answer: 'No. Sales tax you collect can sit in a liability account, ready to check against what your sales tax tool files.' },
    ],
  },
  {
    kind: 'landing',
    path: '/industries/agencies',
    name: 'Agencies',
    title: 'Agency Bookkeeping Software for Creative Teams',
    description: 'Bookkeeping for marketing, design and creative agencies. Track margin by client or team, keep pass-through costs apart and close every month in Ducat.',
    h1: 'Which clients are profitable?',
    lede: 'Compare each client’s fees with what you spend on staff, freelancers and production.',
    conversation: {
      title: 'What did the agency earn?',
      examples: [
        { question: 'Should ad spend count as our fees?', answer: 'I’ve grouped the media costs you bill back to clients under pass-through spending. You can see the agency’s fees separately.' },
        { question: 'How do I spread a retainer over time?', answer: 'Book it as deferred revenue and move a share into income each month.' },
        { question: 'Which client earned us the most?', answer: 'Northwind earned you $31,200 in gross profit. Halden paid $15,000 more in fees but brought in just $8,250 after direct costs.' },
      ],
    },
    sections: [
      {
        title: 'Your agency’s accounts',
        link: { path: '/tools/gross-margin-calculator', label: 'Calculate gross margin' },
        items: [
          { screen: 'profit', title: 'Income', text: 'Retainers, projects and pass-through billings, each in its own account.' },
          { screen: 'costs', title: 'Cost of delivery', text: 'Salaries of people who do client work, freelancers and production.' },
          { screen: 'expenses', title: 'Overhead', text: 'Rent, software, sales and administration.' },
        ],
      },
    ],
    faq: [
      { question: 'How much have I paid each freelancer?', answer: 'Open the freelancer on the Vendors page to see payments for the year.' },
      { question: 'Does Ducat track time or send invoices?', answer: 'No. Keep your time tracking and invoicing tools. Ducat records the payments as they reach your bank or Stripe.' },
      { question: 'How do I see profit by client?', answer: 'Create a class for each client, tag income and direct costs, then show the profit and loss by class.' },
      { question: 'Can each partner have access?', answer: 'Yes. Invite people as owners, accountants or viewers.' },
    ],
  },
  {
    kind: 'landing',
    path: '/industries/crypto',
    name: 'Crypto',
    title: 'Crypto Accounting Software for Web3 Companies',
    description: 'Crypto accounting for companies with wallets and bank accounts. Ethereum, Base, Solana, Hyperliquid and Coinbase in one ledger. From the Awaken team.',
    h1: 'Crypto and cash in one ledger.',
    lede: 'Pay a contractor in USDC or by wire. Ducat records both in dollars at the rate on the payment date.',
    points: [
      { title: 'Supported networks', text: 'Connect wallets on Ethereum, Base, Solana and Hyperliquid, and Coinbase Business with a read-only key.' },
      { title: 'Network fees', text: 'On EVM chains the network fee is its own line, so it can be booked as a cost.' },
      { title: 'Transaction history', text: 'Keep the network and transaction hash on an entry, with a link to the block explorer.' },
    ],
    conversation: {
      title: 'Check your wallet activity.',
      examples: [
        { question: 'Where do I review stablecoin payroll?', answer: 'Open the review queue and filter by your operations wallet. The USDC payments are there alongside your bank transactions.' },
        { question: 'Did we spend that $5,000 in USDC?', answer: 'Yes. That payment went to your contractor. The move between your own two wallets is the one I matched as a transfer.' },
        { question: 'What happens to spam tokens?', answer: 'I leave tokens without a market price out of the ledger. If you recognize one, you can record it with a journal entry.' },
      ],
    },
    sections: [],
    faq: [
      { question: 'Where do I calculate capital gains?', answer: 'Ducat is made by the team behind Awaken Tax. Ducat keeps a company’s ledger. It does not track tax lots or calculate capital gains. For those, use Awaken.' },
      { question: 'Which chains does Ducat support?', answer: 'Ethereum, Base, Hyperliquid and Solana. Coinbase Business connects with an API key. For another chain, import a CSV.' },
      { question: 'How are tokens valued?', answer: 'Stablecoins count at $1. Other tokens use the market price on the day of the transaction. A token with no market price is left out, so book that one with a journal entry.' },
      { question: 'Can Ducat move my crypto?', answer: 'No. A wallet is connected by its public address, and Ducat refuses a Coinbase key that can trade or transfer.' },
    ],
  },
  {
    kind: 'landing',
    path: '/industries/law-firms',
    name: 'Law firms',
    title: 'Law Firm Bookkeeping Software for Small Firms',
    description: 'Bookkeeping for small law firms. Keep operating accounts current, separate client costs from overhead and see results by partner or practice area.',
    h1: 'Books for your law firm.',
    lede: 'Track the costs you advance for clients and see how much cash is available for partner draws.',
    points: [
      { title: 'By practice area', text: 'Use classes or departments to see income and costs by practice, office or partner.' },
      { title: 'Client expenses', text: 'Filing fees and experts you advance sit in their own account until you are repaid.' },
      { title: 'Entry history', text: 'Each entry shows who made it, when and why.' },
    ],
    sections: [
      {
        title: 'What partners usually want to see',
        items: [
          { screen: 'cashAccounts', title: 'Cash today', text: 'Operating balances and what is owed on cards.' },
          { screen: 'trends', title: 'Overhead by month', text: 'Rent, staff, research and software, compared with last year.' },
          { screen: 'capital', title: 'Draws', text: 'Partner draws booked to equity, so they stay out of expenses.' },
        ],
      },
    ],
    faq: [
      { question: 'How do I keep operating and trust accounts separate?', answer: 'Client money held in trust is not the firm’s income, and your state bar has its own rules for recording it. Ducat can hold a trust bank account and a matching liability, though it does not keep ledgers by client matter or produce a three-way trust reconciliation. Keep using your practice management software for that and use Ducat for the firm’s own books.' },
      { question: 'Does Ducat handle IOLTA compliance?', answer: 'No. It does not replace trust accounting software or your bar’s record-keeping rules. It keeps the firm’s general ledger.' },
      { question: 'Does it bill clients?', answer: 'No. Keep billing in your practice management tool. Ducat records the payments when they reach your bank.' },
      { question: 'Can our outside accountant use it?', answer: 'Yes. Invite them as an accountant and they can review, correct and close.' },
    ],
  },
  {
    kind: 'landing',
    path: '/industries/recruiting',
    name: 'Recruiting firms',
    title: 'Bookkeeping for Recruiting and Staffing Firms',
    description: 'Bookkeeping for recruiting and staffing firms. See cash between placements, keep commissions and contractor pay in order, and compare desks in Ducat.',
    h1: 'Cash between placements.',
    lede: 'After commissions and payroll, how long can you cover expenses before the next placement fee arrives?',
    conversation: {
      title: 'Between placements.',
      examples: [
        { question: 'Which desk carried the quarter?', answer: 'Engineering brought in $84,000 after commissions. That’s 61% of the quarter’s net fees.' },
        { question: 'What if a placement falls through?', answer: 'The refund is its own entry, and you can keep a reserve with a journal entry.' },
        { question: 'How much do job boards cost us?', answer: 'Last month you spent $1,250 on job boards, up $200 from October. Your new LinkedIn subscription accounts for the increase.' },
      ],
    },
    sections: [],
    faq: [
      { question: 'How do I compare permanent and contract fees?', answer: 'Keep the two in separate income accounts. Permanent fees are close to pure margin before commissions. Contract staffing carries wages, payroll taxes and insurance, so its revenue means something different. Reading them apart shows which side pays for the firm.' },
      { question: 'How do I compare desks?', answer: 'Give each desk its own class. Record commissions in the same month as the fee to see what each team earned after costs.' },
      { question: 'When should I record a placement fee?', answer: 'On the accrual method, when you have earned it, which is often the candidate’s start date. On the cash method, when the client pays. Your contract’s guarantee period can matter, so ask your accountant.' },
      { question: 'Does Ducat chase unpaid invoices?', answer: 'No. Keep your invoicing tool for that. Ducat records payments as they arrive.' },
      { question: 'Can I separate contract payroll from staff payroll?', answer: 'Yes. Give each its own account, and split a single payroll withdrawal between them.' },
    ],
  },
  {
    kind: 'landing',
    path: '/industries/multi-entity',
    name: 'Multiple companies',
    title: 'Bookkeeping for Multiple Companies, One Login',
    description: 'Run more than one business? Keep separate double-entry books for each company in Ducat and switch between them with one sign-in.',
    h1: 'One login, separate books.',
    lede: 'Move between companies to check both sides of a payment. Each business keeps its own accounts and team.',
    sections: [
      {
        title: 'Keeping related companies straight',
        items: [
          { screen: 'journal', title: 'Intercompany balances', text: 'When one company pays for another, book it as due from in the first and due to in the second. The two balances should always agree.' },
          { screen: 'accounts', title: 'Account names', text: 'Use matching account names and numbers, so reports line up when you compare them.' },
          { screen: 'periods', title: 'Closing dates', text: 'Close each company for the same month before you compare or combine results.' },
        ],
      },
    ],
    faq: [
      { question: 'What about consolidated reports?', answer: 'Ducat does not produce a consolidated statement yet. You can export each company’s reports to CSV, combine them and remove intercompany amounts.' },
      { question: 'Can I give someone access to just one company?', answer: 'Yes. Each business has its own invitations, transactions, rules and reports. You can switch companies from the menu or command bar.' },
      { question: 'Do I pay for each company?', answer: 'Plans belong to a company. One can be on Free while another is on Pro or Verified.' },
      { question: 'Can an AI agent work across companies?', answer: 'Each connection is approved for one company. Connect your agent once for each company it should work on.' },
      { question: 'Does Ducat eliminate intercompany transactions?', answer: 'Not automatically. Track them in due-to and due-from accounts, and remove them when you combine the reports.' },
    ],
  },
];
