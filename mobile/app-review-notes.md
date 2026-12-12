# App Review reply: Ducat (tax.ducat.app)

Paste the reply below into App Store Connect, and the same text into App Review Information → Notes.
Fill in everything in [BRACKETS] first. The checklist at the end lists what must be true before you send it.

---

## Reply

Hello, and thank you for the review. Here is the information you asked for.

**1. Screen recording**

Attached: a recording on an [iPhone model] running iOS [latest version]. It starts at app launch and shows:
creating an account, signing in, the main screens (Home, Review, Transactions, a transaction's detail, Accounts),
categorizing a transaction, approving a proposed change, signing out, signing back in, and deleting the account
from Settings.

Ducat has no content shared between unrelated users (see item 2), so there are no report or block controls to
show. Ducat has no paid content in the app (see item 7).

**2. Purpose and audience**

Ducat is bookkeeping software for small businesses and their accountants. It keeps a company's books (a
double-entry general ledger) up to date from its bank, card and payment accounts.

The problem: small companies spend hours every month sorting bank transactions into categories, or pay a
bookkeeper to do it, and their books are often months behind. Ducat reads the company's transactions, categorizes
most of them automatically (from the company's rules, its history, and an AI model), and leaves the rest for a
person to check. Nothing an AI suggests is written to the books until a person approves it.

The iPhone app is the owner's view of the books on the go: cash on hand and this month's money in and out, the
transactions waiting for a category, changes waiting for approval, every account's balance, and the full list of
transactions. Accounts are set up and banks are connected in Ducat on the web.

Everything a user enters (transactions, categories, receipts, notes) is private to their own company and the
people that company invites. Nothing is published or shown to other users.

**3. How to set up and use the app**

Sign-in for review:

- Email: [REVIEW ACCOUNT EMAIL]
- Password: [REVIEW ACCOUNT PASSWORD]

This account has a sample company with several months of bank and card transactions already in it, so no bank
connection is needed.

1. Open the app and tap **Continue**. Ducat's sign-in page opens in a browser sheet.
2. Enter the email and password above and tap **Sign in**. The sheet closes and the app opens on **Home**.
   (To create a new account instead, tap **Create an account** on that page. Sign in with Apple and Google are
   also offered.)
3. **Home** shows cash, this month's money in and out, a cash chart, and what is waiting for review.
4. **Review** lists transactions that need a category. Tap one, then **Accept suggestion**, or pick another
   category. The second list in Review shows changes proposed by an AI assistant; open one to approve or reject it.
5. **Transactions** lists every transaction, with search and filters for status, account and date.
6. **Accounts** shows each connected bank and card account and its balance.
7. **Settings** shows the signed-in user, lets you switch company and sign out. To delete the account, tap
   **Settings → Delete account**, then **Delete account** in the confirmation. This deletes the account and every
   company only that account owns, and returns to the welcome screen. The same option is on the web under
   Settings → Profile.

**4. External services**

- Bank, card and payment data, read only: Plaid, Mercury, Brex, Ramp, Stripe, Meow. Ducat only reads
  transactions and balances; it never moves money.
- Crypto wallet balances, read only, from public addresses the user enters: Etherscan, Solscan, CoinGecko.
- AI (suggesting categories, answering questions about the books): Anthropic's Claude, through OpenRouter.
  A company may instead connect its own Anthropic, OpenAI or OpenRouter account.
- Looking up unknown merchants on the web before categorizing: Exa.
- Sign-in: Sign in with Apple, Google sign-in, and email and password (passkeys are also supported).
- Email (address confirmation): Resend.
- Optional messaging with Ducat by text: iMessage through Photon, and Telegram.
- Hosting and storage: Render (servers), PlanetScale (database), Cloudflare R2 (encrypted receipts and profile
  pictures), Inngest (background jobs).

**5. Regional differences**

The app works the same in every region. Two things depend on the user's banks rather than on the app: bank
connections through Plaid support U.S. institutions only, and the books are kept in a single currency per company.
Any company can still import transactions by CSV on the web.

**6. Regulated industry**

Ducat is bookkeeping software. It is not a bank, lender, payment processor, money transmitter, broker or tax
preparer. It does not hold, move or invest money, and it does not file taxes or give financial or tax advice.
Its connections to banks are read only, through the banks' and Plaid's official APIs, with the user's
authorization. No license is required to offer it. The app includes no protected third-party material.

**7. In-App Purchase**

The app has no In-App Purchases. [CONFIRM: Ducat is free / Ducat is billed outside the app and the iPhone app
offers nothing to buy, no prices, and no links to buy.]

---

## Before you send it

1. **Ship build 7.** Account deletion is in this build: Settings → Delete account in the app, and Settings → Profile
   on the web. Deploy the server first (it adds one migration), then upload build 7 and attach it to the
   submission.
2. **Make a review account on production** (api.books.ducat.tax). The demo seed refuses to run in production, so
   create a real account with a sample company and a few months of transactions (a CSV import works), and put its
   email and password in item 3. The reviewer will delete their own account in testing, so be ready to recreate it.
3. **Record the video** on a physical iPhone on the latest iOS (Control Centre → Screen Recording), in this order:
   - launch the app from the home screen (cold start, so the launch screen shows)
   - Continue → Create an account → fill it in → land on Home
   - sign out, then Continue → sign in with the review account
   - Home → Review: open a transaction, accept a suggestion → the proposals list: approve one
   - Transactions: search and filter → open a transaction
   - Accounts
   - Settings → Delete account → confirm → back on the welcome screen
   - (optional) show that signing in with the deleted account now fails
4. Fill in the [BRACKETS] and check item 4 against what production actually has turned on (for example, remove
   Telegram or iMessage if they are not live).
