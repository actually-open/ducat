import type { Term } from '../types';

interface Entry {
  slug: string;
  term: string;
  /** The definition: also the search result's text, so it stands alone in 160 characters. */
  short: string;
  body: string;
  formula?: string;
  example: string;
  inDucat?: { text: string; path: string };
  related: string[];
}

const REPORTS = '/product/reporting';
const CLOSE = '/product/month-end-close';
const BOOKS = '/product/ai-bookkeeping';

const ENTRIES: Entry[] = [
  {
    slug: 'accounts-payable', term: 'Accounts payable',
    short: 'Accounts payable is what a business owes suppliers for goods or services it has received and not yet paid for. It is a current liability.',
    body: 'On the accrual method, a bill becomes an expense when you receive the goods or the work, and the unpaid amount sits in accounts payable until you pay it. A balance that grows faster than sales can mean bills are being stretched.',
    example: 'A designer bills you $2,000 in March and you pay in April. March shows the expense and a $2,000 payable. In April the payment clears the payable, and there is no second expense.',
    related: ['accounts-receivable', 'accrual-accounting', 'current-liability'],
  },
  {
    slug: 'accounts-receivable', term: 'Accounts receivable',
    short: 'Accounts receivable is money customers owe you for work already delivered or goods already sold. It is a current asset on the balance sheet.',
    body: 'Receivables explain why a profitable company can be short of cash: the sale is recorded and the money has not arrived. An aging report sorts what is owed by how late it is, and the oldest amounts are the least likely to be paid.',
    example: 'You invoice $5,000 on June 10 with 30-day terms. June shows $5,000 of revenue and a $5,000 receivable. When the client pays in July, cash goes up and the receivable goes down.',
    related: ['accounts-payable', 'bad-debt', 'working-capital'],
  },
  {
    slug: 'accrual-accounting', term: 'Accrual accounting',
    short: 'Accrual accounting records income when it is earned and expenses when they are incurred, whenever the money actually moves.',
    body: 'Because income sits in the same month as the costs that produced it, results can be compared from month to month. It takes more work than cash accounting, since you have to track what is owed in both directions. US GAAP requires it.',
    example: 'You do $3,000 of work in May and are paid in June. Accrual accounting puts the revenue in May.',
    inDucat: { text: 'Spread a prepaid bill over the months it covers, or add an accrual with a journal entry.', path: BOOKS },
    related: ['cash-basis-accounting', 'deferred-revenue', 'revenue-recognition'],
  },
  {
    slug: 'amortization', term: 'Amortization',
    short: 'Amortization spreads a cost over the periods that benefit from it. The word also describes paying down a loan in regular installments.',
    body: 'In bookkeeping it applies to intangible assets and, loosely, to prepaid costs such as annual software. In lending, an amortization schedule splits each payment into interest and principal.',
    formula: 'Monthly amortization = cost ÷ number of months',
    example: 'You pay $1,200 for a year of software. It is booked as a prepaid asset and $100 moves to expense each month.',
    inDucat: { text: 'Open a payment, choose the number of months, and Ducat posts each month’s share.', path: BOOKS },
    related: ['prepaid-expense', 'depreciation', 'accrual-accounting'],
  },
  {
    slug: 'annual-recurring-revenue', term: 'Annual recurring revenue (ARR)',
    short: 'Annual recurring revenue (ARR) is the yearly value of a company’s active subscriptions. It leaves out one-time fees and services.',
    body: 'ARR is a measure of momentum and not an accounting figure. It will not match revenue on the profit and loss, which counts only what was earned in the period. Say how you calculate it when you report it.',
    formula: 'ARR = monthly recurring revenue × 12',
    example: 'You have 50 customers paying $200 a month. Monthly recurring revenue is $10,000 and ARR is $120,000.',
    related: ['deferred-revenue', 'revenue-recognition', 'gross-margin'],
  },
  {
    slug: 'bad-debt', term: 'Bad debt',
    short: 'Bad debt is money a customer owes that you no longer expect to collect. On the accrual method it is written off as an expense.',
    body: 'A business on the cash method never recorded the sale as income, so there is usually nothing to write off. Companies with many receivables often estimate bad debt ahead of time and keep an allowance for it.',
    example: 'A client goes out of business owing you $1,500. You record $1,500 of bad debt expense and remove the receivable.',
    related: ['accounts-receivable', 'accrual-accounting', 'net-income'],
  },
  {
    slug: 'balance-sheet', term: 'Balance sheet',
    short: 'A balance sheet shows what a business owns, what it owes and what is left for its owners on a single date.',
    body: 'It has three parts: assets, liabilities and equity. The two sides always agree, because everything a company owns was paid for by lenders or owners. Most mistakes in a set of books show up here first, as a balance that makes no sense.',
    formula: 'Assets = liabilities + equity',
    example: 'A company has $80,000 in the bank and $20,000 of equipment, and owes $30,000 on a loan. Equity is $70,000.',
    inDucat: { text: 'See the balance sheet on any date and open each figure to the entries behind it.', path: REPORTS },
    related: ['profit-and-loss-statement', 'equity', 'trial-balance'],
  },
  {
    slug: 'bank-reconciliation', term: 'Bank reconciliation',
    short: 'Bank reconciliation compares the balance in your books with the bank statement and explains every difference between them.',
    body: 'It catches missing and duplicate transactions, bank errors and fraud. Differences that clear on their own, such as a check nobody has deposited yet, are fine as long as you can name them.',
    example: 'Your books say $10,450 and the statement says $10,700. A $250 check you wrote has not been cashed, so the two reconcile.',
    inDucat: { text: 'Enter the statement balance for an account and Ducat shows any gap.', path: CLOSE },
    related: ['month-end-close', 'general-ledger', 'trial-balance'],
  },
  {
    slug: 'break-even-point', term: 'Break-even point',
    short: 'The break-even point is the level of sales at which revenue covers all costs, so the business makes neither a profit nor a loss.',
    body: 'To find it you need to know which costs are fixed, such as rent, and which rise with each sale, such as materials. It is a useful check before you hire, cut prices or sign a lease.',
    formula: 'Break-even units = fixed costs ÷ (price − variable cost per unit)',
    example: 'Fixed costs are $6,000 a month. You sell at $50 and each unit costs $20. You break even at 200 units.',
    related: ['gross-margin', 'operating-expenses', 'net-income'],
  },
  {
    slug: 'burn-rate', term: 'Burn rate',
    short: 'Burn rate is how much cash a company uses each month. Gross burn counts all cash spent. Net burn subtracts the cash that came in.',
    body: 'Averaging over three months smooths out annual bills and late customer payments. Leave out money raised from investors, because it hides what the business itself is using.',
    formula: 'Net burn = cash spent − cash received in the month',
    example: 'You spend $90,000 in a month and collect $40,000 from customers. Gross burn is $90,000 and net burn is $50,000.',
    inDucat: { text: 'See money in, money out and the average monthly change next to your balances.', path: '/industries/startups' },
    related: ['runway', 'free-cash-flow', 'operating-expenses'],
  },
  {
    slug: 'cash-basis-accounting', term: 'Cash basis accounting',
    short: 'Cash basis accounting records income when money is received and expenses when they are paid. It is the simplest method for a small business.',
    body: 'The books follow the bank account, which makes them easy to keep and check. The weakness is timing: a customer who pays late or an annual bill can make a normal month look very good or very bad.',
    example: 'You invoice $4,000 in November and are paid in January. The income belongs to January.',
    related: ['accrual-accounting', 'cash-flow-statement', 'prepaid-expense'],
  },
  {
    slug: 'cash-flow-statement', term: 'Cash flow statement',
    short: 'A cash flow statement explains how cash changed over a period, split into operating, investing and financing activities.',
    body: 'It connects profit with the bank balance. Operating covers the everyday business, investing covers buying and selling long-term assets, and financing covers loans and owners’ money.',
    formula: 'Change in cash = operating + investing + financing cash flow',
    example: 'A company brings in $30,000 from operations, buys a $12,000 machine and repays $5,000 of a loan. Cash rises by $13,000.',
    related: ['free-cash-flow', 'profit-and-loss-statement', 'working-capital'],
  },
  {
    slug: 'chart-of-accounts', term: 'Chart of accounts',
    short: 'A chart of accounts is the full list of categories a business uses to record transactions, grouped by type and usually numbered.',
    body: 'The five types are assets, liabilities, equity, income and expenses. A good chart is short enough that two people would put the same transaction in the same place.',
    example: 'Software might be account 6200, under operating expenses, and Checking account 1000, under assets.',
    inDucat: { text: 'A new company starts with a standard chart that you can rename and add to.', path: BOOKS },
    related: ['general-ledger', 'double-entry-accounting', 'operating-expenses'],
  },
  {
    slug: 'cost-of-goods-sold', term: 'Cost of goods sold (COGS)',
    short: 'Cost of goods sold (COGS) is the direct cost of what you sold in a period, such as materials, production labor and inbound freight.',
    body: 'Inventory you bought and still hold is an asset, and it becomes COGS when it sells. Service companies use a similar line for the people and tools that deliver the work.',
    formula: 'COGS = opening inventory + purchases − closing inventory',
    example: 'You start the month with $10,000 of stock, buy $6,000 more and end with $9,000. COGS is $7,000.',
    related: ['gross-margin', 'operating-expenses', 'profit-and-loss-statement'],
  },
  {
    slug: 'current-asset', term: 'Current asset',
    short: 'A current asset is cash, or something a business expects to turn into cash or use up within a year, such as receivables and inventory.',
    body: 'Current assets are listed on the balance sheet from the easiest to spend to the hardest. Set beside current liabilities, they show whether a company can pay its bills for the coming year.',
    example: 'A shop has $15,000 in the bank, $4,000 owed by customers and $11,000 of stock. Its current assets are $30,000.',
    related: ['current-liability', 'working-capital', 'balance-sheet'],
  },
  {
    slug: 'current-liability', term: 'Current liability',
    short: 'A current liability is an amount a business must pay or settle within a year, such as card balances, bills, payroll taxes and deferred revenue.',
    body: 'The part of a long-term loan that falls due in the next twelve months counts too. The rest of the loan is a long-term liability.',
    example: 'You owe $3,000 on a card, $5,000 to suppliers and $12,000 of loan payments this year. Current liabilities are $20,000.',
    related: ['current-asset', 'accounts-payable', 'working-capital'],
  },
  {
    slug: 'deferred-revenue', term: 'Deferred revenue',
    short: 'Deferred revenue is money customers have paid for work you have not done yet. It is a liability until you deliver.',
    body: 'Annual subscriptions, retainers and deposits all create it. Each month, the part you have earned moves from the liability to revenue. Buyers look at it closely, because it is work still owed.',
    example: 'A customer pays $12,000 in January for a year of service. You record $1,000 of revenue each month, and $9,000 is still deferred at the end of March.',
    related: ['revenue-recognition', 'accrual-accounting', 'current-liability'],
  },
  {
    slug: 'depreciation', term: 'Depreciation',
    short: 'Depreciation spreads the cost of a physical asset, such as equipment or a vehicle, over the years it is used.',
    body: 'It is an expense without a payment, since the cash left when you bought the asset. The method in your books and the method on your tax return are often different, because tax rules may allow faster deductions.',
    formula: 'Straight-line depreciation = (cost − salvage value) ÷ useful life',
    example: 'A $12,000 machine is expected to last five years and then sell for $2,000. Depreciation is $2,000 a year.',
    related: ['amortization', 'ebitda', 'balance-sheet'],
  },
  {
    slug: 'double-entry-accounting', term: 'Double-entry accounting',
    short: 'Double-entry accounting records every transaction in at least two accounts, with total debits equal to total credits.',
    body: 'Each entry shows where money came from and where it went. Because both sides must agree, many errors show themselves. Single-entry books are closer to a checkbook: simpler, with no such check.',
    example: 'You pay $500 of rent. Rent expense is debited $500 and Checking is credited $500.',
    inDucat: { text: 'Every number in Ducat comes from entries that balance. One that does not is refused.', path: BOOKS },
    related: ['journal-entry', 'general-ledger', 'trial-balance'],
  },
  {
    slug: 'due-diligence', term: 'Due diligence',
    short: 'Due diligence is the investigation a buyer, investor or lender makes before a deal, checking finances, contracts, taxes and legal risks.',
    body: 'On the financial side, the aim is to confirm that earnings are real and likely to continue. Incomplete books slow the work down and can lower the price, since a buyer will assume the worst about what they cannot check.',
    example: 'A buyer compares two years of reported sales with bank deposits and asks about the months that differ.',
    inDucat: { text: 'Open any total to its transactions, receipts and approvals.', path: '/services/mergers-and-acquisitions' },
    related: ['quality-of-earnings', 'goodwill', 'ebitda'],
  },
  {
    slug: 'ebitda', term: 'EBITDA',
    short: 'EBITDA is earnings before interest, taxes, depreciation and amortization. It is used to compare operating results between companies.',
    body: 'By leaving out financing, taxes and past investments, it makes different companies easier to compare. It is not cash flow: it ignores equipment purchases and changes in working capital. Small company sales are often priced as a multiple of it.',
    formula: 'EBITDA = net income + interest + taxes + depreciation + amortization',
    example: 'Net income is $100,000, interest $10,000, taxes $25,000, and depreciation and amortization $15,000. EBITDA is $150,000.',
    related: ['net-income', 'quality-of-earnings', 'depreciation'],
  },
  {
    slug: 'equity', term: 'Equity',
    short: 'Equity is what would be left for a company’s owners if it sold its assets at book value and paid off everything it owes.',
    body: 'It grows with profit and with money the owners put in, and shrinks with losses and money they take out. Book equity is not what the company would sell for, which depends on future earnings.',
    formula: 'Equity = assets − liabilities',
    example: 'A company with $200,000 of assets and $120,000 of liabilities has $80,000 of equity.',
    related: ['retained-earnings', 'balance-sheet', 'safe-note'],
  },
  {
    slug: 'free-cash-flow', term: 'Free cash flow',
    short: 'Free cash flow is the cash a business has left after paying its operating costs and buying the equipment or property it needs.',
    body: 'It is the money available to repay debt, pay owners or grow. A company can show a profit and still have negative free cash flow if it is buying equipment or waiting on customers.',
    formula: 'Free cash flow = operating cash flow − capital expenditures',
    example: 'Operations bring in $60,000 and you spend $25,000 on equipment. Free cash flow is $35,000.',
    related: ['cash-flow-statement', 'burn-rate', 'working-capital'],
  },
  {
    slug: 'general-ledger', term: 'General ledger',
    short: 'The general ledger is the complete record of a company’s transactions, organized by account. Every financial report is built from it.',
    body: 'Accountants and buyers ask for it because it shows the detail behind each total. A ledger you can trust keeps its history: mistakes are corrected with a new entry and never erased.',
    example: 'The Software account in the ledger lists every software charge of the year, with its date, vendor and amount.',
    inDucat: { text: 'Posted entries are never edited. Corrections reverse the original, and both stay visible.', path: BOOKS },
    related: ['journal-entry', 'chart-of-accounts', 'trial-balance'],
  },
  {
    slug: 'goodwill', term: 'Goodwill',
    short: 'Goodwill is the amount a buyer pays for a business above the fair value of its identifiable assets, less its liabilities.',
    body: 'It stands for things that are hard to list, such as reputation and an assembled team. It appears only when a company is bought, so a business cannot record goodwill it built itself.',
    formula: 'Goodwill = purchase price − fair value of net assets',
    example: 'A buyer pays $900,000 for a firm whose net assets are worth $600,000. Goodwill is $300,000.',
    related: ['due-diligence', 'amortization', 'quality-of-earnings'],
  },
  {
    slug: 'gross-margin', term: 'Gross margin',
    short: 'Gross margin is the share of revenue left after the direct cost of what you sold, shown as a percentage.',
    body: 'It shows how much each sale contributes to rent, salaries and profit. Compare it with your own past and with similar businesses. Software companies usually run much higher margins than retailers.',
    formula: 'Gross margin = (revenue − cost of goods sold) ÷ revenue',
    example: 'You sell $50,000 of goods that cost $20,000. Gross margin is 60%.',
    related: ['cost-of-goods-sold', 'net-income', 'break-even-point'],
  },
  {
    slug: 'journal-entry', term: 'Journal entry',
    short: 'A journal entry is a dated record of a transaction in the books, listing the accounts debited and credited and the reason for it.',
    body: 'Most entries come from bank activity. You write one by hand for things the bank does not show, such as depreciation, accruals or moving an amount between accounts.',
    example: 'To record a month of depreciation: debit Depreciation expense $200, credit Accumulated depreciation $200.',
    inDucat: { text: 'Write an entry yourself or have an agent draft it for your approval.', path: '/product/ai-agents' },
    related: ['double-entry-accounting', 'general-ledger', 'month-end-close'],
  },
  {
    slug: 'month-end-close', term: 'Month-end close',
    short: 'The month-end close is the routine of completing, checking and locking a month’s books so its reports are final.',
    body: 'It usually covers categorizing what is left, reconciling accounts, posting adjustments, reviewing the reports and closing the period to changes.',
    example: 'On the fifth working day of May you reconcile April’s accounts, post depreciation, review the reports and lock April.',
    inDucat: { text: 'A checklist shows what is left, and a closed month cannot change.', path: CLOSE },
    related: ['bank-reconciliation', 'journal-entry', 'trial-balance'],
  },
  {
    slug: 'net-income', term: 'Net income',
    short: 'Net income is what remains of revenue after every expense, including interest and taxes. It is the bottom line of the profit and loss.',
    body: 'It differs from the change in your bank balance. Loan principal, equipment purchases and owner draws all use cash without being expenses.',
    formula: 'Net income = total revenue − total expenses',
    example: 'Revenue is $120,000 and all expenses come to $95,000. Net income is $25,000.',
    related: ['profit-and-loss-statement', 'gross-margin', 'retained-earnings'],
  },
  {
    slug: 'operating-expenses', term: 'Operating expenses',
    short: 'Operating expenses are the costs of running a business that are not tied to a single sale, such as rent, software, marketing and office salaries.',
    body: 'They sit below gross profit on the profit and loss. Interest and income taxes are listed separately, because they depend on how the company is financed and taxed.',
    example: 'A month with $8,000 of salaries, $2,000 of rent and $1,000 of software has $11,000 of operating expenses.',
    related: ['cost-of-goods-sold', 'burn-rate', 'profit-and-loss-statement'],
  },
  {
    slug: 'prepaid-expense', term: 'Prepaid expense',
    short: 'A prepaid expense is something you have paid for and not used yet, such as annual insurance. It is an asset until the benefit is used.',
    body: 'Each month, the part you used moves from the asset to expense. Many companies set a minimum, such as $1,000, and expense smaller items at once.',
    example: 'You pay $6,000 for a year of insurance on July 1. At the end of September, $1,500 has been expensed and $4,500 is still prepaid.',
    inDucat: { text: 'Choose how many months a payment covers and Ducat posts each share.', path: BOOKS },
    related: ['amortization', 'accrual-accounting', 'current-asset'],
  },
  {
    slug: 'profit-and-loss-statement', term: 'Profit and loss statement',
    short: 'A profit and loss statement lists revenue, costs and the resulting profit over a period. It is also called an income statement or P&L.',
    body: 'Read it from the top: revenue, cost of goods sold, gross profit, operating expenses, net income. Comparing it with the previous month or year tells you more than a single period can.',
    formula: 'Net income = revenue − cost of goods sold − operating and other expenses',
    example: 'Revenue of $40,000, less $15,000 of direct costs and $18,000 of overhead, leaves $7,000 of net income.',
    inDucat: { text: 'View it by month, class or department, and open any number.', path: REPORTS },
    related: ['balance-sheet', 'net-income', 'gross-margin'],
  },
  {
    slug: 'quality-of-earnings', term: 'Quality of earnings',
    short: 'A quality of earnings report is an independent analysis of how real and repeatable a company’s profit is, usually done before a sale.',
    body: 'An accounting firm removes one-time items, tests revenue against cash and arrives at adjusted EBITDA. Sellers sometimes order their own, so there are no surprises. It differs from an audit, which gives an opinion on financial statements.',
    example: 'Reported EBITDA of $400,000 includes a one-time $60,000 insurance payment. Adjusted EBITDA is $340,000.',
    inDucat: { text: 'Give the analysts a reconciled ledger with a source for each figure.', path: '/services/mergers-and-acquisitions' },
    related: ['ebitda', 'due-diligence', 'revenue-recognition'],
  },
  {
    slug: 'retained-earnings', term: 'Retained earnings',
    short: 'Retained earnings are all the profits a company has made since it began, less losses and what it has paid out to owners.',
    body: 'The figure links the profit and loss with the balance sheet: each year’s net income is added to it. It is not a pile of cash, because past profits may have gone into equipment or paying off debt.',
    formula: 'Closing retained earnings = opening balance + net income − dividends',
    example: 'You start the year with $50,000, earn $30,000 and pay out $10,000. Retained earnings end at $70,000.',
    related: ['equity', 'net-income', 'balance-sheet'],
  },
  {
    slug: 'revenue-recognition', term: 'Revenue recognition',
    short: 'Revenue recognition is the rule for when a sale counts as income. Under US GAAP, it is when you deliver what you promised the customer.',
    body: 'The US standard, ASC 606, works in five steps: identify the contract, identify what you promised, set the price, divide it among the promises and record revenue as each is met.',
    example: 'You sell setup for $2,000 and a year of service for $12,000. If the setup is a separate promise, its revenue counts when it is finished and the service counts monthly.',
    related: ['deferred-revenue', 'accrual-accounting', 'annual-recurring-revenue'],
  },
  {
    slug: 'runway', term: 'Runway',
    short: 'Runway is how many months a company can keep going at its current burn rate before it runs out of cash.',
    body: 'It is only as good as the burn behind it. Use a recent average and adjust for hires or contracts you have already agreed to. Founders often start raising with nine to twelve months left, since a round can take a while.',
    formula: 'Runway in months = cash balance ÷ monthly net burn',
    example: 'With $600,000 in the bank and a net burn of $50,000 a month, you have 12 months of runway.',
    inDucat: { text: 'See cash and average monthly change from your live books.', path: '/industries/startups' },
    related: ['burn-rate', 'free-cash-flow', 'safe-note'],
  },
  {
    slug: 'safe-note', term: 'SAFE',
    short: 'A SAFE is an agreement that gives an investor the right to future shares in a startup in return for money now. It stands for simple agreement for future equity.',
    body: 'It converts to shares at a later priced round, often at a discount or under a valuation cap. It has no interest or maturity date, which separates it from a convertible note. The money is never revenue. Whether it belongs in equity or liabilities depends on its terms, so ask your accountant.',
    example: 'An investor puts in $100,000 on a SAFE with a $5 million cap. If the next round prices the company at $10 million, the SAFE converts at the cap.',
    related: ['equity', 'runway', 'balance-sheet'],
  },
  {
    slug: 'trial-balance', term: 'Trial balance',
    short: 'A trial balance lists every account in the ledger with its debit or credit balance on a date, to check that the two totals agree.',
    body: 'Equal totals show that the entries balance. They do not show that everything is in the right account. Tax preparers often ask for it, because it fits the whole ledger on a page or two.',
    example: 'Debit balances add up to $310,000 and credit balances to $310,000, so the ledger balances.',
    inDucat: { text: 'See it on any date and export it to CSV.', path: REPORTS },
    related: ['general-ledger', 'balance-sheet', 'double-entry-accounting'],
  },
  {
    slug: 'working-capital', term: 'Working capital',
    short: 'Working capital is current assets minus current liabilities: what a business has on hand to cover the bills of the coming year.',
    body: 'Growing companies often run short of it, because they pay for stock and staff before customers pay them. In a sale, buyer and seller usually agree on a normal level that stays in the business.',
    formula: 'Working capital = current assets − current liabilities',
    example: 'With $90,000 of current assets and $55,000 of current liabilities, working capital is $35,000.',
    related: ['current-asset', 'current-liability', 'free-cash-flow'],
  },
];

