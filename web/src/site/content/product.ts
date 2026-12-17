import type { LandingPage } from '../types';

export const PRODUCT: LandingPage[] = [
  {
    kind: 'landing',
    path: '/product/ai-bookkeeping',
    name: 'AI bookkeeping',
    title: 'AI Bookkeeping Software for Small Business',
    description: 'AI bookkeeping on a real double-entry ledger. Ducat categorizes your bank and card activity, and you approve what gets posted. Free to start.',
    h1: 'AI bookkeeping you control.',
    lede: 'Ducat suggests categories for your bank and card transactions. Check one charge at a time or approve every purchase from a merchant at once.',
    shot: 'transactions',
    points: [
      { title: 'Category suggestions', text: 'Ducat looks at the merchant, the amount and how you recorded similar purchases.' },
      { title: 'Recurring purchases', text: 'Set a rule once and everything it matches is handled the same way from then on.' },
      { title: 'Corrections', text: 'Posted entries are never edited. When you correct an entry, Ducat records the reversal and the replacement in History.' },
    ],
    fixes: {
      title: 'Everyday transactions',
      rows: [
        { problem: 'You categorize a month of card charges in one sitting.', answer: 'Suggestions arrive with the transactions. You approve one, or every charge from the same merchant, at once.' },
        { problem: 'Transfers between your own accounts show up as income or spending.', answer: 'Ducat finds both sides of a transfer and matches them, so neither reaches the profit and loss.' },
        { problem: 'One month carries the full cost of an annual software subscription.', answer: 'Spread the payment over the months it covers. Each month carries its share.' },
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
    h1: 'Connect your AI agent to Ducat.',
    lede: 'Use Claude, Codex or another MCP agent to read reports and draft entries. You choose which company it can see and what it can change.',
    shot: 'review',
    points: [
      { title: 'Supported agents', text: 'Claude, Codex, Muse, Grok Bot and others that support MCP can connect.' },
      { title: 'Permissions', text: 'Give the agent permission to read, propose changes or post entries for a specific company.' },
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
        title: 'What happens after approval',
        text: 'Every entry has to balance. A closed month stays locked. History shows which agent made a change and lets you undo it.',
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
    h1: 'Text your AI accountant.',
    lede: 'Ask about a charge, send a photo of a receipt or approve an entry in iMessage or Telegram. Ducat answers from your books.',
    points: [
      { title: 'Follow-up questions', text: '“What did we spend last month?” Then “without payroll?” Ducat keeps up with the thread.' },
      { title: 'Send receipts', text: 'Text a photo. Ducat finds the matching charge and attaches it when you say yes.' },
      { title: 'Approve by text', text: 'Look over what is waiting, leave out the ones you doubt and approve the rest.' },
    ],
    sections: [
      {
        title: 'Made for a small screen',
        items: [
          { title: 'Charts as pictures', text: 'Ask for spending over time and a chart comes back in the chat.' },
          { title: 'Scheduled recaps', text: 'A daily or weekly recap, spending insights and merchant alerts are there to turn on. They are off until you ask.' },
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
    h1: 'See what’s behind every total.',
    lede: 'Open a line on your profit and loss or balance sheet to see the entries behind it. Compare months, clients or departments side by side.',
    shot: 'home',
    points: [
      { title: 'Always current', text: 'Reports read the ledger as it stands. There is nothing to refresh or rebuild.' },
      { title: 'Compare periods', text: 'Set this month beside the last one, or this year beside the year before.' },
      { title: 'Results by class', text: 'Tag income and expenses by class or department and see a column for each.' },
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
        title: 'Custom reports',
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
    h1: 'Close the books each month.',
    lede: 'See which charges still need a category and which accounts are missing statements. Lock the month when the balances agree.',
    points: [
      { title: 'Open items', text: 'See what is left to review, match or reconcile before the month is done.' },
      { title: 'Reconciliation', text: 'Check each account against its statement and see any difference.' },
      { title: 'Closed periods', text: 'Nothing dated in a closed month can change, whether a person, a rule or an agent tries.' },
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
    h1: 'Catch up on the months you missed.',
    lede: 'Import your bank history and group recurring charges by merchant. Choose a category once for every matching payment.',
    points: [
      { title: 'Bank history', text: 'A new connection shows recent activity first, then fetches what came before, as far back as the bank provides.' },
      { title: 'Bulk review', text: 'Decide once for a vendor and apply it to every matching transaction.' },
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
      { question: 'Can you file my return once I catch up?', answer: 'Yes. Once you’ve reviewed and reconciled the year, we prepare your business return and an enrolled tax professional files it for you.' },
    ],
    related: ['/services/business-taxes', '/integrations/quickbooks', '/product/month-end-close'],
  },
];
