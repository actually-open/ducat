import accounts from '../assets/landing/screens/accounts.webp';
import activity from '../assets/landing/screens/activity.webp';
import balance from '../assets/landing/screens/balance.webp';
import bankBalances from '../assets/landing/screens/bank-balances.webp';
import banks from '../assets/landing/screens/banks.webp';
import brex from '../assets/landing/screens/brex.webp';
import brexSpending from '../assets/landing/screens/brex-spending.webp';
import capital from '../assets/landing/screens/capital.webp';
import cash from '../assets/landing/screens/cash.webp';
import cashAccounts from '../assets/landing/screens/cash-accounts.webp';
import changes from '../assets/landing/screens/changes.webp';
import checklist from '../assets/landing/screens/checklist.webp';
import claude from '../assets/landing/screens/claude.webp';
import close from '../assets/landing/screens/close.webp';
import closePortal from '../assets/landing/screens/close-portal.webp';
import coinbase from '../assets/landing/screens/coinbase.webp';
import coinbaseBalances from '../assets/landing/screens/coinbase-balances.webp';
import costs from '../assets/landing/screens/costs.webp';
import csv from '../assets/landing/screens/csv.webp';
import ethereum from '../assets/landing/screens/ethereum.webp';
import expenses from '../assets/landing/screens/expenses.webp';
import files from '../assets/landing/screens/files.webp';
import fix from '../assets/landing/screens/fix.webp';
import groups from '../assets/landing/screens/groups.webp';
import history from '../assets/landing/screens/history.webp';
import invite from '../assets/landing/screens/invite.webp';
import journal from '../assets/landing/screens/journal.webp';
import ledger from '../assets/landing/screens/ledger.webp';
import limits from '../assets/landing/screens/limits.webp';
import mercury from '../assets/landing/screens/mercury.webp';
import mercuryBalances from '../assets/landing/screens/mercury-balances.webp';
import payment from '../assets/landing/screens/payment.webp';
import payroll from '../assets/landing/screens/payroll.webp';
import periods from '../assets/landing/screens/periods.webp';
import profit from '../assets/landing/screens/profit.webp';
import providers from '../assets/landing/screens/providers.webp';
import quickbooks from '../assets/landing/screens/quickbooks.webp';
import quickbooksUpload from '../assets/landing/screens/import.webp';
import ramp from '../assets/landing/screens/ramp.webp';
import rampSpending from '../assets/landing/screens/ramp-spending.webp';
import recaps from '../assets/landing/screens/recaps.webp';
import reconcile from '../assets/landing/screens/reconcile.webp';
import reviewQueue from '../assets/landing/screens/review-queue.webp';
import savePoint from '../assets/landing/screens/save-point.webp';
import shopify from '../assets/landing/screens/shopify.webp';
import spending from '../assets/landing/screens/spending.webp';
import stripe from '../assets/landing/screens/stripe.webp';
import suggestion from '../assets/landing/screens/suggestion.webp';
import taxPortal from '../assets/landing/screens/tax-portal.webp';
import trends from '../assets/landing/screens/trends.webp';
import trial from '../assets/landing/screens/trial.webp';
import viewer from '../assets/landing/screens/viewer.webp';
import year from '../assets/landing/screens/year.webp';