/** The calculator that works a term out, offered first among its links. */
const CALCULATOR: Record<string, string> = {
  runway: '/tools/runway-calculator',
  'burn-rate': '/tools/runway-calculator',
  'break-even-point': '/tools/break-even-calculator',
  'gross-margin': '/tools/gross-margin-calculator',
  'cost-of-goods-sold': '/tools/gross-margin-calculator',
};

/** A search result's text has room for 160 characters; a longer definition is cut at its last whole sentence. */
function describe(short: string): string {
  if (short.length <= 160) return short;
  const cut = short.slice(0, 160).lastIndexOf('. ');
  return cut > 60 ? short.slice(0, cut + 1) : `${short.slice(0, short.slice(0, 159).lastIndexOf(' '))}…`;
}

export const TERMS: Term[] = ENTRIES.map((e) => ({
  kind: 'term',
  path: `/glossary/${e.slug}`,
  name: e.term,
  term: e.term,
  title: `${e.term}: Definition${e.formula && e.term.length < 24 ? ', Formula' : ''} and Example`,
  description: describe(e.short),
  h1: e.term,
  lede: e.short,
  body: e.body,
  formula: e.formula,
  example: e.example,
  inDucat: e.inDucat,
  related: [...(CALCULATOR[e.slug] ? [CALCULATOR[e.slug]!] : []), ...e.related.map((slug) => `/glossary/${slug}`)].slice(0, 3),
}));
