import type { LandingPage } from '../types';

export const PRODUCT: LandingPage[] = [
  {
    kind: 'landing',
    path: '/product/ai-bookkeeping',
    name: 'AI bookkeeping',
    title: 'AI Bookkeeping Software for Small Business',
    description: 'AI bookkeeping on a real double-entry ledger. Ducat categorizes your bank and card activity, and you approve what gets posted. Free to start.',
    h1: 'AI bookkeeping you control.',
    lede: 'Ducat suggests a category for each charge. Approve one purchase or a whole month of them at once.',
    shot: 'transactions',
    points: [
      { title: 'Category suggestions', text: 'Ducat looks at the merchant, the amount and how you recorded similar purchases.' },
      { title: 'Recurring purchases', text: 'Set a rule once and everything it matches is handled the same way from then on.' },
      { title: 'Corrections', text: 'Posted entries are never edited. When you correct an entry, Ducat records the reversal and the replacement in History.' },
    ],
    conversation: {
      title: 'A month of purchases.',
      examples: [
        { question: 'Can I approve a whole month at once?', answer: 'Yes. I’ve grouped the 14 AWS charges under Hosting. You can approve all 14 together or review them one by one.' },
        { question: 'Why is a transfer showing up as sales?', answer: 'That $5,000 deposit came from savings. I found the matching withdrawal and proposed a transfer for you to review.' },
        { question: 'Can I split an annual bill over 12 months?', answer: 'Yes. For the $1,200 subscription, that works out to $100 a month. I can draft the entries for you to review.' },
      ],
    },
    sections: [
      {
        title: 'What Ducat handles',
        items: [
          { screen: 'providers', title: 'Bank and card feeds', text: 'Transactions come in from banks, cards, payment processors and crypto wallets, along with their older history.' },
          { screen: 'groups', title: 'Review queue', text: 'Anything uncertain waits for you. Routine transactions can go through without you if you allow it.' },
          { screen: 'files', title: 'Receipts', text: 'Attach a receipt to a transaction, or text a photo of it and let Ducat find the matching charge.' },
          { screen: 'history', title: 'History and undo', text: 'See who or what made each change, undo any one of them, or put the whole books back to an earlier time.' },
        ],
      },
    ],
    faq: [
      { question: 'Can AI do bookkeeping on its own?', answer: 'It can do most of the sorting. Judgment calls still need a person, so Ducat asks for approval by default and lets you decide how much it may post alone.' },
      { question: 'What does it cost?', answer: 'The software is free if you bring your own AI agent or API key, with up to 3 connections. Pro is $50 a month and includes Ducat’s AI and unlimited connections.' },
      { question: 'What if the AI gets a category wrong?', answer: 'Recategorize the transaction. Ducat reverses the first entry and posts a new one, and both stay in the history.' },
    ],
  },
  {
    kind: 'landing',
    path: '/product/ai-agents',
    name: 'AI agents',
    title: 'Accounting MCP Server for Claude and AI Agents',
    description: 'Connect Claude, Codex or any MCP agent to your accounting. It reads the ledger, proposes entries and waits for your approval. Free with your own agent.',
    h1: 'Connect your AI agent.',
    lede: 'Give Claude or Codex access to your books. You decide which reports it can read and what it can change.',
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
          { screen: 'ledger', title: 'Answer from the ledger', text: 'Run a profit and loss, search transactions or explain why a balance moved, using posted entries.' },
          { screen: 'suggestion', title: 'Work the review queue', text: 'Propose categories in bulk, match transfers and draft journal entries.' },
          { screen: 'changes', title: 'Make large changes safely', text: 'Moving a vendor or reshaping the chart of accounts becomes one change set. You see the effect on net income before anything posts.' },
          { screen: 'spending', title: 'Build what you need', text: 'Have your agent make a dashboard from your live books, with figures, charts and lists.' },
        ],
      },
    ],
    faq: [
      { question: 'What happens after approval?', answer: 'Every entry has to balance. A closed month stays locked. History shows which agent made a change and lets you undo it.' },
      { question: 'How do I connect Claude?', answer: 'Add Ducat as a custom connector with its MCP address and approve it on Ducat’s consent screen, where you choose the company and the access. Claude Code can also connect with an API token.' },
      { question: 'Does it cost anything?', answer: 'Using your own agent is free in Ducat. Your AI provider may charge you separately.' },
      { question: 'Can the agent move money?', answer: 'No. Ducat records money that has moved. It has no way to send a payment.' },
    ],
  },
  {
    kind: 'landing',
    path: '/product/text-your-accountant',
    name: 'Text your accountant',
    title: 'Text Your AI Accountant on iMessage or Telegram',
    description: 'Ask about spending, approve transactions and send receipts by text. Ducat is an AI accountant on iMessage and Telegram that works from your real books.',
    h1: 'Text your AI accountant.',
    lede: 'Ask about a charge, send a receipt or approve an entry in iMessage or Telegram.',
    sections: [
      {
        title: 'What you can do by text',
        items: [
          { screen: 'spending', title: 'Ask for a chart', text: 'Text “Show my monthly spending.” Follow up with “Can you leave out payroll?”' },
          { screen: 'recaps', title: 'Schedule a recap', text: 'Turn on iMessage recaps in Settings. Get one every day or just on Fridays.' },
          { screen: 'limits', title: 'Set an approval limit', text: 'Choose how much you can approve by iMessage. Larger amounts wait for you in Ducat.' },
        ],
      },
    ],
    faq: [
      { question: 'Who answers my texts?', answer: 'Ducat does. It is an AI accountant that answers from your transactions and reports.' },
      { question: 'Will it text me all day?', answer: 'No. Recaps and alerts are off by default, and everything respects your quiet hours. Reply STOP to pause alerts.' },
      { question: 'Do I need an app?', answer: 'No. Link your number from Settings and text. There are also a web app and an iPhone app for longer work.' },
    ],
  },
  {
    kind: 'landing',
    path: '/product/reporting',
    name: 'Reporting',
    title: 'Financial Reporting Software for Small Business',
    description: 'Profit and loss, balance sheet, trial balance and cash, live from your ledger. Open any number to see the transactions behind it, or export to CSV.',
    h1: 'Inside your financial reports.',
    lede: 'Open a line on your balance sheet or profit and loss statement to see the transactions behind it.',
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
          { screen: 'profit', title: 'Profit and loss', text: 'Income and expenses for any period, by month, class or department.' },
          { screen: 'balance', title: 'Balance sheet', text: 'What the company owns and owes on any date.' },
          { screen: 'trial', title: 'Trial balance', text: 'Every account’s balance, for you or your tax preparer to check.' },
          { screen: 'cash', title: 'Cash', text: 'What is in each account today and how it has moved.' },
        ],
      },
    ],
    faq: [
      { question: 'Can I build a custom report?', answer: 'Ask for “software spend by month, with the five largest vendors” and Ducat makes a page with the figures, a chart and the transactions. It stays under Views until you delete it.' },
      { question: 'Can I export reports?', answer: 'Yes, to CSV. You can also invite your accountant or an investor as a viewer, so they can look for themselves.' },
      { question: 'Does Ducat have a statement of cash flows?', answer: 'Ducat has a cash report with balances and activity by account. It does not yet produce a formal statement of cash flows.' },
      { question: 'Can I see results by location or product line?', answer: 'Yes. Make a class or department for each one and tag transactions with it as you review them.' },
    ],
  },
  {
    kind: 'landing',
    path: '/product/month-end-close',
    name: 'Month-end close',
    title: 'Month-End Close Software With a Checklist',
    description: 'Close your books each month with a checklist: clear the queue, reconcile to statements and lock the period so reported numbers stay put.',
    h1: 'Close the books each month.',
    lede: 'Find missing statements and uncategorized charges. Lock the month once the balances agree.',
    tour: {
      title: 'The close checklist',
      steps: [
        { screen: 'checklist', title: 'Open items', text: 'See what is left to review, match or reconcile before the month is done.' },
        { screen: 'reconcile', title: 'Reconciliation', text: 'Check each account against its statement and see any difference.' },
        { screen: 'closePortal', title: 'Closed periods', text: 'Nothing dated in a closed month can change, whether a person, a rule or an agent tries.' },
      ],
    },
    sections: [
      {
        title: 'Closing a month in Ducat',
        items: [
          { screen: 'groups', title: '1. Clear the queue', text: 'Approve or correct the transactions that are still waiting.' },
          { screen: 'fix', title: '2. Fix what looks wrong', text: 'Ducat looks for balances that disagree with the bank, unmatched transfers and money left uncategorized, and fixes what it can.' },
          { screen: 'reconcile', title: '3. Reconcile', text: 'Enter the statement balance for each account and settle any gap.' },
          { screen: 'close', title: '4. Close', text: 'Lock the month. Late items post to the first open month. Reopening takes a written reason.' },
        ],
      },
    ],
    faq: [
      { question: 'How long should a month-end close take?', answer: 'It depends on volume and how current the books are. If transactions are reviewed during the month, the close is mostly reconciling and checking.' },
      { question: 'Can I reopen a month?', answer: 'Yes. You give a reason, which is kept, and the months after it reopen too.' },
      { question: 'Can someone else review the close?', answer: 'Yes. Invite your accountant, or choose the Verified plan and a person at Ducat reviews your books every month.' },
    ],
  },
  {
    kind: 'landing',
    path: '/product/catch-up-bookkeeping',
    name: 'Catch-up bookkeeping',
    title: 'Catch-Up Bookkeeping: Clean Up Your Books',
    description: 'Months behind on your books? Pull in your bank history, categorize it in bulk with AI and close each month in order. Start free with Ducat.',
    h1: 'Catch up on your books.',
    lede: 'Import past statements and sort charges by merchant. One decision can cover a year of recurring bills.',
    points: [
      { title: 'Bank history', text: 'A new connection shows recent activity first, then fetches what came before, as far back as the bank provides.' },
      { title: 'Bulk review', text: 'Decide once for a vendor and apply it to every matching transaction.' },
      { title: 'Close in order', text: 'Finish the oldest month, lock it and move to the next.' },
    ],
    sections: [
      {
        title: 'A way through the backlog',
        items: [
          { screen: 'csv', title: 'Fill the gaps', text: 'Import a CSV for an account that cannot be connected or whose feed starts too late.' },
          { screen: 'quickbooksUpload', title: 'Keep earlier work', text: 'If someone categorized part of it in QuickBooks, bring those categories over.' },
          { screen: 'fix', title: 'Run a check', text: 'Press Fix it and Ducat looks for mismatched balances, missed transfers and leftovers in Uncategorized.' },
          { screen: 'savePoint', title: 'Set a save point', text: 'Name a moment before a big change, so you can return to it.' },
        ],
      },
    ],
    faq: [
      { question: 'How far back can I go?', answer: 'As far as your bank’s feed reaches. Many banks share up to two years. For anything older, import a CSV from the bank.' },
      { question: 'Will a person do the cleanup for me?', answer: 'Ducat’s AI does the sorting and you approve it. On the Verified plan, a person then reviews your books each month.' },
      { question: 'Can you file my return once I catch up?', answer: 'Yes. Once you’ve reviewed and reconciled the year, we prepare your business return and an enrolled tax professional files it for you.' },
    ],
  },
];