/** Captures of Ducat with sample data, plus a chart from the same renderer used for text messages. */
export const productScreens = {
  accounts: { src: accounts, alt: 'Account codes and names in the chart of accounts' },
  activity: { src: activity, alt: 'History in Ducat with the changes and their authors' },
  balance: { src: balance, alt: 'Assets and the balance check on a balance sheet' },
  bankBalances: { src: bankBalances, alt: 'Checking, savings and card balances compared with the bank' },
  banks: { src: banks, alt: 'Bank search and available connections in Add account' },
  brex: { src: brex, alt: 'Permissions and token fields for connecting Brex' },
  brexSpending: { src: brexSpending, alt: 'Brex activity including a $320 refund and a $35 reward' },
  capital: { src: capital, alt: 'Equity accounts for contributed capital and owner draws' },
  cash: { src: cash, alt: 'Cash balance, burn rate and balance history' },
  cashAccounts: { src: cashAccounts, alt: 'Checking and savings balances in the cash report' },
  changes: { src: changes, alt: 'Impact of two proposed insurance entries on income and bank balances' },
  checklist: { src: checklist, alt: 'Month-end checklist with open transactions and completed checks' },
  claude: { src: claude, alt: 'Ducat’s setup guide for the Claude connector' },
  close: { src: close, alt: 'Close month button and space for a note' },
  closePortal: { src: closePortal, alt: 'The Close screen with monthly balances and a checklist' },
  coinbase: { src: coinbase, alt: 'Read-only permissions in the Coinbase Business setup' },
  coinbaseBalances: { src: coinbaseBalances, alt: 'USDC, Ethereum and cash balances in the Coinbase Business connection' },
  costs: { src: costs, alt: 'Cost of goods sold and gross profit on a profit and loss statement' },
  csv: { src: csv, alt: 'Import a CSV dialog for a bank statement' },
  ethereum: { src: ethereum, alt: 'Public wallet address field in the Ethereum setup' },
  expenses: { src: expenses, alt: 'Operating expenses grouped by account' },
  files: { src: files, alt: 'Attach a receipt or file to an Amazon purchase' },
  fix: { src: fix, alt: 'Results of a check for transactions still waiting for review' },
  groups: { src: groups, alt: 'Amazon and DoorDash purchases grouped for approval' },
  history: { src: history, alt: 'Recent changes to the ledger with Details and Undo controls' },
  invite: { src: invite, alt: 'Viewer permissions in the invitation form' },
  journal: { src: journal, alt: 'New journal entry with debit and credit lines' },
  ledger: { src: ledger, alt: 'Ledger entries showing the amount, source and who posted each one' },
  limits: { src: limits, alt: 'The company setting for approving up to $250 by text' },
  mercury: { src: mercury, alt: 'Ducat’s instructions for connecting Mercury with a read-only token' },
  mercuryBalances: { src: mercuryBalances, alt: 'Mercury checking, savings and treasury balances matched to the ledger' },
  payment: { src: payment, alt: 'A $2,400 USDC payment and the $1.28 Ethereum network fee' },
  payroll: { src: payroll, alt: 'A $5,000 contractor payment and a two-cent Ethereum network fee' },
  periods: { src: periods, alt: 'Monthly close dates and the status of each period' },
  profit: { src: profit, alt: 'Sales and service revenue in a profit and loss report' },
  providers: { src: providers, alt: 'Mercury and Slash account connections in Ducat' },
  quickbooks: { src: quickbooks, alt: 'The first step in importing QuickBooks records' },
  quickbooksUpload: { src: quickbooksUpload, alt: 'QuickBooks report upload and QuickBooks Online options' },
  ramp: { src: ramp, alt: 'Client ID and secret fields in Ducat’s Ramp connection dialog' },
  rampSpending: { src: rampSpending, alt: 'Figma and Delta purchases, $12 cash back and the $788 Ramp card payment' },
  recaps: { src: recaps, alt: 'iMessage recaps scheduled for Fridays with spending insights on' },
  reconcile: { src: reconcile, alt: 'Statement balance compared with the ledger and payments still in review' },
  reviewQueue: { src: reviewQueue, alt: 'Transactions grouped by merchant for review in Ducat' },
  savePoint: { src: savePoint, alt: 'Name a save point before making a change' },
  shopify: { src: shopify, alt: 'Store address and app fields for linking Shopify Payments' },
  spending: { src: spending, alt: 'A chart sent by Ducat showing monthly spending excluding payroll from June to November' },
  stripe: { src: stripe, alt: 'Ducat’s Stripe connection dialog and restricted key field' },
  suggestion: { src: suggestion, alt: 'An Office Supplies and Equipment suggestion ready for approval' },
  taxPortal: { src: taxPortal, alt: 'Taxes in Ducat showing the filing steps and remaining transactions' },
  trends: { src: trends, alt: 'Payroll, software and other operating expenses by month' },
  trial: { src: trial, alt: 'Trial balance with separate debit and credit columns' },
  viewer: { src: viewer, alt: 'Invitation with read-only viewer access selected' },
  year: { src: year, alt: 'Profit and loss by month with revenue, expenses and totals' },
};

export type Screen = keyof typeof productScreens;
