import type { LandingPage } from '../types';

export const PRODUCT: LandingPage[] = [
  {
    kind: 'landing',
    path: '/product/ai-bookkeeping',
    name: 'AI bookkeeping',
    title: 'AI Bookkeeping Software for Small Business',
    description: 'AI bookkeeping on a real double-entry ledger. Ducat categorizes your bank and card activity, and you approve what gets posted. Free to start.',
    h1: 'Bookkeeping your AI does and you approve',
    lede: 'Connect your accounts. Ducat reads each transaction, suggests where it belongs and posts it to a double-entry ledger once you agree.',
    shot: 'transactions',
    points: [
      { title: 'Categories with reasons', text: 'Every suggestion is made from the merchant, the amount and how you booked similar payments before.' },
      { title: 'Rules that stick', text: 'Set a rule once and everything it matches is handled the same way from then on.' },
      { title: 'Nothing lost', text: 'Posted entries are never edited. A correction reverses the old one, so the trail stays whole.' },
    ],
    fixes: {
      title: 'What changes when AI keeps the books',
      rows: [
        { problem: 'You categorize a month of card charges in one sitting.', answer: 'Suggestions arrive with the transactions. You approve one, or every charge from the same merchant, at once.' },
        { problem: 'Transfers between your own accounts show up as income or spending.', answer: 'Ducat finds both sides of a transfer and matches them, so neither reaches the profit and loss.' },
        { problem: 'An annual software bill makes one month look terrible.', answer: 'Spread the payment over the months it covers. Each month carries its share.' },
      ],
    },
    sections: [
      {
        title: 'What Ducat handles',
        items: [
          { title: 'Bank and card feeds', text: 'Transactions come in from banks, cards, payment processors and crypto wallets, along with their older history.' },
          { title: 'Review queue', text: 'Anything uncertain waits for you. Routine transactions can go through without you if you allow it.' },
          { title: 'Receipts', text: 'Attach a receipt to a transaction, or text a photo of it and let Ducat find the matching charge.' },
          { title: 'History and undo', text: 'See who or what made each change, undo any one of them, or put the whole books back to an earlier time.' },
        ],
      },
    ],
    faq: [
      { question: 'Can AI do bookkeeping on its own?', answer: 'It can do most of the sorting. Judgment calls still need a person, so Ducat asks for approval by default and lets you decide how much it may post alone.' },
      { question: 'What does it cost?', answer: 'The software is free if you bring your own AI agent or API key, with up to 3 connections. Pro is $50 a month and includes Ducat’s AI and unlimited connections.' },
      { question: 'What if the AI gets a category wrong?', answer: 'Recategorize the transaction. Ducat reverses the first entry and posts a new one, and both stay in the history.' },
    ],
    related: ['/product/month-end-close', '/product/ai-agents', '/guides/small-business-bookkeeping-basics'],
  },
  {
    kind: 'landing',
    path: '/product/ai-agents',
    name: 'AI agents',
    title: 'Accounting MCP Server for Claude and AI Agents',
    description: 'Connect Claude, Codex or any MCP agent to your accounting. It reads the ledger, proposes entries and waits for your approval. Free with your own agent.',
    h1: 'Give your AI agent a real set of books',
    lede: 'Ducat speaks the Model Context Protocol, so the agent you already use can read your ledger and do the accounting in it.',
    shot: 'review',
    points: [
      { title: 'Your choice of agent', text: 'Claude, Codex, Muse, Grok Bot and others that support MCP can connect.' },
      { title: 'Access you set', text: 'Pick the company and what the agent may do: read, propose or post.' },
      { title: 'Proposals first', text: 'An agent’s changes wait as proposals with a reason attached. You approve or reject them.' },
    ],
    sections: [
      {
        title: 'What an agent can do in Ducat',
        items: [
          { title: 'Answer from the ledger', text: 'Run a profit and loss, search transactions or explain why a balance moved, using posted entries.' },
          { title: 'Work the review queue', text: 'Propose categories in bulk, match transfers and draft journal entries.' },
          { title: 'Make large changes safely', text: 'Moving a vendor or reshaping the chart of accounts becomes one change set. You see the effect on net income before anything posts.' },
          { title: 'Build what you need', text: 'Have your agent make a dashboard from your live books, with figures, charts and lists.' },
        ],
      },
      {
        title: 'Why a ledger matters to an agent',
        text: 'An agent working in a spreadsheet can overwrite a formula and nobody would notice. In Ducat every entry has to balance, closed months cannot change, and each action is recorded with who made it and can be undone.',
      },
    ],
    faq: [
      { question: 'How do I connect Claude?', answer: 'Add Ducat as a custom connector with its MCP address and approve it on Ducat’s consent screen, where you choose the company and the access. Claude Code can also connect with an API token.' },
      { question: 'Does it cost anything?', answer: 'Using your own agent is free in Ducat. Your AI provider may charge you separately.' },
      { question: 'Can the agent move money?', answer: 'No. Ducat records money that has moved. It has no way to send a payment.' },
    ],
    related: ['/guides/how-to-use-claude-for-bookkeeping', '/integrations/claude', '/product/ai-bookkeeping'],
  },
  {
    kind: 'landing',
    path: '/product/text-your-accountant',
    name: 'Text your accountant',
    title: 'Text Your AI Accountant on iMessage or Telegram',
    description: 'Ask about spending, approve transactions and send receipts by text. Ducat is an AI accountant on iMessage and Telegram that works from your real books.',
    h1: 'An AI accountant you can text',
    lede: 'Ask what you spent, send a receipt or clear the review queue, all from a chat you already have open.',
    points: [
      { title: 'Ask anything', text: '“What did we spend last month?” Then “without payroll?” Ducat keeps up with the thread.' },
      { title: 'Send receipts', text: 'Text a photo. Ducat finds the matching charge and attaches it when you say yes.' },
      { title: 'Approve by text', text: 'Look over what is waiting, leave out the ones you doubt and approve the rest.' },
    ],
    sections: [
      {
        title: 'Made for a small screen',
        items: [
          { title: 'Charts as pictures', text: 'Ask for spending over time and a chart comes back in the chat.' },
          { title: 'Recaps if you want them', text: 'A daily or weekly recap, spending insights and merchant alerts are there to turn on. They are off until you ask.' },
          { title: 'Limits on approvals', text: 'You set how large an approval by text can be. Approving takes a typed reply to a preview.' },
        ],
      },
    ],
    faq: [
      { question: 'Who answers my texts?', answer: 'Ducat does. It is an AI accountant that answers from your transactions and reports.' },
      { question: 'Will it text me all day?', answer: 'No. Recaps and alerts are off by default, and everything respects your quiet hours. Reply STOP to pause alerts.' },
      { question: 'Do I need an app?', answer: 'No. Link your number from Settings and text. There are also a web app and an iPhone app for longer work.' },
    ],
    related: ['/product/ai-bookkeeping', '/product/reporting', '/pricing'],
  },
  {
    kind: 'landing',
    path: '/product/reporting',
    name: 'Reporting',
    title: 'Financial Reporting Software for Small Business',
    description: 'Profit and loss, balance sheet, trial balance and cash, live from your ledger. Open any number to see the transactions behind it, or export to CSV.',
    h1: 'Reports you can open all the way down',
    lede: 'Every figure comes from posted entries. Click one to see the transactions that made it.',
    shot: 'home',
    points: [
      { title: 'Always current', text: 'Reports read the ledger as it stands. There is nothing to refresh or rebuild.' },
      { title: 'Compare periods', text: 'Set this month beside the last one, or this year beside the year before.' },
      { title: 'Slice by class', text: 'Tag income and expenses by class or department and see a column for each.' },
    ],
    sections: [
      {
        title: 'The reports in Ducat',
        items: [
          { title: 'Profit and loss', text: 'Income and expenses for any period, by month, class or department.' },
          { title: 'Balance sheet', text: 'What the company owns and owes on any date.' },
          { title: 'Trial balance', text: 'Every account’s balance, for you or your tax preparer to check.' },
          { title: 'Cash', text: 'What is in each account today and how it has moved.' },
        ],
      },
      {
        title: 'Or ask for the one you need',
        text: 'Ask for “software spend by month, with the five largest vendors” and Ducat makes a page with the figures, a chart and the transactions. It stays under Views until you delete it.',
      },
    ],
    faq: [
      { question: 'Can I export reports?', answer: 'Yes, to CSV. You can also invite your accountant or an investor as a viewer, so they can look for themselves.' },
      { question: 'Does Ducat have a statement of cash flows?', answer: 'Ducat has a cash report with balances and activity by account. It does not yet produce a formal statement of cash flows.' },
      { question: 'Can I see results by location or product line?', answer: 'Yes. Make a class or department for each one and tag transactions with it as you review them.' },
    ],
    related: ['/glossary/profit-and-loss-statement', '/glossary/balance-sheet', '/industries/startups'],
  },
  {
    kind: 'landing',
    path: '/product/month-end-close',
    name: 'Month-end close',
    title: 'Month-End Close Software With a Checklist',
    description: 'Close your books each month with a checklist: clear the queue, reconcile to statements and lock the period so reported numbers stay put.',
    h1: 'Close the month and keep it closed',
    lede: 'Ducat shows what stands between you and a finished month, helps you clear it, then locks the period.',
    points: [
      { title: 'A clear list', text: 'See what is left to review, match or reconcile before the month is done.' },
      { title: 'Reconcile to the bank', text: 'Check each account against its statement and see any difference.' },
      { title: 'Locked means locked', text: 'Nothing dated in a closed month can change, whether a person, a rule or an agent tries.' },
    ],
    sections: [
      {
        title: 'How a close works in Ducat',
        items: [
          { title: '1. Clear the queue', text: 'Approve or correct the transactions that are still waiting.' },
          { title: '2. Fix what looks wrong', text: 'Ducat looks for balances that disagree with the bank, unmatched transfers and money left uncategorized, and fixes what it can.' },
          { title: '3. Reconcile', text: 'Enter the statement balance for each account and settle any gap.' },
          { title: '4. Close', text: 'Lock the month. Late items post to the first open month. Reopening takes a written reason.' },
        ],
      },
    ],
    faq: [
      { question: 'How long should a month-end close take?', answer: 'It depends on volume and how current the books are. If transactions are reviewed during the month, the close is mostly reconciling and checking.' },
      { question: 'Can I reopen a month?', answer: 'Yes. You give a reason, which is kept, and the months after it reopen too.' },
      { question: 'Can someone else review the close?', answer: 'Yes. Invite your accountant, or choose the Verified plan and a person at Ducat reviews your books every month.' },
    ],
    related: ['/guides/month-end-close-checklist', '/services/verified-books', '/glossary/bank-reconciliation'],
  },
  {
    kind: 'landing',
    path: '/product/catch-up-bookkeeping',
    name: 'Catch-up bookkeeping',
    title: 'Catch-Up Bookkeeping: Clean Up Your Books',
    description: 'Months behind on your books? Pull in your bank history, categorize it in bulk with AI and close each month in order. Start free with Ducat.',
    h1: 'Months behind? Catch up in bulk',
    lede: 'Connect your accounts, bring in the history and work through it by merchant instead of line by line.',
    shot: 'transactions',
    points: [
      { title: 'The history comes in', text: 'A new connection shows recent activity first, then fetches what came before, as far back as the bank provides.' },
      { title: 'Sort by merchant', text: 'Decide once for a vendor and apply it to every matching transaction.' },
      { title: 'Close in order', text: 'Finish the oldest month, lock it and move to the next.' },
    ],
    sections: [
      {
        title: 'A way through the backlog',
        items: [
          { title: 'Fill the gaps', text: 'Import a CSV for an account that cannot be connected or whose feed starts too late.' },
          { title: 'Keep earlier work', text: 'If someone categorized part of it in QuickBooks, bring those categories over.' },
          { title: 'Run a check', text: 'Press Fix it and Ducat looks for mismatched balances, missed transfers and leftovers in Uncategorized.' },
          { title: 'Set a save point', text: 'Name a moment before a big change, so you can return to it.' },
        ],
      },
    ],
    faq: [
      { question: 'How far back can I go?', answer: 'As far as your bank’s feed reaches. Many banks share up to two years. For anything older, import a CSV from the bank.' },
      { question: 'Will a person do the cleanup for me?', answer: 'Ducat’s AI does the sorting and you approve it. On the Verified plan, a person then reviews your books each month.' },
      { question: 'Should I catch up before tax season?', answer: 'Yes. A return is prepared from the books, so the year needs to be categorized and reconciled first.' },
    ],
    related: ['/services/business-taxes', '/integrations/quickbooks', '/product/month-end-close'],
  },
];
